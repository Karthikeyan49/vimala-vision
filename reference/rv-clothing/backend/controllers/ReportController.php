<?php
declare(strict_types=1);

/**
 * AC-03 Reports Hub — ready-made reports with shared date, location, school and
 * channel filters (FR-058, FR-059). Checks (blueprint AC-03):
 *   • access is filtered by location (Scope) and role (financial reports)
 *   • metres, pieces and rupees are never added together — quantity totals are
 *     grouped by unit
 *   • the export uses the same query and filters as the screen
 */
class ReportController
{
    /** key => [group, title, description, permission, callable|null, basis ('period'|'balance')] */
    private const CATALOG = [
        'sales_by_channel'       => ['sales', 'Sales by channel', 'Order, counter and website sales by channel for the period', 'reports.view', null, 'period'],
        'location_sales'         => ['sales', 'Location-wise sales', 'Counter bills and dispatched orders per shop, stall and warehouse', 'reports.view', null, 'period'],
        'daily_counter'          => ['sales', 'Daily counter (cash / UPI)', 'Per counter per day: bills, cash, UPI and refunds', 'reports.view', null, 'period'],
        'school_sales'           => ['sales', 'School-wise sales', 'Pieces and value sold per school and school group, at stalls and on orders', 'reports.view', null, 'period'],
        'salesperson_commission' => ['sales', 'Salesperson commission', 'Counter bills and delivered orders per salesperson with their commission % and amount', 'reports.view', null, 'period'],
        'current_stock'          => ['stock', 'Current stock', 'On hand, reserved, available and in transit per SKU and location', 'reports.view', null, 'balance'],
        'low_stock'              => ['stock', 'Minimum stock alerts', 'Every SKU / location at or below its minimum', 'reports.view', null, 'balance'],
        'stock_ageing'           => ['stock', 'Stock ageing', 'Stock on hand by days since it came to the business', 'reports.view', null, 'balance'],
        'movement_register'      => ['stock', 'Movement register', 'Every posted stock movement in the period', 'reports.view', null, 'period'],
        'pending_transfers'      => ['stock', 'Pending transfers', 'Requested and in-transit transfers with their age', 'reports.view', null, 'balance'],
        'adjustment_variance'    => ['stock', 'Adjustment variance', 'Single-SKU stock adjustments with book vs counted quantity (stock-take sessions are in "Stock count variance")', 'reports.view', null, 'period'],
        'wo_consumption'         => ['production', 'Work-order consumption', 'Planned vs actual fabric and yield per work card', 'reports.view', null, 'period'],
        'unit_outstanding'       => ['production', 'Fabric at units', 'Fabric issued and not yet accounted for, per unit', 'reports.view', null, 'balance'],
        'cutting_wastage'        => ['production', 'Cutting waste', 'Sets cut, fabric used and waste % per school and fabric', 'reports.view', null, 'period'],
        'job_work_charges'       => ['production', 'Job-work charges', 'Good pieces × agreed job rate per unit and work card', 'reports.financial', null, 'period'],
        'purchase_outstanding'   => ['purchase', 'Purchase outstanding', 'Open PO quantities and expected arrival (lead time)', 'reports.view', null, 'balance'],
        'receivables'            => ['accounts', 'Receivables ageing', 'Unpaid sales invoices by party and age', 'reports.financial', null, 'balance'],
        'payables'               => ['accounts', 'Payables ageing', 'Unpaid supplier bills by party and age', 'reports.financial', null, 'balance'],
        'payments_register'      => ['accounts', 'Payments register', 'Money received and paid in the period', 'reports.financial', null, 'period'],
    ];

    /**
     * Fallback balance classification if a plug-in omits index [5]. Built-ins and all workspace plug-ins declare it explicitly.
     */
    private const BALANCE_FALLBACK = [
        'current_stock', 'low_stock', 'stock_ageing', 'pending_transfers', 'unit_outstanding', 'purchase_outstanding',
        'receivables', 'payables', 'stock_valuation', 'dead_stock', 'pending_orders', 'measurement_list', 'fit_summary',
        'msme_dues', 'party_balances', 'wip_by_stage', 'plan_vs_actual', 'advances_outstanding',
    ];

    /**
     * The built-in reports plus every plug-in file in backend/reports/*.php. A plug-in returns
     *   ['key' => [group, title, description, permission, callable(Request $r, array $filters): array, 'period'|'balance']]
     * and builds its result with ReportController::out() / col() (and loc() / item() for filters).
     * Groups shown as tabs: sales, stock, production, purchase, accounts, gst, people.
     */
    /** A report that was folded into another: old key => the key that replaced it (saved views and links keep working). */
    private const ALIASES = ['invoice_register' => 'sales_register'];

    /**
     * Finance reports about the whole business (parties, the cash and bank books, TDS, MSME dues, GST) that cannot be cut
     * by location. FR-007 / D-23: a login limited to some locations does not see them.
     */
    private const COMPANY_WIDE = [
        'day_book', 'purchase_register', 'tds_register', 'cheque_register', 'party_balances', 'msme_dues',
        'gstr1_summary', 'gstr3b_summary', 'hsn_summary', 'itc_register',
    ];

    /**
     * Per-report filter, period-mode and grouping metadata (GA4A-22, GA2-31).
     * `period_mode`: 'range' (from..to), 'month' (full month of `to`), 'as_of' (balances as on `to`), 'snapshot' (live today).
     */
    private const REPORT_META = [
        // Sales & POS
        'sales_by_channel'       => ['filters' => ['from', 'to', 'location_ids', 'channel', 'include_returns']],
        'location_sales'         => ['filters' => ['from', 'to', 'location_ids', 'include_returns']],
        'daily_counter'          => ['filters' => ['from', 'to', 'location_ids', 'device_id']],
        'school_sales'           => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'channel', 'include_returns']],
        'salesperson_commission' => ['filters' => ['from', 'to', 'location_ids']],
        'sales_register'         => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'channel', 'include_returns'], 'party_role' => 'customer'],
        'item_sales'             => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'item_id', 'category', 'channel', 'group_by', 'include_returns'], 'party_role' => 'customer',
                                     'group_by_options' => [['value' => '', 'label' => 'By item'], ['value' => 'size', 'label' => 'By size (SKU)']]],
        'customer_sales'         => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'channel', 'include_returns'], 'party_role' => 'customer'],
        'pending_orders'         => ['filters' => ['location_ids', 'school_id', 'party_id', 'item_id', 'category', 'channel'], 'period_mode' => 'snapshot', 'party_role' => 'customer'],
        'dispatch_register'      => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'channel'], 'party_role' => 'customer'],
        'returns_register'       => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'channel'], 'party_role' => 'customer'],
        'sales_vs_target'        => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'channel', 'group_by'],
                                     'group_by_options' => [['value' => '', 'label' => 'All dimensions'], ['value' => 'salesperson', 'label' => 'Salespeople'], ['value' => 'school', 'label' => 'Schools'], ['value' => 'channel', 'label' => 'Channels'], ['value' => 'location', 'label' => 'Locations']]],
        'gross_margin'           => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'item_id', 'category', 'channel', 'include_returns'], 'party_role' => 'customer'],
        'counter_bills'          => ['filters' => ['from', 'to', 'location_ids', 'device_id', 'school_id', 'party_id'], 'party_role' => 'customer'],
        'tender_summary'         => ['filters' => ['from', 'to', 'location_ids']],
        'hourly_sales'           => ['filters' => ['from', 'to', 'location_ids']],
        'discounts_overrides'    => ['filters' => ['from', 'to', 'location_ids']],
        'voids_returns'          => ['filters' => ['from', 'to', 'location_ids']],
        'cashier_summary'        => ['filters' => ['from', 'to', 'location_ids']],
        'shift_register'         => ['filters' => ['from', 'to', 'location_ids']],
        'school_class_sales'     => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'include_returns']],
        'top_customers'          => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'include_returns']],
        'pattern_size_sales'     => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'include_returns']],
        'bought_vs_made'         => ['filters' => ['from', 'to', 'location_ids']],
        'next_year_customers'    => ['filters' => ['from', 'to', 'school_id']],
        'school_group_sales'     => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'channel', 'include_returns']],
        'order_attribution'      => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'channel'], 'party_role' => 'customer'],
        'dhobi_marking'          => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],
        'crm_pipeline'           => ['filters' => ['from', 'to', 'location_ids', 'staff_id', 'season', 'group_by'],
                                     'group_by_options' => [['value' => '', 'label' => 'Staff & office'], ['value' => 'staff', 'label' => 'By staff'], ['value' => 'office', 'label' => 'By office']]],
        'crm_stage_times'        => ['filters' => ['from', 'to', 'location_ids', 'staff_id', 'season']],
        'daily_sales_summary'    => ['filters' => ['from', 'to', 'location_ids', 'channel', 'include_returns']],
        'collection_efficiency'  => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'channel'], 'party_role' => 'customer'],
        'returns_analysis'       => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category', 'channel', 'group_by'],
                                     'group_by_options' => [['value' => '', 'label' => 'By reason'], ['value' => 'item', 'label' => 'By item & size']]],
        'stall_performance'      => ['filters' => ['from', 'to', 'location_ids', 'school_id']],
        'offers_performance'     => ['filters' => ['from', 'to', 'location_ids', 'school_id']],
        'salesperson_performance'=> ['filters' => ['from', 'to', 'location_ids', 'school_id', 'channel', 'include_returns']],

        // Stock / Inventory
        'current_stock'          => ['filters' => ['location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot'],
        'low_stock'              => ['filters' => ['location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot'],
        'stock_ageing'           => ['filters' => ['location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot'],
        'movement_register'      => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category']],
        'pending_transfers'      => ['filters' => ['location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot'],
        'adjustment_variance'    => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category']],
        'stock_summary'          => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category', 'group_by'],
                                     'group_by_options' => [['value' => '', 'label' => 'All locations combined'], ['value' => 'location', 'label' => 'Per location']]],
        'stock_valuation'        => ['filters' => ['to', 'location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'as_of'],
        'abc_analysis'           => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category']],
        'dead_stock'             => ['filters' => ['location_ids', 'school_id', 'item_id', 'category', 'days'], 'period_mode' => 'snapshot'],
        'material_issue_register'=> ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category']],
        'count_variance'         => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category']],
        'label_prints'           => ['filters' => ['from', 'to', 'location_ids']],
        'stock_age'              => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'category']],
        'fabric_roll_ageing'     => ['filters' => ['location_ids', 'school_id', 'item_id', 'days'], 'period_mode' => 'snapshot'],
        'size_curve_matrix'      => ['filters' => ['location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot'],
        'piece_barcode_reconciliation' => ['filters' => ['location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot'],

        // Production
        'wo_consumption'         => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'item_id'], 'party_role' => 'vendor'],
        'unit_outstanding'       => ['filters' => ['location_ids', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot'],
        'cutting_wastage'        => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id']],
        'job_work_charges'       => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'item_id'], 'party_role' => 'vendor'],
        'challan_register'       => ['filters' => ['from', 'to', 'location_ids', 'party_id'], 'party_role' => 'vendor'],
        'itc04'                  => ['filters' => ['from', 'to', 'location_ids', 'party_id'], 'party_role' => 'vendor'],
        'cost_variance'          => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id']],
        'trims_consumption'      => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id']],
        'unit_output'            => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'group_by'],
                                     'group_by_options' => [['value' => '', 'label' => 'By day'], ['value' => 'week', 'label' => 'By week']]],
        'wip_by_stage'           => ['filters' => ['location_ids', 'school_id', 'item_id'], 'period_mode' => 'snapshot'],
        'plan_vs_actual'         => ['filters' => ['school_id', 'item_id'], 'period_mode' => 'snapshot'],
        'measurement_list'       => ['filters' => ['school_id', 'party_id', 'item_id'], 'period_mode' => 'snapshot', 'party_role' => 'customer'],
        'fit_summary'            => ['filters' => ['school_id', 'party_id'], 'period_mode' => 'snapshot', 'party_role' => 'customer'],
        'stage_wages'            => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id', 'staff_id', 'group_by'],
                                     'group_by_options' => [['value' => '', 'label' => 'Detailed lines'], ['value' => 'unit', 'label' => 'By unit'], ['value' => 'stage', 'label' => 'By stage'], ['value' => 'staff', 'label' => 'By staff']]],
        'school_season_economics'=> ['filters' => ['from', 'to', 'location_ids', 'school_id', 'include_returns']],
        'unit_turnaround'        => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'party_id', 'item_id'], 'party_role' => 'vendor'],
        'overdue_work_cards'     => ['filters' => ['location_ids', 'school_id', 'party_id', 'item_id', 'days'], 'period_mode' => 'snapshot', 'party_role' => 'vendor'],

        // Purchase
        'purchase_outstanding'   => ['filters' => ['location_ids', 'party_id', 'school_id', 'item_id', 'category'], 'period_mode' => 'snapshot', 'party_role' => 'vendor'],
        'po_register'            => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],
        'grn_register'           => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],
        'vendor_purchases'       => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],
        'item_purchase_rates'    => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],
        'vendor_performance'     => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],
        'requisition_status'     => ['filters' => ['from', 'to', 'location_ids', 'item_id', 'category']],
        'purchase_return_register'=>['filters' => ['from', 'to', 'location_ids', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],
        'msme_dues'              => ['filters' => ['party_id'], 'period_mode' => 'snapshot', 'party_role' => 'vendor'],
        'credit_purchase'        => ['filters' => ['from', 'to', 'location_ids', 'party_id'], 'party_role' => 'vendor'],
        'receipt_differences'    => ['filters' => ['from', 'to', 'location_ids', 'party_id'], 'party_role' => 'vendor'],
        'unbilled_grns'          => ['filters' => ['location_ids', 'party_id'], 'period_mode' => 'snapshot', 'party_role' => 'vendor'],
        'rfq_comparison'         => ['filters' => ['from', 'to', 'location_ids', 'party_id', 'item_id', 'category'], 'party_role' => 'vendor'],

        // Accounts & GST
        'receivables'            => ['filters' => ['location_ids', 'party_id'], 'period_mode' => 'snapshot', 'party_role' => 'customer'],
        'payables'               => ['filters' => ['party_id'], 'period_mode' => 'snapshot', 'party_role' => 'vendor'],
        'payments_register'      => ['filters' => ['from', 'to', 'party_id'], 'party_role' => 'any'],
        'day_book'               => ['filters' => ['from', 'to']],
        'purchase_register'      => ['filters' => ['from', 'to', 'party_id'], 'party_role' => 'vendor'],
        'expense_register'       => ['filters' => ['from', 'to', 'location_ids']],
        'tds_register'           => ['filters' => ['from', 'to', 'party_id'], 'party_role' => 'vendor'],
        'cheque_register'        => ['filters' => ['from', 'to']],
        'party_balances'         => ['filters' => ['to', 'party_id'], 'period_mode' => 'as_of', 'party_role' => 'any'],
        'money_by_location'      => ['filters' => ['from', 'to', 'location_ids']],
        'expenses_by_campaign'   => ['filters' => ['from', 'to', 'location_ids']],
        'expenses_by_school'     => ['filters' => ['from', 'to', 'location_ids', 'school_id']],
        'expenses_by_job'        => ['filters' => ['from', 'to', 'location_ids', 'school_id', 'item_id']],
        'gstr1_summary'          => ['filters' => ['to'], 'period_mode' => 'month'],
        'gstr3b_summary'         => ['filters' => ['to'], 'period_mode' => 'month'],
        'hsn_summary'            => ['filters' => ['to'], 'period_mode' => 'month'],
        'itc_register'           => ['filters' => ['to'], 'period_mode' => 'month'],

        // People / HR
        'attendance_summary'     => ['filters' => ['from', 'to', 'location_ids']],
        'late_register'          => ['filters' => ['from', 'to', 'location_ids']],
        'leave_register'         => ['filters' => ['from', 'to', 'location_ids']],
        'salary_register'        => ['filters' => ['from', 'to', 'location_ids']],
        'pf_esi_register'        => ['filters' => ['from', 'to', 'location_ids']],
        'stage_wages_by_worker'  => ['filters' => ['from', 'to', 'location_ids']],
        'advances_outstanding'   => ['filters' => ['location_ids'], 'period_mode' => 'snapshot'],
    ];

    public static function metaFor(string $key, array $def): array
    {
        $basis = self::basisFor($key, $def);
        $m = self::REPORT_META[$key] ?? [];
        $companyWide = in_array($key, self::COMPANY_WIDE, true);
        $periodMode = $m['period_mode'] ?? ($basis === 'balance' ? 'snapshot' : 'range');
        $filters = $m['filters'] ?? ($basis === 'balance' ? ['location_ids'] : ['from', 'to', 'location_ids']);
        return [
            'basis' => $basis,
            'basis_label' => self::basisLabel($basis),
            'period_mode' => $periodMode,
            'company_wide' => $companyWide,
            'supported_filters' => $filters,
            'group_by_options' => $m['group_by_options'] ?? [],
            'party_role' => $m['party_role'] ?? null,
        ];
    }

    private static function allowedFor(array $user, string $key, string $perm): bool
    {
        if (!Permission::can($user, $perm)) return false;
        return !in_array($key, self::COMPANY_WIDE, true) || Scope::locations($user) === null;
    }

    public static function catalog(): array
    {
        static $all = null;
        if ($all !== null) return $all;
        $all = self::CATALOG;
        foreach (glob(__DIR__ . '/../reports/*.php') ?: [] as $file) {
            $defs = require $file;
            if (!is_array($defs)) continue;
            foreach ($defs as $key => $def) {
                if (isset($all[$key])) throw new AppException("Report $key is defined twice", 500, 'server_error');
                $all[$key] = $def;
            }
        }
        return $all;
    }

    public static function basisFor(string $key, array $def): string
    {
        $b = $def[5] ?? (in_array($key, self::BALANCE_FALLBACK, true) ? 'balance' : 'period');
        return in_array($b, ['period', 'balance'], true) ? $b : 'period';
    }

    public static function basisLabel(string $basis): string
    {
        return $basis === 'balance' ? 'Current balances' : 'Period figures';
    }

    // GET /reports — the hub's list, by tab.
    public function index(Request $request): void
    {
        $out = [];
        foreach (self::catalog() as $key => $def) {
            [$group, $title, $desc, $perm] = $def;
            if (!self::allowedFor($request->user, $key, $perm)) continue;
            $meta = self::metaFor($key, $def);
            $out[] = [
                'key' => $key, 'group' => $group, 'title' => $title, 'description' => $desc,
                'financial' => $perm === 'reports.financial',
            ] + $meta;
        }
        $views = Database::fetchAll('SELECT id, name, report_key, filters, created_at FROM report_views WHERE user_id = ? ORDER BY name', [(int)$request->user['user_id']]);
        foreach ($views as &$v) { $v['filters'] = json_decode((string)$v['filters'], true) ?: []; $v['report_key'] = self::ALIASES[$v['report_key']] ?? $v['report_key']; }
        Response::success(['reports' => $out, 'saved_views' => $views]);
    }

    // GET /reports/{key}?from=&to=&location_ids=1,2&school_id=&party_id=&item_id=&category=&channel=&group_by=&include_returns=
    public function run(Request $request): void
    {
        $key = (string)$request->param('key');
        $key = self::ALIASES[$key] ?? $key;
        $catalog = self::catalog();
        if (!isset($catalog[$key])) throw AppException::notFound('Report');
        Permission::assert($request, $catalog[$key][3]);
        if (!self::allowedFor($request->user, $key, $catalog[$key][3])) {
            throw AppException::forbidden('This report covers every location, so it is only for logins that see all locations.');
        }
        $f = $this->filters($request);
        $result = isset($catalog[$key][4]) ? call_user_func($catalog[$key][4], $request, $f) : $this->$key($request, $f);
        $meta = self::metaFor($key, $catalog[$key]);
        $result['key'] = $key;
        $result['title'] = $catalog[$key][1];
        $result['description'] = $catalog[$key][2];
        $result['basis'] = $meta['basis'];
        $result['basis_label'] = $meta['basis_label'];
        $result['period_mode'] = $meta['period_mode'];
        $result['company_wide'] = $meta['company_wide'];
        $result['supported_filters'] = $meta['supported_filters'];
        $result['group_by_options'] = $meta['group_by_options'];
        $result['party_role'] = $meta['party_role'];
        if ($meta['period_mode'] === 'month') {
            $result['period_month'] = substr($f['to'], 0, 7);
        }
        $result['filters'] = $f;
        Response::success($result);
    }

    // POST /report-views { name, report_key, filters }
    public function saveView(Request $request): void
    {
        $in = new Input($request->body());
        $name = $in->str('name', true, 80, 'View name');
        $key = $in->enum('report_key', array_keys(self::catalog()), true);
        $in->done();
        $filters = is_array($request->input('filters')) ? $request->input('filters') : [];
        $id = Database::insert('report_views', ['user_id' => (int)$request->user['user_id'], 'name' => $name, 'report_key' => $key, 'filters' => json_encode($filters)]);
        Response::success(['id' => $id], 'View saved', 201);
    }

    // DELETE /report-views/{id}
    public function deleteView(Request $request): void
    {
        Database::execute('DELETE FROM report_views WHERE id = ? AND user_id = ?', [(int)$request->param('id'), (int)$request->user['user_id']]);
        Response::success(null, 'View removed');
    }

    // ── filters ─────────────────────────────────────────────────────────────

    private function filters(Request $request): array
    {
        $from = (string)$request->query('from', '');
        $to = (string)$request->query('to', '');
        $valid = fn($d) => (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', $d);
        $rawLocs = (string)$request->query('location_ids', '');
        if ($rawLocs === '' && $request->query('location_id', '') !== '') {
            $rawLocs = (string)$request->query('location_id', '');
        }
        $locs = array_values(array_filter(array_map('intval', explode(',', $rawLocs))));
        $allowed = Scope::locations($request->user);
        if ($allowed !== null) $locs = $locs ? array_values(array_intersect($locs, $allowed)) : $allowed;
        $daysRaw = $request->query('days', '');
        $days = ($daysRaw !== '' && is_numeric($daysRaw)) ? max(1, min(3650, (int)$daysRaw)) : null;
        return [
            'from' => $valid($from) ? $from : date('Y-m-01'),
            'to' => $valid($to) ? $to : date('Y-m-d'),
            'location_ids' => $locs,
            'restricted' => $allowed !== null,
            'school_id' => (int)$request->query('school_id', 0) ?: null,
            'party_id' => (int)$request->query('party_id', 0) ?: null,
            'item_id' => (int)$request->query('item_id', 0) ?: null,
            'category' => in_array($request->query('category'), ['fabric', 'garment', 'cut_kit', 'accessory', 'essential'], true) ? $request->query('category') : null,
            'channel' => in_array($request->query('channel'), ['school', 'wholesale', 'institution', 'website', 'retail', 'counter', 'retail_pos', 'stall'], true) ? $request->query('channel') : null,
            'group_by' => (string)$request->query('group_by', ''),
            'include_returns' => $request->query('include_returns', '1') !== '0',
            'days' => $days,
            'device_id' => (int)$request->query('device_id', 0) ?: null,
            'staff_id' => (int)$request->query('staff_id', 0) ?: null,
            'user_id' => (int)$request->query('user_id', 0) ?: null,
            'season' => trim((string)$request->query('season', '')) ?: null,
        ];
    }

    /** " AND col IN (…)" for the chosen (or permitted) locations. */
    public static function loc(array $f, string $col, array &$p): string
    {
        if (!$f['location_ids']) return $f['restricted'] ? ' AND 1 = 0' : '';
        array_push($p, ...$f['location_ids']);
        return " AND $col IN (" . Database::placeholders($f['location_ids']) . ')';
    }

    public static function item(array $f, string $alias, array &$p): string
    {
        $s = '';
        if ($f['item_id']) { $s .= " AND $alias.id = ?"; $p[] = $f['item_id']; }
        if ($f['category']) { $s .= " AND $alias.item_type = ?"; $p[] = $f['category']; }
        if ($f['school_id']) { $s .= " AND $alias.school_id = ?"; $p[] = $f['school_id']; }
        return $s;
    }

    public static function out(array $columns, array $rows, array $totals = [], array $meta = []): array
    {
        $floats = array_column(array_filter($columns, fn($c) => in_array($c['type'] ?? '', ['qty', 'money', 'number', 'pct'], true)), 'key');
        return $meta + ['columns' => $columns, 'rows' => Cast::rows($rows, $floats), 'totals' => $totals];
    }

    public static function col(string $key, string $label, string $type = 'text'): array
    {
        return ['key' => $key, 'label' => $label, 'type' => $type];
    }

    // ── shared reconciliation helpers ───────────────────────────────────────

    /** Whether a column exists in the active database (cached per request, safe across concurrent pack migrations). */
    public static function hasColumn(string $table, string $column): bool
    {
        static $cache = [];
        $k = "$table.$column";
        if (array_key_exists($k, $cache)) return $cache[$k];
        return $cache[$k] = (bool)Database::value(
            'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1',
            [$table, $column]
        );
    }

    /** SQL expression for a POS line's net value (prorating header bill discount, matching Payroll::commissionLineSubquery). */
    public static function posLineNetExpr(string $pl = 'pl', string $b = 'b'): string
    {
        return "CASE WHEN $b.subtotal > 0 THEN $pl.line_total * ($b.net_amount / $b.subtotal) ELSE $pl.line_total END";
    }

    /** SQL expression for a POS sales_return_lines row's net value (prorating original bill discount). */
    public static function posRetLineNetExpr(string $rl = 'x', string $pl = 'pl', string $b = 'b'): string
    {
        $unit = "CASE WHEN $pl.id IS NOT NULL AND $pl.qty > 0 THEN ($pl.line_total / $pl.qty) ELSE $rl.rate END";
        $factor = "CASE WHEN $b.id IS NOT NULL AND $b.subtotal > 0 THEN ($b.net_amount / $b.subtotal) ELSE 1 END";
        return "(ROUND($rl.qty * ($unit) * ($factor), 2) - $rl.claw)";   // less the offer money held back, on the line it belongs to
    }

    /** SQL expression for a dispatch_lines row's invoiced value ('total' or 'taxable'), honoring money_snapshot with invoice-prorated fallback. */
    public static function dispatchLineInvoiceExpr(string $field = 'total', string $dl = 'dl', string $sl = 'sl', string $i = 'i'): string
    {
        $invCol = $field === 'taxable' ? "$i.taxable" : "$i.total";
        $base = "($dl.qty * $sl.amount / NULLIF($sl.qty, 0))";
        $denom = "(SELECT SUM(dl_s.qty * sl_s.amount / NULLIF(sl_s.qty, 0)) FROM dispatch_lines dl_s JOIN sales_order_lines sl_s ON sl_s.id = dl_s.so_line_id WHERE dl_s.dispatch_id = $dl.dispatch_id)";
        $fallback = "CASE WHEN ($denom) > 0 THEN $base * ($invCol / ($denom)) ELSE $base END";
        if (self::hasColumn('dispatch_lines', 'money_snapshot')) {
            $jsonKey = $field === 'taxable' ? '$.taxable' : '$.total';
            return "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT($dl.money_snapshot, '$jsonKey')) AS DECIMAL(14,2)), $fallback)";
        }
        return $fallback;
    }

    // ── sales ───────────────────────────────────────────────────────────────

    private function sales_by_channel(Request $r, array $f): array
    {
        $rows = [];
        if (!$f['channel'] || in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
            $p = [$f['from'], $f['to']];
            $typeSql = $f['channel'] === 'stall' ? " AND l.type = 'stall'" : ($f['channel'] === 'retail_pos' ? " AND l.type <> 'stall'" : '');
            $chLabel = $f['channel'] ?: 'counter';
            $sql = "SELECT '$chLabel' AS channel, COUNT(*) AS documents, COALESCE(SUM(b.net_amount),0) AS value
                      FROM pos_bills b JOIN locations l ON l.id = b.location_id
                     WHERE DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'$typeSql" . $this->loc($f, 'b.location_id', $p);
            $rows = array_merge($rows, Database::fetchAll($sql, $p));
        }
        if (!$f['channel'] || !in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
            $p2 = [$f['from'], $f['to']];
            $chSql = $f['channel'] ? ' AND so.channel = ?' : '';
            if ($f['channel']) $p2[] = $f['channel'];
            $sql2 = "SELECT so.channel, COUNT(DISTINCT i.id) AS documents, COALESCE(SUM(i.total),0) AS value
                       FROM invoices i JOIN sales_orders so ON so.id = i.so_id
                      WHERE i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                        AND i.invoice_date BETWEEN ? AND ?$chSql" . $this->loc($f, 'i.location_id', $p2) . ' GROUP BY so.channel';
            $rows = array_merge($rows, Database::fetchAll($sql2, $p2));
            // Standalone customer invoices / debit notes without a sales order (excluding POS on-account mirrors).
            if (!$f['channel']) {
                $p2b = [$f['from'], $f['to']];
                $standalone = Database::fetch(
                    "SELECT COUNT(*) AS documents, COALESCE(SUM(i.total),0) AS value
                       FROM invoices i
                      WHERE i.so_id IS NULL AND i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                        AND i.invoice_date BETWEEN ? AND ?" . $this->loc($f, 'i.location_id', $p2b),
                    $p2b
                );
                if ($standalone && (int)$standalone['documents'] > 0) {
                    $rows[] = ['channel' => 'direct / debit notes', 'documents' => (int)$standalone['documents'], 'value' => round((float)$standalone['value'], 2), '_open' => '/accounts/notes'];
                }
            }
        }
        if ($f['include_returns']) {
            $retVal = 0.0;
            $retDocs = 0;
            if (!$f['channel'] || in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
                $p3 = [$f['from'], $f['to']];
                $typeSql = $f['channel'] === 'stall' ? " AND l.type = 'stall'" : ($f['channel'] === 'retail_pos' ? " AND l.type <> 'stall'" : '');
                $retExpr = self::posRetLineNetExpr('x', 'pl', 'b');
                $posRet = Database::fetch(
                    "SELECT COUNT(DISTINCT t.id) AS docs,
                            COALESCE(SUM(t.line_val), 0) - COALESCE(SUM(t.clawback), 0) AS val
                       FROM (
                         SELECT sr.id, 0 AS clawback,
                                COALESCE((SELECT SUM($retExpr) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0) AS line_val
                           FROM sales_returns sr
                           JOIN pos_bills b ON b.id = sr.source_id
                           JOIN locations l ON l.id = sr.location_id
                          WHERE sr.source_type = 'pos_bill' AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%') AND sr.return_date BETWEEN ? AND ?$typeSql" . $this->loc($f, 'sr.location_id', $p3) . "
                       ) t",
                    $p3
                );
                $retVal += max(0.0, (float)($posRet['val'] ?? 0));
                $retDocs += (int)($posRet['docs'] ?? 0);
            }
            if (!$f['channel'] || !in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
                // Order & manual credit notes (excluding POS on-account offset credit notes already counted in counter returns above).
                $p4 = [$f['from'], $f['to']];
                $cnCh = $f['channel'] ? ' AND so.channel = ?' : '';
                if ($f['channel']) $p4[] = $f['channel'];
                $cn = Database::fetch(
                    "SELECT COUNT(DISTINCT i.id) AS docs, COALESCE(SUM(i.total), 0) AS val
                       FROM invoices i
                       LEFT JOIN sales_orders so ON so.id = i.so_id
                       LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
                      WHERE i.doc_type = 'credit_note' AND i.status <> 'cancelled'
                        AND (sr.id IS NULL OR sr.source_type <> 'pos_bill')
                        AND i.invoice_date BETWEEN ? AND ?$cnCh" . $this->loc($f, 'i.location_id', $p4),
                    $p4
                );
                $retVal += (float)($cn['val'] ?? 0);
                $retDocs += (int)($cn['docs'] ?? 0);
                // Dispatch returns without a credit note.
                $p5 = [$f['from'], $f['to']];
                $drCh = $f['channel'] ? ' AND so.channel = ?' : '';
                if ($f['channel']) $p5[] = $f['channel'];
                $dr = Database::fetch(
                    "SELECT COUNT(DISTINCT sr.id) AS docs, COALESCE(SUM(ROUND(x.qty * x.rate, 2)), 0) AS val
                       FROM sales_returns sr
                       JOIN sales_return_lines x ON x.return_id = sr.id
                       LEFT JOIN sales_orders so ON so.id = sr.so_id
                      WHERE sr.source_type = 'dispatch' AND sr.credit_note_id IS NULL
                        AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%')
                        AND sr.return_date BETWEEN ? AND ?$drCh" . $this->loc($f, 'sr.location_id', $p5),
                    $p5
                );
                $retVal += (float)($dr['val'] ?? 0);
                $retDocs += (int)($dr['docs'] ?? 0);
            }
            if ($retVal > 0.004) {
                $rows[] = ['channel' => 'returns (refund / credit)', 'documents' => $retDocs ?: null, 'value' => -round($retVal, 2), '_open' => '/accounts/notes'];
            }
        }
        foreach ($rows as &$x) {
            if (!isset($x['_open'])) {
                $x['_open'] = in_array($x['channel'], ['counter', 'retail_pos', 'stall'], true) ? '/sales/pos?tab=today' : '/sales/orders?channel=' . urlencode((string)$x['channel']);
            }
        }
        unset($x);
        return self::out([self::col('channel', 'Channel'), self::col('documents', 'Bills / invoices', 'number'), self::col('value', 'Value', 'money')], $rows,
            ['value' => round(array_sum(array_map(fn($x) => (float)$x['value'], $rows)), 2)]);
    }

    private function location_sales(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $rows = Database::fetchAll(
            "SELECT l.id AS loc_id, l.name AS location, 'Counter' AS source, COUNT(*) AS documents,
                    COALESCE(SUM(b.cash_amount),0) AS cash, COALESCE(SUM(b.upi_amount),0) AS upi,
                    COALESCE(SUM(b.card_amount + b.voucher_amount + b.advance_amount + b.exchange_credit + b.account_amount),0) AS other_tenders,
                    COALESCE(SUM(b.net_amount),0) AS gross_value
               FROM pos_bills b JOIN locations l ON l.id = b.location_id
              WHERE DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'" . $this->loc($f, 'b.location_id', $p) . ' GROUP BY l.id, l.name', $p);
        $posRetByLoc = [];
        if ($f['include_returns']) {
            $pr = [$f['from'], $f['to']];
            $retExpr = self::posRetLineNetExpr('x', 'pl', 'b');
            foreach (Database::fetchAll(
                "SELECT t.location_id, GREATEST(COALESCE(SUM(t.line_val),0) - COALESCE(SUM(t.clawback),0), 0) AS val
                   FROM (
                     SELECT sr.location_id, 0 AS clawback,
                            COALESCE((SELECT SUM($retExpr) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0) AS line_val
                       FROM sales_returns sr JOIN pos_bills b ON b.id = sr.source_id
                      WHERE sr.source_type = 'pos_bill' AND sr.return_date BETWEEN ? AND ?" . $this->loc($f, 'sr.location_id', $pr) . "
                   ) t GROUP BY t.location_id", $pr
            ) as $rr) {
                $posRetByLoc[(int)$rr['location_id']] = round((float)$rr['val'], 2);
            }
        }
        foreach ($rows as &$x) {
            $ret = $posRetByLoc[(int)$x['loc_id']] ?? 0.0;
            $x['returns'] = $ret;
            $x['value'] = round((float)$x['gross_value'] - $ret, 2);
            $x['_open'] = '/sales/pos?tab=today';
            unset($x['loc_id'], $x['gross_value']);
        }
        unset($x);

        // GA3-10 canonical origin: exclude invoices mirrored from POS on-account bills (source_type = 'pos_bill').
        $p2 = [$f['from'], $f['to']];
        $invRows = Database::fetchAll(
            "SELECT l.id AS loc_id, l.name AS location, 'Orders' AS source,
                    COUNT(DISTINCT IF(i.doc_type IN ('sales','debit_note'), i.id, NULL)) AS documents,
                    NULL AS cash, NULL AS upi, NULL AS other_tenders,
                    COALESCE(SUM(IF(i.doc_type IN ('sales','debit_note'), i.total, 0)),0) AS gross_value,
                    COALESCE(SUM(IF(i.doc_type = 'credit_note' AND (sr.id IS NULL OR sr.source_type <> 'pos_bill'), i.total, 0)),0) AS returns
               FROM invoices i
               JOIN locations l ON l.id = i.location_id
               LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
              WHERE i.source_type <> 'pos_bill' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?"
                . ($f['include_returns'] ? '' : " AND i.doc_type IN ('sales','debit_note')")
                . $this->loc($f, 'i.location_id', $p2) . ' GROUP BY l.id, l.name', $p2);
        foreach ($invRows as &$x) {
            $ret = $f['include_returns'] ? round((float)$x['returns'], 2) : 0.0;
            $x['returns'] = $ret;
            $x['value'] = round((float)$x['gross_value'] - $ret, 2);
            $x['_open'] = '/accounts/invoices';
            unset($x['loc_id'], $x['gross_value']);
        }
        unset($x);
        $rows = array_merge($rows, $invRows);
        return self::out([
            self::col('location', 'Location'), self::col('source', 'Source'), self::col('documents', 'Documents', 'number'),
            self::col('cash', 'Cash', 'money'), self::col('upi', 'UPI', 'money'), self::col('other_tenders', 'Other tenders', 'money'),
            self::col('returns', 'Returns', 'money'), self::col('value', 'Net value', 'money'),
        ], $rows, [
            'cash' => round(array_sum(array_map(fn($x) => (float)($x['cash'] ?? 0), $rows)), 2),
            'upi' => round(array_sum(array_map(fn($x) => (float)($x['upi'] ?? 0), $rows)), 2),
            'returns' => round(array_sum(array_map(fn($x) => (float)($x['returns'] ?? 0), $rows)), 2),
            'value' => round(array_sum(array_map(fn($x) => (float)$x['value'], $rows)), 2),
        ]);
    }

    private function daily_counter(Request $r, array $f): array
    {
        // A counter can pay a refund on a day with no sales, even for a bill from a different shop.
        $p = [$f['from'], $f['to'], $f['from'], $f['to']];
        $devSql = '';
        if ($f['device_id']) { $devSql = ' AND b.device_id = ?'; $p[] = $f['device_id']; }
        $returns = MoneyBook::POS_REFUNDS_SQL;
        $rows = Database::fetchAll(
            "SELECT b.day, l.name AS location, d.name AS counter, SUM(b.bills) AS bills,
                    SUM(b.cash_amount) AS cash, SUM(b.upi_amount) AS upi, SUM(b.card_amount) AS card,
                    SUM(b.voucher_amount) AS voucher, SUM(b.advance_amount) AS advance,
                    SUM(b.exchange_credit) AS exchange, SUM(b.account_amount) AS on_account,
                    SUM(b.upi_unverified) AS upi_unverified, SUM(b.offline) AS offline_bills,
                    SUM(b.net_amount) AS total, SUM(b.refunds) AS refunds
               FROM (
                    SELECT DATE(billed_at) AS day, location_id, device_id, 1 AS bills, cash_amount, upi_amount, card_amount,
                           voucher_amount, advance_amount, exchange_credit, account_amount, upi_amount > 0 AND upi_verified = 0 AS upi_unverified,
                           offline, net_amount, 0 AS refunds
                      FROM pos_bills WHERE DATE(billed_at) BETWEEN ? AND ? AND status <> 'void'
                    UNION ALL
                    SELECT return_date, location_id, device_id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, cash_refund + upi_refund
                      FROM ($returns) r WHERE return_date BETWEEN ? AND ? AND cash_refund + upi_refund > 0
               ) b JOIN locations l ON l.id = b.location_id JOIN pos_devices d ON d.id = b.device_id
              WHERE 1 = 1$devSql" . $this->loc($f, 'b.location_id', $p) . '
              GROUP BY b.day, b.location_id, b.device_id, l.name, d.name ORDER BY day DESC, location, counter', $p);
        foreach ($rows as &$x) $x['_open'] = '/sales/pos?tab=today';
        unset($x);
        $s = fn(string $k) => round(array_sum(array_map(fn($x) => (float)($x[$k] ?? 0), $rows)), 2);
        return self::out([
            self::col('day', 'Day', 'date'), self::col('location', 'Location'), self::col('counter', 'Counter'), self::col('bills', 'Bills', 'number'),
            self::col('cash', 'Cash', 'money'), self::col('upi', 'UPI', 'money'), self::col('card', 'Card', 'money'),
            self::col('voucher', 'Voucher', 'money'), self::col('advance', 'Advance', 'money'), self::col('exchange', 'Exchange', 'money'),
            self::col('on_account', 'On account', 'money'), self::col('upi_unverified', 'UPI to verify', 'number'),
            self::col('offline_bills', 'Offline bills', 'number'), self::col('refunds', 'Refunds', 'money'), self::col('total', 'Total', 'money'),
        ], $rows, [
            'cash' => $s('cash'), 'upi' => $s('upi'), 'card' => $s('card'), 'voucher' => $s('voucher'),
            'advance' => $s('advance'), 'exchange' => $s('exchange'), 'on_account' => $s('on_account'),
            'refunds' => $s('refunds'), 'total' => $s('total'),
        ]);
    }

    /** Meeting 2 + Meeting 3: per-line salesperson attribution (falling back to bill's salesperson) + item incentive, net of counter returns. */
    private function salesperson_commission(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $locSql = $this->loc($f, 'b.location_id', $p);
        $sub = Payroll::commissionLineSubquery("\n                       AND COALESCE(pl.salesperson_id, b.salesperson_id) IS NOT NULL" . $locSql);
        $rows = Database::fetchAll(
            "SELECT sp.name AS salesperson, l.name AS location, COUNT(DISTINCT t.bill_id) AS bills,
                    ROUND(SUM(t.line_sales), 2) AS sales,
                    ROUND(SUM(t.line_returns), 2) AS returns,
                    MAX(t.pct) AS commission_pct,
                    ROUND(SUM((t.line_sales - t.line_returns) * t.pct / 100), 2) AS commission,
                    ROUND(SUM(t.line_incentive), 2) AS incentive,
                    ROUND(ROUND(SUM((t.line_sales - t.line_returns) * t.pct / 100), 2) + ROUND(SUM(t.line_incentive), 2), 2) AS total
               FROM ($sub) t
               JOIN staff sp ON sp.id = t.salesperson_id
               JOIN locations l ON l.id = t.location_id
              GROUP BY t.salesperson_id, sp.name, t.location_id, l.name
              ORDER BY sales DESC", $p);
        $op = [];
        $orderLoc = $this->loc($f, 'i.location_id', $op);
        foreach (Payroll::orderCommission($f['from'], $f['to'], null, $orderLoc, $op) as $o) {
            $name = (string)Database::value('SELECT name FROM staff WHERE id = ?', [$o['sid']]);
            $place = (string)Database::value('SELECT name FROM locations WHERE id = ?', [$o['location_id']]) . ' (orders)';
            $rows[] = ['salesperson' => $name, 'location' => $place, 'bills' => count($o['docs']), 'sales' => round($o['sales'], 2), 'returns' => round($o['returns'], 2), 'commission_pct' => $o['pct'],
                'commission' => $o['commission'], 'incentive' => round($o['incentive'], 2), 'total' => round($o['commission'] + $o['incentive'], 2)];
        }
        foreach ($rows as &$x) $x['_open'] = str_ends_with((string)$x['location'], '(orders)') ? '/accounts/invoices' : '/sales/pos?tab=today';
        unset($x);
        return self::out([self::col('salesperson', 'Salesperson'), self::col('location', 'Location'), self::col('bills', 'Bills', 'number'), self::col('sales', 'Sales', 'money'),
            self::col('returns', 'Returns', 'money'), self::col('commission_pct', 'Commission %', 'number'), self::col('commission', 'Commission', 'money'),
            self::col('incentive', 'Incentive', 'money'), self::col('total', 'Total', 'money')], $rows,
            ['sales' => round(array_sum(array_column($rows, 'sales')), 2), 'commission' => round(array_sum(array_column($rows, 'commission')), 2),
             'incentive' => round(array_sum(array_column($rows, 'incentive')), 2), 'total' => round(array_sum(array_column($rows, 'total')), 2)]);
    }

    /** Meeting 2 / GA1-42: wastage recorded apart from the cut pieces — per school and per fabric component (multi-fabric safe). */
    private function cutting_wastage(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $extra = '';
        if ($f['school_id']) { $extra .= ' AND c.school_id = ?'; $p[] = $f['school_id']; }
        $locSql = $this->loc($f, 'c.location_id', $p);
        $itemSql = '';
        if ($f['item_id']) { $itemSql = ' AND (fi.id = ? OR c.output_item_id = ?)'; $p[] = $f['item_id']; $p[] = $f['item_id']; }
        $rows = Database::fetchAll(
            "SELECT cf.school_id, COALESCE(s.name, 'Any school') AS school, fi.name AS fabric,
                    COUNT(DISTINCT cf.cut_id) AS cuts, SUM(cf.pieces_sets) AS sets,
                    SUM(cf.used_m) AS used, SUM(cf.pieces_m) AS pieces_m, SUM(cf.wastage_m) AS wastage,
                    ROUND(SUM(cf.wastage_m) / NULLIF(SUM(cf.used_m), 0) * 100, 1) AS wastage_pct
               FROM (
                 SELECT c.id AS cut_id, c.school_id, c.output_item_id,
                        COALESCE(cr.variant_id, c.fabric_variant_id) AS fab_vid,
                        c.pieces_sets,
                        CASE WHEN COUNT(cr.id) > 0
                             THEN SUM(cr.metres_before - IF(cr.remnant_action = 'keep', cr.metres_left, 0))
                             ELSE c.metres_before - c.metres_remnant END AS used_m,
                        CASE WHEN COUNT(cr.id) > 0
                             THEN SUM(cr.metres_pieces)
                             ELSE c.metres_pieces END AS pieces_m,
                        CASE WHEN COUNT(cr.id) > 0
                             THEN SUM(cr.metres_wastage + IF(cr.remnant_action = 'scrap', cr.metres_left, 0))
                             ELSE c.metres_wastage + c.metres_scrapped END AS wastage_m
                   FROM cut_orders c
                   LEFT JOIN cut_order_rolls cr ON cr.cut_id = c.id
                  WHERE c.status = 'posted' AND c.cut_date BETWEEN ? AND ?$extra$locSql
                  GROUP BY c.id, c.school_id, c.output_item_id, COALESCE(cr.variant_id, c.fabric_variant_id),
                           c.pieces_sets, c.metres_before, c.metres_remnant, c.metres_pieces, c.metres_wastage, c.metres_scrapped
               ) cf
               JOIN item_variants fv ON fv.id = cf.fab_vid
               JOIN items fi ON fi.id = fv.item_id
               LEFT JOIN schools s ON s.id = cf.school_id
              WHERE 1 = 1$itemSql
              GROUP BY cf.school_id, cf.fab_vid, s.name, fi.name
              ORDER BY wastage_pct DESC, fi.name",
            $p
        );
        foreach ($rows as &$x) {
            $x['_open'] = $x['school_id'] ? '/schools?school=' . (int)$x['school_id'] : '/production/cutting';
            unset($x['school_id']);
        }
        unset($x);
        return self::out([self::col('school', 'School'), self::col('fabric', 'Fabric'), self::col('cuts', 'Cuts', 'number'), self::col('sets', 'Sets', 'number'),
            self::col('used', 'Metres used', 'qty'), self::col('pieces_m', 'In pieces', 'qty'), self::col('wastage', 'Waste m', 'qty'), self::col('wastage_pct', 'Waste %', 'pct')], $rows,
            ['used' => round(array_sum(array_column($rows, 'used')), 3), 'wastage' => round(array_sum(array_column($rows, 'wastage')), 3)]);
    }

    private function school_sales(Request $r, array $f): array
    {
        $schoolFilter = $f['school_id'] ? ' AND s.id = ' . (int)$f['school_id'] : '';
        $agg = [];
        $put = function (array $list, int $sign) use (&$agg) {
            foreach ($list as $x) {
                $k = (int)$x['school_id'] . '|' . $x['source'] . '|' . $x['uom'];
                $agg[$k] ??= [
                    'school_id' => (int)$x['school_id'],
                    'school_group' => $x['school_group'],
                    'school' => $x['school'],
                    'source' => $x['source'],
                    'uom' => $x['uom'],
                    'qty' => 0.0,
                    'value' => 0.0,
                ];
                $agg[$k]['qty'] = round($agg[$k]['qty'] + $sign * (float)$x['qty'], 3);
                $agg[$k]['value'] = round($agg[$k]['value'] + $sign * (float)$x['value'], 2);
            }
        };
        if (!$f['channel'] || in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
            $p = [$f['from'], $f['to']];
            $typeSql = $f['channel'] === 'stall' ? " AND l.type = 'stall'" : ($f['channel'] === 'retail_pos' ? " AND l.type <> 'stall'" : '');
            $posNet = self::posLineNetExpr('pl', 'b');
            $eventJoin = PosSchool::eventJoin();
            $school = PosSchool::SCHOOL;
            $put(Database::fetchAll(
                "SELECT s.id AS school_id, COALESCE(sg.name, 'No group') AS school_group, s.name AS school, 'Stall / counter' AS source, it.uom,
                        SUM(pl.qty) AS qty, ROUND(SUM($posNet), 2) AS value
                   FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id JOIN locations l ON l.id = b.location_id
                   JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id
                   $eventJoin JOIN schools s ON s.id = $school LEFT JOIN school_groups sg ON sg.id = s.group_id
                  WHERE DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'$typeSql$schoolFilter" . $this->loc($f, 'b.location_id', $p) . ' GROUP BY s.id, sg.name, s.name, it.uom', $p), 1);
            if ($f['include_returns']) {
                $pr = [$f['from'], $f['to']];
                $retNet = self::posRetLineNetExpr('x', 'pl', 'b');
                $put(Database::fetchAll(
                    "SELECT s.id AS school_id, COALESCE(sg.name, 'No group') AS school_group, s.name AS school, 'Stall / counter' AS source, it.uom,
                            SUM(x.qty) AS qty, ROUND(SUM($retNet), 2) AS value
                       FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                       JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id
                       JOIN locations l ON l.id = b.location_id
                       LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                       JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
                       $eventJoin JOIN schools s ON s.id = $school LEFT JOIN school_groups sg ON sg.id = s.group_id
                      WHERE sr.return_date BETWEEN ? AND ? AND b.status <> 'void' AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%')$typeSql$schoolFilter"
                        . $this->loc($f, 'sr.location_id', $pr) . ' GROUP BY s.id, sg.name, s.name, it.uom', $pr), -1);
            }
        }
        if (!$f['channel'] || !in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) {
            $p2 = [$f['from'], $f['to']];
            $chSql = $f['channel'] ? ' AND so.channel = ?' : '';
            if ($f['channel']) $p2[] = $f['channel'];
            $lineVal = self::dispatchLineInvoiceExpr('total', 'dl', 'sl', 'i');
            $put(Database::fetchAll(
                "SELECT s.id AS school_id, COALESCE(sg.name, 'No group') AS school_group, s.name AS school, 'Orders' AS source, it.uom,
                        SUM(dl.qty) AS qty, ROUND(SUM($lineVal), 2) AS value
                   FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id
                   JOIN invoices i ON i.id = d.invoice_id AND i.doc_type = 'sales' AND i.status <> 'cancelled' AND i.source_type <> 'pos_bill'
                   JOIN sales_orders so ON so.id = d.so_id JOIN sales_order_lines sl ON sl.id = dl.so_line_id
                   JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
                   JOIN schools s ON s.id = COALESCE(so.school_id, d.school_id, it.school_id)
                   LEFT JOIN school_groups sg ON sg.id = s.group_id
                  WHERE d.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?$schoolFilter$chSql" . $this->loc($f, 'i.location_id', $p2) . ' GROUP BY s.id, sg.name, s.name, it.uom', $p2), 1);
            if ($f['include_returns']) {
                $pr2 = [$f['from'], $f['to']];
                if ($f['channel']) $pr2[] = $f['channel'];
                $retExpr = self::hasColumn('sales_return_lines', 'credit_money_snapshot')
                    ? "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(x.credit_money_snapshot, '$.total')) AS DECIMAL(14,2)), CAST(JSON_UNQUOTE(JSON_EXTRACT(x.money_snapshot, '$.total')) AS DECIMAL(14,2)), ROUND(x.qty * x.rate, 2))"
                    : 'ROUND(x.qty * x.rate, 2)';
                $put(Database::fetchAll(
                    "SELECT s.id AS school_id, COALESCE(sg.name, 'No group') AS school_group, s.name AS school, 'Orders' AS source, it.uom,
                            SUM(x.qty) AS qty, ROUND(SUM($retExpr), 2) AS value
                       FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                       LEFT JOIN invoices cn ON cn.id = sr.credit_note_id
                       LEFT JOIN sales_orders so ON so.id = sr.so_id
                       JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
                       JOIN schools s ON s.id = COALESCE(so.school_id, it.school_id) LEFT JOIN school_groups sg ON sg.id = s.group_id
                      WHERE sr.source_type = 'dispatch' AND (cn.id IS NULL OR cn.status <> 'cancelled')
                        AND COALESCE(cn.invoice_date, sr.return_date) BETWEEN ? AND ?$schoolFilter$chSql" . $this->loc($f, 'COALESCE(cn.location_id, sr.location_id)', $pr2) . ' GROUP BY s.id, sg.name, s.name, it.uom', $pr2), -1);
            }
        }
        $rows = array_values($agg);
        $byGroup = [];
        foreach ($rows as &$x) {
            $g = (string)$x['school_group'];
            $byGroup[$g] = round(($byGroup[$g] ?? 0.0) + (float)$x['value'], 2);
            $x['_open'] = '/schools?school=' . (int)$x['school_id'];
            unset($x['school_id']);
        }
        unset($x);
        usort($rows, fn($a, $b) => [$a['school_group'], $a['school'], $a['source']] <=> [$b['school_group'], $b['school'], $b['source']]);
        return self::out([
            self::col('school_group', 'School group'), self::col('school', 'School'), self::col('source', 'Source'),
            self::col('uom', 'Unit'), self::col('qty', 'Quantity', 'qty'), self::col('value', 'Value', 'money'),
        ], $rows, [
            'by_unit' => self::byUnit($rows),
            'by_group' => $byGroup,
            'value' => round(array_sum(array_column($rows, 'value')), 2),
        ]);
    }

    // ── stock ───────────────────────────────────────────────────────────────

    private function current_stock(Request $r, array $f): array
    {
        $p = [];
        $rows = Database::fetchAll(
            "SELECT b.location_id, b.variant_id, l.name AS location, v.variant_sku AS sku, it.name AS item, v.size, it.uom,
                    SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved,
                    SUM(b.on_hand) - SUM(b.reserved) AS available, SUM(b.in_transit) AS in_transit,
                    SUM(b.preparation) AS preparation, SUM(b.quarantine) AS quarantine, IF(l.type = 'unit', 'WIP', '') AS wip
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id JOIN locations l ON l.id = b.location_id
              WHERE it.stock_tracked = 1" . $this->loc($f, 'b.location_id', $p) . $this->item($f, 'it', $p) . '
              GROUP BY b.location_id, b.variant_id, l.name, v.variant_sku, it.name, v.size, it.uom, l.type, v.sort_order
              HAVING on_hand <> 0 OR in_transit <> 0 OR reserved <> 0 OR preparation <> 0 OR quarantine <> 0
              ORDER BY location, item, v.sort_order LIMIT 5000', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . (int)$x['variant_id'] . ':' . (int)$x['location_id'];
            unset($x['location_id'], $x['variant_id']);
        }
        unset($x);
        $prepByUnit = array_filter(self::byUnit($rows, 'preparation'), fn($v) => abs($v) > 0.0004);
        $totals = ['by_unit' => self::byUnit($rows, 'on_hand')];
        if ($prepByUnit) $totals['preparation_by_unit'] = $prepByUnit;
        return self::out([self::col('location', 'Location'), self::col('sku', 'SKU'), self::col('item', 'Item'), self::col('size', 'Size'), self::col('uom', 'Unit'),
            self::col('on_hand', 'On hand', 'qty'), self::col('reserved', 'Reserved', 'qty'), self::col('available', 'Available', 'qty'), self::col('in_transit', 'In transit', 'qty'),
            self::col('preparation', 'Preparation', 'qty'), self::col('quarantine', 'Quarantine', 'qty'), self::col('wip', 'WIP')], $rows, $totals);
    }

    private function low_stock(Request $r, array $f): array
    {
        $p = [];
        $pcs = Settings::num('default_low_stock_pcs', 20);
        $m = Settings::num('default_low_stock_m', 100);
        $rows = Database::fetchAll(
            "SELECT b.location_id, b.variant_id, l.name AS location, v.variant_sku AS sku, it.name AS item, v.size, it.uom, SUM(b.on_hand) - SUM(b.reserved) AS available,
                    MAX(COALESCE(rr.min_qty, IF(it.uom = 'm', $m, $pcs))) AS min_qty, IF(MAX(rr.id) IS NULL, 'Default', 'Rule') AS threshold
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id JOIN locations l ON l.id = b.location_id
               LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
              WHERE l.type IN ('warehouse','shop','stall')" . $this->loc($f, 'b.location_id', $p) . $this->item($f, 'it', $p) . '
              GROUP BY b.location_id, b.variant_id HAVING available <= min_qty ORDER BY location, item', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/inventory/replenishment?location_id=' . (int)$x['location_id'];
            $x['_links'] = ['sku' => '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . (int)$x['variant_id'] . ':' . (int)$x['location_id']];
            unset($x['location_id'], $x['variant_id']);
        }
        unset($x);
        return self::out([self::col('location', 'Location'), self::col('sku', 'SKU'), self::col('item', 'Item'), self::col('size', 'Size'), self::col('uom', 'Unit'),
            self::col('available', 'Available', 'qty'), self::col('min_qty', 'Minimum', 'qty'), self::col('threshold', 'Threshold')], $rows);
    }

    private function stock_ageing(Request $r, array $f): array
    {
        $p = [];
        $rows = Database::fetchAll(
            "SELECT b.location_id, b.variant_id, l.name AS location, v.variant_sku AS sku, it.name AS item, it.uom, b.lot_no AS lot, b.on_hand, DATE(b.last_moved_at) AS last_moved,
                    DATE((SELECT MAX(m.moved_at) FROM stock_movements m WHERE m.variant_id = b.variant_id AND m.location_id = b.location_id AND m.lot_no = b.lot_no AND m.bucket IN ('on_hand','preparation') AND m.qty > 0)) AS came
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id JOIN locations l ON l.id = b.location_id
              WHERE b.on_hand > 0" . $this->loc($f, 'b.location_id', $p) . $this->item($f, 'it', $p) . ' ORDER BY b.last_moved_at LIMIT 5000', $p);
        foreach ($rows as &$x) {
            // As old as the day it came to the business; going to a stall and back does not make it new.
            $x['came'] = Stock::cameOn((int)$x['variant_id'], (string)($x['came'] ?? $x['last_moved']));
            $x['days'] = max(0, (int)floor((strtotime(date('Y-m-d')) - strtotime($x['came'])) / 86400));
            $x['bucket'] = $x['days'] <= 30 ? '0–30' : ($x['days'] <= 90 ? '31–90' : ($x['days'] <= 180 ? '91–180' : '180+'));
            $x['_open'] = '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . (int)$x['variant_id'] . ':' . (int)$x['location_id'];
            unset($x['location_id'], $x['variant_id']);
        }
        unset($x);
        usort($rows, fn($a, $b) => $b['days'] <=> $a['days']);
        return self::out([self::col('location', 'Location'), self::col('sku', 'SKU'), self::col('item', 'Item'), self::col('uom', 'Unit'), self::col('lot', 'Lot'),
            self::col('on_hand', 'On hand', 'qty'), self::col('came', 'Came in', 'date'), self::col('last_moved', 'Last moved', 'date'), self::col('days', 'Days', 'number'), self::col('bucket', 'Age')], $rows, ['by_unit' => self::byUnit($rows, 'on_hand')]);
    }

    private function movement_register(Request $r, array $f): array
    {
        $p = [$f['from'] . ' 00:00:00', $f['to'] . ' 23:59:59'];
        $rows = Database::fetchAll(
            "SELECT m.moved_at, m.location_id, m.variant_id, l.name AS location, v.variant_sku AS sku, it.name AS item, it.uom, m.lot_no AS lot, m.bucket, m.movement_type AS type, m.qty, m.source_type, m.source_id, m.reason
               FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items it ON it.id = v.item_id JOIN locations l ON l.id = m.location_id
              WHERE m.moved_at BETWEEN ? AND ?" . $this->loc($f, 'm.location_id', $p) . $this->item($f, 'it', $p) . ' ORDER BY m.moved_at DESC, m.id DESC LIMIT 5000', $p);
        foreach ($rows as &$x) {
            $x['type'] = Stock::MOVEMENT_TYPES[$x['type']] ?? $x['type'];
            $x['document'] = StockController::sourceNo($x['source_type'], (int)$x['source_id']);
            $x['_open'] = '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . (int)$x['variant_id'] . ':' . (int)$x['location_id'];
            unset($x['source_type'], $x['source_id'], $x['location_id'], $x['variant_id']);
        }
        unset($x);
        return self::out([self::col('moved_at', 'When', 'datetime'), self::col('location', 'Location'), self::col('sku', 'SKU'), self::col('item', 'Item'), self::col('uom', 'Unit'),
            self::col('lot', 'Lot'), self::col('bucket', 'Bucket'), self::col('type', 'Movement'), self::col('qty', 'Qty', 'qty'), self::col('document', 'Document'), self::col('reason', 'Reason')], $rows);
    }

    private function pending_transfers(Request $r, array $f): array
    {
        $p = [];
        $locSql = '';
        if ($f['location_ids']) {
            $ph = Database::placeholders($f['location_ids']);
            array_push($p, ...$f['location_ids'], ...$f['location_ids']);
            $locSql = " AND (t.from_location_id IN ($ph) OR t.to_location_id IN ($ph))";
        } elseif ($f['restricted']) $locSql = ' AND 1 = 0';
        $itemSql = $this->item($f, 'it', $p);
        $rows = Database::fetchAll(
            "SELECT t.id, t.transfer_no, fl.name AS from_location, tl.name AS to_location, t.status, DATE(t.created_at) AS requested_on, DATE(t.dispatched_at) AS dispatched_on,
                    DATEDIFF(CURDATE(), COALESCE(t.dispatched_at, t.created_at)) AS days_open,
                    it.uom,
                    SUM(x.requested_qty) AS requested, SUM(x.dispatched_qty) AS dispatched, SUM(x.received_qty) AS received, SUM(GREATEST(x.dispatched_qty - x.received_qty - x.damaged_qty, 0)) AS in_transit
               FROM stock_transfers t
               JOIN locations fl ON fl.id = t.from_location_id
               JOIN locations tl ON tl.id = t.to_location_id
               JOIN stock_transfer_lines x ON x.transfer_id = t.id
               JOIN item_variants v ON v.id = x.variant_id
               JOIN items it ON it.id = v.item_id
              WHERE t.status IN ('requested','approved','dispatched','part_received')$locSql$itemSql
              GROUP BY t.id, it.uom ORDER BY days_open DESC, t.id DESC, it.uom", $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/inventory/transfers?open=' . (int)$x['id'];
            unset($x['id']);
        }
        unset($x);
        return self::out([self::col('transfer_no', 'Transfer'), self::col('from_location', 'From'), self::col('to_location', 'To'), self::col('status', 'Status'),
            self::col('requested_on', 'Requested', 'date'), self::col('dispatched_on', 'Dispatched', 'date'), self::col('days_open', 'Days open', 'number'),
            self::col('uom', 'Unit'),
            self::col('requested', 'Requested qty', 'qty'), self::col('dispatched', 'Dispatched qty', 'qty'), self::col('received', 'Received qty', 'qty'), self::col('in_transit', 'In transit', 'qty')],
            $rows, ['by_unit' => self::byUnit($rows, 'in_transit')]);
    }

    private function adjustment_variance(Request $r, array $f): array
    {
        $p = [$f['from'] . ' 00:00:00', $f['to'] . ' 23:59:59'];
        $rows = Database::fetchAll(
            "SELECT a.location_id, a.variant_id, a.adj_no, DATE(a.created_at) AS day, l.name AS location, v.variant_sku AS sku, it.name AS item, it.uom, a.book_qty, a.counted_qty, a.diff_qty, a.reason, a.status,
                    cu.name AS entered_by, au.name AS approved_by
               FROM stock_adjustments a JOIN item_variants v ON v.id = a.variant_id JOIN items it ON it.id = v.item_id JOIN locations l ON l.id = a.location_id
               LEFT JOIN users cu ON cu.user_id = a.created_by LEFT JOIN users au ON au.user_id = a.approved_by
              WHERE a.created_at BETWEEN ? AND ?" . $this->loc($f, 'a.location_id', $p) . $this->item($f, 'it', $p) . ' ORDER BY a.id DESC', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . (int)$x['variant_id'] . ':' . (int)$x['location_id'];
            unset($x['location_id'], $x['variant_id']);
        }
        unset($x);
        return self::out([self::col('adj_no', 'No'), self::col('day', 'Date', 'date'), self::col('location', 'Location'), self::col('sku', 'SKU'), self::col('item', 'Item'), self::col('uom', 'Unit'),
            self::col('book_qty', 'Book', 'qty'), self::col('counted_qty', 'Counted', 'qty'), self::col('diff_qty', 'Difference', 'qty'), self::col('reason', 'Reason'), self::col('status', 'Status'),
            self::col('entered_by', 'Entered by'), self::col('approved_by', 'Approved by')], $rows, ['by_unit' => self::byUnit($rows, 'diff_qty')]);
    }

    // ── production ──────────────────────────────────────────────────────────

    private function wo_consumption(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $extra = '';
        if ($f['school_id']) { $extra .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
        if ($f['item_id']) { $extra .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
        if ($f['party_id']) { $extra .= ' AND u.party_id = ?'; $p[] = $f['party_id']; }
        $rows = Database::fetchAll(
            "SELECT w.id, w.wo_no, u.name AS unit, COALESCE(sc.name, '') AS school, it.name AS style, w.status, w.planned_pcs, w.planned_metres, w.metres_per_pc AS planned_m_per_pc,
                    (SELECT COALESCE(SUM(metres),0) FROM wo_issues WHERE wo_id = w.id) AS issued_m,
                    (SELECT COALESCE(SUM(used_metres),0) FROM wo_receipts WHERE wo_id = w.id) AS used_m,
                    (SELECT COALESCE(SUM(returned_metres),0) FROM wo_receipts WHERE wo_id = w.id) AS returned_m,
                    (SELECT COALESCE(SUM(scrap_metres),0) FROM wo_receipts WHERE wo_id = w.id) AS scrap_m,
                    (SELECT COALESCE(SUM(good_qty),0) FROM work_order_lines WHERE wo_id = w.id) AS good_pcs
               FROM work_orders w JOIN locations u ON u.id = w.unit_location_id JOIN items it ON it.id = w.output_item_id LEFT JOIN schools sc ON sc.id = w.school_id
              WHERE w.start_date BETWEEN ? AND ? AND w.status <> 'cancelled'$extra" . $this->loc($f, 'w.unit_location_id', $p) . ' ORDER BY w.id DESC', $p);
        foreach ($rows as &$x) {
            $x['actual_m_per_pc'] = (float)$x['good_pcs'] > 0 ? round((float)$x['used_m'] / (float)$x['good_pcs'], 3) : null;
            $x['yield_pct'] = (float)$x['planned_pcs'] > 0 ? round((float)$x['good_pcs'] * 100 / (float)$x['planned_pcs'], 1) : null;
            $x['_open'] = '/production/work-orders/' . (int)$x['id'];
            unset($x['id']);
        }
        unset($x);
        return self::out([self::col('wo_no', 'Work card'), self::col('unit', 'Unit'), self::col('school', 'School'), self::col('style', 'Style'), self::col('status', 'Status'),
            self::col('planned_pcs', 'Planned pcs', 'qty'), self::col('good_pcs', 'Good pcs', 'qty'), self::col('yield_pct', 'Yield %', 'pct'),
            self::col('planned_metres', 'Planned m', 'qty'), self::col('issued_m', 'Issued m', 'qty'), self::col('used_m', 'Used m', 'qty'), self::col('returned_m', 'Returned m', 'qty'),
            self::col('scrap_m', 'Scrap m', 'qty'), self::col('planned_m_per_pc', 'Plan m/pc', 'number'), self::col('actual_m_per_pc', 'Actual m/pc', 'number')], $rows,
            ['issued_m' => round(array_sum(array_column($rows, 'issued_m')), 3), 'used_m' => round(array_sum(array_column($rows, 'used_m')), 3),
             'scrap_m' => round(array_sum(array_column($rows, 'scrap_m')), 3), 'good_pcs' => round(array_sum(array_column($rows, 'good_pcs')), 3)]);
    }

    private function unit_outstanding(Request $r, array $f): array
    {
        $p = [];
        $woSchool = '';
        if ($f['school_id']) {
            $woSchool = ' AND w.school_id = ' . (int)$f['school_id'];
        }
        $extra = '';
        if ($f['item_id']) { $extra .= ' AND it.id = ?'; $p[] = $f['item_id']; }
        if ($f['category']) { $extra .= ' AND it.item_type = ?'; $p[] = $f['category']; }
        if ($f['school_id']) {
            $sid = (int)$f['school_id'];
            $extra .= " AND (it.school_id = $sid
                OR EXISTS (SELECT 1 FROM work_orders w JOIN wo_issues wi ON wi.wo_id = w.id WHERE w.unit_location_id = l.id AND w.school_id = $sid AND wi.variant_id = b.variant_id AND w.status <> 'cancelled')
                OR EXISTS (SELECT 1 FROM work_orders w JOIN wo_trim_lines wt ON wt.wo_id = w.id WHERE w.unit_location_id = l.id AND w.school_id = $sid AND wt.variant_id = b.variant_id AND w.status <> 'cancelled'))";
        }
        $rows = Database::fetchAll(
            "SELECT l.id AS unit_id, l.name AS unit, v.variant_sku AS fabric_sku, it.name AS fabric, it.item_type, it.uom, SUM(b.on_hand) AS qty_at_unit,
                    (SELECT COUNT(*) FROM work_orders w WHERE w.unit_location_id = l.id AND w.status IN ('fabric_issued','in_progress','part_received')$woSchool) AS open_work_orders,
                    (SELECT COALESCE(SUM(GREATEST(wl.planned_qty - wl.good_qty,0)),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
                      WHERE w.unit_location_id = l.id AND w.status IN ('released','fabric_issued','in_progress','part_received')$woSchool) AS pieces_pending
               FROM stock_balances b JOIN locations l ON l.id = b.location_id JOIN item_variants v ON v.id = b.variant_id JOIN items it ON it.id = v.item_id
              WHERE l.type = 'unit' AND b.on_hand <> 0$extra" . $this->loc($f, 'b.location_id', $p) . ' GROUP BY l.id, b.variant_id, l.name, v.variant_sku, it.name, it.item_type, it.uom ORDER BY unit, it.uom, fabric', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/production/work-orders?unit_id=' . (int)$x['unit_id'];
            unset($x['unit_id']);
        }
        unset($x);
        return self::out([
            self::col('unit', 'Unit'), self::col('fabric_sku', 'Material SKU'), self::col('fabric', 'Material'),
            self::col('item_type', 'Type'), self::col('uom', 'Unit'), self::col('qty_at_unit', 'Qty at unit', 'qty'),
            self::col('open_work_orders', 'Open WOs', 'number'), self::col('pieces_pending', 'Pieces pending', 'qty'),
        ], $rows, ['by_unit' => self::byUnit($rows, 'qty_at_unit')]);
    }

    private function job_work_charges(Request $r, array $f): array
    {
        $from = $f['from'];
        $to = $f['to'];
        $p = [$from, $to, $from, $to];
        $extra = '';
        if ($f['school_id']) { $extra .= ' AND w.school_id = ?'; $p[] = $f['school_id']; }
        if ($f['party_id']) { $extra .= ' AND u.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['item_id']) { $extra .= ' AND w.output_item_id = ?'; $p[] = $f['item_id']; }
        $rows = Database::fetchAll(
            "SELECT w.id AS wo_id, u.name AS unit, jp.name AS job_worker, w.wo_no, COALESCE(sc.name, '') AS school, it.name AS style, w.job_rate
               FROM work_orders w
               JOIN locations u ON u.id = w.unit_location_id
               LEFT JOIN parties jp ON jp.id = u.party_id
               LEFT JOIN schools sc ON sc.id = w.school_id
               JOIN items it ON it.id = w.output_item_id
              WHERE w.work_type = 'job_work' AND w.status <> 'cancelled'
                AND (EXISTS (SELECT 1 FROM wo_receipts r WHERE r.wo_id = w.id AND r.received_date BETWEEN ? AND ?)
                     OR EXISTS (SELECT 1 FROM job_work_adjustments a WHERE a.wo_id = w.id AND DATE(a.created_at) BETWEEN ? AND ?))$extra"
                . $this->loc($f, 'w.unit_location_id', $p) . ' ORDER BY unit, w.wo_no', $p);
        foreach ($rows as &$x) {
            $x += Costing::jobLabour((int)$x['wo_id'], $from, $to);
            $x['good_pcs'] = round($x['receipt_pcs'] + $x['adj_pcs'], 3);
            $x['unbilled'] = round($x['charge'] - $x['billed'], 2);
            $x['_open'] = '/production/work-orders/' . (int)$x['wo_id'];
            unset($x['wo_id'], $x['receipt_charge']);
        }
        unset($x);
        $s = fn(string $k) => round(array_sum(array_map(fn($x) => (float)($x[$k] ?? 0), $rows)), 2);
        return self::out([
            self::col('unit', 'Unit'), self::col('job_worker', 'Job worker'), self::col('wo_no', 'Work card'),
            self::col('school', 'School'), self::col('style', 'Style'), self::col('job_rate', 'Rate / pc', 'money'),
            self::col('receipt_pcs', 'Received pcs', 'qty'), self::col('adj_pcs', 'Rework adj. pcs', 'qty'),
            self::col('good_pcs', 'Net good pcs', 'qty'), self::col('adj_amount', 'Rework adj.', 'money'),
            self::col('charge', 'Charge', 'money'), self::col('billed', 'Billed', 'money'), self::col('unbilled', 'Unbilled', 'money'),
        ], $rows, ['adj_amount' => $s('adj_amount'), 'charge' => $s('charge'), 'billed' => $s('billed'), 'unbilled' => $s('unbilled')]);
    }

    // ── accounts ────────────────────────────────────────────────────────────

    private function purchase_outstanding(Request $r, array $f): array
    {
        $p = [];
        $extra = '';
        if ($f['party_id']) { $extra .= ' AND po.supplier_id = ?'; $p[] = $f['party_id']; }
        $rows = Database::fetchAll(
            "SELECT po.id AS po_id, po.po_no, s.name AS supplier, po.po_date, po.expected_date, DATEDIFF(po.expected_date, CURDATE()) AS days_to_eta,
                    v.variant_sku AS sku, it.name AS item, v.size, it.uom,
                    pl.qty AS ordered, pl.received_qty AS received,
                    COALESCE((SELECT SUM(gl.qty_rejected) FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id WHERE gl.po_line_id = pl.id AND g.status <> 'cancelled'), 0) AS rejected,
                    COALESCE((SELECT SUM(IF(gl.qc_status = 'pending', gl.qty_received, 0)) FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id WHERE gl.po_line_id = pl.id AND g.status <> 'cancelled'), 0) AS pending_qc,
                    GREATEST(pl.qty - pl.received_qty, 0) AS balance,
                    ROUND(GREATEST(pl.qty - pl.received_qty, 0) * pl.rate * (1 - pl.discount_pct / 100) * (1 + pl.tax_rate / 100), 2) AS balance_value,
                    po.status
               FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN parties s ON s.id = po.supplier_id
               JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id
              WHERE po.status IN ('ordered','part_received') AND pl.qty > pl.received_qty$extra" . $this->loc($f, 'po.location_id', $p) . $this->item($f, 'it', $p) . ' ORDER BY po.expected_date, po.id', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/purchase/orders/' . (int)$x['po_id'];
            unset($x['po_id']);
        }
        unset($x);
        return self::out([
            self::col('po_no', 'PO'), self::col('supplier', 'Supplier'), self::col('po_date', 'PO date', 'date'), self::col('expected_date', 'ETA', 'date'),
            self::col('days_to_eta', 'Days to ETA', 'number'), self::col('sku', 'SKU'), self::col('item', 'Item'), self::col('size', 'Size'), self::col('uom', 'Unit'),
            self::col('ordered', 'Ordered', 'qty'), self::col('received', 'Received', 'qty'), self::col('rejected', 'Rejected', 'qty'),
            self::col('pending_qc', 'Pending QC', 'qty'), self::col('balance', 'Balance', 'qty'), self::col('balance_value', 'Balance value', 'money'),
            self::col('status', 'Status'),
        ], $rows, ['by_unit' => self::byUnit($rows, 'balance'), 'balance_value' => round(array_sum(array_column($rows, 'balance_value')), 2)]);
    }

    private function receivables(Request $r, array $f): array
    {
        $p = [];
        $partySql = $f['party_id'] ? ' AND i.party_id = ' . (int)$f['party_id'] : '';
        $rows = Database::fetchAll(
            "SELECT i.id, i.doc_type AS raw_type, IF(i.doc_type = 'debit_note', 'Debit note', 'Sales invoice') AS doc_type,
                    p.name AS party, i.invoice_no, i.invoice_date, i.due_date, i.total, i.paid, (i.total - i.paid) AS balance,
                    GREATEST(DATEDIFF(CURDATE(), COALESCE(i.due_date, i.invoice_date)), 0) AS overdue_days
               FROM invoices i JOIN parties p ON p.id = i.party_id
              WHERE i.doc_type IN ('sales', 'debit_note') AND i.status IN ('unpaid','part_paid')$partySql" . $this->loc($f, 'i.location_id', $p) . ' ORDER BY overdue_days DESC, i.id DESC', $p);
        $buckets = ['current' => 0.0, 'days_1_30' => 0.0, 'days_31_60' => 0.0, 'days_61_90' => 0.0, 'days_90_plus' => 0.0];
        foreach ($rows as &$x) {
            $bal = (float)$x['balance'];
            $od = (int)$x['overdue_days'];
            if ($od <= 0) $buckets['current'] = round($buckets['current'] + $bal, 2);
            elseif ($od <= 30) $buckets['days_1_30'] = round($buckets['days_1_30'] + $bal, 2);
            elseif ($od <= 60) $buckets['days_31_60'] = round($buckets['days_31_60'] + $bal, 2);
            elseif ($od <= 90) $buckets['days_61_90'] = round($buckets['days_61_90'] + $bal, 2);
            else $buckets['days_90_plus'] = round($buckets['days_90_plus'] + $bal, 2);
            $x['_open'] = $x['raw_type'] === 'debit_note' ? '/accounts/notes/' . (int)$x['id'] : '/accounts/invoices/' . (int)$x['id'];
            unset($x['id'], $x['raw_type']);
        }
        unset($x);
        return self::out([
            self::col('party', 'Party'), self::col('doc_type', 'Type'), self::col('invoice_no', 'Document'),
            self::col('invoice_date', 'Date', 'date'), self::col('due_date', 'Due', 'date'),
            self::col('total', 'Total', 'money'), self::col('paid', 'Paid', 'money'), self::col('balance', 'Balance', 'money'),
            self::col('overdue_days', 'Overdue days', 'number'),
        ], $rows, ['balance' => round(array_sum(array_column($rows, 'balance')), 2)] + $buckets);
    }

    private function payables(Request $r, array $f): array
    {
        $partySql = $f['party_id'] ? ' AND b.supplier_id = ' . (int)$f['party_id'] : '';
        $rows = Database::fetchAll(
            "SELECT b.id, p.name AS supplier, b.bill_no, b.bill_date, b.due_date, b.total, b.paid, (b.total - b.paid) AS balance, GREATEST(DATEDIFF(CURDATE(), b.due_date), 0) AS overdue_days
               FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id WHERE b.status IN ('unpaid','part_paid')$partySql ORDER BY overdue_days DESC");
        foreach ($rows as &$x) {
            $x['_open'] = '/accounts/invoices?tab=bills&open=' . (int)$x['id'];
            unset($x['id']);
        }
        unset($x);
        return self::out([self::col('supplier', 'Supplier'), self::col('bill_no', 'Bill'), self::col('bill_date', 'Date', 'date'), self::col('due_date', 'Due', 'date'),
            self::col('total', 'Total', 'money'), self::col('paid', 'Paid', 'money'), self::col('balance', 'Balance', 'money'), self::col('overdue_days', 'Overdue days', 'number')], $rows,
            ['balance' => round(array_sum(array_column($rows, 'balance')), 2)]);
    }

    private function payments_register(Request $r, array $f): array
    {
        $partySql = $f['party_id'] ? ' AND p.party_id = ' . (int)$f['party_id'] : '';
        $rows = Database::fetchAll(
            "SELECT p.id, p.payment_date, p.payment_no, IF(p.direction = 'in', 'Received', 'Paid') AS direction, pt.name AS party, p.method, p.reference, p.amount, p.status
               FROM payments p JOIN parties pt ON pt.id = p.party_id WHERE p.payment_date BETWEEN ? AND ?$partySql ORDER BY p.payment_date DESC", [$f['from'], $f['to']]);
        foreach ($rows as &$x) {
            $x['_open'] = '/accounts/payments?tab=payments&open=' . (int)$x['id'];
            unset($x['id']);
        }
        unset($x);
        $in = array_sum(array_map(fn($x) => $x['direction'] === 'Received' && $x['status'] === 'posted' ? (float)$x['amount'] : 0, $rows));
        $out = array_sum(array_map(fn($x) => $x['direction'] === 'Paid' && $x['status'] === 'posted' ? (float)$x['amount'] : 0, $rows));
        return self::out([self::col('payment_date', 'Date', 'date'), self::col('payment_no', 'No'), self::col('direction', 'In / out'), self::col('party', 'Party'),
            self::col('method', 'Method'), self::col('reference', 'Reference'), self::col('amount', 'Amount', 'money'), self::col('status', 'Status')], $rows,
            ['received' => round($in, 2), 'paid' => round($out, 2)]);
    }

    /** Quantity totals per unit — metres, pieces and sets are never added together. */
    private static function byUnit(array $rows, string $col = 'qty'): array
    {
        $out = [];
        foreach ($rows as $x) {
            $u = (string)($x['uom'] ?? '');
            $out[$u] = round(($out[$u] ?? 0) + (float)($x[$col] ?? 0), 3);
        }
        return $out;
    }
}
