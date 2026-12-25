<?php
declare(strict_types=1);

/**
 * Our share, GST and profit, worked out from what is saved.
 *
 * Nothing here is ever guessed: a service whose share is not entered gives null, never a number, and while Settings do
 * not say what the recharge bill covers there is no tax on recharges at all.
 */
final class Books
{
    private const LINES = "FROM collection_lines l JOIN collections b ON b.id = l.collection_id LEFT JOIN recharges x ON x.id = l.recharge_id WHERE b.tenant_id = ? AND b.status = 'posted'";
    private const SERVICE = 'COALESCE(x.service, b.service)';
    /** Our percent on the day the money was taken. NULL when no share was entered for that day. */
    private const PERCENT = '(SELECT s.percent FROM provider_shares s WHERE s.tenant_id = b.tenant_id AND s.service = COALESCE(x.service, b.service) AND s.from_date <= b.collected_on ORDER BY s.from_date DESC LIMIT 1)';

    /** @return array<string,array{full:float,ours:float,unset:float,bills:int}> recharges by service. `unset` is the part without a share. */
    public static function recharges(?string $from, ?string $to): array
    {
        $out = []; [$w, $p] = self::between('b.collected_on', $from, $to);
        $rows = Database::fetchAll('SELECT q.service, SUM(q.amount) AS full, SUM(ROUND(q.amount * q.pct / 100, 2)) AS ours, SUM(CASE WHEN q.pct IS NULL THEN q.amount ELSE 0 END) AS unset, COUNT(DISTINCT q.bill) AS bills FROM (SELECT b.id AS bill, l.amount, ' . self::SERVICE . ' AS service, ' . self::PERCENT . ' AS pct ' . self::LINES . " AND l.kind = 'recharge'$w) q GROUP BY q.service", [Vv::tenant(), ...$p]);
        foreach ($rows as $x) $out[(string)$x['service']] = ['full' => round((float)$x['full'], 2), 'ours' => round((float)$x['ours'], 2), 'unset' => round((float)$x['unset'], 2), 'bills' => (int)$x['bills']];
        return $out;
    }

    private static function between(string $col, ?string $from, ?string $to): array
    {
        $w = ''; $p = [];
        if ($from) { $w .= " AND $col >= ?"; $p[] = $from; }
        if ($to) { $w .= " AND $col <= ?"; $p[] = $to; }
        return [$w, $p];
    }

    private static function sum(string $sql, array $p): float { return round((float)(Database::fetch($sql, $p)['v'] ?? 0), 2); }

    /** @return array<int,array{label:string,amount:float}> */
    private static function byType(string $table, string $date, string $from, string $to): array
    {
        return array_map(static fn(array $x): array => ['label' => $x['type'], 'amount' => (float)$x['v']], Database::fetchAll("SELECT type, SUM(amount) AS v FROM $table WHERE tenant_id = ? AND status = 'posted' AND $date BETWEEN ? AND ? GROUP BY type ORDER BY v DESC, type", [Vv::tenant(), $from, $to]));
    }

    /**
     * Profit & Loss from one day to another. `profit` is null as long as a service with collections has no share.
     * Amounts are as billed, with their GST in them.
     */
    public static function profit(string $from, string $to): array
    {
        $t = Vv::tenant(); $in = []; $missing = []; $full = 0.0;
        $re = self::recharges($from, $to);
        foreach (Vv::SERVICES as $s) {
            if (!isset($re[$s])) continue;
            $x = $re[$s]; $full += $x['full'];
            if ($x['unset'] > 0) $missing[] = $s;
            $in[] = ['key' => 'share', 'label' => "$s: our share", 'amount' => $x['unset'] > 0 ? null : $x['ours'], 'full' => $x['full']];
        }
        // A bill without a service cannot be split.
        foreach (array_diff(array_keys($re), Vv::SERVICES) as $s) { $full += $re[$s]['full']; $missing[] = $s === '' ? 'Without service' : $s; $in[] = ['key' => 'share', 'label' => 'Without service', 'amount' => null, 'full' => $re[$s]['full']]; }
        $bsnl = self::sum("SELECT SUM(amount) AS v FROM provider_payments WHERE tenant_id = ? AND service = 'BSNL' AND direction = 'received' AND status = 'posted' AND paid_on BETWEEN ? AND ?", [$t, $from, $to]);
        if ($bsnl > 0) $in[] = ['key' => 'bsnl', 'label' => 'BSNL: share they paid us', 'amount' => $bsnl];
        $inst = self::sum('SELECT SUM(l.amount) AS v ' . self::LINES . " AND l.kind <> 'recharge' AND b.collected_on BETWEEN ? AND ?", [$t, $from, $to]);
        if ($inst > 0) $in[] = ['key' => 'installation', 'label' => 'Installation charges', 'amount' => $inst];
        $sales = self::sum('SELECT SUM(' . AdminMptvSaleController::totalSql() . ") AS v FROM mptv_sales s WHERE s.tenant_id = ? AND s.status NOT IN ('draft','void') AND s.sold_on BETWEEN ? AND ?", [$t, $from, $to]);
        if ($sales > 0) $in[] = ['key' => 'sales', 'label' => 'Items sold', 'amount' => $sales];
        foreach (self::byType('other_incomes', 'income_on', $from, $to) as $x) $in[] = ['key' => 'other'] + $x;

        $out = [];
        $bought = self::sum("SELECT SUM(amount) AS v FROM mptv_vendor_ledger WHERE tenant_id = ? AND kind = 'purchase' AND entry_date BETWEEN ? AND ?", [$t, $from, $to]);
        if ($bought > 0) $out[] = ['key' => 'bought', 'label' => 'Items bought', 'amount' => $bought];
        $back = self::sum("SELECT SUM(amount) AS v FROM item_returns WHERE tenant_id = ? AND status = 'exchanged' AND done_on BETWEEN ? AND ?", [$t, $from, $to]);
        if ($back > 0) $out[] = ['key' => 'exchanged', 'label' => 'Less: old items given back to suppliers', 'amount' => -$back];
        foreach (self::byType('expenses', 'expense_on', $from, $to) as $x) $out[] = ['key' => 'expense'] + $x;

        $cost = round(array_sum(array_column($out, 'amount')), 2);
        $income = $missing ? null : round(array_sum(array_column($in, 'amount')), 2);
        return ['from' => $from, 'to' => $to, 'income' => $in, 'costs' => $out, 'collected' => round($full, 2), 'total_income' => $income, 'total_costs' => $cost, 'profit' => $income === null ? null : round($income - $cost, 2), 'missing' => array_values(array_unique($missing))];
    }

    // ── GST ───────────────────────────────────────────────────────────────────

    /** Splits an amount that has its GST in it. The two halves are always the same. */
    public static function tax(float $gross, float $rate): array
    {
        $half = round($gross * $rate / (100 + $rate) / 2, 2);
        return ['value' => round($gross, 2), 'rate' => $rate, 'taxable' => round($gross - 2 * $half, 2), 'cgst' => $half, 'sgst' => $half, 'igst' => 0.0];
    }

    /** Every taxed line we sold: recharge bills, installation charges and items. Null while it is not decided what the recharge bill covers. */
    public static function sold(string $from, string $to): ?array
    {
        $covers = Vv::setting('gst_bill_covers');
        if (!in_array($covers, ['full', 'share'], true)) return null;
        $rate = (float)Vv::setting('gst_rate', '18'); $sac = Vv::setting('recharge_sac'); $t = Vv::tenant(); $out = []; $missing = [];
        foreach (Database::fetchAll('SELECT b.id, b.receipt_no, b.collected_on, c.name, c.gstin, l.kind, SUM(l.amount) AS amount, ' . self::SERVICE . ' AS service, ' . self::PERCENT . ' AS pct FROM (SELECT * FROM collection_lines) l JOIN collections b ON b.id = l.collection_id JOIN customers c ON c.id = b.customer_id LEFT JOIN recharges x ON x.id = l.recharge_id
                WHERE b.tenant_id = ? AND b.status = \'posted\' AND b.collected_on BETWEEN ? AND ? GROUP BY b.id, b.receipt_no, b.collected_on, c.name, c.gstin, l.kind, x.service, b.service, b.tenant_id ORDER BY b.collected_on, b.id', [$t, $from, $to]) as $x) {
            $gross = (float)$x['amount'];
            if ($x['kind'] === 'recharge' && $covers === 'share') {
                if ($x['pct'] === null) { $missing[(string)$x['service']] = true; continue; }
                $gross = round($gross * (float)$x['pct'] / 100, 2);
            }
            $out[] = ['kind' => $x['kind'], 'id' => (int)$x['id'], 'date' => $x['collected_on'], 'bill' => $x['receipt_no'], 'party' => $x['name'], 'gstin' => $x['gstin'], 'about' => $x['kind'] === 'recharge' ? "Recharge {$x['service']}" : 'Installation', 'hsn' => $sac, 'qty' => null, 'unit' => ''] + self::tax($gross, $rate);
        }
        // Items: the price has its GST in it, and a discount on the bill lowers every line by the same part.
        $gross = '(SELECT COALESCE(SUM(g.quantity * g.unit_price), 0) FROM mptv_sale_items g WHERE g.sale_id = s.id)';
        foreach (Database::fetchAll("SELECT s.id, COALESCE(NULLIF(s.invoice_no, ''), NULLIF(s.bill_number, ''), s.sale_code) AS bill, s.sold_on, COALESCE(c.name, '') AS name, COALESCE(c.gstin, '') AS gstin, COALESCE(p.name, m.name, 'Item') AS item, COALESCE(NULLIF(p.hsn_code, ''), m.hsn_code, '') AS hsn, COALESCE(p.unit, m.unit, '') AS unit, li.quantity, li.quantity * li.unit_price AS line, COALESCE(li.gst_rate, m.gst_rate, p.gst_rate, 0) AS rate, $gross AS gross, s.discount_amount
                FROM mptv_sale_items li JOIN mptv_sales s ON s.id = li.sale_id LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN machines m ON m.id = li.unit_id LEFT JOIN products p ON p.id = COALESCE(li.product_id, m.product_id)
                WHERE s.tenant_id = ? AND s.status NOT IN ('draft','void') AND s.sold_on BETWEEN ? AND ? ORDER BY s.sold_on, s.id, li.id", [$t, $from, $to]) as $x) {
            $g = (float)$x['gross']; $net = $g > 0 ? round((float)$x['line'] * max(0, $g - (float)$x['discount_amount']) / $g, 2) : 0.0;
            $out[] = ['kind' => 'sale', 'id' => (int)$x['id'], 'date' => $x['sold_on'], 'bill' => $x['bill'], 'party' => $x['name'], 'gstin' => $x['gstin'], 'about' => $x['item'], 'hsn' => $x['hsn'], 'qty' => (float)$x['quantity'], 'unit' => $x['unit']] + self::tax($net, (float)$x['rate']);
        }
        usort($out, static fn($a, $b) => [$a['date'], $a['kind'], $a['id']] <=> [$b['date'], $b['kind'], $b['id']]);
        return ['rows' => $out, 'missing' => array_keys($missing)];
    }

    /** What we bought with GST: orders whose goods are all here, on the day the last of them came, and expenses with a GST amount. */
    public static function bought(string $from, string $to): array
    {
        $t = Vv::tenant(); $out = []; $home = Vv::setting('mptv_place_of_supply', '33');
        foreach (Database::fetchAll("SELECT q.id, COALESCE(NULLIF(q.po_number, ''), q.pr_number) AS no, q.bill_no, v.name, v.gstin, g.on_day, COALESCE(i.gst_rate, 0) AS rate, SUM(i.amount) AS taxable, SUM(i.cgst) AS cgst, SUM(i.sgst) AS sgst, SUM(i.igst) AS igst
                FROM purchase_requests q JOIN (SELECT purchase_request_id, MAX(received_on) AS on_day FROM mptv_goods_receipts WHERE voided_at IS NULL GROUP BY purchase_request_id) g ON g.purchase_request_id = q.id JOIN purchase_request_items i ON i.purchase_request_id = q.id LEFT JOIN mptv_vendors v ON v.id = q.vendor_id
                WHERE q.tenant_id = ? AND q.status = 'purchased' AND g.on_day BETWEEN ? AND ? GROUP BY q.id, q.po_number, q.pr_number, q.bill_no, v.name, v.gstin, g.on_day, i.gst_rate ORDER BY g.on_day, q.id", [$t, $from, $to]) as $x) {
            $tax = (float)$x['cgst'] + (float)$x['sgst'] + (float)$x['igst'];
            $out[] = ['kind' => 'order', 'id' => (int)$x['id'], 'date' => $x['on_day'], 'bill' => $x['bill_no'] ?: $x['no'], 'party' => (string)$x['name'], 'gstin' => (string)$x['gstin'], 'about' => "Order {$x['no']}", 'value' => round((float)$x['taxable'] + $tax, 2), 'rate' => (float)$x['rate'], 'taxable' => (float)$x['taxable'], 'cgst' => (float)$x['cgst'], 'sgst' => (float)$x['sgst'], 'igst' => (float)$x['igst']];
        }
        foreach (Database::fetchAll("SELECT * FROM expenses WHERE tenant_id = ? AND status = 'posted' AND gst_amount > 0 AND expense_on BETWEEN ? AND ? ORDER BY expense_on, id", [$t, $from, $to]) as $x) {
            $g = (float)$x['gst_amount']; $taxable = round((float)$x['amount'] - $g, 2); $away = $x['gstin'] !== '' && substr($x['gstin'], 0, 2) !== $home; $half = round($g / 2, 2);
            $out[] = ['kind' => 'expense', 'id' => (int)$x['id'], 'date' => $x['expense_on'], 'bill' => $x['bill_no'] ?: $x['expense_no'], 'party' => $x['paid_to'], 'gstin' => $x['gstin'], 'about' => $x['type'], 'value' => (float)$x['amount'], 'rate' => $taxable > 0 ? round($g / $taxable * 100, 1) : 0.0, 'taxable' => $taxable, 'cgst' => $away ? 0.0 : $half, 'sgst' => $away ? 0.0 : round($g - $half, 2), 'igst' => $away ? $g : 0.0];
        }
        usort($out, static fn($a, $b) => [$a['date'], $a['id']] <=> [$b['date'], $b['id']]);
        return $out;
    }

    /** One line for each HSN or SAC and rate. */
    public static function hsn(array $rows): array
    {
        $out = [];
        foreach ($rows as $x) {
            $k = "{$x['hsn']}|{$x['rate']}|{$x['unit']}";
            $out[$k] ??= ['hsn' => $x['hsn'], 'about' => $x['kind'] === 'sale' ? $x['about'] : 'Recharge and installation', 'unit' => $x['unit'], 'rate' => $x['rate'], 'qty' => null] + array_fill_keys(['value', 'taxable', 'cgst', 'sgst', 'igst'], 0.0);
            if ($x['qty'] !== null) $out[$k]['qty'] = ($out[$k]['qty'] ?? 0) + $x['qty'];
            self::add($out[$k], $x);
        }
        ksort($out);
        return array_values($out);
    }

    public static function add(array &$to, array $x): void { foreach (['value', 'taxable', 'cgst', 'sgst', 'igst'] as $f) $to[$f] = round($to[$f] + $x[$f], 2); }

    public static function total(array $rows): array { $t = array_fill_keys(['value', 'taxable', 'cgst', 'sgst', 'igst'], 0.0); foreach ($rows as $x) self::add($t, $x); return $t + ['tax' => round($t['cgst'] + $t['sgst'] + $t['igst'], 2)]; }

    /** The financial year a day is in: April to March. */
    public static function year(string $day): array { $y = (int)substr($day, 0, 4) - ((int)substr($day, 5, 2) < 4 ? 1 : 0); return ["$y-04-01", ($y + 1) . '-03-31']; }

    /** @return array<int,array{0:string,1:string}> first and last day of each month up to today */
    public static function months(string $from, string $to): array
    {
        $out = []; $to = min($to, date('Y-m-t'));
        for ($m = substr($from, 0, 7) . '-01'; $m <= $to; $m = Vv::addMonths($m, 1)) $out[] = [$m, date('Y-m-t', strtotime($m))];
        return $out;
    }
}
