<?php
declare(strict_types=1);

/**
 * TM-02 Field marketing — an agent's day on the road, from the Staff app:
 * start the day (odometer km + GPS), log each client visited (GPS captured on the spot), end the
 * day (odometer km). The desk sees today's agents, a day's route and a monthly table.
 *
 * Checks:
 *   • one open trip per agent (also a unique key in the database)
 *   • end km is never below start km, and a day over 1,500 km is refused as a mistyped odometer
 *   • a visit needs an open trip: "Start your day" comes first
 *   • an agent sees only their own days; people with reports.view or checklists.manage see everyone
 *   • "km" is the odometer difference the agent typed; "GPS km" is the straight-line distance between
 *     the points the phone recorded, shown beside it so a wild number stands out
 */
class FieldController
{
    private const MAX_DAY_KM = 1500;

    // ── The agent's own day (Staff app) ───────────────────────────────────────

    /**
     * GET /field/me — the open trip (any day: a day never ended stays open) or, failing that, today's last one;
     * its visits in time order; today's totals; this month's.
     */
    public function me(Request $request): void
    {
        $uid = (int)$request->user['user_id'];
        $today = date('Y-m-d');
        $dueToday = self::dueTodayForUser($uid, $today);
        $me = StaffController::forUser($uid);
        if (!$me) Response::success(['me' => null, 'trip' => null, 'visits' => [], 'due_today' => $dueToday, 'today' => ['km' => 0, 'visits' => 0, 'trips' => 0], 'month' => ['km' => 0, 'visits' => 0, 'days' => 0]]);
        $trip = Database::fetch("SELECT * FROM field_trips WHERE staff_id = ? AND status = 'open'", [$me['id']])
            ?? Database::fetch('SELECT * FROM field_trips WHERE staff_id = ? AND trip_date = ? ORDER BY id DESC LIMIT 1', [$me['id'], $today]);
        $trip = $trip ? self::tripOut($trip) : null;
        $t = Database::fetch('SELECT COALESCE(SUM(total_km), 0) AS km, COUNT(*) AS trips FROM field_trips WHERE staff_id = ? AND trip_date = ?', [$me['id'], $today]);
        $v = (int)Database::value('SELECT COUNT(*) FROM field_visits WHERE staff_id = ? AND DATE(visited_at) = ?', [$me['id'], $today]);
        $m = Database::fetch('SELECT COALESCE(SUM(total_km), 0) AS km, COUNT(DISTINCT trip_date) AS days FROM field_trips WHERE staff_id = ? AND trip_date >= ?', [$me['id'], date('Y-m-01')]);
        $mv = (int)Database::value('SELECT COUNT(*) FROM field_visits WHERE staff_id = ? AND visited_at >= ?', [$me['id'], date('Y-m-01')]);
        Response::success([
            'me' => ['id' => (int)$me['id'], 'name' => $me['name'], 'role_title' => $me['role_title']],
            'trip' => $trip,
            'visits' => $trip ? self::visitsOf((int)$trip['id']) : [],
            'due_today' => $dueToday,
            'today' => ['km' => (float)$t['km'], 'visits' => $v, 'trips' => (int)$t['trips']],
            'month' => ['km' => (float)$m['km'], 'visits' => $mv, 'days' => (int)$m['days']],
        ]);
    }

    /**
     * POST /field/trips/start  (Idempotency-Key required)
     * { start_km, lat?, lng?, vehicle?, purpose? } — "Start day". GPS is optional: a phone that refuses
     * location can still start the day; the visit then has no pin.
     */
    private static function readTrip(Request $request): array
    {
        $in = new Input($request->body());
        $km = $in->num('start_km', true, 0, 9999999, 'Odometer');
        $endKm = $in->num('end_km', false, 0, 9999999, 'End odometer');
        [$lat, $lng] = self::point($in, 'lat', 'lng');
        $vehicle = $in->str('vehicle', false, 40, 'Vehicle');
        $purpose = $in->str('purpose', false, 160, 'Purpose');
        $reason = $in->str('reason', false, 255, 'Reason');
        $in->done();
        $km = round($km, 1);
        $endKm = $endKm !== null ? round($endKm, 1) : null;
        return compact('km', 'endKm', 'lat', 'lng', 'vehicle', 'purpose', 'reason');
    }

    public function start(Request $request): void
    {
        ['km' => $km, 'lat' => $lat, 'lng' => $lng, 'vehicle' => $vehicle, 'purpose' => $purpose] = self::readTrip($request);
        Idempotency::run($request, 'field.trip_start', function () use ($request, $km, $lat, $lng, $vehicle, $purpose) {
            $me = self::agent($request);
            // Serialise two taps on "Start day": the agent's row is the lock.
            Database::fetch('SELECT id FROM staff WHERE id = ? FOR UPDATE', [$me['id']]);
            $open = Database::fetch("SELECT id, trip_date FROM field_trips WHERE staff_id = ? AND status = 'open'", [$me['id']]);
            if ($open) throw AppException::businessRule('You already have a day open (started ' . date('d M', strtotime($open['trip_date'])) . '). End it before you start another.');
            $now = date('Y-m-d H:i:s');
            $id = Database::insert('field_trips', [
                'staff_id' => (int)$me['id'], 'user_id' => (int)$request->user['user_id'], 'trip_date' => date('Y-m-d'), 'start_at' => $now, 'start_km' => $km,
                'start_lat' => $lat, 'start_lng' => $lng, 'vehicle' => $vehicle, 'purpose' => $purpose, 'status' => 'open',
            ]);
            Audit::log($request, 'field_trip_started', 'field_trips', $id, null, ['start_km' => $km, 'staff_id' => (int)$me['id']]);
            self::tryRecordDutyPoint((int)$request->user['user_id'], $lat, $lng, null);
            return [self::tripOut(Database::fetch('SELECT * FROM field_trips WHERE id = ?', [$id])), 'Day started — safe travels', 201];
        }, true);
    }

    public function trip(Request $request): void
    {
        $trip = Database::fetch('SELECT * FROM field_trips WHERE id = ?', [(int)$request->param('id')]);
        if (!$trip) throw AppException::notFound('Trip');
        $only = self::viewerStaffId($request);
        if ($only !== null && (int)$trip['staff_id'] !== $only) throw AppException::forbidden('This trip belongs to another person.');
        $out = self::tripOut($trip);
        $out['can_edit'] = $trip['status'] === 'open' && (int)$trip['user_id'] === (int)$request->user['user_id'] && Permission::can($request->user, 'field.log');
        $out['can_supervise'] = self::isSupervisor($request);
        $out['travel_rates'] = [
            'two_wheeler' => (float)Settings::get('travel_rate_two_wheeler', '0'),
            'car'         => (float)Settings::get('travel_rate_car', '0'),
        ];
        $out['visits'] = self::visitsOf((int)$trip['id']);
        Response::success($out);
    }

    public function updateTrip(Request $request): void
    {
        $d = self::readTrip($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'field.trip_update', function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM field_trips WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Trip');
            $isOwn = (int)$old['user_id'] === (int)$request->user['user_id'];
            $isSup = self::isSupervisor($request);
            if ($old['status'] !== 'open') {
                if (!$isSup || ($isOwn && $d['reason'] === null)) {
                    throw AppException::invalidState('Closed trips retain their odometer and GPS evidence. Record an explanation with the office.');
                }
                if ($d['reason'] === null || trim($d['reason']) === '') {
                    throw AppException::validation(['reason' => 'Give a reason for amending a closed trip']);
                }
                $endKm = $d['endKm'] !== null ? $d['endKm'] : (float)$old['end_km'];
                if ($endKm < $d['km']) {
                    throw AppException::validation(['end_km' => 'End km (' . self::km($endKm) . ') cannot be below the start km (' . self::km($d['km']) . ').']);
                }
                $total = round($endKm - $d['km'], 1);
                if ($total > self::MAX_DAY_KM) {
                    throw AppException::validation(['end_km' => self::km($total) . ' in one day looks like a mistyped odometer. Check the reading.']);
                }
                $changes = [
                    'start_km' => $d['km'],
                    'end_km'   => $endKm,
                    'total_km' => $total,
                    'vehicle'  => $d['vehicle'] ?? $old['vehicle'],
                    'purpose'  => $d['purpose'] ?? $old['purpose'],
                ];
                Database::update('field_trips', $changes, ['id' => $id]);
                RecordEdit::bumpTimestamp('field_trips', $id, $old);
                Audit::log($request, 'field_trip_amended', 'field_trips', $id, [
                    'start_km' => $old['start_km'], 'end_km' => $old['end_km'], 'total_km' => $old['total_km'],
                ], $changes + ['reason' => $d['reason']]);
                return [self::tripOut(Database::fetch('SELECT * FROM field_trips WHERE id = ?', [$id])), 'Closed trip odometer amended'];
            }
            if (!$isOwn) {
                if (!$isSup || $d['reason'] === null || trim($d['reason']) === '') {
                    throw AppException::forbidden('Only the person who started this trip edits it.');
                }
            }
            RecordEdit::save($request, 'field_trips', $old, ['start_km' => $d['km'], 'vehicle' => $d['vehicle'], 'purpose' => $d['purpose']], 'field_trip_updated');
            return [self::tripOut(Database::fetch('SELECT * FROM field_trips WHERE id = ?', [$id])), 'Trip saved'];
        }, false);
    }

    /** POST /field/trips/{id}/end { end_km, lat?, lng?, reason? } — "End day" (or supervisor force-close with reason). */
    public function end(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $km = $in->num('end_km', true, 0, 9999999, 'Odometer');
        [$lat, $lng] = self::point($in, 'lat', 'lng');
        $reason = $in->str('reason', false, 255, 'Reason');
        $in->done();
        $km = round($km, 1);
        Idempotency::run($request, 'field.trip_end', function () use ($request, $id, $km, $lat, $lng, $reason) {
            $me = StaffController::forUser((int)$request->user['user_id']);
            $trip = Database::fetch('SELECT * FROM field_trips WHERE id = ? FOR UPDATE', [$id]);
            if (!$trip) throw AppException::notFound('Trip');
            $isOwn = $me && (int)$trip['staff_id'] === (int)$me['id'];
            $isSup = self::isSupervisor($request);
            if (!$isOwn) {
                if (!$isSup) {
                    if (!$me) throw AppException::businessRule('Your login is not linked to a staff member yet. Ask the office to add you under Staff.');
                    throw AppException::forbidden('That is another agent\'s trip.');
                }
                if ($reason === null || trim($reason) === '') {
                    throw AppException::validation(['reason' => 'Give a reason for force-closing this agent\'s trip']);
                }
            }
            if ($trip['status'] !== 'open') throw AppException::invalidState('This day is already ended.');
            if ($km < (float)$trip['start_km']) throw AppException::validation(['end_km' => 'End km (' . self::km($km) . ') cannot be below the start km (' . self::km((float)$trip['start_km']) . ').']);
            $total = round($km - (float)$trip['start_km'], 1);
            if ($total > self::MAX_DAY_KM) throw AppException::validation(['end_km' => self::km($total) . ' in one day looks like a mistyped odometer. Check the reading.']);
            Database::update('field_trips', [
                'end_at' => date('Y-m-d H:i:s'), 'end_km' => $km, 'end_lat' => $lat, 'end_lng' => $lng, 'total_km' => $total, 'status' => 'closed',
            ], ['id' => $id]);
            Audit::log($request, $isOwn ? 'field_trip_ended' : 'field_trip_force_closed', 'field_trips', $id, ['status' => 'open'], ['end_km' => $km, 'total_km' => $total, 'reason' => $reason]);
            if ($isOwn) self::tryRecordDutyPoint((int)$request->user['user_id'], $lat, $lng, null);
            $out = self::tripOut(Database::fetch('SELECT * FROM field_trips WHERE id = ?', [$id]));
            $visits = self::visitsOf($id);
            return [$out + ['visits' => $visits], 'Day ended — ' . self::km($total) . ' travelled, ' . count($visits) . ($visits && count($visits) === 1 ? ' visit' : ' visits')];
        }, true);
    }

    /**
     * POST /field/visits  (Idempotency-Key required)
     * { lead_id? | party_id? | school_id? | place_name, lat?, lng?, accuracy_m?, purpose?, outcome?, notes?, next_followup? }
     * Logged against the agent's open trip. A visit to a new or contacted lead moves it to "visited".
     */
    public function logVisit(Request $request): void
    {
        $in = new Input($request->body());
        $leadId = $in->int('lead_id', false, 1);
        $oppId = $in->int('opportunity_id', false, 1);
        $partyId = $in->int('party_id', false, 1);
        $schoolId = $in->int('school_id', false, 1);
        $place = $in->str('place_name', false, 160, 'Place');
        [$lat, $lng] = self::point($in, 'lat', 'lng');
        $acc = $in->num('accuracy_m', false, 0, 100000, 'GPS accuracy');
        $purpose = $in->str('purpose', false, 160, 'Purpose');
        $met = $in->str('met_with', false, 160, 'Who you met');
        $outcome = $in->str('outcome', false, 160, 'Outcome');
        $notes = $in->str('notes', false, 500, 'Notes');
        $follow = $in->date('next_followup', false, 'Follow-up date');
        $in->done();
        if ($leadId === null && $oppId === null && $partyId === null && $schoolId === null && $place === null) throw AppException::validation(['place_name' => 'Pick a lead or type where you went']);
        Idempotency::run($request, 'field.visit', function () use ($request, $leadId, $oppId, $partyId, $schoolId, $place, $lat, $lng, $acc, $purpose, $met, $outcome, $notes, $follow) {
            $me = self::agent($request);
            $trip = Database::fetch("SELECT * FROM field_trips WHERE staff_id = ? AND status = 'open' FOR UPDATE", [$me['id']]);
            if (!$trip) throw AppException::businessRule('Start your day (odometer reading) before you log a visit.');
            $name = $place;
            if ($oppId !== null) {
                $opp = Database::fetch('SELECT id, lead_id FROM lead_opportunities WHERE id = ?', [$oppId]);
                if (!$opp) throw AppException::validation(['opportunity_id' => 'Opportunity not found']);
                if ($leadId !== null && (int)$opp['lead_id'] !== $leadId) {
                    throw AppException::validation(['opportunity_id' => 'Opportunity belongs to a different lead']);
                }
                $leadId ??= (int)$opp['lead_id'];
            }
            if ($leadId !== null) {
                $lead = Database::fetch('SELECT id, name, stage, current_opportunity_id FROM leads WHERE id = ? FOR UPDATE', [$leadId]);
                if (!$lead) throw AppException::validation(['lead_id' => 'Lead not found']);
                $name ??= $lead['name'];
                $oppId ??= $lead['current_opportunity_id'] !== null ? (int)$lead['current_opportunity_id'] : null;
                if (in_array($lead['stage'], ['new', 'contacted'], true)) {
                    Database::execute("UPDATE leads SET stage = 'visited', stage_changed_at = ?, version = version + 1 WHERE id = ?", [date('Y-m-d H:i:s'), $leadId]);
                }
                if ($follow !== null) Database::execute('UPDATE leads SET next_followup = ? WHERE id = ?', [$follow, $leadId]);
            }
            if ($partyId !== null) {
                $party = Database::fetch('SELECT name FROM parties WHERE id = ?', [$partyId]);
                if (!$party) throw AppException::validation(['party_id' => 'Contact not found']);
                $name ??= $party['name'];
            }
            if ($schoolId !== null) {
                $school = Database::fetch('SELECT name FROM schools WHERE id = ?', [$schoolId]);
                if (!$school) throw AppException::validation(['school_id' => 'School not found']);
                $name ??= $school['name'];
            }
            $id = Database::insert('field_visits', [
                'trip_id' => (int)$trip['id'], 'staff_id' => (int)$me['id'], 'lead_id' => $leadId, 'opportunity_id' => $oppId, 'party_id' => $partyId, 'school_id' => $schoolId,
                'place_name' => $name, 'lat' => $lat, 'lng' => $lng, 'accuracy_m' => $acc, 'visited_at' => date('Y-m-d H:i:s'),
                'purpose' => $purpose, 'met_with' => $met, 'outcome' => $outcome, 'notes' => $notes, 'next_followup' => $follow,
            ]);
            if ($oppId !== null) {
                OpportunityController::onVisit($oppId, $id, $purpose, $outcome, (int)$request->user['user_id'], $follow);
            }
            Audit::log($request, 'field_visit_logged', 'field_visits', $id, null, ['place' => $name, 'trip_id' => (int)$trip['id'], 'lead_id' => $leadId, 'opportunity_id' => $oppId]);
            self::tryRecordDutyPoint((int)$request->user['user_id'], $lat, $lng, $acc);
            return [self::visitsOf((int)$trip['id'], $id)[0], 'Visit logged — ' . $name, 201];
        }, true);
    }

    // ── The desk ──────────────────────────────────────────────────────────────

    /**
     * GET /field/today?date= — every agent for the day: on the road, done, or not started; km and visits so far.
     */
    public function today(Request $request): void
    {
        $in = new Input(['date' => $request->query('date')]);
        $date = $in->date('date', false) ?? date('Y-m-d');
        $in->done();
        $only = self::viewerStaffId($request);
        $where = $only !== null ? ' AND s.id = ' . $only : '';
        $agents = Database::fetchAll(
            "SELECT s.id AS staff_id, s.user_id, s.code, s.name, s.phone, s.role_title, l.name AS location_name
               FROM staff s LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN users u ON u.user_id = s.user_id
              WHERE s.is_active = 1 AND (u.role = 'marketing' OR EXISTS (SELECT 1 FROM field_trips t WHERE t.staff_id = s.id AND t.trip_date = ?))$where ORDER BY s.name", [$date]);
        $trips = Database::fetchAll('SELECT * FROM field_trips WHERE trip_date = ? ORDER BY start_at', [$date]);
        $byAgent = [];
        foreach ($trips as $t) $byAgent[(int)$t['staff_id']][] = $t;
        $visitRows = Database::fetchAll(
            'SELECT v.id, v.trip_id, v.staff_id, v.lead_id, v.opportunity_id, v.place_name, v.lat, v.lng, v.visited_at, ld.lead_no, o.opp_no
               FROM field_visits v
               JOIN field_trips t ON t.id = v.trip_id
               LEFT JOIN leads ld ON ld.id = v.lead_id
               LEFT JOIN lead_opportunities o ON o.id = v.opportunity_id
              WHERE t.trip_date = ? ORDER BY v.visited_at', [$date]);
        $visitsBy = [];
        foreach ($visitRows as $v) $visitsBy[(int)$v['trip_id']][] = $v;

        $out = [];
        $allDue = [];
        $sum = ['agents' => 0, 'on_road' => 0, 'km' => 0.0, 'visits' => 0, 'due_count' => 0, 'due_visited' => 0];
        foreach ($agents as $a) {
            $mine = $byAgent[(int)$a['staff_id']] ?? [];
            $km = 0.0; $gps = 0.0; $visits = 0; $open = false; $last = null; $startedAt = null; $endedAt = null;
            foreach ($mine as $t) {
                $vs = $visitsBy[(int)$t['id']] ?? [];
                $visits += count($vs);
                $km += (float)($t['total_km'] ?? 0);
                $gps += self::gpsKm($t, $vs);
                if ($t['status'] === 'open') $open = true;
                $startedAt ??= $t['start_at'];
                $endedAt = $t['end_at'] ?? $endedAt;
                if ($vs) $last = $vs[array_key_last($vs)];
            }
            $dueList = $a['user_id'] ? self::dueTodayForUser((int)$a['user_id'], $date) : [];
            $dueCount = count($dueList);
            $dueVisited = count(array_filter($dueList, fn($d) => !empty($d['visited_today'])));
            foreach ($dueList as $dItem) {
                $allDue[] = $dItem + ['agent_staff_id' => (int)$a['staff_id'], 'agent_name' => $a['name']];
            }
            $a['staff_id'] = (int)$a['staff_id'];
            $a['user_id'] = $a['user_id'] !== null ? (int)$a['user_id'] : null;
            $out[] = $a + [
                'status' => $open ? 'on_road' : ($mine ? 'done' : 'not_started'), 'trips' => count($mine), 'km' => round($km, 1), 'gps_km' => round($gps, 1),
                'visits' => $visits, 'due_count' => $dueCount, 'due_visited' => $dueVisited, 'due_today' => $dueList,
                'started_at' => $startedAt, 'ended_at' => $open ? null : $endedAt,
                'last_visit' => $last ? [
                    'place_name' => $last['place_name'], 'visited_at' => $last['visited_at'],
                    'lead_id' => $last['lead_id'] !== null ? (int)$last['lead_id'] : null, 'lead_no' => $last['lead_no'] ?? null,
                    'opportunity_id' => $last['opportunity_id'] !== null ? (int)$last['opportunity_id'] : null, 'opp_no' => $last['opp_no'] ?? null,
                    'lat' => $last['lat'] !== null ? (float)$last['lat'] : null, 'lng' => $last['lng'] !== null ? (float)$last['lng'] : null,
                ] : null,
            ];
            $sum['agents']++;
            if ($open) $sum['on_road']++;
            $sum['km'] += $km; $sum['visits'] += $visits;
            $sum['due_count'] += $dueCount;
            $sum['due_visited'] += $dueVisited;
        }
        $sum['km'] = round($sum['km'], 1);
        Response::success(['date' => $date, 'agents' => $out, 'due_today' => $allDue, 'summary' => $sum]);
    }

    // GET /field/day?staff_id=&date= — one agent's day: every trip with its visits in time order.
    public function day(Request $request): void
    {
        $in = new Input(['staff_id' => $request->query('staff_id'), 'date' => $request->query('date')]);
        $staffId = $in->int('staff_id', false, 1);
        $date = $in->date('date', false) ?? date('Y-m-d');
        $in->done();
        $only = self::viewerStaffId($request);
        if ($only !== null) $staffId = $only;
        if ($staffId === null) throw AppException::validation(['staff_id' => 'Choose an agent']);
        $staff = Database::fetch('SELECT s.id, s.code, s.name, s.phone, s.role_title FROM staff s WHERE s.id = ?', [$staffId]);
        if (!$staff) throw AppException::notFound('Agent');
        $trips = [];
        foreach (Database::fetchAll('SELECT * FROM field_trips WHERE staff_id = ? AND trip_date = ? ORDER BY start_at', [$staffId, $date]) as $t) {
            $trips[] = self::tripOut($t) + ['visits' => self::visitsOf((int)$t['id'])];
        }
        $staff['id'] = (int)$staff['id'];
        Response::success(['date' => $date, 'staff' => $staff, 'trips' => $trips]);
    }

    /**
     * GET /field/summary?month=YYYY-MM&staff_id= — per agent: days on the road, km, visits, places, new leads, quotations.
     * With staff_id, `days` lists each day too.
     */
    public function summary(Request $request): void
    {
        $in = new Input(['month' => $request->query('month') ? $request->query('month') . '-01' : null, 'staff_id' => $request->query('staff_id')]);
        $first = $in->date('month', false, 'Month') ?? date('Y-m-01');
        $staffId = $in->int('staff_id', false, 1);
        $in->done();
        $first = date('Y-m-01', strtotime($first));
        $last = date('Y-m-t', strtotime($first));
        $only = self::viewerStaffId($request);
        if ($only !== null) $staffId = $only;
        $where = $staffId !== null ? ' AND s.id = ' . $staffId : '';

        $rows = Database::fetchAll(
            "SELECT s.id AS staff_id, s.code, s.name, s.user_id,
                    (SELECT COUNT(DISTINCT t.trip_date) FROM field_trips t WHERE t.staff_id = s.id AND t.trip_date BETWEEN ? AND ?) AS days,
                    (SELECT COUNT(*) FROM field_trips t WHERE t.staff_id = s.id AND t.trip_date BETWEEN ? AND ?) AS trips,
                    (SELECT COALESCE(SUM(t.total_km), 0) FROM field_trips t WHERE t.staff_id = s.id AND t.trip_date BETWEEN ? AND ?) AS km,
                    (SELECT COUNT(*) FROM field_visits v JOIN field_trips t ON t.id = v.trip_id WHERE v.staff_id = s.id AND t.trip_date BETWEEN ? AND ?) AS visits,
                    (SELECT COUNT(DISTINCT v.lead_id) FROM field_visits v JOIN field_trips t ON t.id = v.trip_id WHERE v.staff_id = s.id AND v.lead_id IS NOT NULL AND t.trip_date BETWEEN ? AND ?) AS leads_visited,
                    (SELECT COUNT(*) FROM leads ld WHERE ld.created_by = s.user_id AND DATE(ld.created_at) BETWEEN ? AND ?) AS new_leads,
                    (SELECT COUNT(*) FROM quotations q WHERE q.created_by = s.user_id AND q.quote_date BETWEEN ? AND ? AND q.status <> 'draft') AS quotations,
                    (SELECT COALESCE(SUM(q.total), 0) FROM quotations q WHERE q.created_by = s.user_id AND q.quote_date BETWEEN ? AND ? AND q.status <> 'draft') AS quoted_value
               FROM staff s LEFT JOIN users u ON u.user_id = s.user_id
              WHERE s.is_active = 1 AND (u.role = 'marketing' OR EXISTS (SELECT 1 FROM field_trips t WHERE t.staff_id = s.id AND t.trip_date BETWEEN ? AND ?))$where
              ORDER BY s.name",
            array_merge(...array_fill(0, 9, [$first, $last])));
        $rows = Cast::rows($rows, ['km', 'quoted_value'], [], ['staff_id', 'days', 'trips', 'visits', 'leads_visited', 'new_leads', 'quotations']);
        $totals = ['days' => 0, 'km' => 0.0, 'visits' => 0, 'quotations' => 0, 'quoted_value' => 0.0];
        foreach ($rows as $r) foreach ($totals as $k => $_) $totals[$k] += $r[$k];
        $totals['km'] = round($totals['km'], 1);

        $days = null;
        if ($staffId !== null) {
            $days = Cast::rows(Database::fetchAll(
                'SELECT t.trip_date AS date, COUNT(*) AS trips, COALESCE(SUM(t.total_km), 0) AS km,
                        (SELECT COUNT(*) FROM field_visits v JOIN field_trips t2 ON t2.id = v.trip_id WHERE t2.staff_id = t.staff_id AND t2.trip_date = t.trip_date) AS visits
                   FROM field_trips t WHERE t.staff_id = ? AND t.trip_date BETWEEN ? AND ? GROUP BY t.trip_date ORDER BY t.trip_date DESC', [$staffId, $first, $last]), ['km'], [], ['trips', 'visits']);
        }
        Response::success(['month' => substr($first, 0, 7), 'from' => $first, 'to' => $last, 'agents' => $rows, 'totals' => $totals, 'days' => $days]);
    }

    // ── Duty location points (kept 30 days) ──────────────────────────────────

    /**
     * POST /field/locations  { lat, lng, accuracy?, recorded_at?, user_id? }
     * Saves one point per user and minute while the user is checked in on duty (not on leave).
     */
    public function recordLocation(Request $request): void
    {
        $uid = (int)$request->user['user_id'];
        $in = new Input($request->body());
        $forUser = $in->raw('user_id');
        if ($forUser !== null && $forUser !== '' && (int)$forUser !== $uid) {
            throw AppException::forbidden('You can only send your own location.');
        }
        [$lat, $lng] = self::point($in, 'lat', 'lng');
        $acc = $in->num('accuracy', false, 0, 100000, 'GPS accuracy');
        $rawAt = $in->str('recorded_at', false, 30, 'Time');
        if ($lat === null || $lng === null) $in->fail('lat', 'Send both latitude and longitude');
        $in->done();

        $interval = (int)Settings::num('field_location_interval_minutes', 0);
        if ($interval <= 0) {
            throw AppException::businessRule('Duty location sharing is turned off in Settings → Business rules.');
        }

        $nowTs = time();
        if ($rawAt !== null) {
            $dt = DateTimeImmutable::createFromFormat('Y-m-d H:i:s', $rawAt)
                ?: DateTimeImmutable::createFromFormat('Y-m-d\TH:i:s', $rawAt);
            if (!$dt) {
                throw AppException::validation(['recorded_at' => 'Use YYYY-MM-DD HH:MM:SS']);
            }
            $ts = $dt->getTimestamp();
            if ($ts > $nowTs + 5) {
                throw AppException::validation(['recorded_at' => 'Location time cannot be in the future.']);
            }
            $recordedAt = $dt->format('Y-m-d H:i:s');
        } else {
            $ts = $nowTs;
            $recordedAt = date('Y-m-d H:i:s', $ts);
        }

        $me = AttendanceController::ownStaff($request, true);
        $staffId = (int)$me['id'];
        $open = AttendanceController::openRecord($staffId);
        if (!$open) {
            throw AppException::businessRule('Location is only shared while you are checked in on duty.');
        }
        if (self::isOnFullDayLeave($staffId, substr($recordedAt, 0, 10))) {
            throw AppException::businessRule('Location is not shared while you are on leave.');
        }
        $checkInTs = strtotime((string)$open['check_in_at']);
        if ($ts < $checkInTs - 5) {
            throw AppException::validation(['recorded_at' => 'Location time is before your check-in.']);
        }
        if ($ts < $nowTs - 86400) {
            throw AppException::validation(['recorded_at' => 'Location time is outside your current duty shift.']);
        }

        $minuteKey = intdiv($ts, 60);
        $accVal = $acc !== null ? round($acc, 1) : null;
        $affected = Database::execute(
            'INSERT IGNORE INTO staff_location_points (user_id, recorded_at, minute_key, lat, lng, accuracy_m) VALUES (?, ?, ?, ?, ?, ?)',
            [$uid, $recordedAt, $minuteKey, $lat, $lng, $accVal]
        );
        $row = Database::fetch(
            'SELECT id, user_id, recorded_at, lat, lng, accuracy_m FROM staff_location_points WHERE user_id = ? AND minute_key = ?',
            [$uid, $minuteKey]
        );
        $point = $row ? Cast::row($row, ['lat', 'lng', 'accuracy_m'], [], ['id', 'user_id']) : null;
        if ($affected > 0) {
            Response::success(['saved' => true, 'duplicate' => false, 'point' => $point], 'Location saved', 201);
        }
        Response::success(['saved' => false, 'duplicate' => true, 'point' => $point], 'Already saved for this minute', 200);
    }

    /**
     * GET /field/locations?date=YYYY-MM-DD[&staff_id=&user_id=]
     * Managers who may see field visits see per person and day (or summary list); others see only their own.
     */
    public function locations(Request $request): void
    {
        $in = new Input([
            'date'     => $request->query('date'),
            'staff_id' => $request->query('staff_id'),
            'user_id'  => $request->query('user_id'),
        ]);
        $date = $in->date('date', false) ?? date('Y-m-d');
        $staffId = $in->int('staff_id', false, 1);
        $userId = $in->int('user_id', false, 1);
        $in->done();

        $myUid = (int)$request->user['user_id'];
        $myStaff = StaffController::forUser($myUid);
        $myStaffId = $myStaff ? (int)$myStaff['id'] : 0;
        $isMgr = self::isSupervisor($request);
        $allowedLocs = $isMgr ? Scope::locations($request->user) : [];
        $interval = (int)Settings::num('field_location_interval_minutes', 0);

        if (!$isMgr) {
            if ($staffId !== null && $staffId !== $myStaffId) {
                throw AppException::forbidden('You can only view your own location points.');
            }
            if ($userId !== null && $userId !== $myUid) {
                throw AppException::forbidden('You can only view your own location points.');
            }
            $userId = $myUid;
            $staffId = $myStaffId ?: null;
        }

        $from = $date . ' 00:00:00';
        $to = $date . ' 23:59:59';

        // Single person view (always for non-managers; or when manager selects staff_id / user_id).
        if ($userId !== null || $staffId !== null) {
            $target = null;
            $targetLocId = null;
            $hasStaff = false;
            if ($staffId !== null) {
                $st = Database::fetch('SELECT id, user_id, code, name, location_id FROM staff WHERE id = ?', [$staffId]);
                if (!$st) throw AppException::notFound('Staff member');
                $userId ??= $st['user_id'] !== null ? (int)$st['user_id'] : null;
                $targetLocId = $st['location_id'] !== null ? (int)$st['location_id'] : null;
                $hasStaff = true;
                $target = ['staff_id' => (int)$st['id'], 'user_id' => $userId, 'code' => $st['code'], 'name' => $st['name']];
            } else {
                $st = Database::fetch('SELECT id, user_id, code, name, location_id FROM staff WHERE user_id = ?', [$userId]);
                if ($st) {
                    $targetLocId = $st['location_id'] !== null ? (int)$st['location_id'] : null;
                    $hasStaff = true;
                    $target = ['staff_id' => (int)$st['id'], 'user_id' => (int)$userId, 'code' => $st['code'], 'name' => $st['name']];
                } else {
                    $u = Database::fetch('SELECT user_id, name FROM users WHERE user_id = ?', [$userId]);
                    if (!$u) throw AppException::notFound('User');
                    $target = ['staff_id' => null, 'user_id' => (int)$u['user_id'], 'code' => null, 'name' => $u['name']];
                }
            }
            if ($isMgr && $allowedLocs !== null && $userId !== $myUid) {
                if (!$hasStaff || ($targetLocId !== null && !in_array($targetLocId, $allowedLocs, true))) {
                    throw AppException::forbidden('You do not have access to this staff member\'s location.');
                }
            }
            $points = $userId !== null ? Cast::rows(Database::fetchAll(
                'SELECT id, recorded_at, lat, lng, accuracy_m FROM staff_location_points
                  WHERE user_id = ? AND recorded_at BETWEEN ? AND ?
                  ORDER BY recorded_at ASC, id ASC',
                [$userId, $from, $to]
            ), ['lat', 'lng', 'accuracy_m'], [], ['id']) : [];
            $lastSeen = $points ? $points[array_key_last($points)] : null;
            Response::success([
                'date'             => $date,
                'interval_minutes' => $interval,
                'target'           => $target,
                'last_seen'        => $lastSeen,
                'points'           => $points,
            ]);
        }

        // Manager overview: every person in scope with points on that date + their latest point by recorded_at.
        $scopeSql = '';
        $params = [$from, $to];
        if ($allowedLocs !== null) {
            if ($allowedLocs) {
                $scopeSql = ' AND s.id IS NOT NULL AND (s.location_id IS NULL OR s.location_id IN (' . Database::placeholders($allowedLocs) . '))';
                array_push($params, ...$allowedLocs);
            } else {
                $scopeSql = ' AND s.id IS NOT NULL AND s.location_id IS NULL';
            }
        }
        $peopleRows = Database::fetchAll(
            'SELECT p.user_id, s.id AS staff_id, s.code, COALESCE(s.name, u.name) AS name, COUNT(*) AS points_count
               FROM staff_location_points p
               JOIN users u ON u.user_id = p.user_id
               LEFT JOIN staff s ON s.user_id = p.user_id
              WHERE p.recorded_at BETWEEN ? AND ?' . $scopeSql . '
              GROUP BY p.user_id, s.id, s.code, s.name, u.name
              ORDER BY name ASC',
            $params
        );
        $lastMap = [];
        if ($peopleRows) {
            $uids = array_map(fn($r) => (int)$r['user_id'], $peopleRows);
            foreach (Database::fetchAll(
                'SELECT p.user_id, p.id, p.recorded_at, p.lat, p.lng, p.accuracy_m
                   FROM staff_location_points p
                  WHERE p.user_id IN (' . Database::placeholders($uids) . ')
                    AND p.recorded_at BETWEEN ? AND ?
                    AND NOT EXISTS (
                        SELECT 1 FROM staff_location_points p2
                         WHERE p2.user_id = p.user_id
                           AND p2.recorded_at BETWEEN ? AND ?
                           AND (p2.recorded_at > p.recorded_at OR (p2.recorded_at = p.recorded_at AND p2.id > p.id))
                    )',
                [...$uids, $from, $to, $from, $to]
            ) as $lp) {
                $uidKey = (int)$lp['user_id'];
                unset($lp['user_id']);
                $lastMap[$uidKey] = Cast::row($lp, ['lat', 'lng', 'accuracy_m'], [], ['id']);
            }
        }
        $people = [];
        foreach ($peopleRows as $r) {
            $people[] = [
                'user_id'      => (int)$r['user_id'],
                'staff_id'     => $r['staff_id'] !== null ? (int)$r['staff_id'] : null,
                'code'         => $r['code'],
                'name'         => $r['name'],
                'points_count' => (int)$r['points_count'],
                'last_seen'    => $lastMap[(int)$r['user_id']] ?? null,
            ];
        }
        Response::success([
            'date'             => $date,
            'interval_minutes' => $interval,
            'people'           => $people,
            'points'           => [],
        ]);
    }

    /** Quietly record a duty point during trip start / visit / trip end when tracking is on and user is checked in. */
    public static function tryRecordDutyPoint(int $userId, ?float $lat, ?float $lng, ?float $accuracy): void
    {
        if ($lat === null || $lng === null) return;
        if ((int)Settings::num('field_location_interval_minutes', 0) <= 0) return;
        $staff = Database::fetch('SELECT id FROM staff WHERE user_id = ? AND is_active = 1', [$userId]);
        if (!$staff) return;
        $staffId = (int)$staff['id'];
        if (!AttendanceController::openRecord($staffId)) return;
        if (self::isOnFullDayLeave($staffId)) return;
        $now = date('Y-m-d H:i:s');
        $minuteKey = intdiv(time(), 60);
        Database::execute(
            'INSERT IGNORE INTO staff_location_points (user_id, recorded_at, minute_key, lat, lng, accuracy_m) VALUES (?, ?, ?, ?, ?, ?)',
            [$userId, $now, $minuteKey, round($lat, 7), round($lng, 7), $accuracy !== null ? round($accuracy, 1) : null]
        );
    }

    /** Nightly retention job: delete duty location points older than $days days. */
    public static function pruneLocationPoints(int $days = 30): int
    {
        $cutoff = date('Y-m-d H:i:s', time() - max(1, $days) * 86400);
        return Database::execute('DELETE FROM staff_location_points WHERE recorded_at < ?', [$cutoff]);
    }

    private static function isOnFullDayLeave(int $staffId, ?string $date = null): bool
    {
        $day = $date ?? date('Y-m-d');
        $leave = Database::value(
            "SELECT 1 FROM leave_requests WHERE staff_id = ? AND status = 'approved' AND half_day = 0 AND ? BETWEEN from_date AND to_date LIMIT 1",
            [$staffId, $day]
        );
        if ($leave) return true;
        $rec = Database::fetch("SELECT status, leave_request_id FROM attendance_records WHERE staff_id = ? AND work_date = ? LIMIT 1", [$staffId, $day]);
        if ($rec && $rec['status'] === 'on_leave') {
            $half = $rec['leave_request_id'] ? (bool)Database::value('SELECT half_day FROM leave_requests WHERE id = ?', [$rec['leave_request_id']]) : false;
            return !$half;
        }
        return false;
    }

    // ── Internals ─────────────────────────────────────────────────────────────

    /** The signed-in agent's staff row, or a clear refusal. */
    private static function agent(Request $request): array
    {
        $me = StaffController::forUser((int)$request->user['user_id']);
        if (!$me) throw AppException::businessRule('Your login is not linked to a staff member yet. Ask the office to add you under Staff.');
        return $me;
    }

    /** null = the viewer sees every agent; otherwise the one staff id they may see (0 = nobody). */
    private static function viewerStaffId(Request $request): ?int
    {
        if (Permission::can($request->user, 'reports.view') || Permission::can($request->user, 'checklists.manage') || Permission::can($request->user, 'staff.manage')) return null;
        $me = StaffController::forUser((int)$request->user['user_id']);
        return $me ? (int)$me['id'] : 0;
    }

    private static function isSupervisor(Request $request): bool
    {
        return Permission::canAny($request->user, ['staff.manage', 'checklists.manage']);
    }

    /** Leads and season opportunities assigned to `$userId` with follow-up due on or before `$date`. */
    public static function dueTodayForUser(?int $userId, string $date): array
    {
        if (!$userId) return [];
        $rows = Database::fetchAll(
            "SELECT l.id AS lead_id, l.lead_no, l.name, l.org_type, l.city, l.phone, l.contact_person, l.stage, l.next_followup,
                    co.id AS opportunity_id, co.opp_no, co.season AS opp_season, co.stage AS opp_stage, co.next_action, co.next_action_date,
                    COALESCE(co.next_action_date, l.next_followup) AS due_date,
                    EXISTS (
                        SELECT 1 FROM field_visits fv
                         WHERE (fv.lead_id = l.id OR (co.id IS NOT NULL AND fv.opportunity_id = co.id))
                           AND DATE(fv.visited_at) = ?
                    ) AS visited_today
               FROM leads l
               LEFT JOIN lead_opportunities co ON co.id = l.current_opportunity_id
              WHERE l.stage NOT IN ('won', 'lost')
                AND (co.id IS NULL OR co.stage NOT IN ('won', 'lost'))
                AND (l.owner_user_id = ? OR co.owner_user_id = ?)
                AND ((l.next_followup IS NOT NULL AND l.next_followup <= ?) OR (co.next_action_date IS NOT NULL AND co.next_action_date <= ?))
              ORDER BY COALESCE(co.next_action_date, l.next_followup) ASC, l.id DESC
              LIMIT 50",
            [$date, $userId, $userId, $date, $date]
        );
        return Cast::rows($rows, [], ['visited_today'], ['lead_id', 'opportunity_id']);
    }

    /** lat + lng together or not at all, within the globe. */
    private static function point(Input $in, string $latKey, string $lngKey): array
    {
        // Input::num keeps 3 decimals; a GPS fix wants 6–7 (about 10 cm), so read the raw values.
        $rawLat = $in->raw($latKey);
        $rawLng = $in->raw($lngKey);
        $given = fn($v) => $v !== null && $v !== '';
        if ($given($rawLat) !== $given($rawLng)) { $in->fail($latKey, 'Send both latitude and longitude'); return [null, null]; }
        if (!$given($rawLat)) return [null, null];
        if (!is_numeric($rawLat) || !is_numeric($rawLng) || is_bool($rawLat) || is_bool($rawLng)) { $in->fail($latKey, 'Location must be numbers'); return [null, null]; }
        $lat = round((float)$rawLat, 7);
        $lng = round((float)$rawLng, 7);
        if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) { $in->fail($latKey, 'That is not a place on earth'); return [null, null]; }
        return [$lat, $lng];
    }

    private static function km(float $v): string
    {
        return rtrim(rtrim(number_format($v, 1, '.', ''), '0'), '.') . ' km';
    }

    /** A trip as JSON: numbers typed, plus the GPS estimate of the distance and agent metadata. */
    public static function tripOut(array $t): array
    {
        $visits = Database::fetchAll('SELECT lat, lng FROM field_visits WHERE trip_id = ? ORDER BY visited_at, id', [$t['id']]);
        $staff = isset($t['staff_id']) ? Database::fetch('SELECT name, code, phone, role_title FROM staff WHERE id = ?', [(int)$t['staff_id']]) : null;
        $t['gps_km'] = round(self::gpsKm($t, $visits), 1);
        unset($t['open_staff_id']);
        $t = Cast::row($t, ['start_km', 'end_km', 'total_km', 'start_lat', 'start_lng', 'end_lat', 'end_lng'], [], ['staff_id', 'user_id']);
        $t['staff_name'] = $staff['name'] ?? null;
        $t['staff_code'] = $staff['code'] ?? null;
        $t['staff_phone'] = $staff['phone'] ?? null;
        $t['staff_role_title'] = $staff['role_title'] ?? null;
        $t['visits_count'] = count($visits);
        return $t;
    }

    /** The visiting card or photo of a visit: the agent adds it to an own visit; the agent and the desk see it. */
    public static function assertVisitPhoto(Request $request, int $visitId, bool $write): void
    {
        $own = Permission::can($request->user, 'field.log') && Database::value('SELECT 1 FROM field_visits v JOIN staff s ON s.id = v.staff_id WHERE v.id = ? AND s.user_id = ?', [$visitId, (int)$request->user['user_id']]);
        if ($own || (!$write && self::viewerStaffId($request) === null)) return;
        Audit::denied($request, 'files.field_visit');
        throw AppException::forbidden();
    }

    /** Visits of a trip in time order, with the lead's name and stage; `$only` limits to one visit. */
    private static function visitsOf(int $tripId, ?int $only = null): array
    {
        $rows = Database::fetchAll(
            "SELECT v.*, (SELECT GROUP_CONCAT(f.id ORDER BY f.id) FROM files f WHERE f.entity_type = 'field_visit' AND f.entity_id = v.id AND f.deleted_at IS NULL) AS photo_ids, ld.name AS lead_name, ld.lead_no, ld.stage AS lead_stage, o.opp_no, o.season AS opp_season, p.name AS party_name, sc.name AS school_name
               FROM field_visits v LEFT JOIN leads ld ON ld.id = v.lead_id LEFT JOIN lead_opportunities o ON o.id = v.opportunity_id LEFT JOIN parties p ON p.id = v.party_id LEFT JOIN schools sc ON sc.id = v.school_id
              WHERE v.trip_id = ?" . ($only ? ' AND v.id = ' . (int)$only : '') . ' ORDER BY v.visited_at, v.id', [$tripId]);
        foreach ($rows as &$r) $r['photo_ids'] = array_map('intval', array_filter(explode(',', (string)$r['photo_ids'])));
        unset($r);
        return Cast::rows($rows, ['lat', 'lng', 'accuracy_m'], [], ['trip_id', 'staff_id', 'lead_id', 'opportunity_id', 'party_id', 'school_id']);
    }

    /** Straight-line km over the recorded points: start → each visit in order → end. A rough check on the odometer, not a replacement. */
    private static function gpsKm(array $trip, array $visits): float
    {
        $pts = [];
        if ($trip['start_lat'] !== null && $trip['start_lng'] !== null) $pts[] = [(float)$trip['start_lat'], (float)$trip['start_lng']];
        foreach ($visits as $v) if ($v['lat'] !== null && $v['lng'] !== null) $pts[] = [(float)$v['lat'], (float)$v['lng']];
        if (($trip['end_lat'] ?? null) !== null && ($trip['end_lng'] ?? null) !== null) $pts[] = [(float)$trip['end_lat'], (float)$trip['end_lng']];
        $km = 0.0;
        for ($i = 1; $i < count($pts); $i++) $km += self::haversine($pts[$i - 1][0], $pts[$i - 1][1], $pts[$i][0], $pts[$i][1]);
        return $km;
    }

    private static function haversine(float $lat1, float $lng1, float $lat2, float $lng2): float
    {
        $r = 6371.0;
        $dLat = deg2rad($lat2 - $lat1);
        $dLng = deg2rad($lng2 - $lng1);
        $a = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLng / 2) ** 2;
        return $r * 2 * atan2(sqrt($a), sqrt(1 - $a));
    }
}
