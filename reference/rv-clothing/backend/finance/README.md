# Money-movement providers (cash book, bank book, day book)

Every `*.php` file here adds the money its module moves to the books built by `services/MoneyBook.php`
(Accounts → Cash & Bank, AC-07). A module never writes to the books; it describes its own records:

```php
<?php
declare(strict_types=1);

return [
    // one entry per kind of record; key = doc_type
    'pos_cash_out' => function (array $f): array {
        // $f: ['from' => 'Y-m-d', 'to' => 'Y-m-d']  (MoneyBook filters accounts / locations itself)
        return ['sql' => "SELECT DATE(m.created_at) AS mv_date, m.created_at AS mv_at, m.account_id, s.location_id,
                                 'cash' AS method, 'out' AS direction, m.amount, 'pos_cash_out' AS doc_type, m.id AS doc_id,
                                 m.entry_no AS doc_no, NULL AS party_name, m.reason AS narration, '/sales/shifts' AS link
                            FROM pos_cash_movements m JOIN pos_shifts s ON s.id = m.shift_id
                           WHERE m.type = 'paid_out' AND DATE(m.created_at) BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
];
```

Every SELECT returns exactly these columns, in this order:

| column | meaning |
|---|---|
| `mv_date` | DATE of the movement |
| `mv_at` | DATETIME (ordering within a day) |
| `account_id` | `money_accounts.id`, or NULL — MoneyBook then uses the default account for `method` + `location_id`: cash → that location's cash account (else CASH-OFFICE), upi → UPI-MAIN, bank / cheque / card → BANK-MAIN |
| `location_id` | where it happened, or NULL |
| `method` | `cash`, `upi`, `bank`, `cheque`, `card` |
| `direction` | `in` (money came in) or `out` |
| `amount` | positive amount |
| `doc_type`, `doc_id`, `doc_no` | the record (doc_type = the provider key) |
| `party_name` | who paid / was paid, or NULL |
| `narration` | one line describing it |
| `link` | screen path that shows the record, or NULL |

Files: `accounts.php` (payments, expenses, contra, cheques, student advances), `pos.php` (counter cash, UPI,
card, refunds, paid-in / paid-out / drops), `hr.php` (salaries, salary advances).
