<?php
declare(strict_types=1);

/**
 * TM-03 Leads — a school, college, hospital or hostel the team is talking to, from the first
 * contact to "won". Quotations hang off a lead (QuotationController); a won lead becomes a
 * contact (parties) so orders and invoices can be raised for it.
 *
 *   new → contacted → visited → quoted → negotiation → won | lost
 *
 * Checks:
 *   • a lost lead says why
 *   • only a won lead is converted, and only once; a phone already on a party (customer or vendor) links to that party
 *     instead of making a duplicate
 *   • the same phone on another open lead is a warning (409 duplicate_warning), not a block
 *   • a field visit to a new / contacted lead moves it to "visited" (FieldController)
 */
class LeadController
{
    public const STAGES = ['new', 'contacted', 'visited', 'quoted', 'negotiation', 'won', 'lost'];
    private const ORG_TYPES = ['school', 'college', 'hospital', 'hostel', 'company', 'other'];
    private const SOURCES = ['field_visit', 'website', 'referral', 'walk_in', 'bulk_inquiry'];
    private const SORTABLE = ['created' => 'l.created_at', 'name' => 'l.name', 'stage' => 'l.stage', 'followup' => '(l.next_followup IS NULL) ASC, l.next_followup', 'value' => 'l.est_value', 'updated' => 'l.updated_at', 'lead_no' => 'l.lead_no'];

    // GET /leads?stage=&org_type=&source=&owner_id=&mine=1&followup=due&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $stage = (string)$request->query('stage', '');
        if ($stage === 'open') $where .= " AND l.stage NOT IN ('won','lost')";
        elseif (in_array($stage, self::STAGES, true)) { $where .= ' AND l.stage = ?'; $params[] = $stage; }
        $filterWhere = ' WHERE 1 = 1';
        $filterParams = [];
        $org = (string)$request->query('org_type', '');
        if (in_array($org, self::ORG_TYPES, true)) { $where .= ' AND l.org_type = ?'; $params[] = $org; $filterWhere .= ' AND l.org_type = ?'; $filterParams[] = $org; }
        $source = (string)$request->query('source', '');
        if (in_array($source, self::SOURCES, true)) { $where .= ' AND l.source = ?'; $params[] = $source; $filterWhere .= ' AND l.source = ?'; $filterParams[] = $source; }
        if ((string)$request->query('mine', '') === '1') {
            $uid = (int)$request->user['user_id'];
            $where .= ' AND l.owner_user_id = ?'; $params[] = $uid;
            $filterWhere .= ' AND l.owner_user_id = ?'; $filterParams[] = $uid;
        } elseif ($owner = (int)$request->query('owner_id', 0)) {
            $where .= ' AND l.owner_user_id = ?'; $params[] = $owner;
            $filterWhere .= ' AND l.owner_user_id = ?'; $filterParams[] = $owner;
        }
        if ($locId = (int)$request->query('location_id', 0)) {
            $where .= ' AND l.location_id = ?'; $params[] = $locId;
            $filterWhere .= ' AND l.location_id = ?'; $filterParams[] = $locId;
        }
        if ((string)$request->query('followup', '') === 'due') { $where .= " AND l.next_followup <= CURDATE() AND l.stage NOT IN ('won','lost')"; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $searchSql = ' AND (l.name LIKE ? OR l.lead_no LIKE ? OR l.phone LIKE ? OR l.contact_person LIKE ? OR l.city LIKE ?)';
            $where .= $searchSql;
            $filterWhere .= $searchSql;
            array_push($params, ...array_fill(0, 5, "%$search%"));
            array_push($filterParams, ...array_fill(0, 5, "%$search%"));
        }
        [$rows, $pg] = ListQuery::run($request,
            'l.*, u.name AS owner_name, p.name AS party_name, p.code AS party_code,
             loc.name AS location_name, co.opp_no AS current_opp_no, co.season AS current_opp_season, co.stage AS current_opp_stage,
             (SELECT sc.id FROM schools sc WHERE sc.party_id = l.party_id ORDER BY sc.id LIMIT 1) AS school_id,
             (SELECT COUNT(*) FROM quotations q WHERE q.lead_id = l.id) AS quote_count,
             (SELECT q.total FROM quotations q WHERE q.lead_id = l.id AND q.status <> \'declined\' ORDER BY q.id DESC LIMIT 1) AS last_quote_total,
             (SELECT MAX(v.visited_at) FROM field_visits v WHERE v.lead_id = l.id) AS last_visit_at,
             (l.next_followup IS NOT NULL AND l.next_followup < CURDATE() AND l.stage NOT IN (\'won\',\'lost\')) AS overdue',
            'FROM leads l LEFT JOIN users u ON u.user_id = l.owner_user_id LEFT JOIN parties p ON p.id = l.party_id LEFT JOIN locations loc ON loc.id = l.location_id LEFT JOIN lead_opportunities co ON co.id = l.current_opportunity_id' . $where,
            $params, self::SORTABLE, 'created', 'desc');
        $c = Cast::counts('SELECT l.stage AS k, COUNT(*) AS c FROM leads l' . $filterWhere . ' GROUP BY l.stage', $filterParams);
        $due = (int)Database::value("SELECT COUNT(*) FROM leads l" . $filterWhere . " AND l.next_followup <= CURDATE() AND l.stage NOT IN ('won','lost')", $filterParams);
        $value = Database::fetchAll('SELECT l.stage, COALESCE(SUM(l.est_value), 0) AS v FROM leads l' . $filterWhere . ' GROUP BY l.stage', $filterParams);
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => [
            'counts' => ['all' => array_sum($c), 'open' => array_sum($c) - ($c['won'] ?? 0) - ($c['lost'] ?? 0), 'followup_due' => $due] + array_map('intval', array_merge(array_fill_keys(self::STAGES, 0), $c)),
            'value' => array_column($value, 'v', 'stage'),
        ]]);
    }

    // GET /leads/owners — people who can own a lead (pickers).
    public function owners(Request $request): void
    {
        Response::success(self::usersWith('leads.manage'));
    }

    // GET /leads/{id} — the lead with its visits and quotations.
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    /**
     * POST /leads  (Idempotency-Key required)
     * { name, org_type?, contact_person?, contact_designation?, phone?, city?, source?, owner_user_id?, est_value?, est_qty?, next_followup?, notes?, marketing_opt_in?, confirm_duplicate? }
     */
    public function store(Request $request): void
    {
        [$d, $hasOptIn, $optIn] = $this->read($request);
        $confirm = (new Input($request->body()))->bool('confirm_duplicate');
        Idempotency::run($request, 'leads.create', function () use ($request, $d, $confirm, $hasOptIn, $optIn) {
            if (!$confirm) self::duplicateCheck($d, null);
            $d['lead_no'] = Sequence::next('lead');
            $d['owner_user_id'] ??= (int)$request->user['user_id'];
            $d['location_id'] ??= OpportunityController::staffLocationForUser($d['owner_user_id']);
            $d['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('leads', $d);
            OpportunityController::openForLead($id, $d, (int)$request->user['user_id']);
            if ($hasOptIn && $d['phone'] !== null) {
                self::syncContactPref($d['phone'], $d['contact_person'] ?? $d['name'], $optIn, (int)$request->user['user_id']);
            }
            Audit::log($request, 'lead_created', 'leads', $id, null, ['lead_no' => $d['lead_no'], 'name' => $d['name']]);
            return [self::load($id), 'Lead ' . $d['lead_no'] . ' added', 201];
        }, true);
    }

    // PUT /leads/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        [$d, $hasOptIn, $optIn] = $this->read($request);
        $confirm = (new Input($request->body()))->bool('confirm_duplicate');
        $loaded = EditVersion::from($request->body());
        $lead = Database::transaction(function () use ($request, $id, $d, $confirm, $loaded, $hasOptIn, $optIn) {
            $row = Database::fetch('SELECT * FROM leads WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Lead');
            if ($loaded !== null && (int)$row['version'] !== $loaded) throw AppException::conflict('Lead ' . $row['lead_no'] . ' was changed by someone else. Reload it and try again.');
            if (!$confirm) self::duplicateCheck($d, $id);
            $d['owner_user_id'] ??= $row['owner_user_id'] !== null ? (int)$row['owner_user_id'] : null;
            [$old, $new] = Audit::diff($row, $d);
            if ($new) {
                Database::update('leads', $d + ['version' => (int)$row['version'] + 1], ['id' => $id]);
                Audit::log($request, 'lead_updated', 'leads', $id, $old, $new);
            }
            if ($hasOptIn && $d['phone'] !== null) {
                $partyId = $row['party_id'] !== null ? (int)$row['party_id'] : null;
                $schoolId = $partyId ? (Database::value('SELECT id FROM schools WHERE party_id = ? ORDER BY id LIMIT 1', [$partyId]) ?: null) : null;
                self::syncContactPref($d['phone'], $d['contact_person'] ?? $d['name'], $optIn, (int)$request->user['user_id'], $partyId, $schoolId ? (int)$schoolId : null);
            }
            return self::load($id);
        });
        Response::success($lead, 'Lead saved');
    }

    /** POST /leads/{id}/stage { stage, lost_reason?, sales_order_id?, school_agreement_id? } — "Move to …". */
    public function stage(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $stage = $in->enum('stage', self::STAGES, true, null, 'Stage');
        $reason = $in->str('lost_reason', false, 255, 'Reason');
        $soId = $in->int('sales_order_id', false, 1);
        $agrId = $in->int('school_agreement_id', false, 1);
        $in->done();
        if ($stage === 'lost' && $reason === null) throw AppException::validation(['lost_reason' => 'Say why the lead was lost']);
        $lead = Database::transaction(function () use ($request, $id, $stage, $reason, $soId, $agrId) {
            $row = Database::fetch('SELECT * FROM leads WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Lead');
            if ($row['stage'] === $stage && $soId === null && $agrId === null) return self::load($id);
            if ($row['stage'] === 'won' && $row['party_id'] !== null && $stage !== 'won') throw AppException::invalidState('This lead is already a contact (' . $row['lead_no'] . '). It stays won.');
            $now = date('Y-m-d H:i:s');
            if ($stage === 'won') {
                $oppId = $row['current_opportunity_id'] !== null
                    ? (int)$row['current_opportunity_id']
                    : (Database::value('SELECT id FROM lead_opportunities WHERE lead_id = ? ORDER BY id DESC LIMIT 1', [$id]) ?: null);
                $opp = $oppId ? Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [(int)$oppId]) : null;
                $finalSoId = $soId ?? ($opp && $opp['sales_order_id'] !== null ? (int)$opp['sales_order_id'] : null);
                $finalAgrId = $agrId ?? ($opp && $opp['school_agreement_id'] !== null ? (int)$opp['school_agreement_id'] : null);
                $leadPartyId = $row['party_id'] !== null ? (int)$row['party_id'] : null;
                if ($finalSoId === null && $finalAgrId === null) {
                    throw AppException::businessRule(
                        'A lead is Won only when a confirmed sales order or active school agreement is linked to its season opportunity (D11).'
                    );
                }
                OpportunityController::assertLinks($finalSoId, $finalAgrId, $leadPartyId);
                if ($opp && ($opp['stage'] !== 'won' || $soId !== null || $agrId !== null)) {
                    $seconds = max(0, time() - strtotime((string)$opp['stage_changed_at']));
                    Database::execute(
                        "UPDATE lead_opportunities SET stage = 'won', lost_reason = NULL, sales_order_id = ?, school_agreement_id = ?, stage_changed_at = ?, closed_at = ?, version = version + 1 WHERE id = ?",
                        [$finalSoId, $finalAgrId, $now, $now, (int)$opp['id']]
                    );
                    Database::insert('lead_opportunity_events', [
                        'opportunity_id'  => (int)$opp['id'],
                        'event_type'      => 'won',
                        'from_stage'      => $opp['stage'],
                        'to_stage'        => 'won',
                        'seconds_in_from' => $seconds,
                        'note'            => 'Lead marked Won with verified D11 proof',
                        'ref_type'        => $finalSoId !== null ? 'sales_order' : 'school_agreement',
                        'ref_id'          => $finalSoId ?? $finalAgrId,
                        'by_user_id'      => (int)$request->user['user_id'],
                        'at'              => $now,
                    ]);
                }
            }
            Database::execute('UPDATE leads SET stage = ?, lost_reason = ?, stage_changed_at = ?, version = version + 1 WHERE id = ?',
                [$stage, $stage === 'lost' ? $reason : null, $now, $id]);
            Audit::log($request, 'lead_stage', 'leads', $id, ['stage' => $row['stage']], ['stage' => $stage, 'lost_reason' => $reason]);
            return self::load($id);
        });
        Response::success($lead, 'Moved to ' . ucfirst(str_replace('_', ' ', $stage)));
    }

    /**
     * POST /leads/{id}/convert { party_id? } — converts a visited / quoted / negotiation / won lead into a contact
     * (and when org_type === 'school', also creates/links a `schools` row so School Agreements and Sales Orders can be raised before D11 won).
     */
    public function convert(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $link = $in->int('party_id', false, 1);
        $in->done();
        Idempotency::run($request, 'leads.convert', function () use ($request, $id, $link) {
            $lead = Database::fetch('SELECT * FROM leads WHERE id = ? FOR UPDATE', [$id]);
            if (!$lead) throw AppException::notFound('Lead');
            if ($lead['party_id'] !== null) throw AppException::invalidState('Lead ' . $lead['lead_no'] . ' is already a contact.');
            if (!in_array($lead['stage'], ['visited', 'quoted', 'negotiation', 'won'], true)) {
                throw AppException::businessRule('Visit or quote this lead before converting it to a contact.');
            }
            $partyId = $link;
            $how = 'linked';
            if ($partyId !== null) {
                if (!Database::value('SELECT 1 FROM parties WHERE id = ?', [$partyId])) throw AppException::validation(['party_id' => 'Contact not found']);
            } else {
                if ($lead['phone'] !== null) $partyId = Database::value('SELECT id FROM parties WHERE mobile = ? ORDER BY id LIMIT 1', [$lead['phone']]);
                if ($partyId === null) {
                    $school = in_array($lead['org_type'], ['school', 'college'], true);
                    $institution = in_array($lead['org_type'], ['hospital', 'hostel', 'company'], true);
                    $partyId = Database::insert('parties', [
                        'code' => Sequence::nextUnique('party', 'parties', 'code'), 'name' => $lead['name'], 'contact_person' => $lead['contact_person'], 'mobile' => $lead['phone'], 'city' => $lead['city'],
                        'is_school' => $school ? 1 : 0, 'is_institution' => $institution ? 1 : 0, 'is_customer' => $school || $institution ? 0 : 1,
                    ]);
                    if ($lead['contact_person'] !== null) {
                        Database::insert('party_contacts', ['party_id' => (int)$partyId, 'name' => $lead['contact_person'], 'designation' => $lead['contact_designation'], 'phone' => $lead['phone'], 'is_primary' => 1]);
                    }
                    $how = 'created';
                }
            }
            $partyId = (int)$partyId;
            $schoolId = null;
            if ($lead['org_type'] === 'school') {
                $schoolId = Database::value('SELECT id FROM schools WHERE party_id = ? ORDER BY id LIMIT 1', [$partyId]);
                if ($schoolId === null && $lead['phone'] !== null) {
                    $schoolId = Database::value('SELECT id FROM schools WHERE phone = ? AND party_id IS NULL ORDER BY id LIMIT 1', [$lead['phone']]);
                    if ($schoolId !== null) {
                        Database::update('schools', ['party_id' => $partyId], ['id' => (int)$schoolId]);
                    }
                }
                if ($schoolId === null) {
                    $season = ($lead['current_opportunity_id'] ? Database::value('SELECT season FROM lead_opportunities WHERE id = ?', [(int)$lead['current_opportunity_id']]) : null)
                        ?: OpportunityController::currentSeason();
                    $schoolId = Database::insert('schools', [
                        'code'           => Sequence::nextUnique('school', 'schools', 'code'),
                        'name'           => $lead['name'],
                        'party_id'       => $partyId,
                        'contact_person' => $lead['contact_person'],
                        'phone'          => $lead['phone'],
                        'address'        => $lead['city'],
                        'season'         => (string)$season,
                        'is_active'      => 1,
                    ]);
                }
                $schoolId = (int)$schoolId;
            }
            Database::execute('UPDATE leads SET party_id = ?, version = version + 1 WHERE id = ?', [$partyId, $id]);
            Database::execute('UPDATE quotations SET party_id = ? WHERE lead_id = ? AND party_id IS NULL', [$partyId, $id]);
            Audit::log($request, 'lead_converted', 'leads', $id, null, ['party_id' => $partyId, 'school_id' => $schoolId, 'how' => $how]);
            $p = Database::fetch('SELECT code, name FROM parties WHERE id = ?', [$partyId]);
            return [self::load($id), ($how === 'created' ? 'Contact created' : 'Linked to existing contact') . ': ' . $p['name'] . ' (' . $p['code'] . ')'];
        }, true);
    }

    // ── Shared ────────────────────────────────────────────────────────────────

    /** Active users whose role holds `$permission` — owners of leads and of product development items. */
    public static function usersWith(string $permission): array
    {
        $roles = array_values(array_filter(array_keys(Permission::ROLES), fn($r) => in_array($permission, Permission::forRole($r), true)));
        if (!$roles) return [];
        return Cast::rows(Database::fetchAll('SELECT user_id, name, role FROM users WHERE is_active = 1 AND role IN (' . Database::placeholders($roles) . ') ORDER BY name', $roles), [], [], ['user_id']);
    }

    public static function load(int $id): array
    {
        $l = Database::fetch(
            'SELECT l.*, u.name AS owner_name, p.name AS party_name, p.code AS party_code, cu.name AS created_by_name,
                    loc.name AS location_name, co.opp_no AS current_opp_no, co.season AS current_opp_season, co.stage AS current_opp_stage,
                    (SELECT sc.id FROM schools sc WHERE sc.party_id = l.party_id ORDER BY sc.id LIMIT 1) AS school_id,
                    (SELECT cp.marketing_opt_in FROM contact_prefs cp WHERE cp.phone = CONCAT(\'91\', l.phone) OR cp.phone = l.phone ORDER BY cp.id LIMIT 1) AS marketing_opt_in
               FROM leads l
               LEFT JOIN users u ON u.user_id = l.owner_user_id
               LEFT JOIN parties p ON p.id = l.party_id
               LEFT JOIN users cu ON cu.user_id = l.created_by
               LEFT JOIN locations loc ON loc.id = l.location_id
               LEFT JOIN lead_opportunities co ON co.id = l.current_opportunity_id
              WHERE l.id = ?', [$id]);
        if (!$l) throw AppException::notFound('Lead');
        $l = self::cast([$l])[0];
        $l['visits'] = Cast::rows(Database::fetchAll(
            'SELECT v.id, v.opportunity_id, v.visited_at, v.place_name, v.purpose, v.outcome, v.notes, v.next_followup, v.lat, v.lng, s.name AS agent_name
               FROM field_visits v JOIN staff s ON s.id = v.staff_id WHERE v.lead_id = ? ORDER BY v.visited_at DESC LIMIT 50', [$id]), ['lat', 'lng'], [], ['opportunity_id']);
        $l['quotations'] = Cast::rows(Database::fetchAll(
            'SELECT id, opportunity_id, quote_no, quote_date, valid_until, status, total, revision_no, parent_quotation_id, declined_reason FROM quotations WHERE lead_id = ? ORDER BY id DESC', [$id]), ['total'], [], ['opportunity_id', 'revision_no', 'parent_quotation_id']);
        $l['opportunities'] = Cast::rows(Database::fetchAll(
            'SELECT o.*, u.name AS owner_name, loc.name AS location_name, q.quote_no, so.so_no, sa.agreement_no
               FROM lead_opportunities o
               LEFT JOIN users u ON u.user_id = o.owner_user_id
               LEFT JOIN locations loc ON loc.id = o.location_id
               LEFT JOIN quotations q ON q.id = o.quotation_id
               LEFT JOIN sales_orders so ON so.id = o.sales_order_id
               LEFT JOIN school_agreements sa ON sa.id = o.school_agreement_id
              WHERE o.lead_id = ? ORDER BY o.id DESC',
            [$id]
        ), ['expected_value'], [], ['lead_id', 'expected_qty', 'owner_user_id', 'location_id', 'quotation_id', 'sales_order_id', 'school_agreement_id', 'created_by', 'version']);
        $l['contact_attempts'] = Cast::rows(Database::fetchAll(
            "SELECT c.id, c.channel, c.result, c.prefers, c.note, c.next_call_at, c.created_at, u.name AS by_name
               FROM contact_attempts c LEFT JOIN users u ON u.user_id = c.created_by
              WHERE c.ref_type = 'lead' AND c.ref_id = ? ORDER BY c.id DESC LIMIT 30",
            [$id]
        ), [], [], ['id']);
        return $l;
    }

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, ['est_value', 'last_quote_total'], ['overdue', 'marketing_opt_in'], ['est_qty', 'owner_user_id', 'location_id', 'current_opportunity_id', 'party_id', 'school_id', 'quote_count', 'created_by', 'version']);
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'name'           => $in->str('name', true, 160, 'Name'),
            'org_type'       => $in->enum('org_type', self::ORG_TYPES, false, 'school', 'Type'),
            'contact_person' => $in->str('contact_person', false, 120, 'Contact person'),
            'contact_designation' => $in->str('contact_designation', false, 80, 'Designation'),
            'phone'          => $in->phone('phone', false),
            'city'           => $in->str('city', false, 80, 'City'),
            'source'         => $in->enum('source', self::SOURCES, false, 'field_visit', 'Source'),
            'owner_user_id'  => $in->int('owner_user_id', false, 1),
            'location_id'    => $in->int('location_id', false, 1),
            'est_value'      => $in->money('est_value', false, true),
            'est_qty'        => $in->int('est_qty', false, 0, 10000000, 'Quantity'),
            'next_followup'  => $in->date('next_followup', false, 'Follow-up date'),
            'notes'          => $in->str('notes', false, 1000, 'Notes'),
        ];
        $hasOptIn = $in->has('marketing_opt_in');
        $optIn = $in->bool('marketing_opt_in', false);
        $in->done();
        if ($d['owner_user_id'] !== null && !Database::value('SELECT 1 FROM users WHERE user_id = ? AND is_active = 1', [$d['owner_user_id']])) {
            throw AppException::validation(['owner_user_id' => 'Owner not found']);
        }
        if ($d['location_id'] !== null && !Database::value('SELECT 1 FROM locations WHERE id = ? AND is_active = 1', [$d['location_id']])) {
            throw AppException::validation(['location_id' => 'Office / location not found']);
        }
        return [$d, $hasOptIn, $optIn];
    }

    private static function syncContactPref(?string $rawPhone, ?string $personName, bool $optIn, int $uid, ?int $partyId = null, ?int $schoolId = null): void
    {
        if (!$rawPhone) return;
        $normPhone = Messenger::normaliseTo($rawPhone);
        if ($normPhone === null) return;
        $now = date('Y-m-d H:i:s');
        $old = Database::fetch('SELECT * FROM contact_prefs WHERE phone = ? FOR UPDATE', [$normPhone]);
        $newMkt = $optIn ? 1 : 0;
        if ($old) {
            $mktAt = $newMkt !== (int)$old['marketing_opt_in']
                ? ($newMkt === 1 ? $now : null)
                : $old['marketing_consented_at'];
            if ($newMkt === 1 && $mktAt === null) $mktAt = $now;
            Database::update('contact_prefs', [
                'person_name'            => $personName ?? $old['person_name'],
                'party_id'               => $partyId ?? $old['party_id'],
                'school_id'              => $schoolId ?? $old['school_id'],
                'marketing_opt_in'       => $newMkt,
                'marketing_consented_at' => $mktAt,
                'source'                 => 'lead',
                'updated_by'             => $uid,
                'version'                => (int)$old['version'] + 1,
            ], ['id' => (int)$old['id']]);
        } else {
            Database::insert('contact_prefs', [
                'phone'                  => $normPhone,
                'person_name'            => $personName,
                'party_id'               => $partyId,
                'school_id'              => $schoolId,
                'marketing_opt_in'       => $newMkt,
                'marketing_consented_at' => $newMkt === 1 ? $now : null,
                'service_opt_in'         => 1,
                'service_updated_at'     => $now,
                'source'                 => 'lead',
                'updated_by'             => $uid,
            ]);
        }
    }

    private static function duplicateCheck(array $d, ?int $exceptId): void
    {
        if ($d['phone'] === null) return;
        $dup = Database::fetch("SELECT lead_no, name FROM leads WHERE phone = ? AND stage NOT IN ('won','lost') AND id <> ? LIMIT 1", [$d['phone'], $exceptId ?? 0]);
        if ($dup) throw new AppException('Another open lead has the same phone: ' . $dup['name'] . ' (' . $dup['lead_no'] . '). Save anyway?', 409, 'duplicate_warning');
    }
}
