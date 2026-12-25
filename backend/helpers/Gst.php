<?php
declare(strict_types=1);

/**
 * GST registers for the auditor: sales, purchases, HSN summary and monthly totals. Filing is the auditor's work.
 *
 * What a recharge bill covers (`gst_bill_covers`: the full recharge, or only our share) is the auditor's decision. Until
 * it is chosen in Settings, Business there is no sales register. Every price in this system has its GST inside.
 */
final class Gst
{
    public static function covers(): string { return Vv::setting('gst_bill_covers'); }
    public static function rate(): float { return (float)Vv::setting('gst_rate', '18'); }

    /** Our state: from the GSTIN when there is one, or else the state code in Settings. */
    public static function state(): string
    {
        $g = substr(strtoupper(Vv::setting('gstin')), 0, 2);
        return ctype_digit($g) && strlen($g) === 2 ? $g : Vv::setting('mptv_place_of_supply', '33');
    }

    /** Another state than ours: IGST. No GSTIN: a local buyer or seller. */
    public static function otherState(string $gstin): bool
    {
        $s = substr(strtoupper(trim($gstin)), 0, 2);
        return strlen($s) === 2 && ctype_digit($s) && $s !== self::state();
    }

    /**
     * Takes the GST out of an amount that has it inside. CGST and SGST are always equal, as the GST portal wants them, and
     * taxable value and tax always add up to the amount.
     * @return array{taxable:float,cgst:float,sgst:float,igst:float,total:float}
     */
    public static function split(float $total, float $rate, bool $otherState = false): array
    {
        $tax = $rate > 0 ? $total * $rate / (100 + $rate) : 0.0;
        $igst = $otherState ? round($tax, 2) : 0.0; $half = $otherState ? 0.0 : round($tax / 2, 2);
        return ['taxable' => round($total - $igst - 2 * $half, 2), 'cgst' => $half, 'sgst' => $half, 'igst' => $igst, 'total' => round($total, 2)];
    }

    /** Shares a rupee amount over lines by their weight; the last line takes the paise that are left. */
    public static function spread(float $total, array $weights): array
    {
        $sum = array_sum($weights); $left = round($total, 2); $out = []; $last = array_key_last($weights);
        foreach ($weights as $k => $w) { $out[$k] = $k === $last ? round($left, 2) : ($sum > 0 ? round($total * $w / $sum, 2) : 0.0); $left -= $out[$k]; }
        return $out;
    }

    /**
     * Sales register: one row for each bill and GST rate. Cancelled bills are not in it.
     * @return array{rows:array,no_share:float}
     */
    public static function sales(string $from, string $to): array
    {
        $covers = self::covers(); $rate = self::rate(); $rows = []; $noShare = 0.0; $t = Vv::tenant();
        $add = static function (array $head, float $total, float $r, string $hsn, float $qty = 1) use (&$rows): void {
            if ($total <= 0) return;
            $rows[] = $head + ['hsn' => $hsn, 'rate' => $r, 'qty' => $qty] + self::split($total, $r, $head['other_state']);
        };
        // Recharge bills. The line is where the customer is, so it is always inside our own state.
        $sac = Vv::setting('recharge_sac'); $splits = Shares::bills($from, $to);
        foreach (Database::fetchAll("SELECT b.id, b.receipt_no, b.collected_on, c.name, c.gstin FROM collections b JOIN customers c ON c.id = b.customer_id
              WHERE b.tenant_id = ? AND b.status = 'posted' AND b.collected_on BETWEEN ? AND ?", [$t, $from, $to]) as $b) {
            $s = $splits[(int)$b['id']] ?? null;
            if (!$s) continue;
            $head = ['src' => 'collection', 'record_id' => (int)$b['id'], 'date' => $b['collected_on'], 'bill_no' => $b['receipt_no'], 'party' => $b['name'], 'gstin' => $b['gstin'], 'what' => trim($s['service'] . ' recharge'), 'other_state' => false];
            if ($covers === 'full') $add($head, $s['recharge'], $rate, $sac);
            elseif ($s['percent'] === null) $noShare += $s['recharge'];
            else $add($head, Shares::ours($s['recharge'], $s['percent']), $rate, $sac);
            $add(['what' => 'Installation and items'] + $head, $s['own'], $rate, '');
        }
        // Items sold, once they are billed. The discount is shared over the lines.
        $sold = [];
        foreach (Database::fetchAll("SELECT s.id, s.invoice_no, s.sold_on, s.discount_amount, c.name, c.gstin, li.quantity, li.quantity * li.unit_price AS value,
                    COALESCE(li.gst_rate, m.gst_rate, p.gst_rate) AS rate, COALESCE(NULLIF(p.hsn_code, ''), q.hsn_code, '') AS hsn
               FROM mptv_sales s JOIN mptv_sale_items li ON li.sale_id = s.id LEFT JOIN customers c ON c.id = s.customer_id
               LEFT JOIN machines m ON m.id = li.unit_id LEFT JOIN products p ON p.id = li.product_id LEFT JOIN products q ON q.id = m.product_id
              WHERE s.tenant_id = ? AND s.status IN ('invoiced','closed') AND s.sold_on BETWEEN ? AND ? ORDER BY s.id, li.id", [$t, $from, $to]) as $l) $sold[(int)$l['id']][] = $l;
        foreach ($sold as $id => $lines) {
            $values = array_map(static fn($l) => (float)$l['value'], $lines); $h = $lines[0];
            $net = self::spread(max(0.0, round(array_sum($values) - (float)$h['discount_amount'], 2)), $values);
            $head = ['src' => 'sale', 'record_id' => $id, 'date' => $h['sold_on'], 'bill_no' => (string)$h['invoice_no'], 'party' => (string)$h['name'], 'gstin' => (string)$h['gstin'], 'what' => 'Items sold', 'other_state' => self::otherState((string)$h['gstin'])];
            $group = [];
            foreach ($lines as $i => $l) {
                $r = $l['rate'] !== null ? (float)$l['rate'] : $rate; $k = $l['hsn'] . '|' . $r;
                $group[$k] ??= [$l['hsn'], $r, 0.0, 0.0]; $group[$k][2] += $net[$i]; $group[$k][3] += (float)$l['quantity'];
            }
            foreach ($group as [$hsn, $r, $total, $qty]) $add($head, round($total, 2), $r, (string)$hsn, $qty);
        }
        // Other income that has GST in it.
        foreach (Database::fetchAll("SELECT i.*, c.name, c.gstin FROM other_incomes i LEFT JOIN customers c ON c.id = i.customer_id
              WHERE i.tenant_id = ? AND i.status = 'posted' AND i.gst_rate > 0 AND i.income_on BETWEEN ? AND ?", [$t, $from, $to]) as $i) {
            $add(['src' => 'income', 'record_id' => (int)$i['id'], 'date' => $i['income_on'], 'bill_no' => $i['income_no'], 'party' => (string)($i['name'] ?? $i['received_from']), 'gstin' => (string)$i['gstin'], 'what' => $i['type'], 'other_state' => self::otherState((string)$i['gstin'])], (float)$i['amount'], (float)$i['gst_rate'], $i['hsn_code']);
        }
        usort($rows, static fn($a, $b) => [$a['date'], $a['src'], $a['record_id']] <=> [$b['date'], $b['src'], $b['record_id']]);
        return ['rows' => $rows, 'no_share' => round($noShare, 2)];
    }

    /**
     * Purchase register: goods on the day they were received, with the supplier's bill, and expenses that have GST on
     * their bill. An order received in parts is shared over its receipts, and the parts add up to the order.
     */
    public static function purchases(string $from, string $to): array
    {
        $t = Vv::tenant(); $rows = []; $done = [];
        foreach (Database::fetchAll("SELECT g.id, g.grn_number, g.received_on, COALESCE(NULLIF(g.supplier_bill_no, ''), o.bill_no) AS bill_no, o.id AS order_id, COALESCE(v.name, o.vendor, '') AS party, COALESCE(v.gstin, '') AS gstin,
                    gl.quantity AS got, i.id AS item_id, i.quantity AS ordered, i.amount, i.cgst, i.sgst, i.igst, i.gst_rate
               FROM mptv_goods_receipts g JOIN mptv_goods_receipt_lines gl ON gl.goods_receipt_id = g.id JOIN purchase_request_items i ON i.id = gl.purchase_request_item_id
               JOIN purchase_requests o ON o.id = g.purchase_request_id LEFT JOIN mptv_vendors v ON v.id = o.vendor_id
              WHERE g.tenant_id = ? AND g.status <> 'void' AND g.received_on <= ? ORDER BY g.received_on, g.id, gl.id", [$t, $to]) as $l) {
            $item = (int)$l['item_id']; $qty = (float)$l['ordered']; $was = $done[$item] ?? 0.0; $now = $done[$item] = $was + (float)$l['got'];
            if ($l['received_on'] < $from || $qty <= 0) continue;
            $part = static fn(string $k): float => round(round((float)$l[$k] * min(1, $now / $qty), 2) - round((float)$l[$k] * min(1, $was / $qty), 2), 2);
            $a = ['taxable' => $part('amount'), 'cgst' => $part('cgst'), 'sgst' => $part('sgst'), 'igst' => $part('igst')];
            $rate = $l['gst_rate'] !== null ? (float)$l['gst_rate'] : ((float)$l['amount'] > 0 ? round(((float)$l['cgst'] + (float)$l['sgst'] + (float)$l['igst']) / (float)$l['amount'] * 100, 2) : 0.0);
            $k = $l['id'] . '|' . $rate;
            $rows[$k] ??= ['src' => 'goods', 'record_id' => (int)$l['id'], 'date' => $l['received_on'], 'bill_no' => (string)$l['bill_no'], 'party' => $l['party'], 'gstin' => $l['gstin'], 'what' => 'Goods ' . $l['grn_number'], 'rate' => $rate, 'taxable' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'igst' => 0.0, 'total' => 0.0];
            foreach ($a as $c => $v) $rows[$k][$c] = round($rows[$k][$c] + $v, 2);
            $rows[$k]['total'] = round($rows[$k]['total'] + array_sum($a), 2);
        }
        $rows = array_values($rows);
        foreach (Database::fetchAll("SELECT * FROM expenses WHERE tenant_id = ? AND status = 'posted' AND gst_rate > 0 AND expense_on BETWEEN ? AND ?", [$t, $from, $to]) as $e) {
            $rows[] = ['src' => 'expense', 'record_id' => (int)$e['id'], 'date' => $e['expense_on'], 'bill_no' => $e['bill_no'], 'party' => $e['paid_to'], 'gstin' => $e['gstin'], 'what' => $e['type'], 'rate' => (float)$e['gst_rate']] + self::split((float)$e['amount'], (float)$e['gst_rate'], self::otherState($e['gstin']));
        }
        usort($rows, static fn($a, $b) => [$a['date'], $a['src'], $a['record_id']] <=> [$b['date'], $b['src'], $b['record_id']]);
        return $rows;
    }

    /** HSN or SAC code and rate, with the number sold and the tax. */
    public static function hsn(array $sales): array
    {
        $out = [];
        foreach ($sales as $r) {
            $k = $r['hsn'] . '|' . $r['rate'];
            $out[$k] ??= ['hsn' => $r['hsn'], 'rate' => $r['rate'], 'what' => [], 'qty' => 0.0, 'taxable' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'igst' => 0.0, 'total' => 0.0];
            $out[$k]['what'][$r['src'] === 'collection' && $r['what'] !== 'Installation and items' ? 'Recharge' : $r['what']] = true; $out[$k]['qty'] = round($out[$k]['qty'] + $r['qty'], 3);
            foreach (['taxable', 'cgst', 'sgst', 'igst', 'total'] as $c) $out[$k][$c] = round($out[$k][$c] + $r[$c], 2);
        }
        ksort($out);
        return array_map(static fn(array $r): array => ['what' => implode(', ', array_keys($r['what']))] + $r, array_values($out));
    }

    public static function sum(array $rows): array
    {
        $t = ['taxable' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'igst' => 0.0, 'total' => 0.0];
        foreach ($rows as $r) foreach ($t as $k => $v) $t[$k] = round($v + $r[$k], 2);
        return $t + ['tax' => round($t['cgst'] + $t['sgst'] + $t['igst'], 2), 'count' => count($rows)];
    }
}
