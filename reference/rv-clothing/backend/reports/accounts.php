<?php
declare(strict_types=1);

/** Accounts reports (group `accounts`): AC-k day book and registers, TDS, cheques, party balances. */

$col = fn(string $k, string $l, string $t = 'text') => ReportController::col($k, $l, $t);
$sum = fn(array $rows, string $k) => round(array_sum(array_map(fn($r) => (float)($r[$k] ?? 0), $rows)), 2);

return [
    'day_book' => ['accounts', 'Day book', 'Every document written and every rupee that moved, day by day', 'reports.financial',
        function (Request $r, array $f) use ($col, $sum): array {
            $rows = [];
            foreach (Database::fetchAll("SELECT i.id AS doc_id, i.doc_type, i.invoice_date AS d, CASE i.doc_type WHEN 'sales' THEN 'Sales invoice' WHEN 'credit_note' THEN 'Credit note' ELSE 'Debit note' END AS kind, i.invoice_no AS doc_no, p.name AS party, i.total AS amount
                                           FROM invoices i LEFT JOIN parties p ON p.id = i.party_id WHERE i.invoice_date BETWEEN ? AND ? AND i.status <> 'cancelled'", [$f['from'], $f['to']]) as $x) {
                $tab = $x['doc_type'] === 'credit_note' ? 'credit_notes' : ($x['doc_type'] === 'debit_note' ? 'debit_notes' : 'sales');
                $id = (int)$x['doc_id'];
                unset($x['doc_id'], $x['doc_type']);
                $rows[] = $x + ['account' => null, 'money_in' => 0, 'money_out' => 0, 'narration' => null, '_open' => "/accounts/invoices?tab=$tab&open=$id"];
            }
            foreach (Database::fetchAll("SELECT b.id AS doc_id, b.bill_date AS d, IF(b.bill_type = 'job_work', 'Job-work bill', 'Supplier bill') AS kind, b.bill_no AS doc_no, p.name AS party, b.total AS amount
                                           FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id WHERE b.bill_date BETWEEN ? AND ? AND b.status <> 'cancelled'", [$f['from'], $f['to']]) as $x) {
                $id = (int)$x['doc_id'];
                unset($x['doc_id']);
                $rows[] = $x + ['account' => null, 'money_in' => 0, 'money_out' => 0, 'narration' => null, '_open' => "/accounts/invoices?tab=bills&open=$id"];
            }
            $accounts = MoneyBook::accounts();
            foreach (MoneyBook::movements($f['from'], $f['to']) as $m) {
                $accId = (int)($m['account_id'] ?? 0);
                $rows[] = ['d' => $m['mv_date'], 'kind' => $m['direction'] === 'in' ? 'Money in' : 'Money out', 'doc_no' => $m['doc_no'], 'party' => $m['party_name'], 'amount' => 0, 'account' => $accounts[$m['account_id']]['name'] ?? null,
                           'money_in' => $m['direction'] === 'in' ? $m['amount'] : 0, 'money_out' => $m['direction'] === 'out' ? $m['amount'] : 0, 'narration' => $m['narration'],
                           '_open' => $accId ? "/accounts/cash-bank?account_id=$accId" : '/accounts/cash-bank'];
            }
            usort($rows, fn($a, $b) => [$a['d'], $a['kind']] <=> [$b['d'], $b['kind']]);
            return ReportController::out([$col('d', 'Date', 'date'), $col('kind', 'Entry'), $col('doc_no', 'Document'), $col('party', 'Party'), $col('account', 'Account'), $col('narration', 'Narration'),
                $col('amount', 'Document value', 'money'), $col('money_in', 'Money in', 'money'), $col('money_out', 'Money out', 'money')], $rows, ['money_in' => $sum($rows, 'money_in'), 'money_out' => $sum($rows, 'money_out')]);
        }, 'period'],

    'purchase_register' => ['accounts', 'Purchase register', 'Supplier bills in the period with GST, paid and due', 'reports.financial',
        function (Request $r, array $f) use ($col, $sum): array {
            $p = [$f['from'], $f['to']];
            $w = '';
            if ($f['party_id']) { $w .= ' AND b.supplier_id = ?'; $p[] = $f['party_id']; }
            $rows = Database::fetchAll(
                "SELECT b.id AS bill_id, b.bill_date, b.bill_no, b.bill_type, s.name AS supplier, s.gstin, b.taxable, b.tax_amount, b.freight, b.total, b.paid, GREATEST(b.total - b.paid, 0) AS due, b.due_date, b.status
                   FROM supplier_bills b JOIN parties s ON s.id = b.supplier_id WHERE b.bill_date BETWEEN ? AND ? AND b.status <> 'cancelled'$w ORDER BY b.bill_date, b.id", $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/accounts/invoices?tab=bills&open=' . (int)$x['bill_id'];
                unset($x['bill_id']);
            }
            unset($x);
            return ReportController::out([$col('bill_date', 'Date', 'date'), $col('bill_no', 'Bill'), $col('bill_type', 'Type'), $col('supplier', 'Supplier'), $col('gstin', 'GSTIN'), $col('taxable', 'Taxable', 'money'),
                $col('tax_amount', 'GST', 'money'), $col('freight', 'Freight', 'money'), $col('total', 'Total', 'money'), $col('paid', 'Paid', 'money'), $col('due', 'Due', 'money'), $col('due_date', 'Due date', 'date'), $col('status', 'Status')], $rows,
                ['taxable' => $sum($rows, 'taxable'), 'tax_amount' => $sum($rows, 'tax_amount'), 'total' => $sum($rows, 'total'), 'paid' => $sum($rows, 'paid'), 'due' => $sum($rows, 'due')]);
        }, 'period'],

    'expense_register' => ['accounts', 'Expense register', 'Posted expenses by category, with GST input and the account paid from', 'reports.financial',
        function (Request $r, array $f) use ($col, $sum): array {
            $p = [$f['from'], $f['to']];
            $w = ReportController::loc($f, 'e.location_id', $p);
            $rows = Database::fetchAll(
                "SELECT e.id AS exp_id, e.expense_date, e.exp_no, c.name AS category, l.name AS location, COALESCE(st.name, '') AS staff, e.description, COALESCE(e.vendor_name, '') AS vendor, e.bill_no, e.taxable, e.tax_amount, e.total, a.name AS account
                   FROM expenses e JOIN expense_categories c ON c.id = e.category_id LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN money_accounts a ON a.id = e.account_id LEFT JOIN staff st ON st.id = e.staff_id
                  WHERE e.expense_date BETWEEN ? AND ? AND e.status = 'posted'$w ORDER BY e.expense_date, e.id", $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/accounts/expenses?open=' . (int)$x['exp_id'];
                unset($x['exp_id']);
            }
            unset($x);
            return ReportController::out([$col('expense_date', 'Date', 'date'), $col('exp_no', 'Expense'), $col('category', 'Category'), $col('location', 'Location'), $col('staff', 'Staff'), $col('description', 'Description'), $col('vendor', 'Supplier'),
                $col('bill_no', 'Bill'), $col('taxable', 'Amount', 'money'), $col('tax_amount', 'GST', 'money'), $col('total', 'Total', 'money'), $col('account', 'Paid from')], $rows,
                ['taxable' => $sum($rows, 'taxable'), 'tax_amount' => $sum($rows, 'tax_amount'), 'total' => $sum($rows, 'total')]);
        }, 'period'],

    'tds_register' => ['accounts', 'TDS register', 'Tax deducted from supplier payments: supplier, PAN, section, rate, gross and TDS', 'reports.financial',
        function (Request $r, array $f) use ($col, $sum): array {
            $p = [$f['from'], $f['to']];
            $w = '';
            if ($f['party_id']) { $w .= ' AND p.party_id = ?'; $p[] = $f['party_id']; }
            // Consume P01's structured TDS snapshot on doc_settlements (GA4A-25) when present, without rewriting history from today's vendor master.
            $hasSnap = ReportController::hasColumn('doc_settlements', 'tds_section') && ReportController::hasColumn('doc_settlements', 'tds_rate');
            $secExpr = $hasSnap
                ? "COALESCE((SELECT MAX(ds.tds_section) FROM doc_settlements ds WHERE ds.source_type = 'tds' AND ds.source_id = p.id AND ds.status = 'active' AND ds.tds_section IS NOT NULL), 'Historical / unrecorded')"
                : 'v.tds_section';
            $rateExpr = $hasSnap
                ? "(SELECT MAX(ds.tds_rate) FROM doc_settlements ds WHERE ds.source_type = 'tds' AND ds.source_id = p.id AND ds.status = 'active' AND ds.tds_rate IS NOT NULL)"
                : 'v.tds_rate';
            $rows = Database::fetchAll(
                "SELECT p.id AS payment_id, p.payment_date, p.payment_no, v.name AS vendor, v.pan,
                        $secExpr AS section, $rateExpr AS rate,
                        p.amount + p.tds_amount AS gross, p.tds_amount AS tds, p.amount AS paid
                   FROM payments p JOIN parties v ON v.id = p.party_id
                  WHERE p.status = 'posted' AND p.tds_amount > 0 AND p.payment_date BETWEEN ? AND ?$w
                  ORDER BY p.payment_date, p.id", $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/accounts/payments/' . (int)$x['payment_id'];
                unset($x['payment_id']);
            }
            unset($x);
            return ReportController::out([$col('payment_date', 'Date', 'date'), $col('payment_no', 'Payment'), $col('vendor', 'Supplier'), $col('pan', 'PAN'), $col('section', 'Section'), $col('rate', 'Rate %', 'pct'),
                $col('gross', 'Gross', 'money'), $col('tds', 'TDS', 'money'), $col('paid', 'Paid', 'money')], $rows, ['gross' => $sum($rows, 'gross'), 'tds' => $sum($rows, 'tds'), 'paid' => $sum($rows, 'paid')]);
        }, 'period'],

    'cheque_register' => ['accounts', 'Cheque register', 'Cheques received and issued in the period and where each stands', 'reports.financial',
        function (Request $r, array $f) use ($col, $sum): array {
            $p = [$f['from'], $f['to']];
            $rows = Database::fetchAll(
                "SELECT c.cheque_date, c.cheque_no, IF(c.direction = 'in', 'Received', 'Issued') AS direction, p.name AS party, c.bank_name, c.amount, c.status, c.deposited_on, c.cleared_on, c.bounced_on, c.bounce_reason
                   FROM cheques c JOIN parties p ON p.id = c.party_id WHERE c.cheque_date BETWEEN ? AND ? ORDER BY c.cheque_date, c.id", $p);
            foreach ($rows as &$x) $x['_open'] = '/accounts/cash-bank?tab=cheques';
            unset($x);
            return ReportController::out([$col('cheque_date', 'Cheque date', 'date'), $col('cheque_no', 'Cheque no'), $col('direction', 'Direction'), $col('party', 'Party'), $col('bank_name', 'Bank'), $col('amount', 'Amount', 'money'),
                $col('status', 'Status'), $col('deposited_on', 'Deposited', 'date'), $col('cleared_on', 'Cleared', 'date'), $col('bounced_on', 'Bounced', 'date'), $col('bounce_reason', 'Bounce reason')], $rows, ['amount' => $sum($rows, 'amount')]);
        }, 'period'],

    'party_balances' => ['accounts', 'Party balances', 'Every customer and supplier with what they owe us or we owe them, as on the end date', 'reports.financial',
        function (Request $r, array $f) use ($col, $sum): array {
            $bal = AccountsLedger::balances($f['to']);
            $rows = [];
            if ($bal) {
                foreach (Database::fetchAll('SELECT id, code, name, is_customer, is_school, is_institution, is_supplier, is_job_worker, mobile FROM parties WHERE id IN (' . Database::placeholders(array_keys($bal)) . ') ORDER BY name', array_keys($bal)) as $p) {
                    $b = $bal[(int)$p['id']];
                    if (abs($b) < 0.005 || ($f['party_id'] && (int)$p['id'] !== $f['party_id'])) continue;
                    $kind = ($p['is_supplier'] || $p['is_job_worker']) && ($p['is_customer'] || $p['is_school'] || $p['is_institution']) ? 'Customer and supplier' : ($p['is_supplier'] || $p['is_job_worker'] ? 'Supplier' : 'Customer');
                    $rows[] = ['code' => $p['code'], 'name' => $p['name'], 'kind' => $kind, 'mobile' => $p['mobile'], 'receivable' => $b > 0 ? $b : 0, 'payable' => $b < 0 ? -$b : 0, 'balance' => $b,
                        '_open' => '/accounts/statements?open=' . (int)$p['id']];
                }
            }
            return ReportController::out([$col('code', 'Code'), $col('name', 'Party'), $col('kind', 'Type'), $col('mobile', 'Mobile'), $col('receivable', 'They owe us', 'money'), $col('payable', 'We owe them', 'money'), $col('balance', 'Net balance', 'money')], $rows,
                ['receivable' => $sum($rows, 'receivable'), 'payable' => $sum($rows, 'payable'), 'balance' => $sum($rows, 'balance')]);
        }, 'balance'],
];
