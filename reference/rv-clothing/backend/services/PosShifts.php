<?php
declare(strict_types=1);

/**
 * Counter shifts and the cash in them (docs/ERP-GAP-ANALYSIS.md POS-a, database/018_pos_plus.sql).
 *
 * A shift belongs to one POS device (one open at a time) and is opened by a cashier with a counted
 * float. Every bill, counter return and cash movement made while it is open belongs to it:
 *
 *   X report   figures() on an open shift — changes nothing.
 *   Z report   figures() frozen into pos_shifts.summary at close, numbered per device (z_no).
 *
 *   expected cash = float + cash sales − cash refunds + advance cash taken − advance cash refunded
 *                   + paid-in − paid-out − drops
 *
 * Bills made offline reach the server later: they attach to the device's shift that covers their
 * billed_at (covering()). Nothing here is tied to the HTTP layer so the day close, the reports and
 * the tests can all read the same figures.
 */
final class PosShifts
{
    /** The notes and coins the counter counts, largest first. */
    public const DENOMS = [500, 200, 100, 50, 20, 10, 5, 2, 1];

    public const CATEGORIES = ['Tea & snacks', 'Transport', 'Cleaning', 'Stationery', 'Repairs', 'Change top-up', 'Staff advance', 'Other'];

    /** The shift currently open on a device, or null. */
    public static function openFor(int $deviceId, bool $lock = false): ?array
    {
        return Database::fetch('SELECT * FROM pos_shifts WHERE device_id = ? AND open_flag = 1' . ($lock ? ' FOR UPDATE' : ''), [$deviceId]);
    }

    /**
     * The shift a bill belongs to: the device's shift whose time span covers billed_at. A bill made
     * online (not offline) with a clock a few seconds off still belongs to the open shift.
     */
    public static function covering(int $deviceId, string $billedAt, bool $offline): ?array
    {
        $s = Database::fetch(
            // Times are to the second: a shift closed and the next one opened in the same second both cover it, and the newer one wins.
            'SELECT * FROM pos_shifts WHERE device_id = ? AND opened_at <= ? AND (closed_at IS NULL OR closed_at >= ?) ORDER BY opened_at DESC, id DESC LIMIT 1',
            [$deviceId, $billedAt, $billedAt]
        );
        if (!$s && !$offline) $s = self::openFor($deviceId);
        return $s;
    }

    /** The shift a counter return is taken in: the device's open shift, else the user's (or the only) open shift at the location. */
    public static function forReturn(Request $request, int $locationId, ?int $deviceId): ?array
    {
        if ($deviceId) return self::openFor($deviceId);
        // The browser says which counter it is set up as: with two drawers open in a shop, the money is in that one.
        $here = (int)$request->header('X-Counter');
        if ($here && ($s = self::openFor($here)) && (int)$s['location_id'] === $locationId) return $s;
        $uid = (int)$request->user['user_id'];
        $mine = Database::fetch('SELECT * FROM pos_shifts WHERE location_id = ? AND open_flag = 1 AND user_id = ? ORDER BY opened_at DESC LIMIT 1', [$locationId, $uid]);
        if ($mine) return $mine;
        $all = Database::fetchAll('SELECT * FROM pos_shifts WHERE location_id = ? AND open_flag = 1', [$locationId]);
        return count($all) === 1 ? $all[0] : null;
    }

    /** "Z-KS1-0003": the Z report number as printed. */
    public static function zLabel(array $shift, ?string $deviceCode = null): ?string
    {
        if (empty($shift['z_no'])) return null;
        $code = $deviceCode ?? (string)Database::value('SELECT device_code FROM pos_devices WHERE id = ?', [(int)$shift['device_id']]);
        return 'Z-' . $code . '-' . str_pad((string)$shift['z_no'], 4, '0', STR_PAD_LEFT);
    }

    // ── Denominations ────────────────────────────────────────────────────────────────────────

    /**
     * { "500": 4, "200": 2 } → [clean counts, total]. Unknown notes or negative / fractional counts are refused.
     * @return array{0: array<string,int>, 1: float}
     */
    public static function denominations(mixed $raw, string $field): array
    {
        if ($raw === null || $raw === '' || $raw === []) return [[], 0.0];
        if (!is_array($raw) || array_is_list($raw)) throw AppException::validation([$field => 'Count the notes and coins as { "500": 4, "100": 2 }']);
        $clean = [];
        $total = 0.0;
        foreach ($raw as $k => $n) {
            if (!in_array((int)$k, self::DENOMS, true) || (string)(int)$k !== (string)$k) throw AppException::validation([$field => "₹$k is not a note or coin the counter counts"]);
            if (is_bool($n) || filter_var($n, FILTER_VALIDATE_INT) === false || (int)$n < 0 || (int)$n > 100000) throw AppException::validation([$field => "How many ₹$k? Use a whole number"]);
            if ((int)$n === 0) continue;
            $clean[(string)(int)$k] = (int)$n;
            $total += (int)$k * (int)$n;
        }
        krsort($clean, SORT_NUMERIC);
        return [$clean, round($total, 2)];
    }

    // ── Figures (X report; the Z report is the same figures frozen at close) ────────────────────

    /**
     * Everything the X / Z report shows for a shift, read live from bills, returns, advances and cash movements.
     * @return array<string,mixed>
     */
    public static function figures(array $s): array
    {
        $id = (int)$s['id'];
        $loc = (int)$s['location_id'];
        $until = $s['closed_at'] ?? date('Y-m-d H:i:s');

        $b = Database::fetch(
            "SELECT COUNT(*) AS bills, COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(discount),0) AS bill_discounts, COALESCE(SUM(tax_amount),0) AS tax,
                    COALESCE(SUM(net_amount),0) AS net, COALESCE(SUM(cash_amount),0) AS cash, COALESCE(SUM(upi_amount),0) AS upi, COALESCE(SUM(card_amount),0) AS card,
                    COALESCE(SUM(advance_amount),0) AS advance, COALESCE(SUM(exchange_credit),0) AS exchange, COALESCE(SUM(voucher_amount),0) AS voucher,
                    COALESCE(SUM(account_amount),0) AS on_account, COALESCE(SUM(upi_amount > 0 AND upi_verified = 0),0) AS upi_unverified,
                    COALESCE(SUM(sync_status = 'needs_review'),0) AS needs_review, COALESCE(SUM(offline),0) AS offline_bills
               FROM pos_bills WHERE shift_id = ? AND status <> 'void'", [$id]);
        $l = Database::fetch(
            "SELECT COALESCE(SUM(l.qty * l.rate),0) AS gross, COALESCE(SUM(l.discount),0) AS line_discounts, COALESCE(SUM(l.qty),0) AS items,
                    COALESCE(SUM(l.original_rate IS NOT NULL),0) AS overrides
               FROM pos_bill_lines l JOIN pos_bills b ON b.id = l.bill_id WHERE b.shift_id = ? AND b.status <> 'void'", [$id]);
        $v = Database::fetch("SELECT COUNT(*) AS n, COALESCE(SUM(net_amount),0) AS value FROM pos_bills WHERE shift_id = ? AND status = 'void'", [$id]);

        // Returns taken in this shift: tagged by the counter, or (made through the generic returns screen) by the cashier, place and time.
        $rp = [$id, $loc, (int)$s['user_id'], $s['opened_at'], $until, $id];
        $r = Database::fetch(
            "SELECT COUNT(*) AS n,
                    COALESCE(SUM((SELECT COALESCE(SUM(ROUND(x.qty * x.rate, 2)),0) FROM sales_return_lines x WHERE x.return_id = r.id)),0) AS value,
                    COALESCE(SUM(IF(m.return_id IS NULL, IF(r.refund_type = 'refund', r.refund_amount, 0), m.cash_refund)),0) AS cash_refunds,
                    COALESCE(SUM(IF(m.settle = 'voucher', (SELECT COALESCE(SUM(cv.amount),0) FROM credit_vouchers cv WHERE cv.id = m.voucher_id), 0)),0) AS vouchers,
                    COALESCE(SUM(IFNULL(m.upi_refund, 0)),0) AS upi_refunds,
                    COALESCE(SUM(IFNULL(m.account_offset, 0)),0) AS account_offset
               FROM sales_returns r JOIN pos_bills b ON b.id = r.source_id LEFT JOIN pos_return_meta m ON m.return_id = r.id
              WHERE r.source_type = 'pos_bill' AND b.status <> 'void' AND (r.notes IS NULL OR r.notes NOT LIKE 'Undone:%')
                AND ((m.shift_id = ?) OR (m.return_id IS NULL AND r.location_id = ? AND r.created_by = ? AND r.created_at BETWEEN ? AND ?))
                AND (m.shift_id IS NULL OR m.shift_id = ?)", $rp);

        $m = Database::fetch(
            "SELECT COALESCE(SUM(IF(type = 'paid_in', amount, 0)),0) AS paid_in, COALESCE(SUM(IF(type = 'paid_out', amount, 0)),0) AS paid_out,
                    COALESCE(SUM(IF(type = 'drop', amount, 0)),0) AS drops, COUNT(*) AS n FROM pos_cash_movements WHERE shift_id = ?", [$id]);

        // Student advances taken or refunded at this counter by the people who billed in the shift.
        $ap = [$loc, $s['opened_at'], $until, (int)$s['user_id'], $id];
        $a = Database::fetch(
            "SELECT COALESCE(SUM(IF(kind = 'deposit' AND method = 'cash', amount, 0)),0) AS cash_in, COALESCE(SUM(IF(kind = 'deposit' AND method = 'upi', amount, 0)),0) AS upi_in,
                    COALESCE(SUM(IF(kind = 'refund' AND method = 'cash', amount, 0)),0) AS cash_out, COALESCE(SUM(IF(kind = 'refund' AND method = 'upi', amount, 0)),0) AS upi_out
               FROM student_advances WHERE method <> 'adjustment' AND (shift_id = $id OR (shift_id IS NULL AND location_id = ? AND created_at BETWEEN ? AND ?
                AND (created_by = ? OR created_by IN (SELECT cashier_id FROM pos_bills WHERE shift_id = ?))))", $ap);

        // Money taken against orders at this counter (brief v2 D1: an advance or the balance at handover).
        $o = self::orderMoney($loc, null, $id);
        $cashiers = Database::fetchAll(
            "SELECT u.name, COUNT(*) AS bills, COALESCE(SUM(b.net_amount),0) AS net FROM pos_bills b JOIN users u ON u.user_id = b.cashier_id
              WHERE b.shift_id = ? AND b.status <> 'void' GROUP BY b.cashier_id, u.name ORDER BY net DESC", [$id]);

        $float = round((float)$s['opening_float'], 2);
        $cashSales = round((float)$b['cash'], 2);
        $cashRefunds = round((float)$r['cash_refunds'], 2);
        $advIn = round((float)$a['cash_in'], 2);
        $advOut = round((float)$a['cash_out'], 2);
        $paidIn = round((float)$m['paid_in'], 2);
        $paidOut = round((float)$m['paid_out'], 2);
        $drops = round((float)$m['drops'], 2);
        $orderCash = round((float)$o['cash'], 2);
        $expectedCash = round($float + $cashSales - $cashRefunds + $advIn - $advOut + $orderCash + $paidIn - $paidOut - $drops, 2);
        $gross = round((float)$l['gross'], 2);
        $discounts = round((float)$l['line_discounts'] + (float)$b['bill_discounts'], 2);

        return [
            'bills' => (int)$b['bills'], 'items' => (float)$l['items'], 'gross' => $gross, 'line_discounts' => round((float)$l['line_discounts'], 2),
            'bill_discounts' => round((float)$b['bill_discounts'], 2), 'discounts' => $discounts, 'tax' => round((float)$b['tax'], 2), 'net' => round((float)$b['net'], 2),
            'overrides' => (int)$l['overrides'], 'needs_review' => (int)$b['needs_review'], 'offline_bills' => (int)$b['offline_bills'], 'upi_unverified' => (int)$b['upi_unverified'],
            'returns' => ['count' => (int)$r['n'], 'value' => round((float)$r['value'], 2), 'cash_refunds' => $cashRefunds, 'upi_refunds' => round((float)$r['upi_refunds'], 2), 'vouchers' => round((float)$r['vouchers'], 2), 'account_offset' => round((float)$r['account_offset'], 2)],
            'voids' => ['count' => (int)$v['n'], 'value' => round((float)$v['value'], 2)],
            'tenders' => [
                'cash' => $cashSales, 'upi' => round((float)$b['upi'], 2), 'card' => round((float)$b['card'], 2), 'advance' => round((float)$b['advance'], 2),
                'exchange' => round((float)$b['exchange'], 2), 'voucher' => round((float)$b['voucher'], 2), 'on_account' => round((float)$b['on_account'], 2),
            ],
            'advances' => ['cash_in' => $advIn, 'upi_in' => round((float)$a['upi_in'], 2), 'cash_out' => $advOut, 'upi_out' => round((float)$a['upi_out'], 2)],
            'movements' => ['count' => (int)$m['n'], 'paid_in' => $paidIn, 'paid_out' => $paidOut, 'drops' => $drops],
            'cash' => ['opening_float' => $float, 'cash_sales' => $cashSales, 'cash_refunds' => $cashRefunds, 'advance_in' => $advIn, 'advance_out' => $advOut, 'order_in' => $orderCash,
                       'paid_in' => $paidIn, 'paid_out' => $paidOut, 'drops' => $drops, 'expected' => $expectedCash],
            'expected' => ['cash' => $expectedCash, 'upi' => round((float)$b['upi'] + (float)$a['upi_in'] - (float)$a['upi_out'] + (float)$o['upi'] - (float)$r['upi_refunds'], 2), 'card' => round((float)$b['card'] + (float)$o['card'], 2)],
            'order_payments' => ['cash' => $orderCash, 'upi' => round((float)$o['upi'], 2), 'card' => round((float)$o['card'], 2)],
            'cashiers' => Cast::rows($cashiers, ['net'], [], ['bills']),
        ];
    }

    /** One shift as the screens show it: names and numbers cast, Z label added. */
    public static function row(int $id): array
    {
        $s = Database::fetch(
            'SELECT s.*, d.name AS device_name, d.device_code, l.name AS location_name, u.name AS cashier_name, cu.name AS closed_by_name, au.name AS approved_by_name
               FROM pos_shifts s JOIN pos_devices d ON d.id = s.device_id JOIN locations l ON l.id = s.location_id JOIN users u ON u.user_id = s.user_id
               LEFT JOIN users cu ON cu.user_id = s.closed_by LEFT JOIN users au ON au.user_id = s.approved_by WHERE s.id = ?', [$id]);
        if (!$s) throw AppException::notFound('Shift');
        return self::present($s);
    }

    public static function present(array $s): array
    {
        $s = Cast::row($s, ['opening_float', 'counted_cash', 'counted_upi', 'counted_card', 'expected_cash', 'expected_upi', 'expected_card', 'variance'], [], ['device_id', 'location_id', 'user_id', 'closed_by', 'approved_by', 'z_no']);
        $s['opening_denoms'] = !empty($s['opening_denoms']) ? json_decode((string)$s['opening_denoms'], true) : null;
        $s['closing_denoms'] = !empty($s['closing_denoms']) ? json_decode((string)$s['closing_denoms'], true) : null;
        unset($s['summary'], $s['open_flag']);
        $s['z_label'] = self::zLabel($s, $s['device_code'] ?? null);
        return $s;
    }

    // ── Cash movements ───────────────────────────────────────────────────────────────────────

    /** The money accounts a drop can go to: office cash or a bank account, never this counter's own drawer. */
    public static function dropTargets(int $locationId): array
    {
        return Cast::rows(Database::fetchAll(
            "SELECT id, code, name, type FROM money_accounts WHERE is_active = 1 AND type IN ('cash','bank') AND NOT (type = 'cash' AND location_id <=> ?) ORDER BY (code = 'CASH-OFFICE') DESC, type, name", [$locationId]
        ), [], [], ['id']);
    }

    /**
     * Record one paid-in, paid-out or drop against a shift, inside the caller's transaction.
     * Idempotent on local_id. @param bool $offline the entry was made on the device while offline (it is accepted and flagged, never refused, for limits)
     * @return array<string,mixed> the movement row plus `status` (accepted | duplicate)
     */
    public static function postMovement(Request $request, array $device, array $raw, bool $offline): array
    {
        $in = new Input($raw);
        $local = (string)$in->str('local_id', true, 36, 'Entry id');
        $type = $in->enum('type', ['paid_in', 'paid_out', 'drop'], true, null, 'Type');
        $amount = $in->money('amount', true, false, 9999999.99, 'Amount');
        $category = $in->str('category', false, 40, 'Category');
        $reason = $in->str('reason', false, 255, 'Reason');
        $toAccount = $in->int('to_account_id', false, 1, PHP_INT_MAX, 'Drop to');
        $shiftId = $in->int('shift_id', false, 1, PHP_INT_MAX, 'Shift');
        $at = $in->datetime('at', false, 'Time');
        $in->done();
        if (!preg_match('/^[A-Za-z0-9\-]{8,36}$/', $local)) throw AppException::validation(['local_id' => 'Entry id is not valid']);

        $dup = Database::fetch('SELECT * FROM pos_cash_movements WHERE local_id = ?', [$local]);
        if ($dup) return self::movementRow((int)$dup['id']) + ['status' => 'duplicate'];

        $uid = (int)$request->user['user_id'];
        $shift = $shiftId ? Database::fetch('SELECT * FROM pos_shifts WHERE id = ? FOR UPDATE', [$shiftId]) : self::openFor((int)$device['id'], true);
        if (!$shift) throw AppException::businessRule($shiftId ? 'That shift does not exist.' : 'Open a shift first (Alt+S) — cash in and out are recorded against a shift.');
        if ((int)$shift['device_id'] !== (int)$device['id']) throw AppException::validation(['shift_id' => 'That shift belongs to another counter']);
        Scope::assert($request, (int)$shift['location_id']);
        if (in_array($type, ['paid_out', 'drop'], true)) Permission::assert($request, 'pos.cash_out');

        $late = $shift['status'] !== 'open';
        if ($late && !$offline) throw AppException::businessRule('Shift ' . $shift['shift_no'] . ' is closed. Open a new shift to record cash.');
        $flags = [];
        if ($late) $flags[] = 'recorded after shift ' . $shift['shift_no'] . ' was closed';

        if ($type === 'paid_out' && !$category) throw AppException::validation(['category' => 'Choose what the money was spent on']);
        if (in_array($type, ['paid_in', 'paid_out'], true) && !$reason) throw AppException::validation(['reason' => $type === 'paid_in' ? 'Say where the cash came from' : 'Say what it was for']);
        if ($type === 'drop') {
            if (!$toAccount) $toAccount = (int)Database::value("SELECT id FROM money_accounts WHERE code = 'CASH-OFFICE'");
            $acct = $toAccount ? Database::fetch("SELECT id, type, location_id, is_active FROM money_accounts WHERE id = ?", [$toAccount]) : null;
            if (!$acct || !(int)$acct['is_active'] || !in_array($acct['type'], ['cash', 'bank'], true)) throw AppException::validation(['to_account_id' => 'Choose the office cash box or a bank account']);
            if ($acct['type'] === 'cash' && (int)$acct['location_id'] === (int)$shift['location_id']) throw AppException::validation(['to_account_id' => 'A drop moves cash out of this counter — choose where it goes']);
        } else {
            $toAccount = null;
        }

        if ($type === 'paid_out') {
            $limit = Settings::num('pos_cash_out_limit');
            if ($limit > 0) {
                $already = (float)Database::value("SELECT COALESCE(SUM(amount),0) FROM pos_cash_movements WHERE shift_id = ? AND type = 'paid_out'", [(int)$shift['id']]);
                if ($already + $amount > $limit + 0.004) {
                    $msg = sprintf('Paid-outs this shift would be %s; the limit is %s per shift (%s already paid out).', number_format($already + $amount, 2), number_format($limit, 2), number_format($already, 2));
                    if (!$offline) throw AppException::businessRule($msg);
                    $flags[] = $msg;
                }
            }
        }
        if (in_array($type, ['paid_out', 'drop'], true) && !$late) {
            $drawer = self::figures($shift)['cash']['expected'];
            if ($amount > $drawer + 0.004) {
                $msg = sprintf('Only %s cash should be in the drawer; %s asked for.', number_format($drawer, 2), number_format($amount, 2));
                if (!$offline) throw AppException::businessRule($msg);
                $flags[] = $msg;
            }
        }

        $when = $at ?? date('Y-m-d H:i:s');
        if ($when < $shift['opened_at']) $when = (string)$shift['opened_at'];
        try {
            $id = Database::insert('pos_cash_movements', [
                'entry_no' => Sequence::next('pos_cash_move'), 'shift_id' => (int)$shift['id'], 'type' => $type, 'amount' => $amount, 'category' => $category,
                'reason' => $reason, 'to_account_id' => $toAccount, 'local_id' => $local, 'late' => $late ? 1 : 0, 'flagged' => $flags ? mb_substr(implode('; ', $flags), 0, 255) : null,
                'created_by' => $uid, 'created_at' => $when,
            ]);
        } catch (PDOException $e) {
            if ((int)($e->errorInfo[1] ?? 0) === 1062) {
                $dup = Database::fetch('SELECT id FROM pos_cash_movements WHERE local_id = ?', [$local]);
                if ($dup) return self::movementRow((int)$dup['id']) + ['status' => 'duplicate'];
            }
            throw $e;
        }
        if ($flags) {
            Database::insert('sync_issues', ['source' => 'pos', 'ref_type' => 'pos_cash_movement', 'ref_id' => $id, 'issue_type' => 'payment', 'location_id' => (int)$shift['location_id'],
                'details' => ucfirst(str_replace('_', '-', $type)) . ' ' . number_format($amount, 2) . ' on ' . $shift['shift_no'] . ': ' . implode('; ', $flags)]);
        }
        Audit::log($request, 'pos_cash_' . $type, 'pos_cash_movements', $id, null, ['shift' => $shift['shift_no'], 'amount' => $amount, 'category' => $category, 'reason' => $reason, 'to_account_id' => $toAccount, 'flags' => $flags]);
        return self::movementRow($id) + ['status' => $flags ? 'needs_review' : 'accepted', 'message' => $flags ? implode('; ', $flags) : 'Recorded'];
    }

    public static function movementRow(int $id): array
    {
        return Cast::row(Database::fetch(
            'SELECT m.*, s.shift_no, s.location_id, u.name AS by_name, a.name AS to_account_name
               FROM pos_cash_movements m JOIN pos_shifts s ON s.id = m.shift_id LEFT JOIN users u ON u.user_id = m.created_by LEFT JOIN money_accounts a ON a.id = m.to_account_id
              WHERE m.id = ?', [$id]), ['amount'], ['late'], ['shift_id', 'to_account_id', 'location_id']);
    }

    // ── Day close ────────────────────────────────────────────────────────────────────────────

    /** What the shifts of a location took on a business day beyond sales: the day close adds these to its expected figures. */
    public static function dayFigures(int $locationId, string $date): array
    {
        $m = Database::fetch(
            "SELECT COALESCE(SUM(IF(m.type = 'paid_in', m.amount, 0)),0) AS paid_in, COALESCE(SUM(IF(m.type = 'paid_out', m.amount, 0)),0) AS paid_out,
                    COALESCE(SUM(IF(m.type = 'drop', m.amount, 0)),0) AS drops
               FROM pos_cash_movements m JOIN pos_shifts s ON s.id = m.shift_id WHERE s.location_id = ? AND DATE(m.created_at) = ?", [$locationId, $date]);
        $t = Database::fetch(
            "SELECT COALESCE(SUM(card_amount),0) AS card, COALESCE(SUM(discount),0) AS bill_discounts, COALESCE(SUM(account_amount),0) AS on_account, COALESCE(SUM(voucher_amount),0) AS voucher
               FROM pos_bills WHERE location_id = ? AND DATE(billed_at) = ? AND status <> 'void'", [$locationId, $date]);
        $shifts = Database::fetchAll(
            "SELECT s.id, s.shift_no, s.status, s.device_id, s.opening_float, s.counted_cash, s.counted_upi, s.counted_card, s.expected_cash, s.variance, s.opened_at, s.closed_at, d.name AS device_name, u.name AS cashier_name
               FROM pos_shifts s JOIN pos_devices d ON d.id = s.device_id JOIN users u ON u.user_id = s.user_id
              WHERE s.location_id = ? AND DATE(s.opened_at) <= ? AND (s.closed_at IS NULL OR DATE(s.closed_at) >= ?) ORDER BY s.opened_at", [$locationId, $date, $date]);
        $open = array_values(array_filter($shifts, fn($s) => $s['status'] === 'open'));
        // What the day close starts from, so the drawer is not counted twice: per counter, the first shift's float and the
        // last closed shift's count (cash stays in the drawer between shifts); UPI and card as the shifts counted them.
        $first = $last = [];
        $upi = $card = 0.0;
        foreach ($shifts as $sh) {
            $dev = (int)$sh['device_id'];
            $first[$dev] ??= (float)$sh['opening_float'];
            if ($sh['status'] !== 'open' && $sh['counted_cash'] !== null) $last[$dev] = (float)$sh['counted_cash'];
            if ($sh['status'] !== 'open') { $upi += (float)($sh['counted_upi'] ?? 0); $card += (float)($sh['counted_card'] ?? 0); }
        }
        $closed = count(array_filter($shifts, fn($sh) => $sh['status'] !== 'open'));
        $overnight = (bool)array_filter($shifts, fn($sh) => substr($sh['opened_at'], 0, 10) !== $date
            || ($sh['closed_at'] !== null && substr($sh['closed_at'], 0, 10) !== $date));
        $orders = self::orderMoney($locationId, $date);
        $lineDiscounts = (float)Database::value("SELECT COALESCE(SUM(l.discount),0) FROM pos_bill_lines l JOIN pos_bills b ON b.id = l.bill_id
            WHERE b.location_id = ? AND DATE(b.billed_at) = ? AND b.status <> 'void'", [$locationId, $date]);
        $fromShifts = $closed && !$overnight ? ['shifts' => $closed, 'opening_cash' => round(array_sum($first), 2), 'cash_counted' => round(array_sum($last), 2),
            'upi_total' => round($upi, 2), 'card_other' => round($card, 2)] : null;
        return [
            'from_shifts' => $fromShifts,
            'overnight_shifts' => $overnight,
            'paid_in' => round((float)$m['paid_in'], 2), 'paid_out' => round((float)$m['paid_out'], 2), 'drops' => round((float)$m['drops'], 2),
            'card_sales' => round((float)$t['card'], 2), 'account_sales' => round((float)$t['on_account'], 2), 'voucher_sales' => round((float)$t['voucher'], 2),
            'order_payments' => $orders, 'expected_card' => round((float)$t['card'] + $orders['card'], 2),
            'discounts' => round((float)$t['bill_discounts'] + $lineDiscounts, 2),
            'shifts' => Cast::rows($shifts, ['opening_float', 'counted_cash', 'counted_upi', 'counted_card', 'expected_cash', 'variance'], [], ['device_id']),
            'open_shifts' => array_map(fn($s) => $s['shift_no'], $open),
        ];
    }

    /** Net posted order tender by receipt location and business day, or by its assigned shift. */
    public static function orderMoney(int $location, ?string $date, ?int $shift = null): array
    {
        $scope = 'WHERE p.status = \'posted\' AND p.location_id = ?';
        $params = [$location];
        if ($shift !== null) {
            $scope .= " AND IF(p.shift_id IS NOT NULL, p.shift_id, IF(p.refund_of_id IS NULL AND op.shift_id IS NOT NULL, op.shift_id,
                (SELECT IF(COUNT(*) = 1, MIN(s.id), NULL) FROM pos_shifts s
                  WHERE s.location_id = p.location_id AND s.user_id = p.created_by AND s.opened_at <= p.created_at
                    AND (s.closed_at IS NULL OR p.created_at < s.closed_at) AND p.payment_date = DATE(p.created_at)))) = ?
                AND op.gateway_key IS NULL";
            $params[] = $shift;
        } else {
            $scope .= ' AND p.payment_date = ?';
            $params[] = $date;
        }
        $rows = Database::fetchAll("SELECT p.method, SUM(IF(p.direction = 'in', p.amount, -p.amount)) AS amount
            FROM payments p JOIN order_payments op ON op.payment_id = COALESCE(p.refund_of_id, p.id) $scope GROUP BY p.method", $params);
        // Money given back at this counter for goods of an order (DispatchController::giveBack).
        $rows = array_merge($rows, Database::fetchAll("SELECT p.method, -SUM(p.amount) AS amount FROM payments p WHERE p.status = 'posted' AND p.direction = 'out' AND p.reference LIKE 'RET:%'
            AND p.location_id = ? AND " . ($shift !== null ? 'p.shift_id = ?' : 'p.payment_date = ?') . ' GROUP BY p.method', [$location, $shift ?? $date]));
        $tenders = ['cash' => 0.0, 'upi' => 0.0, 'card' => 0.0];
        foreach ($rows as $row) if (isset($tenders[$row['method']])) $tenders[$row['method']] = round($tenders[$row['method']] + (float)$row['amount'], 2);
        return $tenders;
    }
}
