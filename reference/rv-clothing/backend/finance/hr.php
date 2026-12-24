<?php
declare(strict_types=1);

/**
 * Money HR moves (contract: backend/finance/README.md): salaries paid and salary advances given — both money out.
 * A salary counts on the day its line was marked paid; an advance on the day it was given, once approved.
 */
return [
    'salary_paid' => function (array $f): array {
        return ['sql' => "SELECT DATE(pl.paid_at) AS mv_date, pl.paid_at AS mv_at, pl.account_id, pl.location_id, pl.paid_via AS method, 'out' AS direction, pl.net_pay AS amount,
                                 'salary_paid' AS doc_type, pl.id AS doc_id, pr.run_no AS doc_no, pl.staff_name AS party_name,
                                 IF(pr.pay_cycle = 'weekly' AND pr.period_from IS NOT NULL, CONCAT('Wages ', DATE_FORMAT(pr.period_from, '%e %b'), '-', DATE_FORMAT(pr.period_to, '%e %b %Y'), ' - ', pl.staff_name),
                                    CONCAT('Salary ', DATE_FORMAT(CONCAT(pr.month, '-01'), '%b %Y'), ' - ', pl.staff_name)) AS narration,
                                 CONCAT('/teams/payroll?open=', pr.id) AS link
                            FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id
                           WHERE pl.paid_at IS NOT NULL AND pl.net_pay > 0 AND DATE(pl.paid_at) BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
    'salary_advance_given' => function (array $f): array {
        return ['sql' => "SELECT a.given_on AS mv_date, TIMESTAMP(a.given_on, TIME(COALESCE(a.paid_at, a.created_at))) AS mv_at, a.account_id, s.location_id, a.method, 'out' AS direction, a.amount,
                                 'salary_advance_given' AS doc_type, a.id AS doc_id, a.adv_no AS doc_no, s.name AS party_name,
                                 CONCAT('Salary advance - ', s.name) AS narration, CONCAT('/teams/payroll?tab=advances&open=', a.id) AS link
                            FROM salary_advances a JOIN staff s ON s.id = a.staff_id
                           WHERE a.status IN ('active','recovered') AND a.given_on BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
    // Money that came back from an advance that was paid out (an advance is never "cancelled" once given: the original outflow stays, this is the receipt).
    'salary_advance_returned' => function (array $f): array {
        return ['sql' => "SELECT r.returned_on AS mv_date, TIMESTAMP(r.returned_on, TIME(r.created_at)) AS mv_at, r.account_id, s.location_id, r.method, 'in' AS direction, r.amount,
                                 'salary_advance_returned' AS doc_type, r.id AS doc_id, CONCAT(a.adv_no, ' return') AS doc_no, s.name AS party_name,
                                 CONCAT('Salary advance returned - ', s.name) AS narration, CONCAT('/teams/payroll?tab=advances&open=', a.id) AS link
                            FROM salary_advance_returns r JOIN salary_advances a ON a.id = r.advance_id JOIN staff s ON s.id = a.staff_id
                           WHERE r.returned_on BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
];
