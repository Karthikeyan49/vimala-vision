<?php
declare(strict_types=1);

/**
 * SL-d GST tax invoice — everything the printed invoice needs, in one call, and the e-invoice details.
 *
 *   • place of supply from the buyer's state (state code, else the GSTIN, else the business state)
 *   • CGST + SGST inside the business's state, IGST outside it (Gst::split), per line and in the HSN summary
 *   • lines from the source of the invoice: a dispatch, a counter bill or a sales return (credit note)
 *   • the invoice's own figures are the legal ones: an order-level discount is shared over the lines so the
 *     taxable values add up to the invoice, and the tax is the tax the invoice carries
 *   • IRN / acknowledgement / e-way bill are recorded here after the e-invoice is made on the government portal
 *
 * The business, buyer and transport blocks are shared with the order confirmation / proforma and the delivery challan.
 */
class InvoicePrintController
{
    // GET /invoices/{id}/print-data
    public function show(Request $request): void
    {
        $inv = Database::fetch('SELECT * FROM invoices WHERE id = ?', [(int)$request->param('id')]);
        if (!$inv) throw AppException::notFound('Invoice');
        AccountsController::assertLocation($request, $inv['location_id']);
        Response::success(self::build($inv));
    }

    /**
     * PUT /invoices/{id}/einvoice { irn, ack_no, ack_date, ewb_no?, ewb_date? }
     * The e-invoice is generated on the GST portal; here it is only recorded, so the printed invoice carries it.
     */
    public function einvoice(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $irn = strtolower((string)$in->str('irn', true, 64, 'IRN'));
        $ack = $in->str('ack_no', true, 30, 'Acknowledgement number');
        $ackDate = $in->datetime('ack_date', true, 'Acknowledgement date');
        $ewbNo = self::ewbNo($in, 'ewb_no');
        $ewbDate = $in->date('ewb_date', false, 'E-way bill date');
        $in->done();
        $errors = [];
        if (!preg_match('/^[0-9a-f]{64}$/', $irn)) $errors['irn'] = 'The IRN is 64 letters and digits (0-9, a-f) — copy it from the portal';
        if ($ack !== null && !preg_match('/^[0-9]{1,30}$/', $ack)) $errors['ack_no'] = 'The acknowledgement number is digits only';
        if ($ewbNo !== null && $ewbDate === null) $errors['ewb_date'] = 'Give the date of the e-way bill';
        if ($errors) throw AppException::validation($errors);

        $inv = Database::transaction(function () use ($request, $id, $irn, $ack, $ackDate, $ewbNo, $ewbDate) {
            $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [$id]);
            if (!$inv) throw AppException::notFound('Invoice');
            AccountsController::assertLocation($request, $inv['location_id']);
            if ($inv['status'] === 'cancelled') throw AppException::invalidState('A cancelled invoice has no e-invoice.');
            if ($ackDate !== null && substr($ackDate, 0, 10) < $inv['invoice_date']) throw AppException::validation(['ack_date' => 'The acknowledgement cannot be dated before the invoice (' . $inv['invoice_date'] . ')']);
            if (Database::value('SELECT 1 FROM invoices WHERE irn = ? AND id <> ?', [$irn, $id])) throw AppException::conflict('This IRN is already recorded on another invoice.');
            $new = ['irn' => $irn, 'ack_no' => $ack, 'ack_date' => $ackDate, 'ewb_no' => $ewbNo, 'ewb_date' => $ewbDate];
            EditVersion::claim('invoices', $id, EditVersion::from($request->body()), 'This invoice');
            Database::update('invoices', $new, ['id' => $id]);
            Audit::log($request, 'invoice_einvoice', 'invoices', $id, ['irn' => $inv['irn'], 'ack_no' => $inv['ack_no'], 'ewb_no' => $inv['ewb_no']], $new);
            return Database::fetch('SELECT * FROM invoices WHERE id = ?', [$id]);
        });
        Response::success(['id' => $id, 'irn' => $inv['irn'], 'ack_no' => $inv['ack_no'], 'ack_date' => $inv['ack_date'], 'ewb_no' => $inv['ewb_no'], 'ewb_date' => $inv['ewb_date']], 'E-invoice details saved');
    }

    // ── Shared blocks ───────────────────────────────────────────────────────────────────────────

    /** The e-way bill number: 12 digits. */
    public static function ewbNo(Input $in, string $key): ?string
    {
        $v = $in->str($key, false, 20, 'E-way bill number');
        if ($v === null) return null;
        $digits = preg_replace('/[\s-]/', '', $v);
        if (!preg_match('/^[0-9]{12}$/', (string)$digits)) { $in->fail($key, 'An e-way bill number is 12 digits'); return null; }
        return $digits;
    }

    /** The business, from Settings (the new profile keys, falling back to the older ones). */
    public static function business(): array
    {
        $gstin = (string)Settings::get('business_gstin', '');
        $state = Gst::businessState();
        $n = (int)Settings::num('print_invoice_copies', 2);
        return [
            'name'        => Settings::get('business_legal_name') ?: Settings::get('business_name', 'RV Clothing'),
            'trade_name'  => Settings::get('business_name'),
            'address'     => Settings::get('business_address'),
            'phone'       => Settings::get('business_phone'),
            'email'       => Settings::get('business_email'),
            'website'     => Settings::get('business_website'),
            'gstin'       => $gstin !== '' ? $gstin : null,
            'pan'         => Settings::get('business_pan') ?: ($gstin !== '' ? Gst::panOfGstin($gstin) : null),
            'state_code'  => $state,
            'state_label' => Gst::stateLabel($state),
            'logo_file_id' => Settings::get('business_logo_file_id') ? (int)Settings::get('business_logo_file_id') : null,
            'bank'        => ['name' => Settings::get('business_bank_name'), 'account' => Settings::get('business_bank_account'), 'ifsc' => Settings::get('business_bank_ifsc'), 'branch' => Settings::get('business_bank_branch')],
            'upi_id'      => Settings::get('business_upi_id'),
            'terms'       => Settings::get('invoice_terms'),
            'declaration' => Settings::get('invoice_declaration'),
            'signatory'   => Settings::get('authorised_signatory'),
            'footer'      => Settings::get('invoice_footer'),
            'copies'      => max(1, min(3, $n)),
            'paper'       => Settings::get('print_paper', 'A4'),
        ];
    }

    /** The buyer: name, addresses, GSTIN, state — a party, or a walk-in when there is none. */
    public static function buyer(?int $partyId, ?string $shipTo = null, ?string $fallbackName = null): array
    {
        $p = $partyId ? Database::fetch('SELECT * FROM parties WHERE id = ?', [$partyId]) : null;
        $state = $p ? Gst::stateOf($p['state_code'] ?? null, $p['gstin'] ?? null) : null;
        $pos = $state ?? Gst::businessState();
        $addr = $p ? trim(implode(', ', array_filter([$p['address'], $p['city'], $p['pin']]))) : '';
        $ship = $shipTo !== null && trim($shipTo) !== '' ? trim($shipTo) : (($p['shipping_address'] ?? '') !== '' ? $p['shipping_address'] : $addr);
        return [
            'id' => $p ? (int)$p['id'] : null,
            'name' => $p['name'] ?? ($fallbackName ?: 'Walk-in customer'),
            'address' => $addr !== '' ? $addr : null,
            'shipping_address' => $ship !== '' ? $ship : null,
            'gstin' => ($p['gstin'] ?? '') !== '' ? $p['gstin'] : null,
            'pan' => ($p['pan'] ?? '') !== '' ? $p['pan'] : null,
            'gst_registration' => $p['gst_registration'] ?? 'consumer',
            'state_code' => $pos,
            'state_label' => Gst::stateLabel($pos),
            'state_known' => $state !== null,
            'mobile' => $p['mobile'] ?? null,
            'email' => $p['email'] ?? null,
            'contact_person' => $p['contact_person'] ?? null,
        ];
    }

    /**
     * Money maths of one line: gross, discount, taxable, tax and total, with the tax split for the place of supply.
     * @return array<string,mixed>
     */
    public static function priceLine(float $qty, float $rate, float $discountAmount, float $taxRate, bool $taxIncluded, string $pos): array
    {
        return self::splitTax(Pricing::line($qty, $rate, $discountAmount, $taxRate, $taxIncluded) + ['tax_rate' => $taxRate], $pos);
    }

    public static function splitTax(array $m, string $pos): array
    {
        $taxRate = $m['tax_rate'];
        $s = Gst::split($m['tax'], $pos);
        $half = round($taxRate / 2, 2);
        return $m + [
            'cgst_rate' => $s['intra'] ? $half : 0.0, 'cgst' => $s['cgst'], 'sgst_rate' => $s['intra'] ? $half : 0.0, 'sgst' => $s['sgst'],
            'igst_rate' => $s['intra'] ? 0.0 : $taxRate, 'igst' => $s['igst'],
        ];
    }

    /** Totals of the priced lines and the HSN summary (grouped by HSN and rate). */
    public static function totals(array $lines): array
    {
        $t = ['gross' => 0.0, 'discount' => 0.0, 'taxable' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'igst' => 0.0, 'tax' => 0.0, 'total' => 0.0, 'qty' => 0.0];
        $hsn = [];
        foreach ($lines as $l) {
            foreach (['gross', 'discount', 'taxable', 'cgst', 'sgst', 'igst', 'tax', 'total'] as $k) $t[$k] += $l[$k];
            $t['qty'] += $l['qty'];
            $key = ($l['hsn'] ?? '') . '|' . $l['tax_rate'];
            $hsn[$key] ??= ['hsn' => $l['hsn'] ?? null, 'tax_rate' => $l['tax_rate'], 'cgst_rate' => $l['cgst_rate'], 'sgst_rate' => $l['sgst_rate'], 'igst_rate' => $l['igst_rate'],
                'qty' => 0.0, 'taxable' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'igst' => 0.0, 'tax' => 0.0];
            foreach (['qty', 'taxable', 'cgst', 'sgst', 'igst', 'tax'] as $k) $hsn[$key][$k] += $l[$k];
        }
        foreach ($t as $k => $v) $t[$k] = round($v, 2);
        $summary = array_values(array_map(fn($h) => array_map(fn($v) => is_float($v) ? round($v, 2) : $v, $h), $hsn));
        usort($summary, fn($a, $b) => strcmp((string)$a['hsn'], (string)$b['hsn']) ?: $a['tax_rate'] <=> $b['tax_rate']);
        return [$t, $summary];
    }

    /** The transport block of a dispatch (also on the invoice made from it). */
    public static function transport(?array $d): ?array
    {
        if (!$d) return null;
        $tr = $d['transporter_id'] ? Database::fetch('SELECT name, gstin_or_transin, phone FROM transporters WHERE id = ?', [(int)$d['transporter_id']]) : null;
        return [
            'dispatch_id' => (int)$d['id'], 'dispatch_no' => $d['dispatch_no'], 'dispatch_date' => $d['dispatch_date'],
            'transporter' => $tr['name'] ?? ($d['carrier'] ?: null), 'transporter_id_no' => $tr['gstin_or_transin'] ?? null, 'transporter_phone' => $tr['phone'] ?? null,
            'vehicle_no' => $d['vehicle_no'], 'lr_no' => $d['lr_no'], 'lr_date' => $d['lr_date'], 'distance_km' => $d['distance_km'] !== null ? (int)$d['distance_km'] : null,
            'ewb_no' => $d['ewb_no'], 'ewb_date' => $d['ewb_date'], 'tracking_no' => $d['tracking_no'],
        ];
    }

    // ── The invoice ─────────────────────────────────────────────────────────────────────────────

    public static function build(array $inv): array
    {
        $credit = $inv['doc_type'] === 'credit_note';
        $buyer = self::buyer($inv['party_id'] !== null ? (int)$inv['party_id'] : null);
        $so = $inv['so_id'] ? Database::fetch('SELECT so_no, customer_po_ref, ship_to, order_date FROM sales_orders WHERE id = ?', [(int)$inv['so_id']]) : null;
        $dispatch = null;
        $original = null;
        $reason = null;
        $raw = [];
        $src = (int)$inv['source_id'];
        if ($inv['source_type'] === 'dispatch') {
            $dispatch = Database::fetch('SELECT * FROM dispatches WHERE id = ?', [$src]);
            $raw = Database::fetchAll(
                "SELECT dl.qty, dl.money_snapshot, sl.rate, sl.discount_pct, sl.tax_rate, sl.price_rule_id, v.variant_sku, v.size, COALESCE(NULLIF(it.print_name, ''), it.name) AS item_name, it.uom, it.hsn_code, sl.printed_name
                   FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
                  WHERE dl.dispatch_id = ? ORDER BY dl.id", [$src]);
            foreach ($raw as &$r) {
                $r['included'] = $r['price_rule_id'] ? (bool)Database::value('SELECT tax_included FROM price_rules WHERE id = ?', [$r['price_rule_id']]) : true;
                $r['discount_amount'] = round((float)$r['qty'] * (float)$r['rate'] * (float)$r['discount_pct'] / 100, 2);
            }
            unset($r);
        } elseif ($inv['source_type'] === 'sales_return') {
            $ret = Database::fetch('SELECT * FROM sales_returns WHERE id = ?', [$src]);
            $reason = $ret['reason'] ?? null;
            if ($ret && $ret['source_type'] === 'dispatch') {
                $d = Database::fetch('SELECT d.invoice_id, d.dispatch_no FROM dispatches d WHERE d.id = ?', [(int)$ret['source_id']]);
                $oi = $d && $d['invoice_id'] ? Database::fetch('SELECT id, invoice_no, invoice_date FROM invoices WHERE id = ?', [(int)$d['invoice_id']]) : null;
                if ($oi) $original = ['id' => (int)$oi['id'], 'invoice_no' => $oi['invoice_no'], 'invoice_date' => $oi['invoice_date']];
                $raw = Database::fetchAll(
                    "SELECT x.qty, x.rate, x.credit_money_snapshot AS money_snapshot, 0 AS discount_pct, COALESCE(sl.tax_rate, 0) AS tax_rate, sl.price_rule_id, v.variant_sku, v.size, COALESCE(NULLIF(it.print_name, ''), it.name) AS item_name, it.uom, it.hsn_code, NULL AS printed_name
                       FROM sales_return_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
                       LEFT JOIN dispatch_lines dl ON dl.id = x.source_line_id LEFT JOIN sales_order_lines sl ON sl.id = dl.so_line_id WHERE x.return_id = ? ORDER BY x.id", [$src]);
            } else {
                $raw = Database::fetchAll(
                    "SELECT x.qty, x.rate, x.credit_money_snapshot AS money_snapshot, 0 AS discount_pct, COALESCE(pl.tax_rate, 0) AS tax_rate, NULL AS price_rule_id, v.variant_sku, v.size, COALESCE(NULLIF(it.print_name, ''), it.name) AS item_name, it.uom, it.hsn_code, NULL AS printed_name
                       FROM sales_return_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
                       LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = ? ORDER BY x.id", [$src]);
            }
            foreach ($raw as &$r) {
                $r['included'] = $r['price_rule_id'] ? (bool)Database::value('SELECT tax_included FROM price_rules WHERE id = ?', [$r['price_rule_id']]) : true;
                $r['discount_amount'] = 0.0;
            }
            unset($r);
        } elseif ($inv['source_type'] === 'pos_bill') {   // a counter bill
            $bill = Database::fetch('SELECT bill_no, customer_name, customer_phone, discount, net_amount FROM pos_bills WHERE id = ?', [$src]);
            if ($inv['party_id'] === null && $bill) { $buyer['name'] = $bill['customer_name'] ?: 'Walk-in customer'; $buyer['mobile'] = $bill['customer_phone']; }
            $raw = Database::fetchAll(
                "SELECT pl.qty, pl.rate, (pl.discount + pl.promo_discount) AS discount_amount, 0 AS discount_pct, pl.tax_rate, NULL AS price_rule_id, pl.money_snapshot,
                        v.variant_sku, v.size, COALESCE(NULLIF(it.print_name, ''), it.name) AS item_name, it.uom, it.hsn_code, NULL AS printed_name
                   FROM pos_bill_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id WHERE pl.bill_id = ? ORDER BY pl.id", [$src]);
            foreach ($raw as &$r) $r['included'] = true;
            unset($r);
        } else {
            $reason = $inv['remarks'] ?: ($inv['note_reason'] ?: null);
            $noteRate = (float)($inv['tax_rate'] ?? ((float)$inv['taxable'] > 0 ? round((float)$inv['tax_amount'] / (float)$inv['taxable'] * 100, 2) : 0));
            $raw = [[
                'qty' => 1.0,
                'rate' => (float)$inv['taxable'],
                'discount_amount' => 0.0,
                'discount_pct' => 0.0,
                'tax_rate' => $noteRate,
                'price_rule_id' => null,
                'variant_sku' => '',
                'size' => null,
                'item_name' => $inv['remarks'] ?: ($inv['note_reason'] ? ucfirst(str_replace('_', ' ', (string)$inv['note_reason'])) : 'Adjustment'),
                'uom' => 'pc',
                'hsn_code' => null,
                'printed_name' => null,
                'included' => false,
                'money_snapshot' => json_encode([
                    'gross' => (float)$inv['taxable'], 'discount' => 0.0, 'order_discount' => 0.0,
                    'taxable' => (float)$inv['taxable'], 'tax' => (float)$inv['tax_amount'],
                    'tax_rate' => $noteRate, 'total' => (float)$inv['total'],
                ], JSON_THROW_ON_ERROR),
            ]];
        }

        if ($credit && $inv['ref_invoice_id'] && !$original) {
            $original = Database::fetch('SELECT id, invoice_no, invoice_date FROM invoices WHERE id = ?', [$inv['ref_invoice_id']]);
        }
        $pos = $inv['place_of_supply'] ?? $buyer['state_code'];
        $lines = [];
        $hasSnapshots = false;
        foreach ($raw as $i => $r) {
            $snapshot = !empty($r['money_snapshot']) ? json_decode($r['money_snapshot'], true, flags: JSON_THROW_ON_ERROR) : null;
            $hasSnapshots = $hasSnapshots || $snapshot !== null;
            $m = $snapshot ? self::splitTax($snapshot, $pos) : self::priceLine((float)$r['qty'], (float)$r['rate'], (float)$r['discount_amount'], (float)$r['tax_rate'], (bool)$r['included'], $pos);
            $lines[] = $m + [
                'sr' => $i + 1, 'description' => $r['item_name'], 'size' => ($r['size'] ?? '') !== '' ? $r['size'] : null, 'sku' => $r['variant_sku'], 'printed_name' => $r['printed_name'],
                'hsn' => $r['hsn_code'], 'uom' => $r['uom'], 'qty' => (float)$r['qty'], 'rate' => (float)$r['rate'], 'discount_pct' => (float)$r['discount_pct'],
            ];
        }

        // An order-level discount on a dispatch invoice: what the lines come to beyond the invoice total, shared
        // over the lines by value with GST worked out again on each (the same rule that made the invoice).
        $orderDiscount = round(array_sum(array_column($lines, 'order_discount')), 2);
        if (!$hasSnapshots && $inv['source_type'] === 'dispatch' && $lines) {
            $orderDiscount = round(array_sum(array_column($lines, 'total')) - (float)$inv['total'], 2);
            if ($orderDiscount < 0.01) $orderDiscount = 0.0;
            if ($orderDiscount > 0) {
                $lines = Pricing::shareDiscount($lines, $orderDiscount);
                foreach ($lines as &$l) {
                    $s = Gst::split($l['tax'], $pos);
                    $l['cgst'] = $s['cgst'];
                    $l['sgst'] = $s['sgst'];
                    $l['igst'] = $s['igst'];
                }
                unset($l);
            }
        } elseif (!$hasSnapshots && $inv['source_type'] === 'pos_bill' && !empty($bill) && (float)$bill['discount'] > 0.004 && $lines) {
            $orderDiscount = round((float)$bill['discount'], 2);
            $lines = Pricing::shareDiscount($lines, $orderDiscount);
            foreach ($lines as &$l) {
                $s = Gst::split($l['tax'], $pos);
                $l['cgst'] = $s['cgst'];
                $l['sgst'] = $s['sgst'];
                $l['igst'] = $s['igst'];
            }
            unset($l);
        }
        [$t, $hsn] = self::totals($lines);
        $freightCharge = round((float)($inv['freight_charge'] ?? 0), 2);
        $freightTaxRate = round((float)($inv['freight_tax_rate'] ?? 0), 2);
        $freightTax = round((float)($inv['freight_tax_amount'] ?? 0), 2);
        if ($freightCharge > 0) {
            $fs = Gst::split($freightTax, $pos);
            $fHalf = round($freightTaxRate / 2, 2);
            $t['taxable'] = round($t['taxable'] + $freightCharge, 2);
            $t['cgst'] = round($t['cgst'] + $fs['cgst'], 2);
            $t['sgst'] = round($t['sgst'] + $fs['sgst'], 2);
            $t['igst'] = round($t['igst'] + $fs['igst'], 2);
            $t['tax'] = round($t['tax'] + $freightTax, 2);
            $t['total'] = round($t['total'] + $freightCharge + $freightTax, 2);
            $hsn[] = [
                'hsn' => '9965', 'tax_rate' => $freightTaxRate,
                'cgst_rate' => $fs['intra'] ? $fHalf : 0.0, 'cgst' => $fs['cgst'],
                'sgst_rate' => $fs['intra'] ? $fHalf : 0.0, 'sgst' => $fs['sgst'],
                'igst_rate' => $fs['intra'] ? 0.0 : $freightTaxRate, 'igst' => $fs['igst'],
                'qty' => 1.0, 'taxable' => $freightCharge, 'tax' => $freightTax,
            ];
        }
        $paidAtCounter = ($inv['source_type'] === 'pos_bill' && !empty($bill))
            ? round(max(0.0, (float)$bill['net_amount'] - (float)$inv['total']), 2)
            : 0.0;
        $total = (float)$inv['total'];
        // Whatever the lines do not explain (a credit note raised for an amount, a paisa) is shown as an adjustment.
        $adjust = round($total - ($t['taxable'] + $t['tax'] - $paidAtCounter), 2);
        $grand = round($total);
        $totals = $t + ['order_discount' => $orderDiscount, 'paid_at_counter' => $paidAtCounter, 'freight_charge' => $freightCharge, 'freight_tax_rate' => $freightTaxRate, 'freight_tax_amount' => $freightTax,
            'adjustment' => $adjust, 'invoice_total' => $total, 'round_off' => round($grand - $total, 2), 'grand_total' => $grand,
            'paid' => (float)$inv['paid'], 'balance' => round(max(0.0, $total - (float)$inv['paid']), 2)];

        $transport = self::transport($dispatch);
        if ($transport && $inv['ewb_no']) { $transport['ewb_no'] = $inv['ewb_no']; $transport['ewb_date'] = $inv['ewb_date']; }
        $shipTo = $so['ship_to'] ?? null;
        if ($shipTo) $buyer['shipping_address'] = $shipTo;
        return [
            'invoice' => [
                'id' => (int)$inv['id'], 'version' => (int)($inv['version'] ?? 1), 'invoice_no' => $inv['invoice_no'], 'doc_type' => $inv['doc_type'], 'invoice_date' => $inv['invoice_date'], 'due_date' => $credit ? null : $inv['due_date'],
                'status' => $inv['status'], 'so_no' => $so['so_no'] ?? null, 'customer_po_ref' => $so['customer_po_ref'] ?? null, 'dispatch_no' => $dispatch['dispatch_no'] ?? null, 'bill_no' => $bill['bill_no'] ?? null,
                'original' => $original, 'reason' => $reason,
                'irn' => $inv['irn'], 'ack_no' => $inv['ack_no'], 'ack_date' => $inv['ack_date'], 'ewb_no' => $inv['ewb_no'] ?: ($dispatch['ewb_no'] ?? null), 'ewb_date' => $inv['ewb_date'] ?: ($dispatch['ewb_date'] ?? null),
                'place_of_supply' => $pos, 'place_of_supply_label' => Gst::stateLabel($pos), 'intra_state' => Gst::isIntraState($pos), 'reverse_charge' => 'No',
                'currency' => 'INR',
            ],
            'business' => self::business(),
            'buyer' => $buyer,
            'transport' => $transport,
            'lines' => $lines,
            'hsn_summary' => $hsn,
            'totals' => $totals,
        ];
    }
}
