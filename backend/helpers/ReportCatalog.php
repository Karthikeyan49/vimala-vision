<?php
declare(strict_types=1);

/**
 * What a report may show. This file is the only place where a report's tables and columns are written: a request names
 * a KEY from here, never SQL (see ReportEngine). Every subject has the module that may read it.
 *
 * Field types: text, number, money, percent, date, datetime, enum, bool.
 */
class ReportCatalog
{
    public const CATEGORIES = [
        'customers' => 'Customers',
        'recharge'  => 'Recharge and collection',
        'tickets'   => 'Tickets',
        'store'     => 'Store',
        'staff'     => 'Staff',
    ];

    /** A key is an identifier, never an expression. */
    private const KEY_PATTERN = '/^[a-z][a-z0-9_]{0,47}$/';

    private static function f(string $label, string $sql, string $type = 'text', array $more = []): array
    {
        return ['label' => $label, 'sql' => $sql, 'type' => $type] + $more;
    }

    /** Areas of time to group by. */
    private static function month(string $col): array
    {
        return self::f('Month', "DATE_FORMAT($col, '%Y-%m')");
    }

    public static function datasets(): array
    {
        static $ds = null;
        if ($ds !== null) return $ds;
        $one = ['group' => false];
        $open = Tickets::OPEN;
        $state = Connections::stateSql();
        $service = ['options' => Vv::SERVICES];

        $ds['customers'] = [
            'label' => 'Customers', 'module' => 'customers', 'blurb' => 'Connections with their plan, area and end date.',
            'from' => 'FROM customer_connections k JOIN customers c ON c.id = k.customer_id LEFT JOIN hubs h ON h.id = k.hub_id',
            'base_where' => 'k.status IN ' . Connections::REAL,
            'tenant_col' => 'k.tenant_id',
            'date_fields' => ['connected_on' => ['label' => 'Connected on', 'sql' => 'k.connected_on'], 'plan_end' => ['label' => 'Plan ends', 'sql' => 'k.plan_end'], 'created_at' => ['label' => 'Added on', 'sql' => 'k.created_at']],
            'default_date' => 'created_at',
            'default_columns' => ['name', 'service', 'user_ref', 'phone', 'area', 'plan', 'plan_end', 'state'],
            'fields' => [
                'name' => self::f('Customer', 'c.name'), 'code' => self::f('Code', 'c.customer_code', 'text', $one), 'phone' => self::f('Mobile', 'c.phone', 'text', $one),
                'service' => self::f('Service', 'k.service', 'enum', $service), 'user_ref' => self::f('User ID or landline', 'k.user_ref', 'text', $one), 'area' => self::f('Area', 'h.name'),
                'plan' => self::f('Plan', 'k.plan_name'), 'amount' => self::f('Amount', 'k.amount', 'money', $one), 'plan_end' => self::f('Plan ends', 'k.plan_end', 'date'),
                'state' => self::f('Status', $state, 'enum', ['options' => Connections::STATES]), 'address' => self::f('Installation address', 'k.address', 'text', $one),
                'technology' => self::f('EPON or GPON', 'k.technology', 'enum', ['options' => ['EPON', 'GPON', '']]), 'make' => self::f('Make', 'k.make'), 'mac' => self::f('MAC', 'k.mac', 'text', $one), 'power' => self::f('Power level', 'k.power_level', 'text', $one),
                'has_map' => self::f('Map location saved', '(k.latitude IS NOT NULL)', 'bool'), 'connected_on' => self::f('Connected on', 'k.connected_on', 'date', $one), 'month' => self::month('k.connected_on'),
            ],
            'measures' => [
                'count' => self::f('Connections', 'COUNT(*)', 'number'), 'customers' => self::f('Customers', 'COUNT(DISTINCT k.customer_id)', 'number'),
                'active' => self::f('Active', "SUM($state IN ('active','ending'))", 'number'), 'expired' => self::f('Expired', "SUM($state = 'expired')", 'number'), 'inactive' => self::f('Inactive', "SUM($state = 'inactive')", 'number'),
                'value' => self::f('Plan value', 'SUM(k.amount)', 'money'),
            ],
        ];
        $ds['recharges'] = [
            'label' => 'Recharges', 'module' => 'recharge_due', 'blurb' => 'Every recharge period, paid or not.',
            'from' => 'FROM recharges r JOIN customers c ON c.id = r.customer_id JOIN customer_connections k ON k.id = r.connection_id LEFT JOIN hubs h ON h.id = k.hub_id',
            'base_where' => "r.status <> 'cancelled'", 'tenant_col' => 'r.tenant_id',
            'date_fields' => ['period_start' => ['label' => 'Period start', 'sql' => 'r.period_start'], 'paid_on' => ['label' => 'Paid on', 'sql' => 'r.paid_on'], 'pay_on' => ['label' => 'Will pay on', 'sql' => 'r.pay_on'], 'portal_due' => ['label' => 'To recharge on', 'sql' => 'CASE WHEN r.portal_done_at IS NULL THEN r.portal_due END']],
            'default_date' => 'period_start', 'default_columns' => ['name', 'service', 'user_ref', 'plan', 'period_start', 'period_end', 'amount', 'status'],
            'fields' => [
                'name' => self::f('Customer', 'c.name'), 'phone' => self::f('Mobile', 'c.phone', 'text', $one), 'service' => self::f('Service', 'r.service', 'enum', $service), 'user_ref' => self::f('User ID or landline', 'k.user_ref', 'text', $one),
                'area' => self::f('Area', 'h.name'), 'plan' => self::f('Plan', 'r.plan_name'), 'period_start' => self::f('From', 'r.period_start', 'date'), 'period_end' => self::f('To', 'r.period_end', 'date', $one),
                'amount' => self::f('Amount', 'r.amount', 'money', $one), 'paid' => self::f('Paid', 'r.paid_amount', 'money', $one), 'left' => self::f('Left to pay', '(r.amount - r.paid_amount)', 'money', $one),
                'status' => self::f('Status', 'r.status', 'enum', ['options' => ['unpaid', 'part', 'paid']]), 'paid_on' => self::f('Paid on', 'r.paid_on', 'date'),
                'paid_via' => self::f('Paid to', "CASE r.paid_via WHEN 'online' THEN 'Provider, online' WHEN '' THEN '' ELSE 'Us' END"), 'carried' => self::f('Pay later', 'r.carried', 'bool'), 'pay_on' => self::f('Will pay on', 'r.pay_on', 'date'), 'portal_due' => self::f('Paid, to recharge on', 'CASE WHEN r.portal_done_at IS NULL THEN r.portal_due END', 'date'), 'portal_done' => self::f('Recharged in the portal by', 'r.portal_done_by', 'text', $one), 'month' => self::month('r.period_start'),
            ],
            'measures' => ['count' => self::f('Recharges', 'COUNT(*)', 'number'), 'amount' => self::f('Amount', 'SUM(r.amount)', 'money'), 'paid' => self::f('Paid', 'SUM(r.paid_amount)', 'money'), 'left' => self::f('Left to pay', 'SUM(r.amount - r.paid_amount)', 'money')],
        ];
        $ds['collections'] = [
            'label' => 'Collections', 'module' => 'collections', 'blurb' => 'Money taken from customers, with who took it and how.',
            'from' => 'FROM collections b JOIN customers c ON c.id = b.customer_id LEFT JOIN customer_connections k ON k.id = b.connection_id LEFT JOIN hubs h ON h.id = k.hub_id LEFT JOIN employees e ON e.id = b.employee_id',
            'base_where' => "b.status = 'posted'", 'tenant_col' => 'b.tenant_id',
            'date_fields' => ['collected_on' => ['label' => 'Collected on', 'sql' => 'b.collected_on']],
            'default_date' => 'collected_on', 'default_columns' => ['receipt_no', 'collected_on', 'name', 'service', 'amount', 'method', 'staff'],
            'fields' => [
                'receipt_no' => self::f('Bill', 'b.receipt_no', 'text', $one), 'collected_on' => self::f('Date', 'b.collected_on', 'date'), 'name' => self::f('Customer', 'c.name'), 'phone' => self::f('Mobile', 'c.phone', 'text', $one),
                'service' => self::f('Service', "COALESCE(b.service, '')"), 'area' => self::f('Area', 'h.name'), 'amount' => self::f('Amount', 'b.amount', 'money', $one),
                'method' => self::f('Paid by', 'b.method', 'enum', ['options' => ['cash', 'gpay', 'online']]), 'reference' => self::f('Reference', 'b.reference', 'text', $one), 'staff' => self::f('Collected by', "COALESCE(e.name, 'Office')"), 'month' => self::month('b.collected_on'),
            ],
            'measures' => ['count' => self::f('Bills', 'COUNT(*)', 'number'), 'amount' => self::f('Amount', 'SUM(b.amount)', 'money'), 'cash' => self::f('Cash', "SUM(CASE WHEN b.method = 'cash' THEN b.amount ELSE 0 END)", 'money'), 'gpay' => self::f('Google Pay', "SUM(CASE WHEN b.method = 'gpay' THEN b.amount ELSE 0 END)", 'money')],
        ];
        $ds['tickets'] = [
            'label' => 'Tickets', 'module' => 'tickets', 'blurb' => 'Issues, collections, recovery and office work.',
            'from' => 'FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id LEFT JOIN customer_connections k ON k.id = t.connection_id LEFT JOIN hubs h ON h.id = t.hub_id LEFT JOIN employees e ON e.id = t.assigned_employee_id',
            'tenant_col' => 't.tenant_id',
            'date_fields' => ['created_at' => ['label' => 'Raised on', 'sql' => 't.created_at'], 'resolved_at' => ['label' => 'Fixed on', 'sql' => 't.resolved_at']],
            'default_date' => 'created_at', 'default_columns' => ['ticket_number', 'kind', 'title', 'name', 'area', 'staff', 'status', 'created_at'],
            'fields' => [
                'ticket_number' => self::f('Ticket', 't.ticket_number', 'text', $one), 'kind' => self::f('Kind', 't.kind', 'enum', ['options' => Tickets::KINDS]), 'title' => self::f('Work', 't.title'), 'problem' => self::f('Problem', 't.problem'),
                'name' => self::f('Customer', 'c.name'), 'phone' => self::f('Mobile', 'c.phone', 'text', $one), 'service' => self::f('Service', 't.service', 'enum', $service), 'area' => self::f('Area', 'h.name'), 'staff' => self::f('First person', 'e.name'),
                'status' => self::f('Status', 't.status', 'enum', ['options' => Tickets::STATUSES]), 'temporary' => self::f('Temporary fix', 't.temp_fix', 'bool'), 'temp_count' => self::f('Temporary fixes made', 't.temp_count', 'number'),
                'found' => self::f('What was wrong', 't.found', 'text', $one), 'power' => self::f('Power reading', 't.power_reading', 'text', $one),
                'hours' => self::f('Hours to fix', 'ROUND(TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) / 60, 1)', 'number', $one), 'created_at' => self::f('Raised', 't.created_at', 'datetime', $one), 'resolved_at' => self::f('Fixed', 't.resolved_at', 'datetime', $one), 'month' => self::month('t.created_at'),
            ],
            'measures' => ['count' => self::f('Tickets', 'COUNT(*)', 'number'), 'open' => self::f('Open', "SUM(t.status IN $open)", 'number'), 'fixed' => self::f('Fixed', "SUM(t.status IN ('fixed','closed'))", 'number'), 'hours' => self::f('Average hours to fix', 'ROUND(AVG(TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at)) / 60, 1)', 'number'), 'temporary' => self::f('With a temporary fix', 'SUM(t.temp_count > 0)', 'number')],
        ];
        $ds['customer_items'] = [
            'label' => 'Items with customers', 'module' => 'stock', 'blurb' => 'ONTs, routers and other items given to customers and taken back.',
            'from' => 'FROM customer_items i JOIN customers c ON c.id = i.customer_id LEFT JOIN customer_connections k ON k.id = i.connection_id LEFT JOIN employees e ON e.id = i.employee_id',
            'tenant_col' => 'i.tenant_id', 'date_fields' => ['on_date' => ['label' => 'Date', 'sql' => 'i.on_date']],
            'default_date' => 'on_date', 'default_columns' => ['on_date', 'name', 'direction', 'reason', 'item', 'make', 'mac', 'qty', 'staff'],
            'fields' => [
                'on_date' => self::f('Date', 'i.on_date', 'date'), 'name' => self::f('Customer', 'c.name'), 'service' => self::f('Service', 'k.service', 'enum', $service), 'direction' => self::f('Given or returned', 'i.direction', 'enum', ['options' => ['given', 'returned']]),
                'reason' => self::f('Reason', 'i.reason', 'enum', ['options' => ['new', 'replacement', 'epon_gpon', 'shifting', 'recovery', 'sale']]), 'item' => self::f('Item', 'i.item_name'), 'make' => self::f('Make', 'i.make'), 'mac' => self::f('MAC', 'i.mac', 'text', $one),
                'qty' => self::f('Quantity', 'i.qty', 'number', $one), 'free' => self::f('Free', 'i.is_free', 'bool'), 'staff' => self::f('Staff', 'e.name'), 'month' => self::month('i.on_date'),
            ],
            'measures' => ['count' => self::f('Entries', 'COUNT(*)', 'number'), 'given' => self::f('Given', "SUM(CASE WHEN i.direction = 'given' THEN i.qty ELSE 0 END)", 'number'), 'returned' => self::f('Returned', "SUM(CASE WHEN i.direction = 'returned' THEN i.qty ELSE 0 END)", 'number'), 'free' => self::f('Free replacements', "SUM(i.direction = 'given' AND i.reason = 'replacement' AND i.is_free = 1)", 'number')],
        ];
        $ds['stock_issues'] = [
            'label' => 'Stock given to staff', 'module' => 'stock', 'blurb' => 'What staff took, used and gave back.',
            'from' => 'FROM stock_issues s JOIN products p ON p.id = s.product_id LEFT JOIN employees e ON e.id = s.employee_id LEFT JOIN tickets t ON t.id = s.ticket_id',
            'tenant_col' => 's.tenant_id', 'date_fields' => ['issued_at' => ['label' => 'Given on', 'sql' => 's.issued_at']],
            'default_date' => 'issued_at', 'default_columns' => ['issued_at', 'item', 'staff', 'given', 'used', 'returned', 'left'],
            'fields' => [
                'issued_at' => self::f('Given on', 's.issued_at', 'datetime', $one), 'item' => self::f('Item', 'p.name'), 'staff' => self::f('Staff', 'e.name'), 'ticket' => self::f('Ticket', 't.ticket_number', 'text', $one), 'given' => self::f('Given', 's.qty_issued', 'number', $one),
                'used' => self::f('Used', 's.qty_consumed', 'number', $one), 'returned' => self::f('Returned', 's.qty_returned', 'number', $one), 'left' => self::f('Still with them', '(s.qty_issued - s.qty_returned - s.qty_consumed)', 'number', $one), 'unit' => self::f('Unit', 's.uom'), 'month' => self::month('s.issued_at'),
            ],
            'measures' => ['count' => self::f('Entries', 'COUNT(*)', 'number'), 'given' => self::f('Given', 'SUM(s.qty_issued)', 'number'), 'used' => self::f('Used', 'SUM(s.qty_consumed)', 'number'), 'returned' => self::f('Returned', 'SUM(s.qty_returned)', 'number'), 'left' => self::f('Still with staff', 'SUM(s.qty_issued - s.qty_returned - s.qty_consumed)', 'number')],
        ];
        $ds['purchases'] = [
            'label' => 'Purchases', 'module' => 'purchase_orders', 'blurb' => 'Purchase requests and orders with their value.',
            'from' => 'FROM purchase_requests q LEFT JOIN mptv_vendors v ON v.id = q.vendor_id LEFT JOIN employees e ON e.id = q.requested_by',
            'tenant_col' => 'q.tenant_id', 'date_fields' => ['request_date' => ['label' => 'Date', 'sql' => 'q.request_date']],
            'default_date' => 'request_date', 'default_columns' => ['request_date', 'pr_number', 'po_number', 'supplier', 'status', 'total'],
            'fields' => [
                'request_date' => self::f('Date', 'q.request_date', 'date'), 'pr_number' => self::f('Request', 'q.pr_number', 'text', $one), 'po_number' => self::f('Order', 'q.po_number', 'text', $one), 'supplier' => self::f('Supplier', 'COALESCE(v.name, q.vendor)'), 'bill_no' => self::f("Supplier's bill", 'q.bill_no', 'text', $one),
                'asked_by' => self::f('Asked by', 'e.name'), 'status' => self::f('Status', 'q.status', 'enum', ['options' => Mptv::PR_STATUSES]), 'total' => self::f('Total', '(SELECT COALESCE(SUM(l.amount + l.cgst + l.sgst + l.igst), 0) FROM purchase_request_items l WHERE l.purchase_request_id = q.id)', 'money', $one), 'month' => self::month('q.request_date'),
            ],
            'measures' => ['count' => self::f('Orders', 'COUNT(*)', 'number'), 'total' => self::f('Total', 'SUM((SELECT COALESCE(SUM(l.amount + l.cgst + l.sgst + l.igst), 0) FROM purchase_request_items l WHERE l.purchase_request_id = q.id))', 'money')],
        ];
        $ds['attendance'] = [
            'label' => 'Attendance', 'module' => 'hr_attendance', 'blurb' => 'Days, hours, late arrival and lunch.',
            'from' => 'FROM hr_attendance a JOIN employees e ON e.id = a.employee_id',
            'tenant_col' => 'a.tenant_id', 'date_fields' => ['date' => ['label' => 'Date', 'sql' => 'a.date']],
            'default_date' => 'date', 'default_columns' => ['date', 'staff', 'status', 'check_in', 'check_out', 'hours', 'late'],
            'fields' => [
                'date' => self::f('Date', 'a.date', 'date'), 'staff' => self::f('Staff', 'e.name'), 'status' => self::f('Day', 'a.status'), 'check_in' => self::f('In', 'a.check_in', 'datetime', $one), 'check_out' => self::f('Out', 'a.check_out', 'datetime', $one),
                'hours' => self::f('Hours', 'a.hours_worked', 'number', $one), 'late' => self::f('Late minutes', 'a.late_minutes', 'number', $one), 'month' => self::month('a.date'),
            ],
            'measures' => ['count' => self::f('Days', 'COUNT(*)', 'number'), 'present' => self::f('Present', "SUM(a.status = 'present')", 'number'), 'absent' => self::f('Absent', "SUM(a.status = 'absent')", 'number'), 'late_days' => self::f('Late days', 'SUM(a.late_minutes > 0)', 'number'), 'hours' => self::f('Hours', 'SUM(a.hours_worked)', 'number')],
        ];
        $ds['employees'] = [
            'label' => 'Employees', 'module' => 'employees', 'blurb' => 'Staff with their role and area.',
            'from' => 'FROM employees e LEFT JOIN hubs h ON h.id = e.hub_id', 'tenant_col' => 'e.tenant_id',
            'date_fields' => ['date_of_joining' => ['label' => 'Joined on', 'sql' => 'e.date_of_joining'], 'created_at' => ['label' => 'Added on', 'sql' => 'e.created_at']],
            'default_date' => 'created_at', 'default_columns' => ['name', 'role', 'phone', 'area', 'status'],
            'fields' => ['name' => self::f('Name', 'e.name'), 'role' => self::f('Role', 'e.staff_role', 'enum', ['options' => StaffRole::allKeys()]), 'phone' => self::f('Mobile', 'e.phone', 'text', $one), 'area' => self::f('Area', 'h.name'), 'status' => self::f('Status', 'e.status', 'enum', ['options' => ['active', 'inactive']]), 'joined' => self::f('Joined on', 'e.date_of_joining', 'date', $one)],
            'measures' => ['count' => self::f('Staff', 'COUNT(*)', 'number')],
        ];
        foreach ($ds as $k => $x) if (!preg_match(self::KEY_PATTERN, $k)) unset($ds[$k]);
        return $ds;
    }

    public static function dataset(string $key): ?array { return self::datasets()[$key] ?? null; }

    /** What the report builder needs: labels and types, never the SQL. */
    public static function publicCatalogue(): array
    {
        $out = [];
        foreach (self::datasets() as $key => $ds) {
            $out[] = [
                'key' => $key, 'label' => $ds['label'], 'blurb' => $ds['blurb'], 'module' => $ds['module'],
                'fields' => array_map(static fn(string $k, array $f): array => ['key' => $k, 'label' => $f['label'], 'type' => $f['type'], 'options' => $f['options'] ?? null, 'groupable' => ($f['group'] ?? true) !== false, 'filterable' => ($f['filter'] ?? true) !== false], array_keys($ds['fields']), $ds['fields']),
                'measures' => array_map(static fn(string $k, array $m): array => ['key' => $k, 'label' => $m['label'], 'type' => $m['type']], array_keys($ds['measures']), $ds['measures']),
                'date_fields' => array_map(static fn(string $k, array $d): array => ['key' => $k, 'label' => $d['label']], array_keys($ds['date_fields']), $ds['date_fields']),
                'default_date' => $ds['default_date'], 'default_columns' => $ds['default_columns'],
            ];
        }
        return $out;
    }

    /** The ready-made reports as a list, with the module each one reads. */
    public static function presetIndex(): array
    {
        $out = [];
        foreach (self::presets() as $key => $p) $out[] = ['key' => $key, 'module' => self::dataset($p['definition']['dataset'])['module'] ?? ''] + $p;
        return $out;
    }

    /** Mistakes in this file itself: a ready-made report naming a column that is not there. */
    public static function selfCheck(): array
    {
        $bad = [];
        foreach (self::presets() as $key => $p) {
            $d = $p['definition']; $ds = self::dataset($d['dataset']);
            if (!$ds) { $bad[] = "$key: no subject {$d['dataset']}"; continue; }
            foreach ([...($d['columns'] ?? []), ...($d['group_by'] ?? []), ...array_column($d['filters'] ?? [], 'field')] as $f) if (!isset($ds['fields'][$f])) $bad[] = "$key: no column $f";
            foreach ($d['measures'] ?? [] as $m) if (!isset($ds['measures'][$m])) $bad[] = "$key: no total $m";
            if (!isset($ds['date_fields'][$d['date_field']])) $bad[] = "$key: no date {$d['date_field']}";
        }
        return $bad;
    }

    /** Ready-made reports. Each is a definition the builder can open and change. */
    public static function presets(): array
    {
        $list = static fn(string $ds, array $cols, string $date, string $range, array $filters = [], string $sort = '', string $dir = 'asc'): array =>
            ['dataset' => $ds, 'columns' => $cols, 'filters' => $filters, 'date_field' => $date, 'range' => $range] + ($sort !== '' ? ['sort' => $sort, 'dir' => $dir] : []);
        $sum = static fn(string $ds, array $by, array $measures, string $date, string $range, array $filters = [], string $sort = '', string $dir = 'desc'): array =>
            ['dataset' => $ds, 'group_by' => $by, 'measures' => $measures, 'filters' => $filters, 'date_field' => $date, 'range' => $range] + ($sort !== '' ? ['sort' => $sort, 'dir' => $dir] : []);
        $is = static fn(string $f, array $v): array => ['field' => $f, 'op' => 'in', 'value' => $v];
        $p = [
            'customers-by-service'  => ['Customers by service', 'customers', 'How many connections each service has, and how many are active.', $sum('customers', ['service'], ['count', 'active', 'expired', 'inactive', 'value'], 'created_at', 'all_time', [], 'count')],
            'customers-by-area'     => ['Customers by area', 'customers', 'Connections in each area.', $sum('customers', ['area'], ['count', 'active', 'expired', 'inactive'], 'created_at', 'all_time', [], 'count')],
            'new-customers'         => ['New connections', 'customers', 'Connections made this month.', $list('customers', ['connected_on', 'name', 'service', 'user_ref', 'phone', 'area', 'plan'], 'connected_on', 'this_month', [], 'connected_on', 'desc')],
            'no-map-location'       => ['Customers without a map location', 'customers', 'Save the location on the next visit.', $list('customers', ['name', 'service', 'user_ref', 'phone', 'area', 'address'], 'created_at', 'all_time', [['field' => 'has_map', 'op' => 'eq', 'value' => false]], 'name')],
            'epon-customers'        => ['Customers still on EPON', 'customers', 'To plan the change to GPON.', $list('customers', ['name', 'service', 'user_ref', 'area', 'make', 'mac', 'state'], 'created_at', 'all_time', [$is('technology', ['EPON'])], 'area')],
            'unpaid-recharges'      => ['Unpaid months', 'recharge', 'Every month that is not paid yet.', $list('recharges', ['name', 'phone', 'service', 'user_ref', 'area', 'period_start', 'left'], 'period_start', 'all_time', [$is('status', ['unpaid', 'part'])], 'period_start')],
            'pay-later'             => ['Pay later', 'recharge', 'Recharged first, still to be paid, with the promised day.', $list('recharges', ['name', 'phone', 'service', 'area', 'period_start', 'period_end', 'left', 'pay_on'], 'period_start', 'all_time', [$is('status', ['unpaid', 'part']), ['field' => 'carried', 'op' => 'eq', 'value' => true]], 'pay_on')],
            'paid-not-recharged'    => ['Paid, not recharged yet', 'recharge', 'Paid in advance, with the day to recharge it in the portal.', $list('recharges', ['name', 'phone', 'service', 'user_ref', 'period_start', 'period_end', 'paid', 'portal_due'], 'portal_due', 'all_time', [['field' => 'portal_due', 'op' => 'not_null', 'value' => null]], 'portal_due')],
            'collection-by-staff'   => ['Collection by staff', 'recharge', 'Who collected how much.', $sum('collections', ['staff'], ['count', 'amount', 'cash', 'gpay'], 'collected_on', 'this_month', [], 'amount')],
            'collection-by-service' => ['Collection by service', 'recharge', 'Full amounts, before the provider share.', $sum('collections', ['service'], ['count', 'amount'], 'collected_on', 'this_month', [], 'amount')],
            'collection-by-day'     => ['Collection by day', 'recharge', 'Money collected on each day.', $sum('collections', ['collected_on'], ['count', 'amount', 'cash', 'gpay'], 'collected_on', 'this_month', [], 'collected_on', 'asc')],
            'tickets-by-problem'    => ['Tickets by problem', 'tickets', 'What goes wrong most.', $sum('tickets', ['problem'], ['count', 'fixed', 'hours', 'temporary'], 'created_at', 'last_90_days', [$is('kind', ['issue'])], 'count')],
            'tickets-by-area'       => ['Tickets by area', 'tickets', 'Which areas have the most issues.', $sum('tickets', ['area'], ['count', 'open', 'fixed', 'hours'], 'created_at', 'last_90_days', [$is('kind', ['issue'])], 'count')],
            'repeat-issues'         => ['Customers with repeat issues', 'tickets', 'The same house, again and again.', $sum('tickets', ['name', 'area'], ['count', 'hours', 'temporary'], 'created_at', 'last_90_days', [$is('kind', ['issue'])], 'count')],
            'open-tickets'          => ['Open tickets', 'tickets', 'Everything still to be done.', $list('tickets', ['ticket_number', 'kind', 'title', 'name', 'phone', 'area', 'staff', 'status', 'created_at'], 'created_at', 'all_time', [$is('status', ['new', 'assigned', 'accepted'])], 'created_at')],
            'free-replacements'     => ['Free replacements', 'store', 'Customers who were given free replacements.', $sum('customer_items', ['name', 'item'], ['free', 'given', 'returned'], 'on_date', 'all_time', [$is('reason', ['replacement'])], 'free')],
            'stock-with-staff'      => ['Stock with staff', 'store', 'What each person still holds.', $sum('stock_issues', ['staff', 'item'], ['given', 'used', 'returned', 'left'], 'issued_at', 'all_time', [], 'left')],
            'materials-used'        => ['Materials used', 'store', 'How much of each item was used.', $sum('stock_issues', ['item'], ['given', 'used', 'returned'], 'issued_at', 'this_month', [], 'used')],
            'purchases-by-supplier' => ['Purchases by supplier', 'store', 'What was bought from whom.', $sum('purchases', ['supplier'], ['count', 'total'], 'request_date', 'this_year', [], 'total')],
            'attendance-summary'    => ['Attendance summary', 'staff', 'Days, late days and hours for each person.', $sum('attendance', ['staff'], ['present', 'absent', 'late_days', 'hours'], 'date', 'this_month', [], 'staff', 'asc')],
            'late-arrivals'         => ['Late arrivals', 'staff', 'Days somebody came late.', $list('attendance', ['date', 'staff', 'check_in', 'late'], 'date', 'this_month', [['field' => 'late', 'op' => 'gt', 'value' => 0]], 'date', 'desc')],
        ];
        $out = [];
        foreach ($p as $key => [$name, $cat, $why, $def]) $out[$key] = ['name' => $name, 'category' => $cat, 'why' => $why, 'definition' => $def];
        return $out;
    }
}
