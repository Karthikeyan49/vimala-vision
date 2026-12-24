<?php
declare(strict_types=1);

/**
 * Reports from the developer brief v2.0 (docs/BRIEF-V2-PLAN.md). The queries live in services/BriefReports.php.
 */
return [
    'school_group_sales'  => ['sales', 'Sales by school group and branch', 'Counter and handover-invoiced order sales per branch, with each school group\'s total', 'reports.view',
        fn(Request $r, array $f): array => BriefReports::schoolGroupSales($r, $f), 'period'],
    'receipt_differences' => ['purchase', 'Supplier bill vs received', 'Shortages, excess and wrong items found at receipt, and how each was settled', 'reports.view',
        fn(Request $r, array $f): array => BriefReports::receiptDifferences($r, $f), 'period'],
    'order_attribution'   => ['sales', 'Orders across branches', 'Each order once (D8): where booked, stock from, money received and handover location where the sale counts', 'reports.view',
        fn(Request $r, array $f): array => BriefReports::orderAttribution($r, $f), 'period'],
    'money_by_location'   => ['accounts', 'Money received by location', 'Counter bills, order payments and student advances by the place that received the money', 'reports.view',
        fn(Request $r, array $f): array => BriefReports::moneyByLocation($r, $f), 'period'],
    'label_prints'        => ['stock', 'Labels printed', 'Every label print and reprint: where, by whom, for what — reprints with their reason', 'reports.view',
        fn(Request $r, array $f): array => BriefReports::labelPrints($r, $f), 'period'],
];
