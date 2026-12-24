<?php
declare(strict_types=1);

/**
 * GST return data for a month (AC-h): GSTR-1 (B2B, B2CL, B2CS, credit / debit notes, HSN, documents),
 * GSTR-3B (outward supplies, input tax credit, tax payable) and the purchase register.
 *
 * Nothing is stored: every figure is read from the documents themselves — dispatch invoices (their order
 * lines carry the tax rate), counter bills, credit and debit notes, supplier bills, expenses and vendor
 * debit notes. Tax of a document is the tax it was billed with (the invoice header); the lines only decide
 * how it is spread over rates and HSN codes, so the return always ties to the books.
 *
 * Rules (as filed):
 *   • Within the business's state the tax is CGST + SGST, to another state IGST (Gst::split).
 *   • A buyer with a GSTIN is B2B. Without one, an inter-state invoice above ₹1,00,000 is B2CL; everything
 *     else (all counter bills too) is B2CS, summed by place of supply and rate.
 *   • A note against a registered buyer is CDNR; against an unregistered buyer's B2CL invoice it is CDNUR;
 *     otherwise it adjusts B2CS (credit notes subtract, debit notes add).
 */
final class GstReturns
{
    public const B2CL_LIMIT = 100000.0;

    /** The invoice alias is i. These linked accounting documents duplicate POS turnover. */
    public const POS_BOOK_INVOICE = "((i.doc_type = 'sales' AND i.source_type = 'pos_bill'
        AND EXISTS (SELECT 1 FROM pos_bills pb WHERE pb.id = i.source_id))
        OR (i.doc_type = 'credit_note' AND i.source_type = 'sales_return'
        AND EXISTS (SELECT 1 FROM sales_returns sr WHERE sr.id = i.source_id AND sr.source_type = 'pos_bill')))";

    private const UQC = ['m' => 'MTR-METERS', 'pc' => 'PCS-PIECES', 'set' => 'SET-SETS'];

    /** @return array{0:string,1:string} first and last day of YYYY-MM */
    public static function range(?string $month): array
    {
        $month = $month ?: date('Y-m');
        if (!preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $month)) throw AppException::validation(['month' => 'Choose a month like 2026-04']);
        return [$month . '-01', date('Y-m-t', strtotime($month . '-01'))];
    }

    // ─────────────────────────────────────────────────────────────────────────────────────────
    // Outward supplies
    // ─────────────────────────────────────────────────────────────────────────────────────────

    /** Split $total over $weights in proportion, paise-exact (the remainder goes to the last). */
    public static function allocate(float $total, array $weights): array
    {
        $out = [];
        $sum = array_sum($weights);
        $left = round($total, 2);
        $keys = array_keys($weights);
        $last = end($keys);
        foreach ($weights as $k => $w) {
            if ($k === $last) { $out[$k] = round($left, 2); break; }
            $share = $sum > 0 ? round($total * $w / $sum, 2) : 0.0;
            $out[$k] = $share;
            $left -= $share;
        }
        return $out;
    }

    /** Tie line taxable / tax to the document's own totals. $lines: list of ['taxable'=>, 'tax'=>, ...]. */
    private static function tie(array $lines, float $taxable, float $tax): array
    {
        if (!$lines) return $lines;
        $t = self::allocate($taxable, array_map(fn($l) => max(0.0, $l['taxable']) ?: 0.0000001, $lines));
        $x = self::allocate($tax, array_map(fn($l) => max(0.0, $l['tax']) ?: ($tax > 0 ? 0.0000001 : 0.0), $lines));
        foreach ($lines as $i => &$l) { $l['taxable'] = $t[$i]; $l['tax'] = $x[$i]; }
        unset($l);
        return $lines;
    }

    private static function lineRow(?string $hsn, ?string $desc, ?string $uom, float $qty, float $rate, float $taxable, float $tax, ?string $type = null, ?string $category = null): array
    {
        return ['hsn' => (string)$hsn, 'desc' => (string)$desc, 'uqc' => self::UQC[$uom ?? 'pc'] ?? 'OTH-OTHERS', 'qty' => $qty, 'rate' => $rate, 'taxable' => $taxable, 'tax' => $tax,
                'group' => self::groupOf($type, $category, $uom), 'uom' => $uom ?? 'pc'];
    }

    /** The sales-sheet row a line falls in, as the shops write it: fabric by its kind (Shirting, Suiting), the rest as Pieces / Sets. */
    private static function groupOf(?string $type, ?string $category, ?string $uom): string
    {
        if ($type === 'fabric') return $category !== null && trim($category) !== '' ? ucwords(strtolower(trim($category))) : 'Fabric';
        return $uom === 'set' ? 'Sets' : 'Pieces';
    }

    /** Lines of a dispatch invoice, tax backed out the way the invoice was made (InvoiceService::forDispatch). */
    private static function dispatchLines(array $inv): array
    {
        $rows = Database::fetchAll(
            'SELECT dl.qty, dl.money_snapshot, sl.rate, sl.discount_pct, sl.tax_rate, sl.price_rule_id, sl.tax_included, it.hsn_code, it.name, it.uom, it.item_type, it.category
               FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
              WHERE dl.dispatch_id = ? ORDER BY dl.id', [$inv['source_id']]);
        $lines = [];
        foreach ($rows as $l) {
            $m = $l['money_snapshot'] ? json_decode($l['money_snapshot'], true, flags: JSON_THROW_ON_ERROR) : null;
            if ($m === null) {
                $included = $l['tax_included'] !== null ? (bool)$l['tax_included']
                    : ($l['price_rule_id'] ? (bool)Database::value('SELECT tax_included FROM price_rules WHERE id = ?', [$l['price_rule_id']]) : true);
                $disc = round((float)$l['qty'] * (float)$l['rate'] * (float)$l['discount_pct'] / 100, 2);
                $m = Pricing::line((float)$l['qty'], (float)$l['rate'], $disc, (float)$l['tax_rate'], $included);
            }
            $lines[] = self::lineRow($l['hsn_code'], $l['name'], $l['uom'], (float)$l['qty'], (float)($m['tax_rate'] ?? $l['tax_rate']), $m['taxable'], $m['tax'], $l['item_type'], $l['category']);
        }
        return self::tie($lines, (float)$inv['taxable'], (float)$inv['tax_amount']);
    }

    /** Lines of a credit note made from a sales return: the return value is GST-inclusive. */
    public static function returnLines(array $inv): array
    {
        $rows = Database::fetchAll(
            'SELECT x.qty, x.rate, x.credit_money_snapshot, COALESCE(sl.tax_rate, it.tax_rate, 0) AS tax_rate, it.hsn_code, it.name, it.uom, it.item_type, it.category
               FROM sales_return_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
               LEFT JOIN dispatch_lines dl ON dl.id = x.source_line_id LEFT JOIN sales_order_lines sl ON sl.id = dl.so_line_id
              WHERE x.return_id = ? ORDER BY x.id', [$inv['source_id']]);
        $lines = [];
        $value = 0.0;
        foreach ($rows as $l) {
            $snapshot = $l['credit_money_snapshot'] ? json_decode($l['credit_money_snapshot'], true, flags: JSON_THROW_ON_ERROR) : null;
            if ($snapshot) {
                $value += (float)$snapshot['total'];
                $lines[] = self::lineRow($l['hsn_code'], $l['name'], $l['uom'], (float)$l['qty'], (float)$snapshot['tax_rate'],
                    (float)$snapshot['taxable'], (float)$snapshot['tax'], $l['item_type'], $l['category']);
                continue;
            }
            $v = round((float)$l['qty'] * (float)$l['rate'], 2);
            $value += $v;
            $rate = (float)$l['tax_rate'];
            $taxable = $rate > 0 ? round($v * 100 / (100 + $rate), 2) : $v;
            $lines[] = self::lineRow($l['hsn_code'], $l['name'], $l['uom'], (float)$l['qty'], $rate, $taxable, round($v - $taxable, 2), $l['item_type'], $l['category']);
        }
        if (!$lines || $value <= 0) return [];
        $total = (float)$inv['total'];
        $taxableAll = array_sum(array_column($lines, 'taxable'));
        $taxAll = array_sum(array_column($lines, 'tax'));
        $f = $total / max(0.01, $taxableAll + $taxAll);
        return self::tie($lines, round($taxableAll * $f, 2), round($total - round($taxableAll * $f, 2), 2));
    }

    private static function fallbackLines(array $inv): array
    {
        $taxable = (float)$inv['taxable'];
        $tax = (float)$inv['tax_amount'];
        $rate = $inv['tax_rate'] !== null ? (float)$inv['tax_rate'] : ($taxable > 0 ? round($tax / $taxable * 100, 2) : 0.0);
        return [self::lineRow(null, (string)($inv['note_reason'] ?? 'Adjustment'), null, 0.0, $rate, $taxable, $tax) + ['no_hsn' => true]];
    }

    /**
     * Every outward document of the period as one record:
     *   kind invoice | note | pos | pos_return, sign +1 (supply) or -1 (credit note, return),
     *   pos (place of supply), registered, lines [hsn, desc, uqc, qty, rate, taxable, tax], rates [rate => [taxable, tax]].
     * @return array<int, array>
     */
    public static function outward(string $from, string $to): array
    {
        $out = [];
        $biz = Gst::businessState();
        $invoices = Database::fetchAll(
            "SELECT i.*, p.name AS party_name, p.gstin, p.state_code, p.gst_registration
               FROM invoices i LEFT JOIN parties p ON p.id = i.party_id
              WHERE i.invoice_date BETWEEN ? AND ? AND i.status <> 'cancelled' AND NOT " . self::POS_BOOK_INVOICE . ' ORDER BY i.invoice_date, i.id', [$from, $to]);
        foreach ($invoices as $inv) {
            $note = $inv['doc_type'] !== 'sales';
            $lines = match (true) {
                $inv['source_type'] === 'dispatch' => self::dispatchLines($inv),
                $inv['source_type'] === 'sales_return' => self::returnLines($inv),
                default => [],
            };
            if (!$lines) $lines = self::fallbackLines($inv);
            $ref = null;
            if ($inv['doc_type'] === 'credit_note' || $inv['doc_type'] === 'debit_note') {
                $ref = $inv['ref_invoice_id']
                    ? Database::fetch("SELECT i.id, COALESCE(b.bill_no, i.invoice_no) AS invoice_no,
                        COALESCE(DATE(b.billed_at), i.invoice_date) AS invoice_date, COALESCE(b.net_amount, i.total) AS total,
                        p.gstin, p.state_code, i.place_of_supply
                        FROM invoices i LEFT JOIN pos_bills b ON i.doc_type = 'sales' AND i.source_type = 'pos_bill' AND i.source_id = b.id
                        LEFT JOIN parties p ON p.id = COALESCE(b.party_id, i.party_id) WHERE i.id = ?", [$inv['ref_invoice_id']])
                    : ($inv['source_type'] === 'sales_return' ? Database::fetch(
                        "SELECT i.id, i.invoice_no, i.invoice_date, i.total, p.gstin, p.state_code, i.place_of_supply FROM sales_returns r JOIN invoices i ON i.source_type = 'dispatch' AND i.source_id = r.source_id AND i.doc_type = 'sales'
                           LEFT JOIN parties p ON p.id = i.party_id WHERE r.id = ? AND r.source_type = 'dispatch'", [$inv['source_id']]) : null);
            }
            $refPos = $ref ? ($ref['place_of_supply'] ?: Gst::placeOfSupply($ref['state_code'], $ref['gstin'])) : null;
            $pos = $inv['place_of_supply'] ?: ($refPos ?? Gst::placeOfSupply($inv['state_code'], $inv['gstin']));
            $out[] = [
                'kind' => $note ? 'note' : 'invoice', 'doc_type' => $inv['doc_type'], 'id' => (int)$inv['id'], 'no' => $inv['invoice_no'], 'date' => $inv['invoice_date'],
                'party_id' => $inv['party_id'] !== null ? (int)$inv['party_id'] : null, 'party_name' => $inv['party_name'] ?? 'Walk-in customer',
                'gstin' => strtoupper(trim((string)$inv['gstin'])), 'registration' => $inv['gst_registration'] ?? 'consumer', 'pos' => $pos,
                'value' => (float)$inv['total'], 'sign' => $inv['doc_type'] === 'credit_note' ? -1 : 1, 'lines' => $lines,
                'location_id' => $inv['location_id'] !== null ? (int)$inv['location_id'] : null,
                'ref' => $ref ? ['id' => (int)$ref['id'], 'no' => $ref['invoice_no'], 'date' => $ref['invoice_date'], 'value' => (float)$ref['total'],
                                 'pos' => $refPos] : null,
                'reason' => $inv['note_reason'],
            ];
        }

        // Counter bills (billed_at in the period, not void), tax backed out of each line's amount.
        $bills = [];
        foreach (Database::fetchAll(
            "SELECT b.id, b.bill_no, DATE(b.billed_at) AS bill_date, b.net_amount, b.subtotal, b.tax_amount, b.party_id, p.name AS party_name, p.gstin, p.state_code, p.gst_registration,
                    b.customer_name, b.customer_gstin, b.location_id, i.place_of_supply, pl.qty, pl.line_total, pl.tax_rate, it.hsn_code, it.name, it.uom, it.item_type, it.category
               FROM pos_bills b JOIN pos_bill_lines pl ON pl.bill_id = b.id JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id
               LEFT JOIN parties p ON p.id = b.party_id
               LEFT JOIN invoices i ON i.source_type = 'pos_bill' AND i.source_id = b.id AND i.doc_type = 'sales' AND i.party_id = b.party_id
              WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ? ORDER BY b.billed_at, b.id, pl.id", [$from, $to]) as $r) {
            $bills[(int)$r['id']]['head'] = $r;
            $bills[(int)$r['id']]['rows'][] = $r;
        }
        foreach ($bills as $id => $b) {
            $h = self::counterBuyer($b['head']);
            $f = (float)$h['subtotal'] > 0 ? (float)$h['net_amount'] / (float)$h['subtotal'] : 1.0;
            $lines = [];
            foreach ($b['rows'] as $r) {
                $v = round((float)$r['line_total'] * $f, 2);
                $rate = (float)$r['tax_rate'];
                $taxable = $rate > 0 ? round($v * 100 / (100 + $rate), 2) : $v;
                $lines[] = self::lineRow($r['hsn_code'], $r['name'], $r['uom'], (float)$r['qty'], $rate, $taxable, round($v - $taxable, 2), $r['item_type'], $r['category']);
            }
            $lines = self::tie($lines, round((float)$h['net_amount'] - (float)$h['tax_amount'], 2), (float)$h['tax_amount']);
            $out[] = [
                'kind' => 'pos', 'doc_type' => 'pos', 'id' => $id, 'no' => $h['bill_no'], 'date' => $h['bill_date'], 'party_id' => $h['party_id'] !== null ? (int)$h['party_id'] : null,
                'party_name' => $h['party_name'] ?? 'Counter sale', 'gstin' => strtoupper(trim((string)$h['gstin'])), 'registration' => $h['gst_registration'] ?? 'consumer',
                'pos' => $h['place_of_supply'] ?: Gst::placeOfSupply($h['state_code'], $h['gstin']), 'value' => (float)$h['net_amount'], 'sign' => 1, 'lines' => $lines, 'ref' => null, 'reason' => null,
                'location_id' => (int)$h['location_id'],
            ];
        }

        // Counter returns: goods taken back from a bill subtract from the B2C supplies.
        array_push($out, ...self::counterReturns($from, $to));

        foreach ($out as &$d) {
            $d['rates'] = [];
            foreach ($d['lines'] as $l) {
                $k = number_format($l['rate'], 2, '.', '');
                $d['rates'][$k]['taxable'] = round(($d['rates'][$k]['taxable'] ?? 0) + $l['taxable'], 2);
                $d['rates'][$k]['tax'] = round(($d['rates'][$k]['tax'] ?? 0) + $l['tax'], 2);
            }
            ksort($d['rates'], SORT_NUMERIC);
            $d['intra'] = $d['pos'] === $biz;
            $d['registered'] = $d['gstin'] !== '' && strlen($d['gstin']) === 15;
        }
        unset($d);
        return $out;
    }

    /** Counter returns are the tax documents. Cash, UPI, vouchers and receivable offsets are distinct allocations. */
    public static function counterReturns(string $from, string $to): array
    {
        $returns = [];
        foreach (Database::fetchAll(
            "SELECT r.id, r.return_no, r.return_date, r.location_id, r.refund_type, r.refund_amount, r.exchange_bill_id,
                    r.credit_note_id, r.offer_clawback, r.reason, m.cash_refund, m.upi_refund, m.account_offset, m.voucher_id, vch.amount AS voucher_value,
                    eb.exchange_credit AS exchange_value,
                    b.bill_no, DATE(b.billed_at) AS bill_date, b.net_amount, b.subtotal, b.party_id, p.name AS party_name,
                    p.code AS party_code, p.gstin, p.state_code, p.gst_registration, i.place_of_supply,
                    b.customer_name, b.customer_gstin, x.qty, x.rate, x.money_snapshot, pl.tax_rate, it.hsn_code, it.name, it.uom, it.item_type, it.category
               FROM sales_returns r JOIN pos_bills b ON b.id = r.source_id AND b.status <> 'void'
               JOIN sales_return_lines x ON x.return_id = r.id JOIN pos_bill_lines pl ON pl.id = x.source_line_id AND pl.bill_id = b.id
               JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
               LEFT JOIN parties p ON p.id = b.party_id LEFT JOIN pos_return_meta m ON m.return_id = r.id
               LEFT JOIN credit_vouchers vch ON vch.id = m.voucher_id
               LEFT JOIN invoices i ON i.source_type = 'pos_bill' AND i.source_id = b.id AND i.doc_type = 'sales' AND i.party_id = b.party_id
               LEFT JOIN pos_bills eb ON eb.id = r.exchange_bill_id AND eb.exchange_return_id = r.id AND eb.status <> 'void'
              WHERE r.source_type = 'pos_bill' AND r.return_date BETWEEN ? AND ?
                AND NOT (r.status = 'written_off' AND m.settle <=> 'none' AND COALESCE(r.notes,'') LIKE 'Undone: exchange bill % was voided (stock reversed, not written off)')
              ORDER BY r.id, x.id", [$from, $to]) as $r) {
            $returns[(int)$r['id']][] = $r;
        }
        $out = [];
        foreach ($returns as $id => $rows) {
            $h = self::counterBuyer($rows[0]);
            $factor = (float)$h['subtotal'] > 0 ? (float)$h['net_amount'] / (float)$h['subtotal'] : 1.0;
            $snapshots = array_map(fn($row) => $row['money_snapshot'] ? json_decode($row['money_snapshot'], true, flags: JSON_THROW_ON_ERROR) : null, $rows);
            $gross = array_map(fn($i, $r) => (float)($snapshots[$i]['total'] ?? round((float)$r['qty'] * (float)$r['rate'] * $factor, 2)), array_keys($rows), $rows);
            $value = max(0.0, round(array_sum($gross) - (float)$h['offer_clawback'], 2));
            $values = self::allocate($value, $gross);
            $lines = [];
            foreach ($rows as $i => $r) {
                $rate = (float)($snapshots[$i]['tax_rate'] ?? $r['tax_rate']);
                if ($snapshots[$i] && $gross[$i] > 0) $taxable = round($values[$i] - (float)$snapshots[$i]['tax'] * $values[$i] / $gross[$i], 2);
                else $taxable = $rate > 0 ? round($values[$i] * 100 / (100 + $rate), 2) : $values[$i];
                $lines[] = self::lineRow($r['hsn_code'], $r['name'], $r['uom'], (float)$r['qty'], $rate, $taxable,
                    round($values[$i] - $taxable, 2), $r['item_type'], $r['category']);
            }
            $pos = $h['place_of_supply'] ?: Gst::placeOfSupply($h['state_code'], $h['gstin']);
            $out[] = ['kind' => 'pos_return', 'doc_type' => 'credit_note', 'id' => $id, 'no' => $h['return_no'], 'date' => $h['return_date'],
                      'party_id' => $h['party_id'] === null ? null : (int)$h['party_id'], 'party_name' => $h['party_name'] ?? 'Counter return',
                      'gstin' => strtoupper(trim((string)$h['gstin'])), 'registration' => $h['gst_registration'] ?? 'consumer',
                      'pos' => $pos, 'value' => $value, 'sign' => -1, 'lines' => $lines, 'reason' => $h['reason'],
                      'ref' => ['no' => $h['bill_no'], 'date' => $h['bill_date'], 'value' => (float)$h['net_amount'], 'pos' => $pos],
                      'location_id' => $h['location_id'] === null ? null : (int)$h['location_id'], 'settlement' => $h];
        }
        return $out;
    }

    /** b2b | b2cl | b2cs for a supply, or for the invoice a note corrects. */
    private static function classOf(array $d): string
    {
        if ($d['registered']) return 'b2b';
        $value = $d['ref']['value'] ?? $d['value'];
        $pos = $d['ref']['pos'] ?? $d['pos'];
        return $pos !== Gst::businessState() && $value > self::B2CL_LIMIT ? 'b2cl' : 'b2cs';
    }

    /** A GSTIN entered on a counter bill applies to that sale and any return against it. */
    private static function counterBuyer(array $head): array
    {
        if (!$head['customer_gstin']) return $head;
        $head['gstin'] = $head['customer_gstin'];
        $head['place_of_supply'] = Gst::placeOfSupply(null, $head['gstin']);
        $head['party_name'] = $head['customer_name'] ?: $head['party_name'];
        return $head;
    }

    private static function taxHeads(float $tax, string $pos): array
    {
        $s = Gst::split($tax, $pos);
        return ['igst' => $s['igst'], 'cgst' => $s['cgst'], 'sgst' => $s['sgst']];
    }

    private static function sum(array $rows, array $keys): array
    {
        $t = [];
        foreach ($keys as $k) $t[$k] = round(array_sum(array_map(fn($r) => (float)($r[$k] ?? 0), $rows)), 2);
        return $t;
    }

    // ─────────────────────────────────────────────────────────────────────────────────────────
    // GSTR-1
    // ─────────────────────────────────────────────────────────────────────────────────────────

    public static function gstr1(string $month): array
    {
        [$from, $to] = self::range($month);
        $supplies = self::outward($from, $to);
        $b2b = $b2cl = $cdnr = $cdnur = [];
        $b2csMap = [];
        $hsnMap = [];
        $warnings = [];
        $biz = Gst::businessState();

        foreach ($supplies as $d) {
            $cls = self::classOf($d);
            $isNote = in_array($d['kind'], ['note', 'pos_return'], true);
            if ($d['kind'] === 'invoice' || $d['kind'] === 'pos') {
                if ($d['registered'] && !Gst::validGstin($d['gstin'])) $warnings[] = ['level' => 'warn', 'doc' => $d['no'], 'message' => "{$d['no']}: the GSTIN {$d['gstin']} of {$d['party_name']} is not valid — the portal will reject it."];
                if (!$d['registered'] && in_array($d['registration'], ['regular', 'composition', 'sez'], true)) {
                    $warnings[] = ['level' => 'warn', 'doc' => $d['no'], 'message' => "{$d['no']}: {$d['party_name']} is marked as registered but has no GSTIN — it is shown as a consumer sale."];
                }
            }
            foreach ($d['rates'] as $rate => $g) {
                $heads = self::taxHeads($g['tax'], $d['pos']);
                $row = ['gstin' => $d['gstin'], 'party_name' => $d['party_name'], 'doc_no' => $d['no'], 'doc_date' => $d['date'], 'doc_value' => $d['value'],
                        'pos' => $d['pos'], 'place_of_supply' => Gst::stateLabel($d['pos']), 'reverse_charge' => 'N', 'rate' => (float)$rate, 'taxable' => $g['taxable'], 'cess' => 0.0] + $heads;
                if ($cls === 'b2cs' && ($d['kind'] === 'invoice' || $d['kind'] === 'pos' || $d['kind'] === 'pos_return' || $isNote)) {
                    $k = $d['pos'] . '|' . $rate;
                    $s = $d['sign'];
                    $b2csMap[$k] ??= ['pos' => $d['pos'], 'place_of_supply' => Gst::stateLabel($d['pos']), 'rate' => (float)$rate, 'taxable' => 0.0, 'igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'cess' => 0.0, 'type' => 'OE', 'bills' => 0];
                    $b2csMap[$k]['taxable'] += $s * $g['taxable'];
                    foreach (['igst', 'cgst', 'sgst'] as $h) $b2csMap[$k][$h] += $s * $heads[$h];
                    continue;
                }
                if (in_array($d['kind'], ['invoice', 'pos'], true) && $cls === 'b2b') {
                    $sez = $d['registration'] === 'sez';
                    $b2b[] = $row + ['invoice_type' => $sez ? ($g['tax'] > 0 ? 'SEZ supplies with payment' : 'SEZ supplies without payment') : 'Regular B2B', 'ecommerce_gstin' => '', 'applicable_pct' => ''];
                } elseif (in_array($d['kind'], ['invoice', 'pos'], true) && $cls === 'b2cl') {
                    $b2cl[] = $row + ['ecommerce_gstin' => '', 'applicable_pct' => ''];
                } elseif ($isNote) {
                    $ref = $d['ref'];
                    $noteRow = $row + ['note_type' => $d['doc_type'] === 'credit_note' ? 'C' : 'D', 'note_supply_type' => 'Regular B2B', 'applicable_pct' => '',
                                       'ref_no' => $ref['no'] ?? '', 'ref_date' => $ref['date'] ?? null, 'reason' => $d['reason']];
                    if ($cls === 'b2b') $cdnr[] = $noteRow;
                    else $cdnur[] = $noteRow + ['urtype' => 'B2CL'];
                }
            }
            if ($isNote && $cls === 'b2b' && !$d['ref']) {
                $warnings[] = ['level' => 'info', 'doc' => $d['no'], 'message' => "{$d['no']}: no original invoice is linked — the portal wants the invoice number the note corrects."];
            }
            // HSN: goods lines only (a rate-difference note has no goods).
            foreach ($d['lines'] as $l) {
                if (!empty($l['no_hsn'])) continue;
                if ($l['hsn'] === '' && $d['sign'] > 0) $warnings[] = ['level' => 'warn', 'doc' => $l['desc'], 'message' => "{$l['desc']} has no HSN code — set it on the item."];
                $k = $l['hsn'] . '|' . $l['uqc'] . '|' . number_format($l['rate'], 2, '.', '');
                $heads = self::taxHeads($l['tax'], $d['pos']);
                $s = $d['sign'];
                $hsnMap[$k] ??= ['hsn' => $l['hsn'], 'description' => $l['desc'], 'uqc' => $l['uqc'], 'qty' => 0.0, 'total_value' => 0.0, 'taxable' => 0.0, 'igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'cess' => 0.0, 'rate' => $l['rate']];
                $hsnMap[$k]['qty'] += $s * $l['qty'];
                $hsnMap[$k]['taxable'] += $s * $l['taxable'];
                $hsnMap[$k]['total_value'] += $s * ($l['taxable'] + $l['tax']);
                foreach (['igst', 'cgst', 'sgst'] as $h) $hsnMap[$k][$h] += $s * $heads[$h];
            }
        }
        // Count B2CS documents per row for the screen.
        foreach ($supplies as $d) {
            if (self::classOf($d) !== 'b2cs') continue;
            foreach (array_keys($d['rates']) as $rate) { $k = $d['pos'] . '|' . $rate; if (isset($b2csMap[$k])) $b2csMap[$k]['bills']++; }
        }
        $b2cs = array_values($b2csMap);
        usort($b2cs, fn($a, $b) => [$a['pos'], $a['rate']] <=> [$b['pos'], $b['rate']]);
        $hsn = array_values($hsnMap);
        usort($hsn, fn($a, $b) => [$a['hsn'], $a['rate']] <=> [$b['hsn'], $b['rate']]);
        $tidy = function (array $rows): array {
            foreach ($rows as &$r) foreach ($r as $k => $v) if (is_float($v)) $r[$k] = round($v, $k === 'qty' ? 3 : 2);
            return $rows;
        };
        $b2cs = $tidy($b2cs);
        $hsn = $tidy($hsn);

        $keys = ['taxable', 'igst', 'cgst', 'sgst'];
        $docCount = fn(array $rows) => count(array_unique(array_column($rows, 'doc_no')));
        $counterReturnNos = array_column(array_filter($supplies, fn($d) => $d['kind'] === 'pos_return'), 'no');
        $docs = self::documentSeries($from, $to, $counterReturnNos);
        $sections = [
            'b2b' => ['rows' => $b2b, 'totals' => self::sum($b2b, $keys) + ['documents' => $docCount($b2b)]],
            'b2cl' => ['rows' => $b2cl, 'totals' => self::sum($b2cl, $keys) + ['documents' => $docCount($b2cl)]],
            'b2cs' => ['rows' => $b2cs, 'totals' => self::sum($b2cs, $keys) + ['documents' => array_sum(array_column($b2cs, 'bills'))]],
            'cdnr' => ['rows' => $cdnr, 'totals' => self::sum($cdnr, $keys) + ['documents' => $docCount($cdnr)]],
            'cdnur' => ['rows' => $cdnur, 'totals' => self::sum($cdnur, $keys) + ['documents' => $docCount($cdnur)]],
            'hsn' => ['rows' => $hsn, 'totals' => ['qty' => round(array_sum(array_column($hsn, 'qty')), 3)] + self::sum($hsn, ['total_value', 'taxable', 'igst', 'cgst', 'sgst'])],
            'docs' => ['rows' => $docs, 'totals' => ['total' => array_sum(array_column($docs, 'total')), 'cancelled' => array_sum(array_column($docs, 'cancelled'))]],
        ];
        // Net tax of the month: supplies less credit notes and returns, plus debit notes.
        $net = ['taxable' => 0.0, 'igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0];
        foreach ($supplies as $d) foreach ($d['rates'] as $g) {
            $h = self::taxHeads($g['tax'], $d['pos']);
            $net['taxable'] += $d['sign'] * $g['taxable'];
            foreach (['igst', 'cgst', 'sgst'] as $k) $net[$k] += $d['sign'] * $h[$k];
        }
        $net = array_map(fn($v) => round($v, 2), $net);
        $seen = [];
        $warnings = array_values(array_filter($warnings, function ($w) use (&$seen) { $k = $w['message']; if (isset($seen[$k])) return false; return $seen[$k] = true; }));
        return ['month' => substr($from, 0, 7), 'from' => $from, 'to' => $to, 'business_state' => $biz, 'b2cl_limit' => self::B2CL_LIMIT,
                'sections' => $sections, 'net' => $net + ['tax' => round($net['igst'] + $net['cgst'] + $net['sgst'], 2)], 'warnings' => $warnings];
    }

    // ─────────────────────────────────────────────────────────────────────────────────────────
    // Sales by shop — the month's sales sheet each shop gives the auditor
    // ─────────────────────────────────────────────────────────────────────────────────────────

    /**
     * One table per shop, as the shops keep it in Excel ("Details of sales during the month"):
     * a registered buyer's invoice on its own rows (date, invoice no., buyer, GSTIN), the counter and other
     * consumer sales in one "Consumer sales" row per kind (Shirting, Suiting, Pieces), HSN and GST rate.
     * Returns and credit notes are taken off the rows they belong to; the totals tie to GSTR-1.
     */
    public static function salesByShop(string $month): array
    {
        [$from, $to] = self::range($month);
        $names = [];
        foreach (Database::fetchAll('SELECT id, name FROM locations') as $l) $names[(int)$l['id']] = $l['name'];
        $shops = [];
        foreach (self::outward($from, $to) as $d) {
            $loc = $d['location_id'] ?? null;
            $key = $loc ?? 0;
            $shops[$key] ??= ['location_id' => $loc, 'location' => $loc !== null ? ($names[$loc] ?? "Location #$loc") : 'No shop recorded', 'rows' => []];
            $b2b = $d['registered'];
            $s = $d['sign'];
            foreach ($d['lines'] as $l) {
                $heads = self::taxHeads($l['tax'], $d['pos']);
                $rate = number_format($l['rate'], 2, '.', '');
                $k = $b2b ? "b2b|{$d['kind']}|{$d['id']}|{$l['hsn']}|$rate" : "b2c|{$l['group']}|{$l['hsn']}|$rate|{$l['uom']}";
                $shops[$key]['rows'][$k] ??= [
                    'kind' => $b2b ? 'b2b' : 'consumer',
                    'date' => $b2b ? $d['date'] : null, 'doc_no' => $b2b ? $d['no'] : null,
                    'buyer' => $b2b ? $d['party_name'] : 'Consumer sales', 'gstin' => $b2b ? $d['gstin'] : '',
                    'description' => $b2b ? $l['desc'] : $l['group'], 'hsn' => $l['hsn'], 'uom' => $l['uom'], 'rate' => (float)$rate,
                    'qty' => 0.0, 'taxable' => 0.0, 'sgst' => 0.0, 'cgst' => 0.0, 'igst' => 0.0, 'total' => 0.0, 'note' => $b2b && in_array($d['doc_type'], ['credit_note', 'debit_note'], true),
                ];
                $r = &$shops[$key]['rows'][$k];
                if ($b2b && $r['description'] !== $l['desc'] && !str_ends_with($r['description'], '…')) $r['description'] .= ' …';
                $r['qty'] += $s * $l['qty'];
                $r['taxable'] += $s * $l['taxable'];
                foreach (['sgst', 'cgst', 'igst'] as $h) $r[$h] += $s * $heads[$h];
                $r['total'] += $s * ($l['taxable'] + $l['tax']);
                unset($r);
            }
        }
        $keys = ['taxable', 'sgst', 'cgst', 'igst', 'total'];
        $out = [];
        foreach ($shops as $shop) {
            $rows = array_values(array_filter($shop['rows'], fn($r) => abs($r['taxable']) > 0.004 || abs($r['qty']) > 0.0004));
            foreach ($rows as &$r) foreach (['qty' => 3, 'taxable' => 2, 'sgst' => 2, 'cgst' => 2, 'igst' => 2, 'total' => 2] as $f => $dp) $r[$f] = round($r[$f], $dp);
            unset($r);
            // Registered buyers first, by date and invoice; then the consumer rows by kind, HSN and rate.
            usort($rows, fn($a, $b) => [$a['kind'] === 'consumer', $a['date'] ?? '', $a['doc_no'] ?? '', $a['description'], $a['hsn'], $a['rate']]
                                    <=> [$b['kind'] === 'consumer', $b['date'] ?? '', $b['doc_no'] ?? '', $b['description'], $b['hsn'], $b['rate']]);
            if (!$rows) continue;
            $out[] = ['location_id' => $shop['location_id'], 'location' => $shop['location'], 'rows' => $rows, 'totals' => self::sum($rows, $keys)];
        }
        usort($out, fn($a, $b) => [$a['location_id'] === null, $a['location']] <=> [$b['location_id'] === null, $b['location']]);
        $all = array_merge(...array_map(fn($x) => $x['rows'], $out ?: [['rows' => []]]));
        return ['month' => substr($from, 0, 7), 'from' => $from, 'to' => $to, 'business' => (string)(Settings::get('business_legal_name') ?: Settings::get('business_name', '')),
                'shops' => $out, 'totals' => self::sum($all, $keys)];
    }

    /** Table 13: the document series issued in the period. */
    private static function documentSeries(string $from, string $to, array $counterReturnNos): array
    {
        $rows = [];
        $names = ['sales' => 'Invoices for outward supply', 'credit_note' => 'Credit Note', 'debit_note' => 'Debit Note'];
        foreach (Database::fetchAll(
            "SELECT doc_type, MIN(invoice_no) AS first_no, MAX(invoice_no) AS last_no, COUNT(*) AS total, SUM(status = 'cancelled') AS cancelled
               FROM invoices i WHERE invoice_date BETWEEN ? AND ? AND NOT " . self::POS_BOOK_INVOICE . " GROUP BY doc_type ORDER BY FIELD(doc_type, 'sales', 'debit_note', 'credit_note')", [$from, $to]) as $r) {
            $rows[] = ['nature' => $names[$r['doc_type']] ?? $r['doc_type'], 'from' => $r['first_no'], 'to' => $r['last_no'], 'total' => (int)$r['total'], 'cancelled' => (int)$r['cancelled']];
        }
        foreach (Database::fetchAll(
            "SELECT d.receipt_prefix AS series, MIN(b.bill_no) AS first_no, MAX(b.bill_no) AS last_no, COUNT(*) AS total, SUM(b.status = 'void') AS cancelled
               FROM pos_bills b JOIN pos_devices d ON d.id = b.device_id WHERE DATE(b.billed_at) BETWEEN ? AND ? GROUP BY d.id, d.receipt_prefix ORDER BY d.receipt_prefix", [$from, $to]) as $r) {
            $rows[] = ['nature' => 'Invoices for outward supply (counter ' . $r['series'] . ')', 'from' => $r['first_no'], 'to' => $r['last_no'], 'total' => (int)$r['total'], 'cancelled' => (int)$r['cancelled']];
        }
        if ($counterReturnNos) $rows[] = ['nature' => 'Credit Note (counter returns)', 'from' => min($counterReturnNos),
            'to' => max($counterReturnNos), 'total' => count($counterReturnNos), 'cancelled' => 0];
        return $rows;
    }

    /** Calculate period reversals against the exact source bill, consuming older notes first. */
    public static function vendorNoteItc(string $from, string $to): array
    {
        $notes = Database::fetchAll(
            "SELECT d.id, d.dn_no, d.dn_date, d.purchase_return_id, d.taxable, d.tax_amount, d.total, d.place_of_supply, p.name, p.gstin, p.state_code,
                    b.id AS bill_id, b.bill_no, b.bill_date, b.itc_eligible, b.tax_amount AS bill_tax,
                    EXISTS (SELECT 1 FROM supplier_bill_receipt_lines m WHERE m.bill_id = b.id) AS has_receipt_matches,
                    COALESCE((SELECT SUM(GREATEST(l.tax_amount,0)) FROM debit_note_lines l WHERE l.debit_note_id = d.id),0) AS line_tax
               FROM debit_notes d JOIN parties p ON p.id = d.supplier_id
               LEFT JOIN supplier_bills b ON b.id = d.bill_id AND b.supplier_id = d.supplier_id AND b.status <> 'cancelled' AND b.bill_date <= d.dn_date
              WHERE d.dn_date <= ? AND d.status <> 'cancelled' AND (d.dn_date >= ? OR d.bill_id IN
                (SELECT n.bill_id FROM debit_notes n WHERE n.dn_date BETWEEN ? AND ? AND n.status <> 'cancelled'))
              ORDER BY d.dn_date, d.id", [$to, $from, $from, $to]);
        $out = $used = $usedReceiptTax = [];
        foreach ($notes as $d) {
            $bill = $d['bill_id'];
            $tax = (float)$d['tax_amount'];
            $reversed = 0.0;
            $review = null;
            $pos = Gst::placeOfSupply($d['state_code'], $d['gstin']);
            if ($tax > 0) {
                if (!$bill) $review = 'Link the debit note to the original eligible supplier bill.';
                elseif (!(int)$d['itc_eligible'] || (float)$d['bill_tax'] <= 0) $review = null;
                elseif (trim((string)$d['gstin']) === '') $review = 'Verify the original credit and supplier GSTIN.';
                elseif ($d['place_of_supply'] && $d['place_of_supply'] !== $pos) $review = 'Check the debit note tax head against the source bill.';
                else {
                    $remaining = max(0.0, round((float)$d['bill_tax'] - ($used[$bill] ?? 0.0), 2));
                    $reversed = round(min($tax, (float)$d['line_tax'], $remaining), 2);
                    if ($reversed > 0 && $d['purchase_return_id'] && $d['has_receipt_matches']) {
                        $reversed = self::returnLineCredit((int)$bill, (int)$d['purchase_return_id'], $reversed, $usedReceiptTax);
                    }
                    $used[$bill] = ($used[$bill] ?? 0.0) + $reversed;
                    if ($reversed < $tax) $review = 'Verify the remaining debit-note tax against source lines and unused bill credit.';
                }
            }
            if ($d['dn_date'] >= $from) $out[(int)$d['id']] = $d + ['itc_reversal' => self::taxHeads($reversed, $pos), 'itc_review' => $review];
        }
        return $out;
    }

    private static function returnLineCredit(int $bill, int $return, float $limit, array &$usedReceiptTax): float
    {
        $total = 0.0;
        $matches = Database::fetchAll(
            'SELECT r.grn_line_id, r.qty, r.rate, r.tax_rate, m.qty AS billed_qty, m.tax_amount AS billed_tax
             FROM purchase_return_lines r JOIN supplier_bill_receipt_lines m ON m.grn_line_id = r.grn_line_id AND m.bill_id = ?
             WHERE r.return_id = ? AND m.qty > 0 ORDER BY r.id', [$bill, $return]);
        foreach ($matches as $line) {
            $key = $bill . ':' . $line['grn_line_id'];
            $available = max(0.0, round((float)$line['billed_tax'] - ($usedReceiptTax[$key] ?? 0.0), 2));
            $sourceTax = round((float)$line['billed_tax'] * min(1.0, (float)$line['qty'] / (float)$line['billed_qty']), 2);
            $noteTax = round((float)$line['qty'] * (float)$line['rate'] * (float)$line['tax_rate'] / 100, 2);
            $claim = max(0.0, min($available, $sourceTax, $noteTax, round($limit - $total, 2)));
            $usedReceiptTax[$key] = ($usedReceiptTax[$key] ?? 0.0) + $claim;
            $total = round($total + $claim, 2);
        }
        return $total;
    }

    // ─────────────────────────────────────────────────────────────────────────────────────────
    // Purchases and input tax credit
    // ─────────────────────────────────────────────────────────────────────────────────────────

    /**
     * The month's purchases with GST: supplier bills and expenses (ITC), vendor debit notes (reversal).
     * @return array{rows:array, totals:array, warnings:array}
     */
    public static function purchaseRegister(string $month): array
    {
        [$from, $to] = self::range($month);
        $rows = [];
        $warnings = [];
        $biz = Gst::businessState();
        $heads = function (float $tax, ?string $stateCode, ?string $gstin) use ($biz): array {
            $pos = Gst::stateOf($stateCode, $gstin) ?? $biz;
            // For a purchase the supplier's state decides: same state → CGST + SGST, else IGST.
            return self::taxHeads($tax, $pos === $biz ? $biz : $pos);
        };
        foreach (Database::fetchAll(
            "SELECT b.id, b.bill_no, b.bill_date, b.bill_type, b.taxable, b.tax_amount, b.freight, b.total, b.itc_eligible, p.id AS party_id, p.name, p.gstin, p.state_code, p.gst_registration
               FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id WHERE b.bill_date BETWEEN ? AND ? AND b.status <> 'cancelled' ORDER BY b.bill_date, b.id", [$from, $to]) as $b) {
            $tax = (float)$b['tax_amount'];
            $gstin = strtoupper(trim((string)$b['gstin']));
            $eligible = (bool)(int)$b['itc_eligible'] && $tax > 0 && $gstin !== '';
            if ($tax > 0 && $gstin === '') $warnings[] = ['level' => 'warn', 'message' => "Bill {$b['bill_no']} from {$b['name']} charges GST but the supplier has no GSTIN — the credit cannot be claimed."];
            if ($gstin !== '' && !Gst::validGstin($gstin)) $warnings[] = ['level' => 'warn', 'message' => "Supplier {$b['name']} has an invalid GSTIN ({$gstin})."];
            $h = $heads($tax, $b['state_code'], $gstin);
            $rows[] = ['kind' => 'bill', 'doc_id' => (int)$b['id'], 'doc_no' => $b['bill_no'], 'doc_date' => $b['bill_date'], 'party_name' => $b['name'], 'gstin' => $gstin, 'bill_type' => $b['bill_type'],
                       'taxable' => (float)$b['taxable'] + (float)$b['freight'], 'total' => (float)$b['total'], 'eligible' => $eligible, 'sign' => 1] + $h;
        }
        foreach (Database::fetchAll(
            "SELECT e.id, e.exp_no, e.expense_date, e.taxable, e.tax_amount, e.total, e.vendor_name, e.vendor_gstin, e.itc_eligible, e.bill_no, c.name AS category
               FROM expenses e JOIN expense_categories c ON c.id = e.category_id WHERE e.expense_date BETWEEN ? AND ? AND e.status = 'posted' AND e.tax_amount > 0 ORDER BY e.expense_date, e.id", [$from, $to]) as $e) {
            $gstin = strtoupper(trim((string)$e['vendor_gstin']));
            $tax = (float)$e['tax_amount'];
            $eligible = (bool)(int)$e['itc_eligible'] && $gstin !== '';
            if ((bool)(int)$e['itc_eligible'] && $gstin === '') $warnings[] = ['level' => 'warn', 'message' => "Expense {$e['exp_no']} has GST of " . number_format($tax, 2) . " but no supplier GSTIN — the credit is not claimed."];
            $rows[] = ['kind' => 'expense', 'doc_id' => (int)$e['id'], 'doc_no' => $e['bill_no'] ?: $e['exp_no'], 'doc_date' => $e['expense_date'], 'party_name' => $e['vendor_name'] ?: $e['category'], 'gstin' => $gstin, 'bill_type' => 'expense',
                       'taxable' => (float)$e['taxable'], 'total' => (float)$e['total'], 'eligible' => $eligible, 'sign' => 1] + $heads($tax, null, $gstin);
        }
        foreach (self::vendorNoteItc($from, $to) as $d) {
            $gstin = strtoupper(trim((string)$d['gstin']));
            $h = $heads((float)$d['tax_amount'], $d['state_code'], $gstin);
            if ($d['itc_review']) $warnings[] = ['level' => 'warn', 'doc' => $d['dn_no'], 'message' => $d['dn_no'] . ': ' . $d['itc_review']];
            $rows[] = ['kind' => 'debit_note', 'doc_id' => (int)$d['id'], 'doc_no' => $d['dn_no'], 'doc_date' => $d['dn_date'], 'party_name' => $d['name'], 'gstin' => $gstin, 'bill_type' => 'debit_note',
                       'taxable' => (float)$d['taxable'], 'total' => (float)$d['total'], 'eligible' => array_sum($d['itc_reversal']) > 0, 'sign' => -1,
                       'source_bill_no' => $d['bill_no'], 'itc_reversal' => $d['itc_reversal'], 'itc_review' => $d['itc_review']] + $h;
        }
        $itc = ['igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0];
        $blocked = $itc;
        $reversal = $itc;
        foreach ($rows as $r) {
            foreach ($itc as $k => $_) {
                if ($r['kind'] === 'debit_note') $reversal[$k] += $r['itc_reversal'][$k];
                elseif ($r['eligible']) $itc[$k] += $r[$k];
                else $blocked[$k] += $r[$k];
            }
        }
        $seen = [];
        $warnings = array_values(array_filter($warnings, function ($w) use (&$seen) { if (isset($seen[$w['message']])) return false; return $seen[$w['message']] = true; }));
        $round = fn(array $a) => array_map(fn($v) => round($v, 2), $a);
        return ['month' => substr($from, 0, 7), 'rows' => $rows,
                'totals' => ['itc' => $round($itc), 'reversal' => $round($reversal), 'blocked' => $round($blocked), 'taxable' => round(array_sum(array_map(fn($r) => $r['sign'] * $r['taxable'], $rows)), 2)],
                'warnings' => $warnings];
    }

    // ─────────────────────────────────────────────────────────────────────────────────────────
    // GSTR-3B
    // ─────────────────────────────────────────────────────────────────────────────────────────

    public static function gstr3b(string $month): array
    {
        [$from, $to] = self::range($month);
        $supplies = self::outward($from, $to);
        $a = ['taxable' => 0.0, 'igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'cess' => 0.0];
        $nil = ['taxable' => 0.0];
        $unreg = [];
        foreach ($supplies as $d) {
            foreach ($d['rates'] as $rate => $g) {
                if ((float)$rate <= 0) { $nil['taxable'] += $d['sign'] * $g['taxable']; continue; }
                $h = self::taxHeads($g['tax'], $d['pos']);
                $a['taxable'] += $d['sign'] * $g['taxable'];
                foreach (['igst', 'cgst', 'sgst'] as $k) $a[$k] += $d['sign'] * $h[$k];
                if (!$d['registered'] && !$d['intra']) {
                    $unreg[$d['pos']]['pos'] = $d['pos'];
                    $unreg[$d['pos']]['place_of_supply'] = Gst::stateLabel($d['pos']);
                    $unreg[$d['pos']]['taxable'] = ($unreg[$d['pos']]['taxable'] ?? 0) + $d['sign'] * $g['taxable'];
                    $unreg[$d['pos']]['igst'] = ($unreg[$d['pos']]['igst'] ?? 0) + $d['sign'] * $h['igst'];
                }
            }
        }
        $round = fn(array $x) => array_map(fn($v) => round($v, 2), $x);
        $a = $round($a);
        $nil = $round($nil);
        $unreg = array_values(array_map(fn($u) => ['pos' => (string)$u['pos'], 'place_of_supply' => $u['place_of_supply'], 'taxable' => round($u['taxable'], 2), 'igst' => round($u['igst'], 2)], $unreg));
        $pr = self::purchaseRegister($month);
        $itc = $pr['totals']['itc'];
        $rev = $pr['totals']['reversal'];
        $net = ['igst' => round($itc['igst'] - $rev['igst'], 2), 'cgst' => round($itc['cgst'] - $rev['cgst'], 2), 'sgst' => round($itc['sgst'] - $rev['sgst'], 2)];
        $inputs = self::worksheetInputs($from);
        $available = $net;
        foreach ($inputs as $head => $input) {
            if ($input['approved_at'] !== null) $available[$head] = round($available[$head] + $input['approved_opening_itc'] + $input['approved_adjustment'], 2);
        }

        // 6.1 — set off the credit: IGST credit against IGST, CGST, SGST; CGST / SGST credit against their own head, then IGST.
        $liab = ['igst' => max(0, $a['igst']), 'cgst' => max(0, $a['cgst']), 'sgst' => max(0, $a['sgst'])];
        $cr = array_map(fn($v) => max(0.0, $v), $available);
        $used = ['igst' => ['igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0], 'cgst' => ['igst' => 0.0, 'cgst' => 0.0], 'sgst' => ['igst' => 0.0, 'sgst' => 0.0]];
        foreach (['igst', 'cgst', 'sgst'] as $to2) { $t = min($cr['igst'], $liab[$to2]); $used['igst'][$to2] = $t; $cr['igst'] -= $t; $liab[$to2] -= $t; }
        foreach (['cgst' => ['cgst', 'igst'], 'sgst' => ['sgst', 'igst']] as $head => $targets) {
            foreach ($targets as $to2) { $t = min($cr[$head], $liab[$to2]); $used[$head][$to2] = ($used[$head][$to2] ?? 0) + $t; $cr[$head] -= $t; $liab[$to2] -= $t; }
        }
        $payable = $round($liab);
        return [
            'month' => substr($from, 0, 7), 'from' => $from, 'to' => $to,
            'outward' => ['a_taxable' => $a, 'b_zero_rated' => ['taxable' => 0.0, 'igst' => 0.0], 'c_nil_exempt' => $nil, 'd_reverse_charge' => ['taxable' => 0.0, 'igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0], 'e_non_gst' => ['taxable' => 0.0]],
            'inter_state_unregistered' => $unreg,
            'itc' => ['a5_all_other' => $itc, 'b2_reversed_others' => $rev, 'c_net' => $net, 'd_ineligible' => $pr['totals']['blocked']],
            'worksheet' => ['inputs' => (object)$inputs, 'document_itc' => $net, 'adjusted_itc' => $available,
                'pending_review' => count(array_filter($inputs, fn($input) => $input['pending']))],
            'tax_payable' => ['liability' => $round(['igst' => max(0, $a['igst']), 'cgst' => max(0, $a['cgst']), 'sgst' => max(0, $a['sgst'])]), 'itc_used' => array_map(fn($m) => $round($m), $used), 'cash' => $payable,
                              'cash_total' => round(array_sum($payable), 2), 'itc_carried' => $round($cr)],
            'output_tax' => round($a['igst'] + $a['cgst'] + $a['sgst'], 2), 'input_tax' => round($net['igst'] + $net['cgst'] + $net['sgst'], 2),
            'warnings' => $pr['warnings'],
        ];
    }

    public static function worksheetInputs(string $from): array
    {
        $rows = Database::fetchAll(
            'SELECT g.*, u.name AS entered_by_name, a.name AS approved_by_name FROM gst_worksheet_inputs g
             LEFT JOIN users u ON u.user_id = g.entered_by LEFT JOIN users a ON a.user_id = g.approved_by
             WHERE g.period = ? AND g.version > 0', [$from]);
        $rows = Cast::rows($rows, ['opening_itc', 'adjustment', 'approved_opening_itc', 'approved_adjustment'], [], ['version', 'entered_by', 'approved_by', 'approved_version']);
        foreach ($rows as &$row) $row['pending'] = $row['version'] !== $row['approved_version'];
        unset($row);
        return array_column($rows, null, 'tax_head');
    }

    // ─────────────────────────────────────────────────────────────────────────────────────────
    // Offline-tool CSV layouts
    // ─────────────────────────────────────────────────────────────────────────────────────────

    /** Column layouts of the GST offline tool's CSV templates: [header, row key]. */
    public const TOOL_COLUMNS = [
        'b2b' => [['GSTIN/UIN of Recipient', 'gstin'], ['Receiver Name', 'party_name'], ['Invoice Number', 'doc_no'], ['Invoice date', 'doc_date'], ['Invoice Value', 'doc_value'],
                  ['Place Of Supply', 'place_of_supply'], ['Reverse Charge', 'reverse_charge'], ['Applicable % of Tax Rate', 'applicable_pct'], ['Invoice Type', 'invoice_type'],
                  ['E-Commerce GSTIN', 'ecommerce_gstin'], ['Rate', 'rate'], ['Taxable Value', 'taxable'], ['Cess Amount', 'cess']],
        'b2cl' => [['Invoice Number', 'doc_no'], ['Invoice date', 'doc_date'], ['Invoice Value', 'doc_value'], ['Place Of Supply', 'place_of_supply'], ['Applicable % of Tax Rate', 'applicable_pct'],
                   ['Rate', 'rate'], ['Taxable Value', 'taxable'], ['Cess Amount', 'cess'], ['E-Commerce GSTIN', 'ecommerce_gstin']],
        'b2cs' => [['Type', 'type'], ['Place Of Supply', 'place_of_supply'], ['Applicable % of Tax Rate', 'applicable_pct'], ['Rate', 'rate'], ['Taxable Value', 'taxable'], ['Cess Amount', 'cess'], ['E-Commerce GSTIN', 'ecommerce_gstin']],
        'cdnr' => [['GSTIN/UIN of Recipient', 'gstin'], ['Receiver Name', 'party_name'], ['Note Number', 'doc_no'], ['Note Date', 'doc_date'], ['Note Type', 'note_type'], ['Place Of Supply', 'place_of_supply'],
                   ['Reverse Charge', 'reverse_charge'], ['Note Supply Type', 'note_supply_type'], ['Note Value', 'doc_value'], ['Applicable % of Tax Rate', 'applicable_pct'], ['Rate', 'rate'], ['Taxable Value', 'taxable'], ['Cess Amount', 'cess']],
        'cdnur' => [['UR Type', 'urtype'], ['Note Number', 'doc_no'], ['Note Date', 'doc_date'], ['Note Type', 'note_type'], ['Place Of Supply', 'place_of_supply'], ['Note Value', 'doc_value'],
                    ['Applicable % of Tax Rate', 'applicable_pct'], ['Rate', 'rate'], ['Taxable Value', 'taxable'], ['Cess Amount', 'cess']],
        'hsn' => [['HSN', 'hsn'], ['Description', 'description'], ['UQC', 'uqc'], ['Total Quantity', 'qty'], ['Total Value', 'total_value'], ['Rate', 'rate'], ['Taxable Value', 'taxable'],
                  ['Integrated Tax Amount', 'igst'], ['Central Tax Amount', 'cgst'], ['State/UT Tax Amount', 'sgst'], ['Cess Amount', 'cess']],
        'docs' => [['Nature of Document', 'nature'], ['Sr. No. From', 'from'], ['Sr. No. To', 'to'], ['Total Number', 'total'], ['Cancelled', 'cancelled']],
    ];

    /** One section as CSV text in the offline tool's column order (dates as dd-MMM-yyyy). */
    public static function csv(string $section, array $rows): string
    {
        $cols = self::TOOL_COLUMNS[$section] ?? throw AppException::validation(['section' => 'Unknown section']);
        $fh = fopen('php://temp', 'r+');
        fputcsv($fh, array_column($cols, 0));
        foreach ($rows as $r) {
            $line = [];
            foreach ($cols as [, $key]) {
                $v = $r[$key] ?? '';
                if (in_array($key, ['doc_date', 'ref_date'], true) && $v) $v = date('d-M-Y', strtotime((string)$v));
                elseif ($section === 'hsn' && $key === 'qty' && is_numeric($v)) $v = number_format((float)$v, 3, '.', '');
                elseif (is_float($v)) $v = number_format($v, 2, '.', '');
                $line[] = $v;
            }
            fputcsv($fh, $line);
        }
        rewind($fh);
        return (string)stream_get_contents($fh);
    }
}
