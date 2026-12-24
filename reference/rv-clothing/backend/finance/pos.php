<?php
declare(strict_types=1);

/**
 * Counter money for the cash / bank / day books (contract: backend/finance/README.md).
 * Voided bills are left out everywhere. Student advances are Accounts' (finance/accounts.php), not here.
 * Account NULL = the default for the method at the location (a counter's cash drawer, UPI-MAIN, BANK-MAIN).
 */
$bill = function (string $key, string $amountCol, string $method, string $label): callable {
    return function (array $f) use ($key, $amountCol, $method, $label): array {
        return ['sql' => "SELECT DATE(b.billed_at) AS mv_date, b.billed_at AS mv_at, NULL AS account_id, b.location_id,
                                 '$method' AS method, 'in' AS direction, b.$amountCol AS amount, '$key' AS doc_type, b.id AS doc_id,
                                 b.bill_no AS doc_no, b.customer_name AS party_name, CONCAT('$label on counter bill ', b.bill_no) AS narration,
                                 CONCAT('/sales/pos?tab=bills&search=', b.bill_no) AS link
                            FROM pos_bills b
                           WHERE b.status <> 'void' AND b.$amountCol > 0 AND DATE(b.billed_at) BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    };
};

/** Refunds use the same default account as receipts of that method. */
$refund = function (string $method, string $label): callable {
    return function (array $f) use ($method, $label): array {
        $returns = MoneyBook::POS_REFUNDS_SQL;
        return ['sql' => "SELECT r.return_date AS mv_date, r.created_at AS mv_at, NULL AS account_id, r.location_id,
                                 '$method' AS method, 'out' AS direction, r.{$method}_refund AS amount, 'pos_{$method}_refund_out' AS doc_type, r.id AS doc_id,
                                 r.return_no AS doc_no, r.customer_name AS party_name, CONCAT('$label refund on counter bill ', r.bill_no) AS narration,
                                 CONCAT('/sales/pos?tab=bills&search=', r.bill_no) AS link
                            FROM ($returns) r
                           WHERE r.{$method}_refund > 0 AND r.return_date BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    };
};

/** A shift's cash movement of one type, in or out of the counter's cash. */
$move = function (string $key, string $type, string $direction, string $narration): callable {
    return function (array $f) use ($key, $type, $direction, $narration): array {
        return ['sql' => "SELECT DATE(m.created_at) AS mv_date, m.created_at AS mv_at, NULL AS account_id, s.location_id,
                                 'cash' AS method, '$direction' AS direction, m.amount, '$key' AS doc_type, m.id AS doc_id,
                                 m.entry_no AS doc_no, NULL AS party_name,
                                 CONCAT('$narration', IF(m.category IS NULL, '', CONCAT(' (', m.category, ')')), IF(m.reason IS NULL, '', CONCAT(': ', m.reason))) AS narration,
                                 CONCAT('/sales/shifts?open=', s.id) AS link
                            FROM pos_cash_movements m JOIN pos_shifts s ON s.id = m.shift_id
                           WHERE m.type = '$type' AND DATE(m.created_at) BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    };
};

return [
    'pos_cash_in'  => $bill('pos_cash_in', 'cash_amount', 'cash', 'Cash'),
    'pos_upi_in'   => $bill('pos_upi_in', 'upi_amount', 'upi', 'UPI'),
    'pos_card_in'  => $bill('pos_card_in', 'card_amount', 'card', 'Card'),

    'pos_cash_refund_out' => $refund('cash', 'Cash'),
    'pos_upi_refund_out'  => $refund('upi', 'UPI'),

    'pos_paid_in'  => $move('pos_paid_in', 'paid_in', 'in', 'Cash put into the drawer'),
    'pos_paid_out' => $move('pos_paid_out', 'paid_out', 'out', 'Paid out of the drawer'),
    'pos_drop_out' => $move('pos_drop_out', 'drop', 'out', 'Cash drop out of the counter'),

    // The other leg of a drop: into the office cash box or a bank account.
    'pos_drop_in' => function (array $f): array {
        return ['sql' => "SELECT DATE(m.created_at) AS mv_date, m.created_at AS mv_at, COALESCE(m.to_account_id, (SELECT id FROM money_accounts WHERE code = 'CASH-OFFICE')) AS account_id, s.location_id,
                                 IF(a.type = 'bank', 'bank', 'cash') AS method, 'in' AS direction, m.amount, 'pos_drop_in' AS doc_type, m.id AS doc_id,
                                 m.entry_no AS doc_no, NULL AS party_name, CONCAT('Cash drop from ', l.name, IF(m.reason IS NULL, '', CONCAT(': ', m.reason))) AS narration,
                                 CONCAT('/sales/shifts?open=', s.id) AS link
                            FROM pos_cash_movements m JOIN pos_shifts s ON s.id = m.shift_id JOIN locations l ON l.id = s.location_id LEFT JOIN money_accounts a ON a.id = m.to_account_id
                           WHERE m.type = 'drop' AND DATE(m.created_at) BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
];
