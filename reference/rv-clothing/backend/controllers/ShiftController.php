<?php
declare(strict_types=1);

/**
 * SL-07 Shifts & Cash (database/018_pos_plus.sql, services/PosShifts.php) — docs/ERP-GAP-ANALYSIS.md POS-a.
 *
 *   open      a cashier opens the counter's shift with the counted float (online)
 *   cash      paid-in, paid-out (petty cash, with a category) and drops to the office / bank
 *   X report  the figures so far, any time, changing nothing
 *   close     the Z report: counted vs expected per tender, numbered per device; a variance needs a
 *             reason and waits for someone else (settlements.approve) to approve it
 *
 * The older whole-day close (/pos-settlements, AccountsController) keeps working: its expected figures
 * now also count the shifts' paid-in / paid-out / drops (dayExpected / dayClose below take over those
 * two routes from backend/routes/56_pos_plus.php).
 */
class ShiftController
{
    private const SORT = ['opened' => 's.opened_at', 'no' => 's.shift_no', 'variance' => 's.variance', 'status' => 's.status'];

    // GET /pos/shifts?tab=open|closed|approved&location_id=&device_id=&user_id=&from=&to=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $tab = (string)$request->query('tab', '');
        if (in_array($tab, ['open', 'closed', 'approved'], true)) { $where .= ' AND s.status = ?'; $params[] = $tab; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND s.location_id = ?'; $params[] = $loc; }
        if ($dev = (int)$request->query('device_id', 0)) { $where .= ' AND s.device_id = ?'; $params[] = $dev; }
        if ($usr = (int)$request->query('user_id', 0)) { $where .= ' AND s.user_id = ?'; $params[] = $usr; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND DATE(s.opened_at) >= ?'; $params[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND DATE(s.opened_at) <= ?'; $params[] = $to; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.shift_no LIKE ? OR u.name LIKE ? OR d.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 's.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            's.*, d.name AS device_name, d.device_code, l.name AS location_name, u.name AS cashier_name, cu.name AS closed_by_name, au.name AS approved_by_name,
             (SELECT COUNT(*) FROM pos_bills b WHERE b.shift_id = s.id AND b.status <> \'void\') AS bills,
             (SELECT COALESCE(SUM(b.net_amount),0) FROM pos_bills b WHERE b.shift_id = s.id AND b.status <> \'void\') AS sales',
            'FROM pos_shifts s JOIN pos_devices d ON d.id = s.device_id JOIN locations l ON l.id = s.location_id JOIN users u ON u.user_id = s.user_id
             LEFT JOIN users cu ON cu.user_id = s.closed_by LEFT JOIN users au ON au.user_id = s.approved_by' . $where,
            $params, self::SORT, 'opened', 'desc');
        $rows = array_map(fn($r) => PosShifts::present($r) + ['bills' => (int)$r['bills'], 'sales' => (float)$r['sales']], $rows);
        $cp = [];
        $counts = Cast::counts('SELECT s.status AS k, COUNT(*) AS c FROM pos_shifts s WHERE 1 = 1' . Scope::sql($request->user, 's.location_id', $cp) . ' GROUP BY s.status', $cp);
        Response::paginated($rows, $pg, 200, ['summary' => ['counts' => $counts]]);
    }

    // GET /pos/shifts/current?device_id= — the device's open shift (or null), its cash entries and what the open dialog needs.
    public function current(Request $request): void
    {
        $d = PosController::resolveDevice($request, (int)$request->query('device_id', 0));
        $s = PosShifts::openFor((int)$d['id']);
        $last = Database::fetch("SELECT shift_no, counted_cash, closed_at FROM pos_shifts WHERE device_id = ? AND status <> 'open' ORDER BY closed_at DESC, id DESC LIMIT 1", [(int)$d['id']]);
        Response::success([
            'shift' => $s ? PosShifts::row((int)$s['id']) : null,
            'cash' => $s ? $this->movements((int)$s['id']) : [],
            'last_closed' => $last ? Cast::row($last, ['counted_cash']) : null,
            'categories' => PosShifts::CATEGORIES, 'drop_targets' => PosShifts::dropTargets((int)$d['location_id']), 'denominations' => PosShifts::DENOMS,
            'cash_out_limit' => Settings::num('pos_cash_out_limit'),
        ]);
    }

    // GET /pos/shifts/{id}
    public function show(Request $request): void
    {
        $s = $this->load($request, (int)$request->param('id'));
        $row = PosShifts::row((int)$s['id']);
        $live = PosShifts::figures($s);
        $row['figures'] = $live;
        $row['snapshot'] = !empty($s['summary']) ? json_decode((string)$s['summary'], true) : null;
        $row['cash'] = $this->movements((int)$s['id']);
        $lateBills = $s['closed_at'] ? (int)Database::value('SELECT COUNT(*) FROM pos_bills WHERE shift_id = ? AND synced_at > ?', [(int)$s['id'], $s['closed_at']]) : 0;
        $row['late_entries'] = count(array_filter($row['cash'], fn($m) => $m['late'])) + $lateBills;
        Response::success($row);
    }

    // GET /pos/shifts/{id}/x-report — the figures so far; the shift is not touched.
    public function xReport(Request $request): void
    {
        $s = $this->load($request, (int)$request->param('id'));
        Response::success(['shift' => PosShifts::row((int)$s['id']), 'figures' => PosShifts::figures($s), 'cash' => $this->movements((int)$s['id']),
            'business' => $this->business(), 'printed_at' => date('Y-m-d H:i:s'), 'kind' => 'X']);
    }

    // GET /pos/shifts/{id}/z-report — the report frozen when the shift was closed.
    public function zReport(Request $request): void
    {
        $s = $this->load($request, (int)$request->param('id'));
        if ($s['status'] === 'open') throw AppException::invalidState('Shift ' . $s['shift_no'] . ' is still open. Close it to get the Z report, or print the X report.');
        $row = PosShifts::row((int)$s['id']);
        Response::success(['shift' => $row, 'figures' => json_decode((string)$s['summary'], true) ?: PosShifts::figures($s), 'cash' => $this->movements((int)$s['id']),
            'business' => $this->business(), 'printed_at' => date('Y-m-d H:i:s'), 'kind' => 'Z']);
    }

    // POST /pos/shifts  (Idempotency-Key required) { device_id, opening_float?, denominations?, notes? }
    public function open(Request $request): void
    {
        $in = new Input($request->body());
        $deviceId = $in->int('device_id', true, 1, PHP_INT_MAX, 'Counter');
        $float = $in->money('opening_float', false, true, 9999999.99, 'Opening float');
        $denoms = $in->raw('denominations');
        $notes = $in->str('notes', false, 255);
        $in->done();
        [$counts, $total] = PosShifts::denominations($denoms, 'denominations');
        if ($counts) {
            if ($float !== null && abs($float - $total) > 0.004) throw AppException::validation(['opening_float' => sprintf('The notes and coins add up to %s, not %s', number_format($total, 2), number_format($float, 2))]);
            $float = $total;
        }
        if ($float === null) throw AppException::validation(['opening_float' => 'Count the opening float (enter 0 if the drawer starts empty)']);
        $d = PosController::resolveDevice($request, $deviceId);
        Idempotency::run($request, 'pos.shift_open', function () use ($request, $d, $float, $counts, $notes) {
            $open = PosShifts::openFor((int)$d['id'], true);
            if ($open) {
                $who = Database::value('SELECT name FROM users WHERE user_id = ?', [(int)$open['user_id']]);
                throw AppException::conflict(sprintf('Shift %s is already open on %s (opened by %s at %s). Close it first.', $open['shift_no'], $d['name'], $who, date('H:i', strtotime((string)$open['opened_at']))));
            }
            $id = Database::insert('pos_shifts', [
                'shift_no' => Sequence::next('pos_shift'), 'device_id' => (int)$d['id'], 'location_id' => (int)$d['location_id'], 'user_id' => (int)$request->user['user_id'],
                'opened_at' => date('Y-m-d H:i:s'), 'opening_float' => $float, 'opening_denoms' => $counts ? json_encode($counts) : null, 'status' => 'open', 'open_flag' => 1, 'notes' => $notes,
            ]);
            Audit::log($request, 'pos_shift_opened', 'pos_shifts', $id, null, ['device' => $d['device_code'], 'float' => $float]);
            return [PosShifts::row($id), 'Shift opened with a float of ' . number_format($float, 2), 201];
        }, true);
    }

    // POST /pos/shifts/{id}/close  (Idempotency-Key required)
    // { denominations?, counted_cash, counted_upi?, counted_card?, variance_reason? }
    public function close(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $counted = $in->money('counted_cash', false, true, 99999999.99, 'Cash counted');
        $upi = $in->money('counted_upi', false, true, 99999999.99, 'UPI total');
        $card = $in->money('counted_card', false, true, 99999999.99, 'Card total');
        $reason = $in->str('variance_reason', false, 255, 'Reason for the difference');
        $denoms = $in->raw('denominations');
        $in->done();
        [$counts, $total] = PosShifts::denominations($denoms, 'denominations');
        if ($counts) {
            if ($counted !== null && abs($counted - $total) > 0.004) throw AppException::validation(['counted_cash' => sprintf('The notes and coins add up to %s, not %s', number_format($total, 2), number_format($counted, 2))]);
            $counted = $total;
        }
        if ($counted === null) throw AppException::validation(['counted_cash' => 'Count the cash in the drawer']);
        Idempotency::run($request, 'pos.shift_close', function () use ($request, $id, $counted, $upi, $card, $reason, $counts) {
            $s = Database::fetch('SELECT * FROM pos_shifts WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Shift');
            Scope::assert($request, (int)$s['location_id']);
            if ($s['status'] !== 'open') throw AppException::invalidState('Shift ' . $s['shift_no'] . ' is already closed.');
            $f = PosShifts::figures($s);
            $e = $f['expected'];
            if ($upi === null && $e['upi'] > 0.004) throw AppException::validation(['counted_upi' => 'Enter the UPI total — ' . number_format($e['upi'], 2) . ' was taken on UPI this shift']);
            if ($card === null && $e['card'] > 0.004) throw AppException::validation(['counted_card' => 'Enter the card total from the card machine — ' . number_format($e['card'], 2) . ' was taken on cards']);
            $upi ??= 0.0;
            $card ??= 0.0;
            $variance = round(($counted - $e['cash']) + ($upi - $e['upi']) + ($card - $e['card']), 2);
            $apart = self::apart(['Cash' => $counted - $e['cash'], 'UPI' => $upi - $e['upi'], 'Card' => $card - $e['card']]);
            if ($apart && !$reason) throw AppException::validation(['variance_reason' => 'There is a difference of ' . number_format($variance, 2) . " ($apart) — give the reason"]);
            $z = 1 + (int)Database::value('SELECT COALESCE(MAX(z_no),0) FROM pos_shifts WHERE device_id = ?', [(int)$s['device_id']]);
            $now = date('Y-m-d H:i:s');
            $f['counted'] = ['cash' => $counted, 'upi' => $upi, 'card' => $card, 'variance' => $variance, 'apart' => $apart];
            Database::update('pos_shifts', [
                'status' => $apart ? 'closed' : 'approved', 'open_flag' => null, 'closed_at' => $now, 'closed_by' => (int)$request->user['user_id'],
                'closing_denoms' => $counts ? json_encode($counts) : null, 'counted_cash' => $counted, 'counted_upi' => $upi, 'counted_card' => $card,
                'expected_cash' => $e['cash'], 'expected_upi' => $e['upi'], 'expected_card' => $e['card'], 'variance' => $variance, 'variance_reason' => $reason,
                'z_no' => $z, 'summary' => json_encode($f, JSON_UNESCAPED_UNICODE),
            ], ['id' => $id]);
            Audit::log($request, 'pos_shift_closed', 'pos_shifts', $id, null, ['z_no' => $z, 'variance' => $variance, 'reason' => $reason, 'expected_cash' => $e['cash'], 'counted_cash' => $counted]);
            $row = PosShifts::row($id);
            return [$row + ['figures' => $f], $apart ? 'Shift closed — the difference of ' . number_format($variance, 2) . " ($apart) waits for approval" : 'Shift closed and balanced', 201];
        }, true);
    }

    // POST /pos/shifts/{id}/approve { note? } — someone with settlements.approve who is not the person who closed it.
    public function approve(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255);
        $in->done();
        Database::transaction(function () use ($request, $id, $note) {
            $s = Database::fetch('SELECT * FROM pos_shifts WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Shift');
            Scope::assert($request, (int)$s['location_id']);
            if ($s['status'] === 'approved') throw AppException::invalidState('Already approved.');
            if ($s['status'] === 'open') throw AppException::invalidState('Close the shift before its difference is approved.');
            $isSelf = (int)$s['closed_by'] === (int)$request->user['user_id'];
            if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                throw AppException::businessRule('Someone other than the person who closed the shift must approve its difference.');
            }
            Database::execute("UPDATE pos_shifts SET status = 'approved', approved_by = ?, approved_at = NOW(), notes = COALESCE(?, notes) WHERE id = ?", [(int)$request->user['user_id'], $note, $id]);
            $auditNew = ['variance' => $s['variance'], 'note' => $note];
            if ($isSelf && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, 'pos_shift_approved', 'pos_shifts', $id, null, $auditNew);
        });
        Response::success(PosShifts::row($id), 'Difference approved');
    }

    // POST /pos/shifts/{id}/cash { type, amount, category?, reason?, to_account_id?, local_id, at? }
    public function cash(Request $request): void
    {
        $id = (int)$request->param('id');
        $s = $this->load($request, $id);
        $d = PosController::resolveDevice($request, (int)$s['device_id']);
        $body = $request->body();
        $body['shift_id'] = $id;
        $row = Database::transaction(fn() => PosShifts::postMovement($request, $d, $body, false));
        $dupe = ($row['status'] ?? '') === 'duplicate';
        Response::success($row + ['drawer' => PosShifts::figures(Database::fetch('SELECT * FROM pos_shifts WHERE id = ?', [$id]))['cash']['expected']],
            $dupe ? 'Already recorded' : 'Recorded ' . $row['entry_no'], $dupe ? 200 : 201);
    }

    // POST /pos/cash-movements/sync { device_id, movements: [ {shift_id?, local_id, type, amount, category?, reason?, to_account_id?, at} ] }
    public function syncCash(Request $request): void
    {
        $in = new Input($request->body());
        $deviceId = $in->int('device_id', true, 1, PHP_INT_MAX, 'Counter');
        $moves = $in->rows('movements', true, 200, 'cash entry');
        $in->done();
        $d = PosController::resolveDevice($request, $deviceId);
        $out = [];
        foreach ($moves as $raw) {
            try {
                $out[] = ['local_id' => (string)($raw['local_id'] ?? '')] + Database::transaction(fn() => PosShifts::postMovement($request, $d, $raw, true));
            } catch (AppException $e) {
                $out[] = ['local_id' => (string)($raw['local_id'] ?? ''), 'status' => 'rejected', 'message' => $e->getMessage(), 'errors' => $e->errors];
            }
        }
        Response::success(['results' => $out]);
    }

    // GET /pos/cash-movements?shift_id=&type=&location_id=&from=&to=
    public function cashList(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($sid = (int)$request->query('shift_id', 0)) { $where .= ' AND m.shift_id = ?'; $params[] = $sid; }
        $type = (string)$request->query('type', '');
        if (in_array($type, ['paid_in', 'paid_out', 'drop'], true)) { $where .= ' AND m.type = ?'; $params[] = $type; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND s.location_id = ?'; $params[] = $loc; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND DATE(m.created_at) >= ?'; $params[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND DATE(m.created_at) <= ?'; $params[] = $to; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (m.entry_no LIKE ? OR m.reason LIKE ? OR m.category LIKE ? OR s.shift_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 's.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            'm.*, s.shift_no, s.location_id, l.name AS location_name, u.name AS by_name, a.name AS to_account_name',
            'FROM pos_cash_movements m JOIN pos_shifts s ON s.id = m.shift_id JOIN locations l ON l.id = s.location_id LEFT JOIN users u ON u.user_id = m.created_by LEFT JOIN money_accounts a ON a.id = m.to_account_id' . $where,
            $params, ['date' => 'm.created_at', 'amount' => 'm.amount', 'no' => 'm.entry_no'], 'date', 'desc');
        $t = Database::fetch("SELECT COALESCE(SUM(IF(m.type = 'paid_in', m.amount, 0)),0) AS paid_in, COALESCE(SUM(IF(m.type = 'paid_out', m.amount, 0)),0) AS paid_out, COALESCE(SUM(IF(m.type = 'drop', m.amount, 0)),0) AS drops
                                FROM pos_cash_movements m JOIN pos_shifts s ON s.id = m.shift_id" . $where, $params);
        Response::paginated(Cast::rows($rows, ['amount'], ['late'], ['shift_id', 'to_account_id', 'location_id']), $pg, 200, ['summary' => ['totals' => Cast::row($t, ['paid_in', 'paid_out', 'drops'])]]);
    }

    // ── Day close (replaces the two routes of AccountsController so the day sees the shifts' cash) ──────

    // GET /pos-settlements/expected?location_id=&date=
    public function dayExpected(Request $request): void
    {
        $loc = (int)$request->query('location_id', 0);
        $date = (string)$request->query('date', date('Y-m-d'));
        if (!$loc) throw AppException::validation(['location_id' => 'Choose the location']);
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) throw AppException::validation(['date' => 'Dates are YYYY-MM-DD']);
        Scope::assert($request, $loc);
        Response::success(self::dayTender($loc, $date));
    }

    private static function dayTender(int $location, string $date): array
    {
        $pos = AccountsController::expectedFor($location, $date);
        $shift = PosShifts::dayFigures($location, $date);
        $order = $shift['order_payments'];
        $cash = round($pos['cash_sales'] + $order['cash'], 2);
        $upi = round($pos['upi_sales'] + $order['upi'], 2);
        return array_replace($pos, $shift, [
            'pos_cash_sales' => $pos['cash_sales'], 'pos_upi_sales' => $pos['upi_sales'], 'pos_card_sales' => $shift['card_sales'],
            'cash_sales' => $cash, 'upi_sales' => $upi, 'card_sales' => $shift['expected_card'],
            'expected_cash_extra' => round($shift['paid_in'] - $shift['paid_out'] - $shift['drops'], 2),
            'expected_upi' => round($upi + $pos['advance_upi'] - $pos['advance_refund_upi'], 2),
        ]);
    }

    // POST /pos-settlements  (Idempotency-Key required) — Close POS day. Same payload as before.
    public function dayClose(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location / shift');
        $date = $in->date('business_date', true, 'Business date');
        $shift = $in->str('shift', false, 20) ?? 'day';
        $opening = $in->money('opening_cash', false, true) ?? 0.0;
        $counted = $in->money('cash_counted', true, true, 99999999.99, 'Cash counted');
        $upi = $in->money('upi_total', true, true, 99999999.99, 'UPI total');
        $card = $in->money('card_other', false, true) ?? 0.0;
        $reason = $in->str('variance_reason', false, 255);
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'pos.close_day', function () use ($request, $loc, $date, $shift, $opening, $counted, $upi, $card, $reason) {
            if (Database::value('SELECT 1 FROM pos_settlements WHERE location_id = ? AND business_date = ? AND shift = ?', [$loc, $date, $shift])) {
                throw AppException::conflict('This day / shift is already closed for the location.');
            }
            $open = Database::fetchColumn("SELECT shift_no FROM pos_shifts WHERE location_id = ? AND status = 'open' AND DATE(opened_at) <= ?", [$loc, $date]);
            if ($open) throw AppException::businessRule('Close ' . (count($open) === 1 ? 'shift ' : 'shifts ') . implode(', ', $open) . ' before closing the day.');
            $x = self::dayTender($loc, $date);
            $expectedCash = round($opening + $x['cash_sales'] - $x['cash_refunds'] + $x['advance_cash'] - $x['advance_refund_cash'] + $x['expected_cash_extra'], 2);
            $expectedUpi = $x['expected_upi'];
            $variance = round(($counted - $expectedCash) + ($upi - $expectedUpi) + ($card - $x['expected_card']), 2);
            $apart = self::apart(['Cash' => $counted - $expectedCash, 'UPI' => $upi - $expectedUpi, 'Card' => $card - $x['expected_card']]);
            if ($apart && !$reason) throw AppException::validation(['variance_reason' => 'There is a variance of ' . number_format($variance, 2) . " ($apart) — give the reason"]);
            $sid = Database::insert('pos_settlements', [
                'location_id' => $loc, 'business_date' => $date, 'shift' => $shift, 'opening_cash' => $opening, 'expected_cash' => $expectedCash,
                'cash_counted' => $counted, 'expected_upi' => $expectedUpi, 'upi_total' => $upi, 'card_other' => $card, 'variance' => $variance,
                'variance_reason' => $reason, 'status' => $apart ? 'closed' : 'approved', 'closed_by' => (int)$request->user['user_id'],
                'paid_in' => $x['paid_in'], 'paid_out' => $x['paid_out'], 'drops' => $x['drops'],
            ]);
            Database::execute('UPDATE pos_bills SET settlement_id = ? WHERE location_id = ? AND DATE(billed_at) = ? AND settlement_id IS NULL', [$sid, $loc, $date]);
            Audit::log($request, 'pos_day_closed', 'pos_settlements', $sid, null, ['variance' => $variance, 'reason' => $reason, 'paid_in' => $x['paid_in'], 'paid_out' => $x['paid_out'], 'drops' => $x['drops']]);
            return [Cast::row(Database::fetch('SELECT * FROM pos_settlements WHERE id = ?', [$sid]), ['variance', 'paid_in', 'paid_out', 'drops']), $apart ? "Day closed — variance ($apart) waits for supervisor approval" : 'Day closed and balanced', 201];
        }, true);
    }

    // ── helpers ──────────────────────────────────────────────────────────────────────────────

    /** Each tender on its own: 800 too little cash is not made good by 800 too much UPI. '' when all agree. */
    private static function apart(array $differences): string
    {
        $out = [];
        foreach ($differences as $tender => $d) if (abs(round($d, 2)) > 0.004) $out[] = $tender . ' ' . number_format(abs(round($d, 2)), 2) . ($d < 0 ? ' short' : ' over');
        return implode(', ', $out);
    }

    private function load(Request $request, int $id): array
    {
        $s = Database::fetch('SELECT * FROM pos_shifts WHERE id = ?', [$id]);
        if (!$s) throw AppException::notFound('Shift');
        Scope::assert($request, (int)$s['location_id']);
        return $s;
    }

    private function movements(int $shiftId): array
    {
        $ids = Database::fetchColumn('SELECT id FROM pos_cash_movements WHERE shift_id = ? ORDER BY created_at, id', [$shiftId]);
        return array_map(fn($i) => PosShifts::movementRow((int)$i), $ids);
    }

    private function business(): array
    {
        return ['name' => Settings::get('business_name'), 'address' => Settings::get('business_address'), 'phone' => Settings::get('business_phone'), 'gstin' => Settings::get('business_gstin')];
    }
}
