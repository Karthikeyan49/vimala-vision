<?php
declare(strict_types=1);

/**
 * Accounts' money movements (contract: backend/finance/README.md).
 *   payment          money received from / paid to a party, posted only. A student's advance applied to an
 *                    invoice (method 'advance') moved no money today — it moved when the advance was taken.
 *   expense          posted expenses, from the account they were paid out of
 *   contra_out / _in cash deposited to the bank, cash withdrawn, office cash to a counter (two lines)
 *   student_advance  advances taken (in) and refunded (out) at a counter, by method
 */
return [
    'payment' => function (array $f): array {
        return ['sql' => "SELECT p.payment_date AS mv_date, TIMESTAMP(p.payment_date, TIME(p.created_at)) AS mv_at, p.account_id, p.location_id, p.method,
                                 p.direction, p.amount, p.refund_of_id, 'payment' AS doc_type, p.id AS doc_id, p.payment_no AS doc_no, pt.name AS party_name,
                                 CONCAT_WS(' · ', IF(p.refund_of_id IS NULL, NULL, 'Refund'), NULLIF(p.reference, ''), LEFT(p.notes, 60)) AS narration,
                                 CONCAT('/accounts/payments?tab=payments&open=', p.id) AS link
                            FROM payments p JOIN parties pt ON pt.id = p.party_id
                           WHERE p.status = 'posted' AND p.method <> 'advance' AND p.payment_date BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
    'expense' => function (array $f): array {
        return ['sql' => "SELECT e.expense_date AS mv_date, TIMESTAMP(e.expense_date, TIME(e.created_at)) AS mv_at, e.account_id, e.location_id, e.method,
                                 'out' AS direction, e.total AS amount, 'expense' AS doc_type, e.id AS doc_id, e.exp_no AS doc_no,
                                 COALESCE(e.vendor_name, c.name) AS party_name, CONCAT_WS(' · ', c.name, e.description) AS narration,
                                 CONCAT('/accounts/expenses?open=', e.id) AS link
                            FROM expenses e JOIN expense_categories c ON c.id = e.category_id
                           WHERE e.status = 'posted' AND e.expense_date BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
    'contra_out' => function (array $f): array {
        return ['sql' => "SELECT c.contra_date AS mv_date, TIMESTAMP(c.contra_date, TIME(c.created_at)) AS mv_at, c.from_account_id AS account_id, a.location_id,
                                 CASE a.type WHEN 'cash' THEN 'cash' WHEN 'bank' THEN 'bank' WHEN 'upi' THEN 'upi' ELSE 'card' END AS method,
                                 'out' AS direction, c.amount, 'contra_out' AS doc_type, c.id AS doc_id, c.contra_no AS doc_no, t.name AS party_name,
                                 CONCAT_WS(' · ', CONCAT('Transfer to ', t.name), NULLIF(c.reference, '')) AS narration, '/accounts/cash-bank?tab=contra' AS link
                            FROM contra_entries c JOIN money_accounts a ON a.id = c.from_account_id JOIN money_accounts t ON t.id = c.to_account_id
                           WHERE c.status = 'posted' AND c.contra_date BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
    'contra_in' => function (array $f): array {
        return ['sql' => "SELECT c.contra_date AS mv_date, TIMESTAMP(c.contra_date, TIME(c.created_at)) AS mv_at, c.to_account_id AS account_id, a.location_id,
                                 CASE a.type WHEN 'cash' THEN 'cash' WHEN 'bank' THEN 'bank' WHEN 'upi' THEN 'upi' ELSE 'card' END AS method,
                                 'in' AS direction, c.amount, 'contra_in' AS doc_type, c.id AS doc_id, c.contra_no AS doc_no, f.name AS party_name,
                                 CONCAT_WS(' · ', CONCAT('Transfer from ', f.name), NULLIF(c.reference, '')) AS narration, '/accounts/cash-bank?tab=contra' AS link
                            FROM contra_entries c JOIN money_accounts a ON a.id = c.to_account_id JOIN money_accounts f ON f.id = c.from_account_id
                           WHERE c.status = 'posted' AND c.contra_date BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
    'student_advance' => function (array $f): array {
        return ['sql' => "SELECT DATE(a.created_at) AS mv_date, a.created_at AS mv_at, NULL AS account_id, a.location_id, a.method,
                                 IF(a.kind = 'deposit', 'in', 'out') AS direction, a.amount, 'student_advance' AS doc_type, a.id AS doc_id, a.entry_no AS doc_no,
                                 s.name AS party_name, CONCAT(IF(a.kind = 'deposit', 'Advance taken', 'Advance refunded'), COALESCE(CONCAT(' · ', a.purpose), '')) AS narration,
                                 '/pos/advances' AS link
                            FROM student_advances a JOIN students s ON s.id = a.student_id
                           WHERE a.kind IN ('deposit', 'refund') AND a.method IN ('cash', 'upi', 'bank') AND DATE(a.created_at) BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
];
