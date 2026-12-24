<?php
declare(strict_types=1);

/**
 * Server-side permission map — the only authority on who may do what.
 *
 * The guard model is chennis-raymondshop's: every route names the permission
 * it needs ('perm:purchase.manage'), and the Router refuses a guard it does not
 * recognise. The browser hides buttons from the same list (/auth/me returns
 * it), but hiding is convenience only — this class decides.
 *
 * Roles are the nine of SRS §10. WHERE a user may act is a second, separate
 * rule: users.all_locations or the user_locations rows (see Scope). A shop
 * cashier holds pos.use, and Scope keeps them at their own counter (UAT-17).
 */
final class Permission
{
    /** Every permission key, with the label the Users & Access page shows. */
    public const ALL = [
        'dashboard.view'       => 'View dashboard',
        'masters.view'         => 'View items, schools, contacts and locations',
        'masters.manage'       => 'Create and edit items, schools and locations',
        'contacts.manage'      => 'Create and edit contacts',
        'prices.view'          => 'View price rules',
        'prices.manage'        => 'Create and change price rules',
        'purchase.view'        => 'View purchase orders and goods receipts',
        'purchase.manage'      => 'Create, place and cancel purchase orders',
        'purchase.receive'     => 'Receive goods and return to suppliers',
        'stock.view'           => 'View stock and movements',
        'stock.adjust'         => 'Post stock adjustments and counts',
        'stock.approve'        => 'Approve large adjustments',
        'stock.transfer'       => 'Request and dispatch stock transfers',
        'stock.receive'        => 'Receive stock transfers',
        'replenish.view'       => 'View the replenishment planner',
        'replenish.manage'     => 'Maintain reorder rules',
        'production.view'      => 'View BOMs and work cards',
        'production.manage'    => 'Create BOMs and work cards',
        'production.issue'     => 'Issue fabric to a unit',
        'production.receive'   => 'Receive finished goods from a unit',
        'production.approve'   => 'Approve yield variance and close work cards',
        'sales.view'           => 'View sales orders and dispatches',
        'sales.manage'         => 'Create, confirm and reserve sales orders',
        'sales.dispatch'       => 'Pick, pack and dispatch',
        'sales.return'         => 'Record sales returns',
        'pos.use'              => 'Bill at the counter (POS)',
        'pos.discount'         => 'Give discounts beyond the price rule cap',
        'pos.return'           => 'Take returns and exchanges at the counter',
        'accounts.view'        => 'View invoices, bills and outstanding',
        'accounts.manage'      => 'Record supplier bills and credit notes',
        'payments.record'      => 'Receive and pay money',
        'payments.void'        => 'Void a payment',
        'settlements.close'    => 'Close the POS day',
        'settlements.approve'  => 'Approve a POS day with a variance',
        'reports.view'         => 'Operational reports',
        'reports.financial'    => 'Financial reports',
        'users.manage'         => 'Manage users, roles and access',
        'settings.manage'      => 'Business settings and numbering',
        'integrations.manage'  => 'Website connector and POS devices',
        'sync.resolve'         => 'Resolve sync exceptions',
        'files.upload'         => 'Upload documents and images',
        'ai.use'               => 'Ask the AI assistant',
        // ── Meeting 2 modules (docs/IMPLEMENTATION-PLAN.md) ──
        'cutting.view'         => 'View cutting standards, the cut planner and cut orders',
        'cutting.manage'       => 'Set cutting standards and post cut orders',
        'labels.print'         => 'Assign barcodes and print labels',
        'production.stage'     => 'Update a work card\'s process stage',
        'schools.view'         => 'View the School 360 dashboard and agreements',
        'schools.manage'       => 'Create and change school agreements',
        'stalls.manage'        => 'Open, reconcile and close school stalls',
        'deliveries.check'     => 'Record a school\'s receipt check of a delivery',
        'students.view'        => 'View students, customers and their advances',
        'students.manage'      => 'Add and edit students and customers',
        'customers.export'     => 'Download customer and student lists with their phone numbers',
        'measurements.view'    => 'View measurements, trial and final sizes',
        'measurements.manage'  => 'Take measurements, confirm sizes and turn them into orders',
        'advances.collect'     => 'Collect advance payments',
        'refunds.request'      => 'Request an advance refund',
        'refunds.approve'      => 'Approve or reject refunds',
        'staff.manage'         => 'Manage the staff list (salespeople, checklist staff)',
        'checklists.do'        => 'Do assigned daily checklist tasks',
        'checklists.manage'    => 'Create checklists and assign them',
        'checklists.verify'    => 'Verify completed checklists',
        'tasks.do'             => 'Work on tasks given to you, raise requests, see My Work',
        'tasks.manage'         => 'Give, change and check any task; review heads\' reports',
        'field.log'            => 'Log field trips and visits',
        'leads.view'           => 'View leads and quotations',
        'leads.manage'         => 'Create and update leads and quotations',
        'productdev.view'      => 'View product development',
        'productdev.manage'    => 'Create and move product development items',
        'ai.manage'            => 'Manage AI providers and keys',
        // ── ERP standard (docs/ERP-GAP-ANALYSIS.md) ──
        'purchase.requisition' => 'Raise purchase requisitions',
        'purchase.approve'     => 'Approve requisitions and purchase orders above the limit',
        'stock.count'          => 'Count stock in a stock-take session',
        'stock.valuation'      => 'See stock value and item costs',
        'production.plan'      => 'Run material planning and raise requirements',
        'costing.view'         => 'See cost sheets and margins',
        'costing.manage'       => 'Set cost sheets and standard costs',
        'sales.credit_override'=> 'Approve orders beyond a customer\'s credit limit',
        'targets.manage'       => 'Set sales targets',
        'pos.void'             => 'Void a counter bill before the shift closes',
        'pos.price_override'   => 'Change an item\'s price at the counter',
        'pos.cash_out'         => 'Pay out cash from the counter (petty expenses, cash drops)',
        'vouchers.manage'      => 'Cancel and extend credit vouchers',
        'expenses.record'      => 'Record expenses',
        'expenses.approve'     => 'Approve expenses above the limit',
        'banking.manage'       => 'Cash and bank accounts, contra entries, cheques and reconciliation',
        'gst.view'             => 'GST return data (GSTR-1, GSTR-3B, HSN)',
        'accounts.export'      => 'Export vouchers to Tally',
        'attendance.mark'      => 'Check in and out (own attendance)',
        'attendance.manage'    => 'Mark and correct attendance, holidays and shifts',
        'leave.request'        => 'Request leave',
        'leave.approve'        => 'Approve leave',
        'payroll.view'         => 'See salaries and payroll',
        'payroll.manage'       => 'Run payroll, salary advances and salary payments',
        'roles.manage'         => 'Create roles and change their permissions',
        'data.import'          => 'Import data from files',
        'data.backup'          => 'Download a full backup',
        // ── Developer brief v2.0 (docs/BRIEF-V2-PLAN.md) ──
        'offers.manage'        => 'Create, activate and stop offers',
        'sales.reallocate'     => 'Move reserved stock from one order to another',
        'packages.build'       => 'Assemble and unpack stocked packages',
        'collections.release_unpaid' => 'Hand an order over with a balance unpaid (with a reason)',
        'samples.view'         => 'View sample versions, kits and sample stock',
        'samples.manage'       => 'Manage sample versions, assemble sample kits and issue or return kits',
        'samples.approve'      => 'Approve sample kit write-offs',
        'campaigns.view'       => 'View WhatsApp / SMS campaigns and contact preferences',
        'campaigns.manage'     => 'Manage contact preferences and draft or send marketing campaigns',
        'campaigns.approve'    => 'Approve marketing campaigns before sending',
        'audit.view'           => 'View and export the audit log',
    ];

    public const ROLES = [
        'owner'          => 'Owner / Administrator',
        'purchase'       => 'Purchase staff',
        'warehouse'      => 'Warehouse operator',
        'production'     => 'Production coordinator',
        'job_worker'     => 'Job-work unit user',
        'cashier'        => 'Shop / stall cashier',
        'store_manager'  => 'Store manager',
        'sales'          => 'Sales / wholesale staff',
        'accounts'       => 'Accounts staff',
        'supervisor'     => 'Supervisor / HR',
        'marketing'      => 'Marketing / field agent',
        'designer'       => 'Design / e-commerce team',
        'staff'          => 'Shop / operations staff',
    ];

    private const ROLE_PERMISSIONS = [
        'owner' => ['*'],
        'purchase' => [
            'dashboard.view', 'masters.view', 'contacts.manage', 'prices.view',
            'purchase.view', 'purchase.manage', 'stock.view', 'replenish.view',
            'production.view', 'accounts.view', 'reports.view', 'files.upload', 'ai.use',
            'cutting.view', 'schools.view', 'labels.print', 'checklists.do', 'tasks.do',
            'purchase.requisition', 'stock.valuation', 'attendance.mark', 'leave.request',
        ],
        'warehouse' => [
            'dashboard.view', 'masters.view', 'purchase.view', 'purchase.receive',
            'stock.view', 'stock.adjust', 'stock.transfer', 'stock.receive',
            'replenish.view', 'production.view', 'production.issue', 'production.receive',
            'sales.view', 'sales.dispatch', 'sales.return', 'reports.view', 'files.upload', 'ai.use',
            'cutting.view', 'cutting.manage', 'labels.print', 'stalls.manage', 'schools.view', 'measurements.view', 'checklists.do', 'tasks.do',
            'purchase.requisition', 'stock.count', 'attendance.mark', 'leave.request',
            'packages.build', 'samples.view', 'samples.manage', 'samples.approve',
        ],
        'production' => [
            'dashboard.view', 'masters.view', 'purchase.view', 'stock.view', 'replenish.view',
            'production.view', 'production.manage', 'production.issue', 'production.receive',
            'sales.view', 'reports.view', 'files.upload', 'ai.use',
            'cutting.view', 'cutting.manage', 'production.stage', 'labels.print', 'schools.view', 'checklists.do', 'tasks.do',
            'purchase.requisition', 'production.plan', 'measurements.view', 'costing.view', 'attendance.mark', 'leave.request',
            'samples.view', 'samples.manage',
        ],
        // A unit sees only its own work orders (Scope keeps it to its unit location).
        'job_worker' => ['production.view', 'production.receive', 'production.stage'],
        'cashier' => [
            'dashboard.view', 'pos.use', 'stock.view', 'ai.use',
            'cutting.view', 'students.view', 'students.manage', 'measurements.view', 'measurements.manage', 'advances.collect', 'refunds.request', 'checklists.do', 'tasks.do',
            'pos.cash_out', 'attendance.mark', 'leave.request',
        ],
        'store_manager' => [
            'dashboard.view', 'masters.view', 'prices.view', 'stock.view', 'stock.adjust',
            'stock.transfer', 'stock.receive', 'replenish.view',
            'sales.view', 'pos.use', 'pos.discount', 'pos.return', 'sales.return',
            'settlements.close', 'reports.view', 'ai.use',
            'cutting.view', 'cutting.manage', 'labels.print', 'stalls.manage', 'schools.view', 'deliveries.check',
            'students.view', 'students.manage', 'measurements.view', 'measurements.manage', 'advances.collect', 'refunds.request', 'staff.manage',
            'checklists.do', 'tasks.do', 'checklists.manage', 'checklists.verify',
            'purchase.requisition', 'stock.count', 'pos.void', 'pos.price_override', 'pos.cash_out', 'vouchers.manage', 'expenses.record', 'attendance.mark', 'attendance.manage', 'leave.request', 'leave.approve',
            'packages.build', 'sales.reallocate', 'collections.release_unpaid', 'tasks.manage',
            'samples.view', 'samples.manage', 'samples.approve', 'campaigns.view', 'campaigns.manage', 'campaigns.approve',
        ],
        'sales' => [
            'dashboard.view', 'masters.view', 'contacts.manage', 'prices.view',
            'stock.view', 'replenish.view', 'production.view',
            'sales.view', 'sales.manage', 'sales.dispatch', 'sales.return',
            'accounts.view', 'payments.record', 'reports.view', 'files.upload', 'ai.use',
            'schools.view', 'schools.manage', 'deliveries.check', 'students.view', 'students.manage', 'measurements.view', 'measurements.manage',
            'advances.collect', 'refunds.request', 'leads.view', 'leads.manage', 'checklists.do', 'tasks.do',
            'attendance.mark', 'leave.request',
            'samples.view', 'samples.manage', 'campaigns.view', 'campaigns.manage',
        ],
        'accounts' => [
            'dashboard.view', 'masters.view', 'contacts.manage', 'prices.view',
            'purchase.view', 'stock.view', 'sales.view',
            'accounts.view', 'accounts.manage', 'payments.record', 'payments.void',
            'settlements.close', 'settlements.approve', 'reports.view', 'reports.financial',
            'files.upload', 'ai.use',
            'schools.view', 'students.view', 'advances.collect', 'refunds.request', 'refunds.approve', 'checklists.do', 'tasks.do',
            'stock.valuation', 'costing.view', 'sales.credit_override', 'expenses.record', 'expenses.approve', 'banking.manage', 'gst.view', 'accounts.export', 'payroll.view', 'payroll.manage', 'attendance.mark', 'leave.request',
        ],
        'supervisor' => [
            'dashboard.view', 'masters.view', 'stock.view', 'reports.view', 'staff.manage', 'ai.use',
            'checklists.do', 'tasks.do', 'checklists.manage', 'checklists.verify', 'leads.view', 'productdev.view',
            'expenses.record', 'attendance.mark', 'attendance.manage', 'leave.request', 'leave.approve', 'payroll.view', 'tasks.manage',
            'samples.view', 'samples.manage', 'samples.approve', 'campaigns.view',
        ],
        // A field agent works from the Staff app: trips, visits, leads and quotations.
        'marketing' => [
            'masters.view', 'prices.view', 'schools.view', 'field.log', 'leads.view', 'leads.manage',
            'checklists.do', 'tasks.do', 'productdev.view', 'files.upload', 'ai.use',
            'expenses.record', 'attendance.mark', 'leave.request',
            'samples.view', 'samples.manage', 'campaigns.view', 'campaigns.manage',
        ],
        'designer' => [
            'dashboard.view', 'masters.view', 'prices.view', 'stock.view', 'schools.view', 'leads.view',
            'productdev.view', 'productdev.manage', 'labels.print', 'checklists.do', 'tasks.do', 'files.upload', 'ai.use',
            'attendance.mark', 'leave.request',
            'samples.view', 'samples.manage',
        ],
        // Shop floor staff without a counter: their own checklist in the Staff app.
        'staff' => ['checklists.do', 'tasks.do', 'attendance.mark', 'leave.request'],
    ];

    /** Custom roles of this request: role_key => ['label' =>, 'is_active' =>, 'permissions' => string[]]. Null = not loaded yet. */
    private static ?array $custom = null;

    /** @return string[] the concrete permission keys a role holds (a built-in role, or a custom one made in Roles & Permissions). */
    public static function forRole(string $role): array
    {
        if (isset(self::ROLE_PERMISSIONS[$role])) {
            $granted = self::ROLE_PERMISSIONS[$role];
            if (in_array('*', $granted, true)) {
                return array_keys(self::ALL);
            }
            return array_values(array_intersect($granted, array_keys(self::ALL)));
        }
        $c = self::customRoles()[$role] ?? null;
        // A switched-off custom role grants nothing: its users are locked out until it is switched on or they are moved.
        return $c && $c['is_active'] ? $c['permissions'] : [];
    }

    /**
     * The custom roles, read once per request. The database being without the tables (before the
     * migration) or unreachable leaves only the built-in roles — never an error from a permission check.
     * @return array<string, array{label:string,is_active:bool,permissions:string[]}>
     */
    public static function customRoles(): array
    {
        if (self::$custom !== null) return self::$custom;
        self::$custom = [];
        try {
            foreach (Database::fetchAll('SELECT role_key, label, is_active FROM custom_roles') as $r) {
                if (isset(self::ROLE_PERMISSIONS[$r['role_key']])) continue; // a built-in key always wins
                self::$custom[$r['role_key']] = ['label' => (string)$r['label'], 'is_active' => (int)$r['is_active'] === 1, 'permissions' => []];
            }
            if (self::$custom) {
                $known = self::ALL;
                foreach (Database::fetchAll('SELECT role_key, permission FROM custom_role_permissions ORDER BY permission') as $p) {
                    // '*' is never a grant; a permission removed from the code is ignored rather than trusted.
                    if (isset(self::$custom[$p['role_key']]) && isset($known[$p['permission']])) self::$custom[$p['role_key']]['permissions'][] = $p['permission'];
                }
            }
        } catch (Throwable $e) {
            error_log('[Permission] custom roles unavailable: ' . $e->getMessage());
            self::$custom = [];
        }
        return self::$custom;
    }

    /** Forget the per-request memo (after a role is created or changed in the same request). */
    public static function forgetCustomRoles(): void
    {
        self::$custom = null;
    }

    public static function isBuiltInRole(string $role): bool
    {
        return isset(self::ROLES[$role]);
    }

    /** True for a built-in role and for any custom role (active or not). */
    public static function roleExists(string $role): bool
    {
        return isset(self::ROLES[$role]) || isset(self::customRoles()[$role]);
    }

    /** The label of a role key; the key itself when unknown. */
    public static function roleLabel(string $role): string
    {
        return self::ROLES[$role] ?? self::customRoles()[$role]['label'] ?? $role;
    }

    /** role key => label for every built-in role and every custom role (switched-off ones only when asked). */
    public static function roleOptions(bool $activeOnly = true): array
    {
        $out = self::ROLES;
        foreach (self::customRoles() as $key => $c) {
            if (!$activeOnly || $c['is_active']) $out[$key] = $c['label'];
        }
        return $out;
    }

    /** Every role with its permissions — the Roles tab of Users & Access. */
    public static function matrix(): array
    {
        $out = [];
        foreach (self::ROLES as $key => $label) {
            $out[] = ['role' => $key, 'label' => $label, 'permissions' => self::forRole($key), 'system' => true];
        }
        foreach (self::customRoles() as $key => $c) {
            $out[] = ['role' => $key, 'label' => $c['label'], 'permissions' => $c['permissions'], 'system' => false, 'is_active' => $c['is_active']];
        }
        return $out;
    }

    public static function can(?array $user, string $permission): bool
    {
        if (!$user || !isset(self::ALL[$permission])) {
            return false;
        }
        return in_array($permission, self::forRole((string)($user['role'] ?? '')), true);
    }

    public static function canAny(?array $user, array $permissions): bool
    {
        foreach ($permissions as $p) {
            if (self::can($user, $p)) return true;
        }
        return false;
    }

    /** Permissions an administrator cannot give to another role or account. */
    public static function ungrantable(array $actor, array $requested, array $current = []): array
    {
        return array_values(array_diff($requested, $current, self::forRole((string)$actor['role'])));
    }

    public static function assertGrantLocations(array $actor, bool $allLocations, array $locations): void
    {
        $allowed = Scope::locations($actor);
        if ($allowed !== null && ($allLocations || array_diff($locations, $allowed))) {
            throw AppException::forbidden('You can give access only to locations assigned to you.');
        }
    }

    /** Serialize custom-role changes with assignments that read those grants. Run in a transaction. */
    public static function lockGrantRoles(string ...$roles): void
    {
        $custom = array_values(array_unique(array_filter($roles, fn(string $role) => !self::isBuiltInRole($role))));
        if ($custom) {
            Database::fetchColumn('SELECT role_key FROM custom_roles WHERE role_key IN ('
                . Database::placeholders($custom) . ') ORDER BY role_key FOR UPDATE', $custom);
            self::forgetCustomRoles();
        }
    }

    /** Router guard: 'perm:a|b' passes when the user holds ANY of them. */
    public static function requireAny(Request $request, array $permissions): void
    {
        foreach ($permissions as $p) {
            if (!isset(self::ALL[$p])) {
                error_log('[Permission] Unknown permission in route guard: ' . $p);
                Response::error('Server misconfiguration', 500);
            }
        }
        if (!self::canAny($request->user, $permissions)) {
            Audit::denied($request, implode('|', $permissions));
            Response::error('You do not have permission to do this.', 403);
        }
    }

    /** In-controller check for a second, stricter action inside one route. */
    public static function assert(Request $request, string $permission): void
    {
        if (!self::can($request->user, $permission)) {
            Audit::denied($request, $permission);
            throw AppException::forbidden();
        }
    }
}
