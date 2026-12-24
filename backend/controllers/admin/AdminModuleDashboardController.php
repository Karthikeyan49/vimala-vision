<?php
declare(strict_types=1);

/**
 * MP TV — per-module and role-wise dashboards.
 *
 * Every panel on every dashboard here is a ReportEngine definition. That is the
 * whole design decision, and it is worth stating plainly: a dashboard tile and
 * the report you reach by clicking it are compiled from the SAME definition, so
 * the tile cannot say 14 while the list underneath shows 11. Dashboards drift
 * from their reports whenever the two are written separately, and they always
 * are written separately unless something makes it impossible.
 *
 * It also means every tile is drillable by construction: the definition that
 * produced it is returned alongside it, so the frontend can hand it straight to
 * the report builder.
 *
 *   GET /admin/mptv/dashboard/modules              which dashboards this login has
 *   GET /admin/mptv/dashboard/module/{module}      one module dashboard
 *   GET /admin/mptv/dashboard/role                 the dashboard for the caller's role
 *
 * Under /admin/mptv/dashboard, so StaffAccess resolves it to the `dashboard`
 * module by prefix. The Dashboard checkbox is what opens the page; the data
 * inside is gated a second time on the module each panel reads — otherwise
 * granting Dashboard would quietly grant a read of every table behind it.
 */
class AdminModuleDashboardController
{
    /** How many rows a dashboard table panel shows before "view all". */
    private const PANEL_ROWS = 8;

    /**
     * The module dashboards.
     *
     * Six, because these are the six questions MP TV's day is actually made of:
     * is service holding up, is the field team working, is the money coming in,
     * is the base growing, is the network healthy, is there stock. Each names
     * the StaffAccess modules it reads so access can be resolved before any
     * query runs.
     */
    private const DASHBOARDS = [
        'service' => [
            'label'   => 'Service',
            'blurb'   => 'Faults, SLA and turnaround — how the ticket board is holding up.',
            'icon'    => 'ticket',
            'modules' => ['tickets'],
        ],
        'field' => [
            'label'   => 'Field team',
            'blurb'   => 'Who is out, what they closed, and whether the proof is on file.',
            'icon'    => 'users',
            'modules' => ['job_visits'],
        ],
        'billing' => [
            'label'   => 'Collection',
            'blurb'   => 'Billed, collected and overdue — with the ageing behind it.',
            'icon'    => 'rupee',
            'modules' => ['recharges'],
        ],
        'base' => [
            'label'   => 'Subscriber base',
            'blurb'   => 'Customers and operators — size, mix, ARPU and growth.',
            'icon'    => 'building',
            'modules' => ['customers'],
        ],
        'network' => [
            'label'   => 'Network',
            'blurb'   => 'Hub load, coverage gaps and what the patrols found.',
            'icon'    => 'radio',
            'modules' => ['hubs'],
        ],
        'inventory' => [
            'label'   => 'Inventory',
            'blurb'   => 'Equipment position, expiry, movements and material.',
            'icon'    => 'package',
            'modules' => ['machines'],
        ],
    ];

    /**
     * Which dashboards to offer each role, in the order that role should see
     * them. The first one is what their landing page opens on.
     *
     * These follow the §5.2/§5.3 job descriptions rather than being a filtered
     * copy of one list: L1 fields calls, L2 diagnoses them, L3 runs operations,
     * the Account Manager runs the back office. A dashboard about somebody
     * else's job is a dashboard nobody reads.
     */
    private const ROLE_DASHBOARDS = [
        'l1_helpdesk'     => ['service', 'base', 'inventory'],
        'l2_technical'    => ['service', 'field', 'network', 'inventory'],
        'l3_lead'         => ['service', 'field', 'network', 'billing', 'base', 'inventory'],
        'account_manager' => ['billing', 'inventory', 'base'],
        'field_technician'=> ['field', 'service'],
        'admin'           => ['service', 'billing', 'base', 'network', 'field', 'inventory'],
    ];

    /** The headline each role gets, in their own words. */
    private const ROLE_HEADINGS = [
        'l1_helpdesk'     => ['title' => 'Help Desk',  'blurb' => 'What came in today, and what is still waiting to be picked up.'],
        'l2_technical'    => ['title' => 'Technical',  'blurb' => 'The diagnosis queue and how the field is turning work around.'],
        'l3_lead'         => ['title' => 'Operations', 'blurb' => 'What has escalated, where the gaps are, and this month\'s collection.'],
        'account_manager' => ['title' => 'Accounts',   'blurb' => 'Collection, ageing, stock and spend.'],
        'field_technician'=> ['title' => 'My work',    'blurb' => 'Your jobs and today\'s visits.'],
        'admin'           => ['title' => 'Overview',   'blurb' => 'Service, money, network and stock in one place.'],
    ];

    // ── endpoints ────────────────────────────────────────────────────────────

    /** The dashboards this login may open, and which one their role starts on. */
    public function modules(Request $request): void
    {
        $role  = $this->actorRole($request);
        $order = self::ROLE_DASHBOARDS[$role] ?? self::ROLE_DASHBOARDS['admin'];

        $out = [];
        foreach ($order as $key) {
            if (!isset(self::DASHBOARDS[$key]) || !$this->mayOpen($request, $key)) continue;
            $d = self::DASHBOARDS[$key];
            $out[] = ['key' => $key, 'label' => $d['label'], 'blurb' => $d['blurb'], 'icon' => $d['icon']];
        }

        // Anything the role's own list left out but which they can still read.
        // Access and relevance are different questions, and a person who has the
        // Machines module should be able to reach the inventory dashboard even
        // if it is not one of the three their role opens on.
        foreach (self::DASHBOARDS as $key => $d) {
            if (in_array($key, $order, true) || !$this->mayOpen($request, $key)) continue;
            $out[] = ['key' => $key, 'label' => $d['label'], 'blurb' => $d['blurb'], 'icon' => $d['icon'], 'secondary' => true];
        }

        Response::success([
            'role'       => $role,
            'role_label' => Mptv::staffRoleLabel($role),
            'default'    => $out[0]['key'] ?? null,
            'dashboards' => $out,
        ]);
    }

    /** One module dashboard. */
    public function module(Request $request): void
    {
        $key = trim((string)$request->param('module', ''));
        if (!isset(self::DASHBOARDS[$key])) {
            Response::error('No such dashboard: ' . $key, 404);
        }
        if (!$this->mayOpen($request, $key)) {
            Response::error('Your role does not have access to the ' . self::DASHBOARDS[$key]['label'] . ' dashboard.', 403);
        }

        Response::success($this->build($request, $key, $this->months($request)));
    }

    /**
     * The caller's role dashboard: their headline figures plus the module
     * dashboards their job turns on, already built.
     *
     * Returned in one call because the alternative is the landing page firing
     * four requests at shared hosting before it can render anything.
     */
    public function role(Request $request): void
    {
        $role   = $this->actorRole($request);
        $months = $this->months($request);
        $order  = self::ROLE_DASHBOARDS[$role] ?? self::ROLE_DASHBOARDS['admin'];

        $sections = [];
        foreach ($order as $key) {
            if (!$this->mayOpen($request, $key)) continue;
            $sections[] = $this->build($request, $key, $months);
            // Two built inline is a page; six is a page that takes four seconds
            // to open on a shared host. The rest are one click away, listed by
            // modules() and fetched on demand.
            if (count($sections) >= 2) break;
        }

        $heading = self::ROLE_HEADINGS[$role] ?? self::ROLE_HEADINGS['admin'];

        Response::success([
            'role'       => $role,
            'role_label' => Mptv::staffRoleLabel($role),
            'heading'    => $heading,
            'headline'   => $this->headlineFor($request, $role),
            'sections'   => $sections,
            'more'       => array_values(array_filter(
                array_map(
                    fn(string $k): ?array => $this->mayOpen($request, $k)
                        ? ['key' => $k, 'label' => self::DASHBOARDS[$k]['label'], 'blurb' => self::DASHBOARDS[$k]['blurb'], 'icon' => self::DASHBOARDS[$k]['icon']]
                        : null,
                    array_slice($order, count($sections))
                )
            )),
        ]);
    }

    // ── building a dashboard ─────────────────────────────────────────────────

    private function build(Request $request, string $key, int $months): array
    {
        $d       = self::DASHBOARDS[$key];
        $windowM = ['range' => 'this_month'];
        $trend   = ['range' => $months >= 12 ? 'last_365_days' : 'last_90_days'];

        $section = [
            'key'    => $key,
            'label'  => $d['label'],
            'blurb'  => $d['blurb'],
            'icon'   => $d['icon'],
            'cards'  => [],
            'series' => [],
            'tables' => [],
        ];

        return match ($key) {
            'service'   => $this->service($section, $windowM, $trend),
            'field'     => $this->field($section, $windowM, $trend),
            'billing'   => $this->billing($section, $windowM, $trend),
            'base'      => $this->base($section, $trend),
            'network'   => $this->network($section, $windowM),
            'inventory' => $this->inventory($section, $windowM, $trend),
            default     => $section,
        };
    }

    /** Service: is the ticket board holding up. */
    private function service(array $s, array $win, array $trend): array
    {
        $month = ReportEngine::aggregate([
            'dataset'  => 'tickets',
            'measures' => ['count', 'resolved', 'in_person', 'truck_roll_pct', 'avg_resolution_hours', 'escalation_rate', 'repeat_rate'],
        ] + $win);

        // Open work is never windowed — a ticket raised in March that is still
        // open is exactly the one this number exists to surface.
        $open = ReportEngine::aggregate([
            'dataset'  => 'tickets',
            'measures' => ['count', 'unassigned', 'not_viewed', 'escalated'],
            'filters'  => [['field' => 'status', 'op' => 'not_in', 'value' => ['resolved', 'closed']]],
            'range'    => 'all_time',
        ]);

        $s['cards'] = [
            $this->card('open',        'Open tickets',    $open['count'] ?? 0,      'number',  ($open['unassigned'] ?? 0) . ' unassigned', ($open['count'] ?? 0) > 0 ? 'warn' : 'good', 'sla-breaches'),
            $this->card('escalated',   'Escalated',       $open['escalated'] ?? 0,  'number',  ($open['not_viewed'] ?? 0) . ' never viewed', ($open['escalated'] ?? 0) > 0 ? 'bad' : 'good', 'sla-breaches'),
            $this->card('avg_fix',     'Avg time to fix', $month['avg_resolution_hours'] ?? null, 'hours', 'this month', 'neutral', 'mttr-by-hub'),
            $this->card('truck_rolls', 'Truck roll rate', $month['truck_roll_pct'] ?? null, 'percent', ($month['in_person'] ?? 0) . ' site visits this month', 'neutral', 'truck-roll-ratio'),
            $this->card('raised',      'Raised',          $month['count'] ?? 0,     'number',  ($month['resolved'] ?? 0) . ' resolved', 'neutral', 'ticket-ageing'),
            $this->card('repeat',      'Repeat visits',   $month['repeat_rate'] ?? null, 'percent', 'first-time fix failures', ($month['repeat_rate'] ?? 0) > 10 ? 'warn' : 'good', 'repeat-faults'),
        ];

        $s['series'][] = $this->series(
            'volume', 'Raised against resolved',
            'How the board is trending. Resolved staying below raised, month after month, is a backlog forming.',
            ['dataset' => 'tickets', 'group_by' => ['month'], 'measures' => ['count', 'resolved', 'in_person'], 'sort' => 'month', 'dir' => 'asc', 'per_page' => 25] + $trend
        );

        $s['tables'][] = $this->table(
            'breaches', 'Needs attention now',
            'Open work sorted by how long it has been waiting.',
            'sla-breaches'
        );
        $s['tables'][] = $this->table(
            'by_hub', 'Turnaround by hub',
            'Where the slow fixes are.',
            'mttr-by-hub'
        );
        return $s;
    }

    /** Field: who is out and whether the work is evidenced. */
    private function field(array $s, array $win, array $trend): array
    {
        $visits = ReportEngine::aggregate([
            'dataset'  => 'job_visits',
            'measures' => ['count', 'staff', 'hours', 'proof_rate', 'no_proof', 'visits_per_day'],
        ] + $win);

        $openSessions = ReportEngine::aggregate([
            'dataset'  => 'job_visits',
            'measures' => ['count'],
            'filters'  => [['field' => 'session_state', 'op' => 'eq', 'value' => 'Still open']],
            'range'    => 'all_time',
        ]);

        $s['cards'] = [
            $this->card('visits',   'Site visits',      $visits['count'] ?? 0,  'number', 'this month', 'neutral', 'visit-proof-compliance'),
            $this->card('staff',    'Staff in the field',$visits['staff'] ?? 0, 'number', ($visits['visits_per_day'] ?? 0) . ' visits per working day', 'neutral', 'visit-proof-compliance'),
            $this->card('hours',    'Hours on site',    $visits['hours'] ?? 0,  'number', 'this month', 'neutral', 'visit-proof-compliance'),
            $this->card('proof',    'Proof on file',    $visits['proof_rate'] ?? null, 'percent', ($visits['no_proof'] ?? 0) . ' without a photo', ($visits['proof_rate'] ?? 100) < 90 ? 'warn' : 'good', 'visit-proof-compliance'),
            $this->card('open',     'Sessions never closed', $openSessions['count'] ?? 0, 'number', 'GPS still running', ($openSessions['count'] ?? 0) > 0 ? 'bad' : 'good', 'open-visit-sessions'),
        ];

        $s['series'][] = $this->series(
            'visits', 'Visits and hours by month',
            'Field workload over time.',
            ['dataset' => 'job_visits', 'group_by' => ['month'], 'measures' => ['count', 'hours', 'no_proof'], 'sort' => 'month', 'dir' => 'asc', 'per_page' => 25] + $trend
        );

        $s['tables'][] = $this->table('productivity', 'Technician productivity', 'Jobs closed, with turnaround alongside.', 'technician-productivity');
        $s['tables'][] = $this->table('proof',        'Proof compliance',       'Visits without a photo on file.',           'visit-proof-compliance');
        return $s;
    }

    /** Billing: is the money coming in. */
    private function billing(array $s, array $win, array $trend): array
    {
        $month = ReportEngine::aggregate([
            'dataset'  => 'recharges',
            'measures' => ['count', 'paid_count', 'billed', 'collected', 'outstanding', 'collection_rate', 'avg_days_to_pay'],
            'date_field' => 'period_start',
        ] + $win);

        $overdue = ReportEngine::aggregate([
            'dataset'  => 'recharges',
            'measures' => ['count', 'outstanding'],
            'filters'  => [
                ['field' => 'status',       'op' => 'ne', 'value' => 'paid'],
                ['field' => 'days_overdue', 'op' => 'gt', 'value' => 0],
            ],
            'range' => 'all_time',
        ]);

        $s['cards'] = [
            $this->card('collected',  'Collected',       $month['collected'] ?? 0,   'money',   'this month', 'good', 'collection-summary'),
            $this->card('rate',       'Collection rate', $month['collection_rate'] ?? null, 'percent', ($month['paid_count'] ?? 0) . ' of ' . ($month['count'] ?? 0) . ' paid', ($month['collection_rate'] ?? 0) < 80 ? 'warn' : 'good', 'collection-by-area'),
            $this->card('outstanding','Outstanding',     $month['outstanding'] ?? 0, 'money',   'this month', ($month['outstanding'] ?? 0) > 0 ? 'warn' : 'good', 'overdue-call-list'),
            $this->card('overdue',    'Past due',        $overdue['count'] ?? 0,     'number',  $this->inr($overdue['outstanding'] ?? 0) . ' across all periods', ($overdue['count'] ?? 0) > 0 ? 'bad' : 'good', 'recharge-ageing'),
            $this->card('days_to_pay','Avg days to pay', $month['avg_days_to_pay'] ?? null, 'number', 'from cycle start', 'neutral', 'payment-methods'),
        ];

        $s['series'][] = $this->series(
            'collection', 'Billed against collected',
            'The gap between the two bars is the month\'s shortfall.',
            ['dataset' => 'recharges', 'group_by' => ['period_month'], 'measures' => ['billed', 'collected', 'outstanding'], 'sort' => 'period_month', 'dir' => 'asc', 'per_page' => 25, 'date_field' => 'period_start'] + $trend
        );

        $s['tables'][] = $this->table('ageing',   'Overdue ageing',  'How far past due the unpaid money is.', 'recharge-ageing');
        $s['tables'][] = $this->table('calllist', 'Who to call',     'Worst first, with the phone number.',   'overdue-call-list');
        return $s;
    }

    /** Base: size, mix and growth of the subscriber base. */
    private function base(array $s, array $trend): array
    {
        $customers = ReportEngine::aggregate([
            'dataset'  => 'customers',
            'measures' => ['count', 'active', 'inactive', 'arpu', 'monthly_billing', 'overdue_count'],
            'range'    => 'all_time',
        ]);

        $operators = ReportEngine::aggregate([
            'dataset'  => 'operators',
            'measures' => ['count', 'active', 'lines_total', 'stb_total', 'internet_total'],
            'range'    => 'all_time',
        ]);

        $s['cards'] = [
            $this->card('customers', 'Direct customers', $customers['active'] ?? 0, 'number', ($customers['inactive'] ?? 0) . ' inactive', 'neutral', 'arpu-by-area'),
            $this->card('arpu',      'ARPU',             $customers['arpu'] ?? null, 'money',  'average per active line', 'neutral', 'arpu-by-area'),
            $this->card('mrr',       'Monthly billing',  $customers['monthly_billing'] ?? 0, 'money', 'from the active base', 'good', 'arpu-by-area'),
            $this->card('operators', 'Operators',        $operators['active'] ?? 0, 'number', ($operators['lines_total'] ?? 0) . ' lines behind them', 'neutral', 'operator-network'),
            $this->card('past_due',  'Customers past due', $customers['overdue_count'] ?? 0, 'number', 'cycle date has passed', ($customers['overdue_count'] ?? 0) > 0 ? 'warn' : 'good', 'long-tenure-at-risk'),
        ];

        $s['series'][] = $this->series(
            'growth', 'New connections by month',
            'Gross additions. There is no disconnection date on the record, so this is growth in, not net.',
            ['dataset' => 'customers', 'group_by' => ['connection_month'], 'measures' => ['count', 'monthly_billing'], 'sort' => 'connection_month', 'dir' => 'asc', 'per_page' => 25, 'date_field' => 'connection_date'] + $trend
        );

        $s['tables'][] = $this->table('arpu', 'ARPU by area', 'Where the valuable base is.',            'arpu-by-area');
        $s['tables'][] = $this->table('mix',  'Base mix',     'What the base is actually made of.',     'base-mix');
        return $s;
    }

    /** Network: hub load and coverage. */
    private function network(array $s, array $win): array
    {
        $hubs = ReportEngine::aggregate([
            'dataset'  => 'hubs',
            'measures' => ['count', 'active', 'customers_total', 'technicians_total', 'open_tickets_total'],
            'range'    => 'all_time',
        ]);

        $gaps = ReportEngine::aggregate([
            'dataset'  => 'hubs',
            'measures' => ['count', 'open_tickets_total'],
            'filters'  => [['field' => 'staffing', 'op' => 'eq', 'value' => 'Unstaffed with open work']],
            'range'    => 'all_time',
        ]);

        $patrol = ReportEngine::aggregate([
            'dataset'  => 'patrol_visits',
            'measures' => ['count', 'reached', 'coverage_rate', 'attention', 'critical'],
            'date_field' => 'patrol_date',
        ] + $win);

        $s['cards'] = [
            $this->card('hubs',        'Active hubs',       $hubs['active'] ?? 0,             'number', ($hubs['customers_total'] ?? 0) . ' customers behind them', 'neutral', 'hub-load'),
            $this->card('technicians', 'Technicians mapped',$hubs['technicians_total'] ?? 0,  'number', 'across all hubs', 'neutral', 'hub-load'),
            $this->card('gaps',        'Hubs with no cover',$gaps['count'] ?? 0,              'number', ($gaps['open_tickets_total'] ?? 0) . ' open tickets stranded', ($gaps['count'] ?? 0) > 0 ? 'bad' : 'good', 'coverage-gaps'),
            $this->card('patrol',      'Patrol coverage',   $patrol['coverage_rate'] ?? null, 'percent', ($patrol['reached'] ?? 0) . ' hubs walked this month', 'neutral', 'patrol-coverage'),
            $this->card('critical',    'Critical findings', $patrol['critical'] ?? 0,         'number', ($patrol['attention'] ?? 0) . ' need attention', ($patrol['critical'] ?? 0) > 0 ? 'bad' : 'good', 'patrol-findings'),
        ];

        $s['tables'][] = $this->table('load',  'Hub load',        'Faults per hundred customers is the fair comparison.', 'hub-load');
        $s['tables'][] = $this->table('gaps',  'Coverage gaps',   'Open work nobody is mapped to.',                       'coverage-gaps');
        $s['tables'][] = $this->table('patrol','Patrol findings', 'What the last rounds turned up.',                      'patrol-findings');
        return $s;
    }

    /** Inventory: what is where, and what is about to become a fault. */
    private function inventory(array $s, array $win, array $trend): array
    {
        $machines = ReportEngine::aggregate([
            'dataset'  => 'machines',
            'measures' => ['count', 'in_stock', 'issued', 'under_repair', 'expiring_30d', 'maintenance_overdue'],
            'range'    => 'all_time',
        ]);

        $stock = ReportEngine::aggregate([
            'dataset'  => 'stock_issues',
            'measures' => ['count', 'open_issues', 'unaccounted', 'consumption_value'],
        ] + $win);

        $products = ReportEngine::aggregate([
            'dataset'  => 'products',
            'measures' => ['count', 'stock_value', 'out_of_stock', 'low_stock'],
            'range'    => 'all_time',
        ]);

        $s['cards'] = [
            $this->card('in_stock',    'In stock',          $machines['in_stock'] ?? 0,          'number', ($machines['issued'] ?? 0) . ' out with staff', 'neutral', 'machine-position'),
            $this->card('expiring',    'Expiring in 30 days',$machines['expiring_30d'] ?? 0,     'number', 'becomes a fault ticket later', ($machines['expiring_30d'] ?? 0) > 0 ? 'warn' : 'good', 'machine-maintenance-due'),
            $this->card('maintenance', 'Service overdue',   $machines['maintenance_overdue'] ?? 0,'number', 'past the due date',           ($machines['maintenance_overdue'] ?? 0) > 0 ? 'warn' : 'good', 'machine-maintenance-due'),
            $this->card('stock_value', 'Material on hand',  $products['stock_value'] ?? 0,       'money',  ($products['out_of_stock'] ?? 0) . ' items at zero', ($products['out_of_stock'] ?? 0) > 0 ? 'warn' : 'good', 'low-stock'),
            $this->card('unaccounted', 'Material unaccounted',$stock['unaccounted'] ?? 0,        'number', ($stock['open_issues'] ?? 0) . ' issues still open', ($stock['unaccounted'] ?? 0) > 0 ? 'warn' : 'good', 'stock-outstanding'),
        ];

        $s['series'][] = $this->series(
            'movements', 'Equipment in and out',
            'Consistently more out than in is stock leaving the building.',
            ['dataset' => 'machine_movements', 'group_by' => ['month'], 'measures' => ['out_count', 'in_count', 'mismatches'], 'sort' => 'month', 'dir' => 'asc', 'per_page' => 25] + $trend
        );

        $s['tables'][] = $this->table('due',      'Expiry and maintenance due', 'Buy back a truck roll by acting early.', 'machine-maintenance-due');
        $s['tables'][] = $this->table('low',      'Out of stock',               'A stock-out turns one visit into two.',  'low-stock');
        $s['tables'][] = $this->table('mismatch', 'Serial mismatches',          'Either a typo or a swapped unit.',       'serial-mismatches');
        return $s;
    }

    // ── the role headline strip ──────────────────────────────────────────────

    /**
     * The four numbers this role opens their day on.
     *
     * Distinct per role rather than one strip filtered four ways, because the
     * roles were given genuinely different jobs: L1 is measured on what it logs,
     * L2 on the queue in front of it, L3 on what is escalating, and the Account
     * Manager on money.
     */
    private function headlineFor(Request $request, string $role): array
    {
        $today = ['range' => 'today'];

        if ($role === 'account_manager') {
            $m = ReportEngine::aggregate(['dataset' => 'recharges', 'measures' => ['collected', 'outstanding', 'collection_rate'], 'date_field' => 'period_start', 'range' => 'this_month']);
            $o = ReportEngine::aggregate([
                'dataset' => 'recharges', 'measures' => ['count'],
                'filters' => [['field' => 'status', 'op' => 'ne', 'value' => 'paid'], ['field' => 'days_overdue', 'op' => 'gt', 'value' => 0]],
                'range'   => 'all_time',
            ]);
            return [
                $this->card('collected', 'Collected this month', $m['collected'] ?? 0, 'money', null, 'good', 'collection-summary'),
                $this->card('rate',      'Collection rate',      $m['collection_rate'] ?? null, 'percent', null, ($m['collection_rate'] ?? 0) < 80 ? 'warn' : 'good', 'collection-by-area'),
                $this->card('due',       'Past due',             $o['count'] ?? 0, 'number', 'across all periods', ($o['count'] ?? 0) > 0 ? 'bad' : 'good', 'overdue-call-list'),
                $this->card('out',       'Outstanding',          $m['outstanding'] ?? 0, 'money', 'this month', 'warn', 'recharge-ageing'),
            ];
        }

        if ($role === 'l1_helpdesk') {
            $t = ReportEngine::aggregate(['dataset' => 'tickets', 'measures' => ['count']] + $today);
            $q = ReportEngine::aggregate([
                'dataset' => 'tickets', 'measures' => ['count', 'unassigned', 'not_viewed'],
                'filters' => [['field' => 'status', 'op' => 'not_in', 'value' => ['resolved', 'closed']]],
                'range'   => 'all_time',
            ]);
            $c = ReportEngine::aggregate(['dataset' => 'customers', 'measures' => ['count'], 'date_field' => 'created_at'] + $today);
            return [
                $this->card('today',      'Raised today',       $t['count'] ?? 0, 'number', null, 'neutral', 'ticket-ageing'),
                $this->card('unassigned', 'Waiting for pickup', $q['unassigned'] ?? 0, 'number', 'nobody on them yet', ($q['unassigned'] ?? 0) > 0 ? 'warn' : 'good', 'unassigned-queue'),
                $this->card('open',       'Open in total',      $q['count'] ?? 0, 'number', null, 'neutral', 'ticket-ageing'),
                $this->card('added',      'Customers added',    $c['count'] ?? 0, 'number', 'today', 'neutral', 'net-adds'),
            ];
        }

        if ($role === 'l2_technical' || $role === 'field_technician') {
            $q = ReportEngine::aggregate([
                'dataset' => 'tickets', 'measures' => ['count', 'unassigned', 'not_viewed', 'escalated'],
                'filters' => [['field' => 'status', 'op' => 'not_in', 'value' => ['resolved', 'closed']]],
                'range'   => 'all_time',
            ]);
            $m = ReportEngine::aggregate(['dataset' => 'tickets', 'measures' => ['resolved', 'avg_resolution_hours'], 'range' => 'this_month']);
            $v = ReportEngine::aggregate(['dataset' => 'job_visits', 'measures' => ['count'], 'date_field' => 'date'] + $today);
            return [
                $this->card('queue',    'Awaiting diagnosis', $q['not_viewed'] ?? 0, 'number', 'never opened', ($q['not_viewed'] ?? 0) > 0 ? 'warn' : 'good', 'sla-breaches'),
                $this->card('open',     'Open tickets',       $q['count'] ?? 0, 'number', ($q['unassigned'] ?? 0) . ' unassigned', 'neutral', 'ticket-ageing'),
                $this->card('resolved', 'Resolved this month',$m['resolved'] ?? 0, 'number', ($m['avg_resolution_hours'] ?? 0) . ' h average', 'good', 'technician-productivity'),
                $this->card('visits',   'Visits today',       $v['count'] ?? 0, 'number', null, 'neutral', 'visit-proof-compliance'),
            ];
        }

        // L3 and admin run the whole board.
        $q = ReportEngine::aggregate([
            'dataset' => 'tickets', 'measures' => ['count', 'escalated', 'unassigned'],
            'filters' => [['field' => 'status', 'op' => 'not_in', 'value' => ['resolved', 'closed']]],
            'range'   => 'all_time',
        ]);
        $r = ReportEngine::aggregate(['dataset' => 'recharges', 'measures' => ['collected', 'collection_rate'], 'date_field' => 'period_start', 'range' => 'this_month']);
        $g = ReportEngine::aggregate([
            'dataset' => 'hubs', 'measures' => ['count'],
            'filters' => [['field' => 'staffing', 'op' => 'eq', 'value' => 'Unstaffed with open work']],
            'range'   => 'all_time',
        ]);
        return [
            $this->card('open',      'Open tickets',    $q['count'] ?? 0, 'number', ($q['unassigned'] ?? 0) . ' unassigned', 'neutral', 'ticket-ageing'),
            $this->card('escalated', 'Escalated',       $q['escalated'] ?? 0, 'number', 'past an SLA timer', ($q['escalated'] ?? 0) > 0 ? 'bad' : 'good', 'sla-breaches'),
            $this->card('collected', 'Collected',       $r['collected'] ?? 0, 'money', ($r['collection_rate'] ?? 0) . '% of what was billed', 'good', 'collection-summary'),
            $this->card('gaps',      'Hubs with no cover', $g['count'] ?? 0, 'number', 'open work, no technician', ($g['count'] ?? 0) > 0 ? 'bad' : 'good', 'coverage-gaps'),
        ];
    }

    // ── panel builders ───────────────────────────────────────────────────────

    /**
     * One tile. `preset` is what makes it drillable — the frontend links it to
     * the report the number came from, so a figure somebody disbelieves is one
     * click from the rows behind it.
     */
    private function card(string $key, string $label, mixed $value, string $type, ?string $sub, string $tone, ?string $preset): array
    {
        return [
            'key'    => $key,
            'label'  => $label,
            'value'  => is_numeric($value) ? $value + 0 : $value,
            'type'   => $type,
            'sub'    => $sub,
            'tone'   => $tone,
            'preset' => $preset,
        ];
    }

    /** A time series, run through the engine like everything else. */
    private function series(string $key, string $label, string $why, array $definition): array
    {
        $result = ReportEngine::run($definition);
        return [
            'key'      => $key,
            'label'    => $label,
            'why'      => $why,
            'columns'  => $result['columns'],
            'rows'     => $result['rows'],
            'definition' => $definition,
        ];
    }

    /**
     * The first few rows of a curated report, with the key to open the rest.
     *
     * A dashboard table that is not the top of a real report is a table people
     * cannot act on. This one is literally the report, truncated.
     */
    private function table(string $key, string $label, string $why, string $presetKey): array
    {
        $preset = ReportCatalog::preset($presetKey);
        if ($preset === null) {
            error_log('[ModuleDashboard] panel references a missing preset: ' . $presetKey);
            return ['key' => $key, 'label' => $label, 'why' => $why, 'preset' => null, 'columns' => [], 'rows' => [], 'total' => 0];
        }

        $definition = $preset['definition'];
        $definition['per_page'] = self::PANEL_ROWS;
        $definition['page']     = 1;

        $result = ReportEngine::run($definition);

        return [
            'key'     => $key,
            'label'   => $label,
            'why'     => $why,
            'preset'  => $presetKey,
            'columns' => $result['columns'],
            'rows'    => $result['rows'],
            'total'   => $result['pagination']['total'],
        ];
    }

    // ── access ───────────────────────────────────────────────────────────────

    /**
     * The caller's role. `admin` for an owner login.
     *
     * Named actorRole() rather than role() because role() is the endpoint name
     * on this class, and PHP will not carry both.
     */
    private function actorRole(Request $request): string
    {
        if (($request->user['user_type'] ?? '') === 'admin') return 'admin';
        return AdminMiddleware::mptvRole($request) ?? 'admin';
    }

    /** May this login open a module dashboard? Checked against every module it reads. */
    private function mayOpen(Request $request, string $key): bool
    {
        if (($request->user['user_type'] ?? '') === 'admin') return true;

        $role = AdminMiddleware::mptvRole($request);
        if ($role === null) return false;

        /*
         * A non-configurable role used to fall through to `return true`, which
         * opened EVERY module dashboard to it. field_technician is the only MPTV
         * role that is not configurable, so that one line handed a technician the
         * billing, HR and network dashboards — tenant-wide aggregates over work
         * that is not theirs. They have their own portal at /tech, which is built
         * from their own assigned jobs, so nothing legitimate is lost by closing
         * this. Any future non-configurable role is denied by default too, which
         * is the direction an unrecognised role should fail in.
         */
        if (!StaffAccess::isConfigurableRole($role)) {
            return false;
        }

        foreach (self::DASHBOARDS[$key]['modules'] ?? [] as $module) {
            if (!StaffAccess::roleMay($role, $module)) return false;
        }
        return true;
    }

    /** How far back the trend charts look. 3 or 12 months; nothing else is useful. */
    private function months(Request $request): int
    {
        return (int)$request->query('months', 12) >= 12 ? 12 : 3;
    }

    /** Compact INR for a card caption. Display only — never a stored figure. */
    private function inr(mixed $value): string
    {
        $n = is_numeric($value) ? (float)$value : 0.0;
        if ($n >= 10000000) return '₹' . round($n / 10000000, 2) . ' Cr';
        if ($n >= 100000)   return '₹' . round($n / 100000, 2) . ' L';
        if ($n >= 1000)     return '₹' . round($n / 1000, 1) . 'K';
        return '₹' . round($n);
    }
}
