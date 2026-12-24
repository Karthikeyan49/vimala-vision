<?php
declare(strict_types=1);

/** GST reports (group `gst`): GSTR-1 summary, GSTR-3B summary, HSN summary, input tax credit register — for the month of the end date. */

$col = fn(string $k, string $l, string $t = 'text') => ReportController::col($k, $l, $t);
$sum = fn(array $rows, string $k) => round(array_sum(array_map(fn($r) => (float)($r[$k] ?? 0), $rows)), 2);

return [
    'gstr1_summary' => ['gst', 'GSTR-1 summary', 'Documents, taxable value and tax in each GSTR-1 section for the month', 'gst.view',
        function (Request $r, array $f) use ($col, $sum): array {
            GstController::assertCompanyScope($r);
            $month = substr($f['to'], 0, 7);
            $g = GstReturns::gstr1($month);
            $names = ['b2b' => 'B2B (registered buyers)', 'b2cl' => 'B2C large (inter-state above ₹1,00,000)', 'b2cs' => 'B2C small (incl. counter bills)', 'cdnr' => 'Credit / debit notes (registered)', 'cdnur' => 'Credit / debit notes (unregistered)'];
            $rows = [];
            foreach ($names as $k => $label) {
                $t = $g['sections'][$k]['totals'];
                $rows[] = ['section' => $label, 'documents' => $t['documents'], 'taxable' => $t['taxable'], 'igst' => $t['igst'], 'cgst' => $t['cgst'], 'sgst' => $t['sgst'], 'tax' => round($t['igst'] + $t['cgst'] + $t['sgst'], 2),
                    '_open' => '/accounts/gst?month=' . $month];
            }
            $rows[] = ['section' => 'Net outward supplies of the month', 'documents' => null, 'taxable' => $g['net']['taxable'], 'igst' => $g['net']['igst'], 'cgst' => $g['net']['cgst'], 'sgst' => $g['net']['sgst'], 'tax' => $g['net']['tax'],
                '_open' => '/accounts/gst?month=' . $month];
            return ReportController::out([$col('section', 'Section'), $col('documents', 'Documents', 'number'), $col('taxable', 'Taxable', 'money'), $col('igst', 'IGST', 'money'), $col('cgst', 'CGST', 'money'), $col('sgst', 'SGST', 'money'), $col('tax', 'Tax', 'money')], $rows, []);
        }, 'period'],

    'gstr3b_summary' => ['gst', 'GSTR-3B summary', 'Outward supplies (3.1), eligible input tax credit (4) and net tax payable in cash (6.1) for the month', 'gst.view',
        function (Request $r, array $f) use ($col): array {
            GstController::assertCompanyScope($r);
            $month = substr($f['to'], 0, 7);
            $g = GstReturns::gstr3b($month);
            $a = $g['outward']['a_taxable'];
            $nil = $g['outward']['c_nil_exempt'];
            $itc = $g['itc'];
            $cash = $g['tax_payable']['cash'];
            $worksheet = $g['worksheet']['adjusted_itc'];
            $open = '/accounts/gst?month=' . $month;
            $rows = [
                ['table' => '3.1(a) Outward taxable supplies', 'taxable' => $a['taxable'], 'igst' => $a['igst'], 'cgst' => $a['cgst'], 'sgst' => $a['sgst'], 'total_tax' => $g['output_tax'], '_open' => $open],
                ['table' => '3.1(c) Nil-rated / exempt supplies', 'taxable' => $nil['taxable'], 'igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0, 'total_tax' => 0.0, '_open' => $open],
                ['table' => '4(A)(5) All other ITC (bills & expenses)', 'taxable' => null, 'igst' => $itc['a5_all_other']['igst'], 'cgst' => $itc['a5_all_other']['cgst'], 'sgst' => $itc['a5_all_other']['sgst'], 'total_tax' => round(array_sum($itc['a5_all_other']), 2), '_open' => $open],
                ['table' => '4(B)(2) ITC reversed (supplier debit notes)', 'taxable' => null, 'igst' => $itc['b2_reversed_others']['igst'], 'cgst' => $itc['b2_reversed_others']['cgst'], 'sgst' => $itc['b2_reversed_others']['sgst'], 'total_tax' => round(array_sum($itc['b2_reversed_others']), 2), '_open' => $open],
                ['table' => '4(C) Net ITC available', 'taxable' => null, 'igst' => $itc['c_net']['igst'], 'cgst' => $itc['c_net']['cgst'], 'sgst' => $itc['c_net']['sgst'], 'total_tax' => $g['input_tax'], '_open' => $open],
                ['table' => '4(D) Ineligible / blocked ITC', 'taxable' => null, 'igst' => $itc['d_ineligible']['igst'], 'cgst' => $itc['d_ineligible']['cgst'], 'sgst' => $itc['d_ineligible']['sgst'], 'total_tax' => round(array_sum($itc['d_ineligible']), 2), '_open' => $open],
                ['table' => 'Worksheet ITC after approved inputs', 'taxable' => null, 'igst' => $worksheet['igst'], 'cgst' => $worksheet['cgst'], 'sgst' => $worksheet['sgst'], 'total_tax' => round(array_sum($worksheet), 2), '_open' => $open],
                ['table' => '6.1 Tax payable in cash (after ITC set-off)', 'taxable' => null, 'igst' => $cash['igst'], 'cgst' => $cash['cgst'], 'sgst' => $cash['sgst'], 'total_tax' => $g['tax_payable']['cash_total'], '_open' => $open],
            ];
            return ReportController::out([$col('table', 'GSTR-3B Table'), $col('taxable', 'Taxable', 'money'), $col('igst', 'IGST', 'money'), $col('cgst', 'CGST', 'money'), $col('sgst', 'SGST', 'money'), $col('total_tax', 'Total tax', 'money')], $rows, []);
        }, 'period'],

    'hsn_summary' => ['gst', 'HSN summary', 'Quantity, value and tax by HSN code and rate for the month (net of returns)', 'gst.view',
        function (Request $r, array $f) use ($col, $sum): array {
            GstController::assertCompanyScope($r);
            $month = substr($f['to'], 0, 7);
            $rows = GstReturns::gstr1($month)['sections']['hsn']['rows'];
            foreach ($rows as &$x) $x['_open'] = '/accounts/gst?month=' . $month;
            unset($x);
            return ReportController::out([$col('hsn', 'HSN'), $col('description', 'Description'), $col('uqc', 'Unit'), $col('qty', 'Quantity', 'qty'), $col('rate', 'Rate %', 'pct'), $col('taxable', 'Taxable', 'money'),
                $col('igst', 'IGST', 'money'), $col('cgst', 'CGST', 'money'), $col('sgst', 'SGST', 'money'), $col('total_value', 'Total value', 'money')], $rows,
                ['taxable' => $sum($rows, 'taxable'), 'igst' => $sum($rows, 'igst'), 'cgst' => $sum($rows, 'cgst'), 'sgst' => $sum($rows, 'sgst'), 'total_value' => $sum($rows, 'total_value')]);
        }, 'period'],

    'itc_register' => ['gst', 'Input tax credit register', 'GST on supplier bills and expenses (credit) and supplier debit notes (reversal) for the month', 'gst.view',
        function (Request $r, array $f) use ($col, $sum): array {
            GstController::assertCompanyScope($r);
            $month = substr($f['to'], 0, 7);
            $pr = GstReturns::purchaseRegister($month);
            $rows = array_map(fn($x) => ['doc_date' => $x['doc_date'], 'doc_no' => $x['doc_no'], 'kind' => ['bill' => 'Supplier bill', 'expense' => 'Expense', 'debit_note' => 'Debit note (reversal)'][$x['kind']], 'party' => $x['party_name'], 'gstin' => $x['gstin'],
                'taxable' => $x['sign'] * $x['taxable'], 'igst' => $x['sign'] * $x['igst'], 'cgst' => $x['sign'] * $x['cgst'], 'sgst' => $x['sign'] * $x['sgst'], 'claimed' => $x['eligible'] ? 'Yes' : 'No',
                'source_bill' => $x['source_bill_no'] ?? null, 'reversed' => array_sum($x['itc_reversal'] ?? []), 'review' => $x['itc_review'] ?? null,
                '_open' => '/accounts/gst?month=' . $month], $pr['rows']);
            return ReportController::out([$col('doc_date', 'Date', 'date'), $col('doc_no', 'Document'), $col('kind', 'Type'), $col('party', 'Party'), $col('gstin', 'GSTIN'), $col('taxable', 'Taxable', 'money'),
                $col('igst', 'IGST', 'money'), $col('cgst', 'CGST', 'money'), $col('sgst', 'SGST', 'money'), $col('claimed', 'Credit claimed'),
                $col('source_bill', 'Source supplier bill'), $col('reversed', 'ITC reversed', 'money'), $col('review', 'ITC review')], $rows,
                ['taxable' => $sum($rows, 'taxable'), 'igst' => $sum($rows, 'igst'), 'cgst' => $sum($rows, 'cgst'), 'sgst' => $sum($rows, 'sgst'), 'reversed' => $sum($rows, 'reversed')]);
        }, 'period'],
];
