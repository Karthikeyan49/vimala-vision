<?php
declare(strict_types=1);

/**
 * Sales reports (docs/ERP-GAP-ANALYSIS.md SL-h) for the Reports Hub. The queries live in services/SalesReports.php.
 */
return [
    'sales_register'   => ['sales', 'Sales register (GST)', 'Every invoice and credit note with taxable value, CGST, SGST, IGST and place of supply', 'reports.financial',
        fn(Request $r, array $f): array => SalesReports::salesRegister($r, $f), 'period'],
    'item_sales'       => ['sales', 'Item-wise sales', 'Pieces and value sold per item (or per size), orders and counter, less returns', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::itemSales($r, $f), 'period'],
    'customer_sales'   => ['sales', 'Customer-wise sales', 'Invoiced, counter, credit notes and net per customer, with what is outstanding and overdue now', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::customerSales($r, $f), 'period'],
    'pending_orders'   => ['sales', 'Pending orders', 'Every order line still to dispatch, with how late it is and what is not yet covered by stock', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::pendingOrders($r, $f), 'balance'],
    'dispatch_register' => ['sales', 'Dispatch register', 'Dispatches in the period with invoice, transporter, vehicle, LR and e-way bill', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::dispatchRegister($r, $f), 'period'],
    'returns_register' => ['sales', 'Sales returns register', 'Returns of orders and counter bills with reason, condition and what was refunded or credited', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::returnsRegister($r, $f), 'period'],
    'sales_vs_target'  => ['sales', 'Target vs actual', 'Monthly targets per salesperson, school, channel and location against what was achieved', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::salesVsTarget($r, $f), 'period'],
    'gross_margin'     => ['sales', 'Gross margin', 'Sales before GST less the cost of what was sold, per item', 'reports.financial',
        fn(Request $r, array $f): array => SalesReports::grossMargin($r, $f), 'period'],
    'daily_sales_summary' => ['sales', 'Daily sales summary', 'Combined order invoices and counter bills per day, less returns', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::dailySalesSummary($r, $f), 'period'],
    'collection_efficiency' => ['sales', 'Collection efficiency & DSO', 'Billed vs collected %, on-time % and average days to pay per customer', 'reports.financial',
        fn(Request $r, array $f): array => SalesReports::collectionEfficiency($r, $f), 'period'],
    'returns_analysis' => ['sales', 'Returns & defect analysis', 'Returns aggregated by reason or item/size with defect % and share of gross sales', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::returnsAnalysis($r, $f), 'period'],
    'salesperson_performance' => ['sales', 'Salesperson performance (all channels)', 'Combined order and counter sales per salesperson (per-line attribution), net of returns, with gross margin', 'reports.view',
        fn(Request $r, array $f): array => SalesReports::salespersonPerformance($r, $f), 'period'],
];
