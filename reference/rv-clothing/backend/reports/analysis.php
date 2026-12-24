<?php
declare(strict_types=1);

/**
 * Combined Analysis & Expense-link reports (Phase 6: A1, A2). Contract: backend/reports/README.md.
 */
return [
    'expenses_by_campaign' => ['accounts', 'Expenses by campaign', 'Posted and pending expenses linked to each outreach campaign, with queued reach and cost per message', 'reports.financial',
        fn(Request $r, array $f): array => BriefReports::expensesByCampaign($r, $f), 'period'],
    'expenses_by_school'   => ['accounts', 'Expenses by school', 'Posted and pending expenses linked to each school and school group', 'reports.financial',
        fn(Request $r, array $f): array => BriefReports::expensesBySchool($r, $f), 'period'],
    'expenses_by_job'      => ['accounts', 'Expenses by work card', 'Posted and pending expenses linked to each production work card', 'reports.financial',
        fn(Request $r, array $f): array => BriefReports::expensesByJob($r, $f), 'period'],
    'stock_age'            => ['stock', 'Stock age, first sale & stock-outs', 'Period received, sold, returned, remaining, days to first sale, unsold age, ledger stock-out days, sales rate and days of cover', 'reports.view',
        fn(Request $r, array $f): array => BriefReports::stockAge($r, $f), 'period'],
];
