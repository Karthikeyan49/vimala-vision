<?php
declare(strict_types=1);

/**
 * Customer, school-class and measurement reports (requiremt2.md 6.3 §8). The queries live in services/CustomerReports.php.
 */
return [
    'school_class_sales'  => ['sales', 'School, class and boy / girl sales', 'Pieces and value sold per school, class and boy / girl — the class at the sale, kept on each bill', 'reports.view',
        fn(Request $r, array $f): array => CustomerReports::schoolClassSales($r, $f), 'period'],
    'top_customers'       => ['sales', 'Highest-spending customers', 'Students, corporate staff and regular customers by what they spent in the period, with their highest bill', 'reports.view',
        fn(Request $r, array $f): array => CustomerReports::topCustomers($r, $f), 'period'],
    'pattern_size_sales'  => ['sales', 'Product, pattern and size sales', 'Pieces and value sold per garment, pattern and size — counter and orders', 'reports.view',
        fn(Request $r, array $f): array => CustomerReports::patternSizeSales($r, $f), 'period'],
    'bought_vs_made'      => ['sales', 'Bought vs made', 'What was sold, bought in and made, by how the item is sourced — and how open order lines are being met', 'reports.view',
        fn(Request $r, array $f): array => CustomerReports::boughtVsMade($r, $f), 'period'],
    'next_year_customers' => ['sales', 'Next year from this year\'s students', 'Each school\'s students in the class they move up to, with what they bought this season — for next season\'s plan', 'reports.view',
        fn(Request $r, array $f): array => CustomerReports::nextYear($r, $f), 'period'],
    'measurement_list'    => ['production', 'Measurements and confirmed sizes', 'Every approved measurement: person, class, garment, pattern, trial and final size, fit, measurements and instructions', 'reports.view',
        fn(Request $r, array $f): array => CustomerReports::measurementList($r, $f), 'balance'],
    'fit_summary'         => ['production', 'Standard, alteration and custom', 'Pieces to supply as standard sizes, standard sizes to alter, and custom-stitched, per school or client and garment', 'reports.view',
        fn(Request $r, array $f): array => CustomerReports::fitSummary($r, $f), 'balance'],
];
