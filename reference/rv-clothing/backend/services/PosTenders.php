<?php
declare(strict_types=1);

/**
 * The counter's new ways to pay (docs/ERP-GAP-ANALYSIS.md POS-b, POS-e): on account and credit vouchers.
 * (Card is a plain amount with a reference and needs nothing here.)
 *
 *   On account  a customer within their credit limit takes goods now and pays later: the unpaid
 *               part becomes a receivable sales invoice (source pos_bill), paid through Accounts.
 *   Voucher     value given for a return, spent as a tender at any counter. A voucher is locked
 *               while it is spent, so two counters can never spend the same value twice.
 */
final class PosTenders
{
    private const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

    // ── On account ───────────────────────────────────────────────────────────────────────────

    /** The customer a bill may be put on account of. Locks the party so two bills cannot both use the last of the limit. */
    public static function accountParty(int $partyId): array
    {
        $p = Database::fetch('SELECT id, code, name, mobile, state_code, gstin, credit_limit, credit_days, opening_balance, is_active, is_customer, is_school, is_institution FROM parties WHERE id = ? FOR UPDATE', [$partyId]);
        if (!$p || !(int)$p['is_active']) throw AppException::validation(['party_id' => 'Choose a customer who is on the books']);
        if (!(int)$p['is_customer'] && !(int)$p['is_school'] && !(int)$p['is_institution']) throw AppException::validation(['party_id' => $p['name'] . ' is not a customer account']);
        return $p;
    }

    /** The same exposure used to authorize checkout and new orders. */
    public static function exposure(int $partyId): float
    {
        return CreditControl::position($partyId)['exposure'];
    }

    /**
     * May this customer take `$amount` more on account?
     * @return array{ok:bool, limit:?float, exposure:float, available:?float, message:?string, reasons:string[]}
     */
    public static function creditCheck(array $party, float $amount): array
    {
        $limit = $party['credit_limit'] !== null ? (float)$party['credit_limit'] : null;
        $exposure = self::exposure((int)$party['id']);
        $out = ['ok' => true, 'limit' => $limit, 'exposure' => $exposure, 'available' => $limit !== null && $limit > 0 ? round($limit - $exposure, 2) : null, 'message' => null, 'reasons' => []];
        if (Settings::get('credit_check_mode', 'warn') === 'off') return $out;
        if ($limit === null || $limit <= 0) {
            $out['ok'] = false;
            $out['message'] = $party['name'] . ' has no credit limit, so nothing can be put on account. Set a credit limit for the customer first.';
            return $out;
        }
        // The shared credit rule (Sales) decides when it is there; this class's own sum is the fallback.
        if (class_exists('CreditControl') && method_exists('CreditControl', 'check')) {
            try {
                $r = CreditControl::check((int)$party['id'], $amount);
                $level = is_array($r) ? strtolower((string)($r['level'] ?? $r['status'] ?? $r['result'] ?? '')) : '';
                if (in_array($level, ['ok', 'warn', 'block'], true)) {
                    if ($level !== 'ok') {
                        $why = $r['reasons'] ?? $r['messages'] ?? $r['message'] ?? [];
                        $out['reasons'] = array_values(array_map('strval', (array)$why));
                        $out['ok'] = false;
                        $out['message'] = $party['name'] . ': ' . ($out['reasons'] ? implode('; ', $out['reasons']) : 'over the credit limit');
                    }
                    return $out;
                }
            } catch (Throwable $e) {
                error_log('[PosTenders] CreditControl::check failed: ' . $e->getMessage());
            }
        }
        if ($amount > $out['available'] + 0.004) {
            $out['ok'] = false;
            $out['message'] = sprintf('%s has %s credit left (limit %s, owes %s); this bill would put %s on account.',
                $party['name'], number_format(max(0, $out['available']), 2), number_format($limit, 2), number_format($exposure, 2), number_format($amount, 2));
        }
        return $out;
    }

    /** The receivable for the on-account part of a bill. @return int invoice id */
    public static function invoiceFor(int $billId, array $party, float $account, float $billTax, float $billNet, string $billedAt, int $locationId, ?int $userId, ?string $customerGstin = null): int
    {
        $tax = $billNet > 0 ? round($billTax * $account / $billNet, 2) : 0.0;
        $days = (int)($party['credit_days'] ?? 0);
        $date = substr($billedAt, 0, 10);
        $pos = $customerGstin
            ? Gst::placeOfSupply(null, $customerGstin)
            : Gst::placeOfSupply($party['state_code'] ?? null, $party['gstin'] ?? null);
        $id = Database::insert('invoices', [
            'invoice_no' => Sequence::next('invoice'), 'doc_type' => 'sales', 'party_id' => (int)$party['id'], 'source_type' => 'pos_bill', 'source_id' => $billId,
            'location_id' => $locationId, 'invoice_date' => $date, 'due_date' => date('Y-m-d', strtotime("$date +$days days")),
            'taxable' => round($account - $tax, 2), 'tax_amount' => $tax, 'total' => round($account, 2), 'place_of_supply' => $pos, 'status' => 'unpaid', 'created_by' => $userId,
        ]);
        Database::execute('UPDATE pos_bills SET invoice_id = ? WHERE id = ?', [$id, $billId]);
        return $id;
    }

    // ── Vouchers ─────────────────────────────────────────────────────────────────────────────

    /** "cv-abcd" / "abcd" / "CV-ABCD" → "CV-ABCD". */
    public static function normaliseCode(string $code): string
    {
        $c = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $code) ?? '');
        if (str_starts_with($c, 'CV')) $c = substr($c, 2);
        return 'CV-' . $c;
    }

    /** Vouchers past their date stop being usable; the status follows (checked whenever vouchers are read or spent). */
    public static function expireOld(): void
    {
        Database::execute("UPDATE credit_vouchers SET status = 'expired' WHERE status = 'active' AND expires_on < CURDATE()");
    }

    public static function newCode(): string
    {
        for ($i = 0; $i < 30; $i++) {
            $c = 'CV-';
            for ($k = 0; $k < 4; $k++) $c .= self::CODE_CHARS[random_int(0, strlen(self::CODE_CHARS) - 1)];
            if (!Database::value('SELECT 1 FROM credit_vouchers WHERE code = ?', [$c])) return $c;
        }
        throw new AppException('Could not make a voucher code', 500, 'server_error');
    }

    /**
     * Issue a voucher (inside the caller's transaction).
     * @param array{customer_name?:?string,customer_phone?:?string,party_id?:?int,source_type?:string,source_return_id?:?int,source_bill_id?:?int,reason?:?string,expires_on?:?string} $d
     * @return int voucher id
     */
    public static function issue(Request $request, int $locationId, float $amount, array $d): int
    {
        $days = (int)Settings::num('voucher_validity_days', 90);
        if ($days <= 0) $days = 90;
        $expires = $d['expires_on'] ?? date('Y-m-d', strtotime("+$days days"));
        if ($expires <= date('Y-m-d')) throw AppException::validation(['expires_on' => 'The new date must be after today']);
        $code = self::newCode();
        $id = Database::insert('credit_vouchers', [
            'code' => $code, 'customer_name' => $d['customer_name'] ?? null, 'customer_phone' => $d['customer_phone'] ?? null, 'party_id' => $d['party_id'] ?? null,
            'issued_at' => date('Y-m-d H:i:s'), 'issued_by' => $d['issued_by'] ?? (int)$request->user['user_id'], 'location_id' => $locationId, 'source_type' => $d['source_type'] ?? 'return',
            'source_return_id' => $d['source_return_id'] ?? null, 'source_bill_id' => $d['source_bill_id'] ?? null, 'amount' => round($amount, 2), 'balance' => round($amount, 2),
            'expires_on' => $expires, 'status' => 'active', 'reason' => $d['reason'] ?? null, 'approval_id' => $d['approval_id'] ?? null,
        ]);
        Audit::log($request, 'voucher_issued', 'credit_vouchers', $id, null, ['amount' => $amount, 'expires_on' => $expires, 'source' => $d['source_type'] ?? 'return']);
        Notify::send('voucher_issued', $d['customer_phone'] ?? null, [
            'voucher_code' => $code, 'customer_name' => $d['customer_name'] ?? '', 'amount' => number_format($amount, 2),
            'expires_on' => date('d M Y', strtotime($expires)),
        ], 'credit_voucher', $id, $locationId);
        return $id;
    }

    /**
     * Check and lock the vouchers a bill spends. `$requests` = [{code, amount}], `$due` = what is still to pay.
     * Online (`$strict`) any problem refuses the bill; for a bill already made offline the usable part is taken and
     * the rest is raised as an issue (the customer already has the goods).
     * @return array{plan: list<array{voucher: array, use: float}>, total: float}
     */
    public static function plan(array $requests, float $due, string $billedAt, bool $strict, array &$issues): array
    {
        self::expireOld();
        $plan = [];
        $total = 0.0;
        $seen = [];
        foreach ($requests as $i => $r) {
            $code = self::normaliseCode((string)($r['code'] ?? ''));
            $want = round((float)($r['amount'] ?? 0), 2);
            if ($want <= 0) continue;
            if (isset($seen[$code])) throw AppException::validation(['vouchers' => "Voucher $code is listed twice"]);
            $seen[$code] = true;
            $v = Database::fetch('SELECT * FROM credit_vouchers WHERE code = ? FOR UPDATE', [$code]);
            $problem = null;
            if (!$v) $problem = "Voucher $code is not known";
            elseif ($v['status'] === 'cancelled') $problem = "Voucher $code was cancelled";
            elseif ($v['status'] === 'redeemed' || (float)$v['balance'] <= 0.004) $problem = "Voucher $code is already used up";
            elseif ($v['expires_on'] < substr($billedAt, 0, 10) || $v['status'] === 'expired') $problem = "Voucher $code expired on " . date('d M Y', strtotime((string)$v['expires_on']));
            if ($problem) {
                if ($strict) throw AppException::businessRule($problem . '.');
                $issues[] = ['payment', $problem . '; its tender of ' . number_format($want, 2) . ' could not be taken'];
                continue;
            }
            // Asking for more than the bill still needs is fine (the voucher keeps the rest); more than the voucher holds is not.
            $room = round($due - $total, 2);
            $want = min($want, max(0.0, $room));
            $use = round(min($want, (float)$v['balance']), 2);
            if ($want > (float)$v['balance'] + 0.004 && $strict) throw AppException::businessRule(sprintf('Voucher %s has only %s left.', $code, number_format((float)$v['balance'], 2)));
            if ($want > (float)$v['balance'] + 0.004) $issues[] = ['payment', sprintf('Voucher %s had only %s left; %s was asked for', $code, number_format((float)$v['balance'], 2), number_format($want, 2))];
            if ($use <= 0) continue;
            $plan[] = ['voucher' => $v, 'use' => $use];
            $total = round($total + $use, 2);
        }
        return ['plan' => $plan, 'total' => $total];
    }

    /** Spend the planned vouchers on a bill. */
    public static function apply(Request $request, array $plan, int $billId, int $locationId, string $billNo): void
    {
        foreach ($plan as $p) {
            $v = $p['voucher'];
            $left = round((float)$v['balance'] - $p['use'], 2);
            Database::insert('voucher_redemptions', ['voucher_id' => (int)$v['id'], 'bill_id' => $billId, 'amount' => $p['use'], 'location_id' => $locationId, 'at' => date('Y-m-d H:i:s')]);
            Database::execute("UPDATE credit_vouchers SET balance = ?, status = ? WHERE id = ?", [$left, $left <= 0.004 ? 'redeemed' : 'active', (int)$v['id']]);
            Audit::log($request, 'voucher_redeemed', 'credit_vouchers', (int)$v['id'], ['balance' => (float)$v['balance']], ['balance' => $left, 'bill' => $billNo, 'amount' => $p['use']]);
        }
    }

    /** A voided bill gives the voucher value back. */
    public static function restore(Request $request, int $billId): float
    {
        $back = 0.0;
        foreach (Database::fetchAll('SELECT * FROM voucher_redemptions WHERE bill_id = ? AND reversed_at IS NULL FOR UPDATE', [$billId]) as $r) {
            $v = Database::fetch('SELECT * FROM credit_vouchers WHERE id = ? FOR UPDATE', [(int)$r['voucher_id']]);
            if (!$v) continue;
            $balance = round((float)$v['balance'] + (float)$r['amount'], 2);
            $status = $v['status'] === 'cancelled' ? 'cancelled' : ($v['expires_on'] < date('Y-m-d') ? 'expired' : 'active');
            Database::execute('UPDATE credit_vouchers SET balance = ?, status = ? WHERE id = ?', [$balance, $status, (int)$v['id']]);
            Database::execute('UPDATE voucher_redemptions SET reversed_at = NOW(), reversed_by = ? WHERE id = ?', [(int)$request->user['user_id'], (int)$r['id']]);
            Audit::log($request, 'voucher_restored', 'credit_vouchers', (int)$v['id'], ['balance' => (float)$v['balance']], ['balance' => $balance, 'amount' => (float)$r['amount']]);
            $back += (float)$r['amount'];
        }
        return round($back, 2);
    }
}
