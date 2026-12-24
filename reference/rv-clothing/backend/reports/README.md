# Report plug-ins

Every `*.php` file here is loaded by `ReportController::catalog()` and adds reports to the Reports Hub
(AC-03) without touching the controller. A file returns:

```php
<?php
declare(strict_types=1);

return [
    'purchase_register' => ['purchase', 'Purchase register', 'Supplier bills in the period with GST', 'reports.financial',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $rows = Database::fetchAll('SELECT … WHERE b.bill_date BETWEEN ? AND ?' . ReportController::loc($f, 'g.location_id', $p), $p);
            return ReportController::out([
                ReportController::col('bill_no', 'Bill'),
                ReportController::col('taxable', 'Taxable', 'money'),
            ], $rows, ['taxable' => array_sum(array_column($rows, 'taxable'))]);
        }, 'period'],
];
```

- `[group, title, description, permission, callable, basis]`.
  - Groups (hub tabs): `sales`, `purchase`, `stock`, `production`, `accounts`, `gst`, `people`.
  - `basis` (ANA-06): `'period'` (figures accumulated over `from..to`) or `'balance'` (current / as-of balances).
- Rows may include `'_open' => '/route?...'` (click row to drill down into the underlying records) and `'_links' => ['col_key' => '/route?...']`.
- `$f` holds the shared filters: `from`, `to`, `location_ids` (already limited to the user's locations;
  use `ReportController::loc()`), `school_id`, `party_id`, `item_id`, `category`, `channel`, `group_by`,
  `include_returns`. Use `ReportController::item()` for the item filters.
- Column types: `text`, `qty`, `money`, `number`, `date`, `pct`. Keys must be unique across all files.
- One file per workstream: `purchase.php`, `inventory.php`, `production.php`, `sales.php`, `pos.php`,
  `accounts.php`, `gst.php`, `hr.php`, `customers.php`, `brief_v2.php`, `analysis.php`.
