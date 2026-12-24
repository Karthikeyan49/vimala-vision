<?php
declare(strict_types=1);

/** AC-09 GST Returns (AC-h): GSTR-1, GSTR-3B and the purchase register for a month (services/GstReturns.php). */
class GstController
{
    public static function assertCompanyScope(Request $request): void
    {
        if (Scope::locations($request->user) !== null) throw AppException::forbidden('GST returns require access to all locations.');
    }

    private function csv(string $name, string $body): never
    {
        header('Content-Type: text/csv; charset=UTF-8');
        header('Content-Disposition: attachment; filename="' . $name . '"');
        header('Cache-Control: no-store');
        echo "\xEF\xBB\xBF" . $body;
        exit;
    }

    // GET /gst/gstr1?month=YYYY-MM[&section=b2b|b2cl|b2cs|cdnr|cdnur|hsn|docs&format=csv]
    public function gstr1(Request $request): void
    {
        self::assertCompanyScope($request);
        $month = (string)$request->query('month', date('Y-m'));
        $r = GstReturns::gstr1($month);
        if ($request->query('format') === 'csv') {
            $section = (string)$request->query('section', '');
            if (!isset($r['sections'][$section])) throw AppException::validation(['section' => 'Choose a section to export']);
            $this->csv("gstr1-$section-{$r['month']}.csv", GstReturns::csv($section, $r['sections'][$section]['rows']));
        }
        $r['tool_columns'] = array_map(fn($cols) => array_map(fn($c) => ['label' => $c[0], 'key' => $c[1]], $cols), GstReturns::TOOL_COLUMNS);
        Response::success($r);
    }

    // GET /gst/sales-by-shop?month=YYYY-MM[&format=csv] — the month's sales sheet per shop, for the auditor
    public function salesByShop(Request $request): void
    {
        self::assertCompanyScope($request);
        $r = GstReturns::salesByShop((string)$request->query('month', date('Y-m')));
        if ($request->query('format') === 'csv') {
            $q = fn($v) => '"' . str_replace('"', '""', (string)$v) . '"';
            $lines = [implode(',', array_map($q, ['Shop', 'Date', 'Inv. No', 'Name of the buyer', 'Buyer GSTIN', 'Description', 'HSN code', 'Qty', 'Value', 'Rate of tax %', 'SGST', 'CGST', 'IGST', 'Total']))];
            foreach ($r['shops'] as $shop) {
                foreach ($shop['rows'] as $x) {
                    $lines[] = implode(',', array_map($q, [$shop['location'], $x['date'] ? date('d-m-Y', strtotime($x['date'])) : '', $x['doc_no'] ?? '', $x['buyer'], $x['gstin'],
                        $x['description'], $x['hsn'], $x['qty'], number_format($x['taxable'], 2, '.', ''), $x['rate'], number_format($x['sgst'], 2, '.', ''),
                        number_format($x['cgst'], 2, '.', ''), number_format($x['igst'], 2, '.', ''), number_format($x['total'], 2, '.', '')]));
                }
                $t = $shop['totals'];
                $lines[] = implode(',', array_map($q, [$shop['location'] . ' total', '', '', '', '', '', '', '', number_format($t['taxable'], 2, '.', ''), '',
                    number_format($t['sgst'], 2, '.', ''), number_format($t['cgst'], 2, '.', ''), number_format($t['igst'], 2, '.', ''), number_format($t['total'], 2, '.', '')]));
            }
            $this->csv("sales-by-shop-{$r['month']}.csv", implode("\r\n", $lines) . "\r\n");
        }
        Response::success($r);
    }

    // GET /gst/gstr3b?month=YYYY-MM
    public function gstr3b(Request $request): void
    {
        self::assertCompanyScope($request);
        $data = GstReturns::gstr3b((string)$request->query('month', date('Y-m')));
        $data['worksheet']['can_manage'] = Permission::can($request->user, 'accounts.manage');
        $data['worksheet']['user_id'] = (int)$request->user['user_id'];
        Response::success($data);
    }

    // PUT /gst/gstr3b/worksheet — submit or approve one tax head with its loaded revision.
    public function updateWorksheet(Request $request): void
    {
        self::assertCompanyScope($request);
        Permission::assert($request, 'accounts.manage');
        $in = new Input($request->body());
        $month = $in->str('month', true, 7);
        $head = $in->enum('tax_head', ['igst', 'cgst', 'sgst'], true);
        $action = $in->enum('action', ['submit', 'approve'], true);
        $version = $in->int('version', true, 0);
        $opening = $in->money('opening_itc', $action === 'submit', true);
        $adjustment = $in->num('adjustment', $action === 'submit', -9999999.99, 9999999.99);
        $reason = $in->str('reason', $action === 'submit', 500);
        $in->done();
        [$period] = GstReturns::range($month);
        $key = ['period' => $period, 'tax_head' => $head];
        $userId = (int)$request->user['user_id'];
        Database::transaction(function () use ($request, $period, $head, $action, $version, $opening, $adjustment, $reason, $key, $userId) {
            Database::execute("INSERT IGNORE INTO gst_worksheet_inputs (period, tax_head, reason) VALUES (?, ?, '')", [$period, $head]);
            $old = Database::fetch('SELECT * FROM gst_worksheet_inputs WHERE period = ? AND tax_head = ? FOR UPDATE', [$period, $head]);
            EditVersion::assert($old, $version, 'This GST worksheet input');
            $now = date('Y-m-d H:i:s');
            $isSelf = false;
            if ($action === 'approve') {
                if ($old['entered_by'] === null || (int)$old['approved_version'] === $version) throw AppException::businessRule('Choose a worksheet input awaiting review.');
                $isSelf = (int)$old['entered_by'] === $userId;
                if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                    throw AppException::forbidden('Ask another authorised user to approve this worksheet input.');
                }
                $new = ['approved_by' => $userId, 'approved_at' => $now, 'approved_version' => $version + 1,
                    'approved_opening_itc' => $old['opening_itc'], 'approved_adjustment' => $old['adjustment']];
            } else {
                $new = ['opening_itc' => $opening, 'adjustment' => round($adjustment, 2), 'reason' => $reason,
                        'entered_by' => $userId, 'entered_at' => $now];
            }
            $new['version'] = $version + 1;
            Database::update('gst_worksheet_inputs', $new, $key);
            $auditNew = $key + $new;
            if ($action === 'approve' && $isSelf && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, 'gst_worksheet_' . $action, 'gst_worksheet_inputs', null, $old, $auditNew);
        });
        Response::success(GstReturns::worksheetInputs($period)[$head], $action === 'approve' ? 'Worksheet input approved' : 'Worksheet input submitted for review');
    }

    // GET /gst/purchase-register?month=YYYY-MM[&format=csv]
    public function purchaseRegister(Request $request): void
    {
        self::assertCompanyScope($request);
        $r = GstReturns::purchaseRegister((string)$request->query('month', date('Y-m')));
        if ($request->query('format') === 'csv') {
            $fh = fopen('php://temp', 'r+');
            fputcsv($fh, ['Type', 'Document', 'Date', 'Party', 'GSTIN', 'Taxable', 'IGST', 'CGST', 'SGST', 'Total', 'ITC claimed', 'Source supplier bill', 'IGST reversed', 'CGST reversed', 'SGST reversed', 'ITC review']);
            foreach ($r['rows'] as $x) {
                $s = $x['sign'];
                fputcsv($fh, [$x['kind'] === 'debit_note' ? 'Debit note (reversal)' : ($x['kind'] === 'expense' ? 'Expense' : 'Supplier bill'), $x['doc_no'], date('d-M-Y', strtotime($x['doc_date'])), $x['party_name'], $x['gstin'],
                    number_format($s * $x['taxable'], 2, '.', ''), number_format($s * $x['igst'], 2, '.', ''), number_format($s * $x['cgst'], 2, '.', ''), number_format($s * $x['sgst'], 2, '.', ''), number_format($s * $x['total'], 2, '.', ''), $x['eligible'] ? 'Yes' : 'No',
                    $x['source_bill_no'] ?? '', number_format($x['itc_reversal']['igst'] ?? 0, 2, '.', ''), number_format($x['itc_reversal']['cgst'] ?? 0, 2, '.', ''), number_format($x['itc_reversal']['sgst'] ?? 0, 2, '.', ''), $x['itc_review'] ?? '']);
            }
            rewind($fh);
            $this->csv("purchase-register-{$r['month']}.csv", (string)stream_get_contents($fh));
        }
        Response::success($r);
    }
}
