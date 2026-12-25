<?php
declare(strict_types=1);

/**
 * Which modules a staff role may open — req.md §5.1, owner-configurable.
 *
 * The route guards in index.php name roles directly, which enforces correctly
 * but freezes the decision into the source: changing what a Report Manager may
 * see meant an edit and a redeploy. This moves the decision into
 * `staff_role_modules`, where the owner can set it from User Management.
 *
 * The module for a request is derived from its PATH rather than declared on each
 * of the ~200 routes. That is the whole reason this is a small change instead of
 * a large one, and it holds because our admin API is already grouped by
 * resource — /admin/customers/* is the customer module by construction. The cost
 * is that a new endpoint under an existing prefix inherits that module silently,
 * which is the safe direction: it lands inside an existing permission rather
 * than outside all of them.
 *
 * A path that matches nothing here returns null, and AdminMiddleware then falls
 * back to the guard's role list — which is default-deny. Forgetting to map a
 * prefix leaves it closed.
 */
class StaffAccess
{
    /**
     * The catalogue, in sidebar order. `label` is what the owner sees in the
     * permission matrix, so it matches the menu wording exactly — a checkbox
     * called something the menu does not say is a checkbox nobody trusts.
     */
    /**
     * The catalogue, in sidebar order — one entry per PAGE.
     *
     * `label` and `section` are the sidebar's own words for that page, because
     * this list is read by somebody deciding what a colleague may open while
     * looking at the menu. If the menu says "Work Board" and this says
     * something else, the person ticking the box is guessing.
     *
     * That is why two sections each have an "Overview": so does the sidebar.
     *
     * Some of these gate a page rather than a body of records — see PAGE_OF
     * below — and a few keys further down are not pages at all and never reach
     * the picker; see IMPLIED_BY.
     */
    public const MODULES = [
        'dashboard'             => ['label' => 'Dashboard', 'section' => 'Dashboard'],
        'dashboard_attendance'  => ['label' => 'My attendance', 'section' => 'Dashboard'],
        'dashboard_leave'       => ['label' => 'My leave', 'section' => 'Dashboard'],
        'customers'             => ['label' => 'Customers', 'section' => 'Customers'],
        'inactive_customers'    => ['label' => 'Inactive customers', 'section' => 'Customers'],
        'new_connections'       => ['label' => 'New connections', 'section' => 'Customers'],
        'shifting'              => ['label' => 'Shifting', 'section' => 'Customers'],
        'daily_upload'          => ['label' => 'Daily upload', 'section' => 'Customers'],
        'tickets'               => ['label' => 'All tickets', 'section' => 'Tickets'],
        'tickets_workspace'     => ['label' => 'Work board', 'section' => 'Tickets'],
        'recovery'              => ['label' => 'Recovery', 'section' => 'Tickets'],
        'hubs'                  => ['label' => 'Areas', 'section' => 'Tickets'],
        'recharge_due'          => ['label' => 'Due and expired', 'section' => 'Recharge'],
        'collections'           => ['label' => 'Collections', 'section' => 'Recharge'],
        'cash_handover'         => ['label' => 'Cash handover', 'section' => 'Recharge'],
        'plans'                 => ['label' => 'Plans', 'section' => 'Recharge'],
        'products'              => ['label' => 'Items', 'section' => 'Store'],
        'stock'                 => ['label' => 'Stock', 'section' => 'Store'],
        'indents'               => ['label' => 'Indents', 'section' => 'Store'],
        'returns'               => ['label' => 'Returns', 'section' => 'Store'],
        'purchase_orders'       => ['label' => 'Purchase orders', 'section' => 'Store'],
        'goods_receipt'         => ['label' => 'Goods receipt', 'section' => 'Store'],
        'vendors'               => ['label' => 'Suppliers', 'section' => 'Store'],
        'purchase_requests'     => ['label' => 'Purchase requests', 'section' => 'Store'],
        'machines'              => ['label' => 'Assets', 'section' => 'Store'],
        'material_approvals'    => ['label' => 'Material approvals', 'section' => 'Store'],
        'sales'                 => ['label' => 'Sales', 'section' => 'Store'],
        'operator_dues'         => ['label' => 'Customer dues', 'section' => 'Store'],
        'inventory_overview'    => ['label' => 'Store overview', 'section' => 'Store'],
        'cash_bank'             => ['label' => 'Cash and bank', 'section' => 'Accounts'],
        'expenses'              => ['label' => 'Expenses', 'section' => 'Accounts'],
        'other_income'          => ['label' => 'Other income', 'section' => 'Accounts'],
        'provider_share'        => ['label' => 'Provider share', 'section' => 'Accounts'],
        'supplier_payments'     => ['label' => 'Supplier payments', 'section' => 'Accounts'],
        'gst'                   => ['label' => 'GST', 'section' => 'Accounts'],
        'profit_loss'           => ['label' => 'Profit & Loss', 'section' => 'Accounts'],
        'employees'             => ['label' => 'Employees', 'section' => 'Staff'],
        'hr_attendance'         => ['label' => 'Attendance', 'section' => 'Staff'],
        'hr_leave'              => ['label' => 'Leave', 'section' => 'Staff'],
        'live_map'              => ['label' => 'Live map', 'section' => 'Staff'],
        'performance'           => ['label' => 'Performance', 'section' => 'Staff'],
        'messages'              => ['label' => 'Messages', 'section' => 'Messages'],
        'reports'               => ['label' => 'Reports', 'section' => 'Reports'],
        'settings'              => ['label' => 'Business', 'section' => 'Settings'],
        'user_management'       => ['label' => 'Users and roles', 'section' => 'Settings'],
        'lists'                 => ['label' => 'Lists', 'section' => 'Settings'],
        'photo_cleanup'         => ['label' => 'Photo clean-up', 'section' => 'Settings'],

        // Not pages. Each exists because an API address needs a module to answer to; see IMPLIED_BY.
        'machine_movements'     => ['label' => 'Movements', 'section' => 'Store'],
        'stock_issues'          => ['label' => 'Stock issues', 'section' => 'Store'],
        'asset_purchases'       => ['label' => 'Asset purchases (old bills)', 'section' => 'Store'],
        // The technician's phone app. Its addresses give a technician their own jobs and nothing else.
        'tech_app'              => ['label' => 'Phone app', 'section' => 'Phone app'],
    ];

    /**
     * Roles whose access the owner may edit — the §5.2/§5.3 model.
     *
     * Every one is module-governed, which is what keeps this small: for a
     * module-governed role the module resolved from the path REPLACES the
     * route's own role list, so the ~90 guards written against the old role
     * names never had to be rewritten.
     *
     * ## Why Field Technician is on this list now
     *
     * It used to be absent, on the grounds that a technician runs the fixed
     * /tech portal and never reaches the admin shell. That is still true of the
     * SHELL — App.tsx returns the portal before the module guard ever runs — but
     * it was never true of the API. A technician's requests were checked against
     * the ~40 route guards that happen to name the role, and the owner could not
     * see that list, let alone change it. "Stop technicians filing purchase
     * requests" was a code change.
     *
     * Being on this list makes the same access readable and editable in Access
     * Control, in the same three levels as everybody else. Migration 189 seeds
     * the grants to exactly what those route guards allowed on the day it ran,
     * so nothing changes for anybody until somebody deliberately changes it.
     *
     * The portal itself cannot be switched off from here, which is deliberate:
     * /tech is the role's home rather than a module, and the endpoints it needs
     * that map to no module (web push) fall through to their guards as before.
     */
    public const CONFIGURABLE_ROLES = ['office', 'store', 'accounts', 'field_technician'];

    /**
     * Path prefix → module. Order matters: the FIRST match wins, so the longer
     * prefix of any overlapping pair must come first. /admin/machine-movements
     * before /admin/machines, and /admin/hr/attendance before /admin/attendance,
     * or movements would be governed by the Machines checkbox and the HR
     * register by the Job Visits one.
     */
    private const PATH_MAP = [
        '/admin/customers/inactive'       => 'inactive_customers',
        '/admin/customers'                => 'customers',
        '/admin/connections'              => 'customers',
        '/admin/new-connections'          => 'new_connections',
        '/admin/shifting'                 => 'shifting',
        '/admin/uploads'                  => 'daily_upload',
        '/admin/tickets/board'            => 'tickets_workspace',
        '/admin/tickets'                  => 'tickets',
        '/admin/recovery'                 => 'recovery',
        '/admin/hubs'                     => 'hubs',
        '/admin/geo'                      => 'customers',
        '/admin/recharge-due'             => 'recharge_due',
        '/admin/collections'              => 'collections',
        '/admin/cash-handover'            => 'cash_handover',
        '/admin/plans'                    => 'plans',
        '/admin/indents'                  => 'indents',
        '/admin/returns'                  => 'returns',
        '/admin/ticket-materials'         => 'material_approvals',
        '/admin/machine-movements'        => 'machine_movements',
        '/admin/machines'                 => 'machines',
        '/admin/stock-issues'             => 'stock_issues',
        '/admin/asset-purchases'          => 'asset_purchases',
        '/admin/inventory/dashboard'      => 'inventory_overview',
        '/admin/products'                 => 'products',
        '/admin/inventory/items'          => 'products',
        '/admin/mptv-purchase-requests'   => 'purchase_requests',
        '/admin/mptv-purchase-orders'     => 'purchase_orders',
        '/admin/mptv-goods-receipts'      => 'goods_receipt',
        '/admin/mptv-vendors'             => 'vendors',
        '/admin/mptv-sales'               => 'sales',
        '/admin/operator-dues'            => 'operator_dues',
        '/admin/cash-bank'                => 'cash_bank',
        '/admin/expenses'                 => 'expenses',
        '/admin/other-income'             => 'other_income',
        '/admin/provider-share'           => 'provider_share',
        '/admin/supplier-payments'        => 'supplier_payments',
        '/admin/gst'                      => 'gst',
        '/admin/profit-loss'              => 'profit_loss',
        '/admin/employees'                => 'employees',
        '/admin/staff-roles'              => 'employees',
        '/admin/leave/mine'               => 'dashboard_leave',
        '/admin/leave'                    => 'hr_leave',
        '/admin/hr/attendance/me'         => 'dashboard_attendance',
        '/admin/hr/attendance/punch'      => 'dashboard_attendance',
        '/admin/hr/attendance'            => 'hr_attendance',
        '/admin/live-map'                 => 'live_map',
        '/admin/performance'              => 'performance',
        '/admin/messages'                 => 'messages',
        '/admin/reports'                  => 'reports',
        '/admin/lists'                    => 'lists',
        '/admin/photo-cleanup'            => 'photo_cleanup',
        '/admin/settings'                 => 'settings',
        '/admin/dashboard'                => 'dashboard',
        '/admin/tech'                     => 'tech_app',
        '/admin/web-push'                 => 'tech_app',
    ];

    /**
     * Paths every signed-in staff member may call whatever their modules are.
     * /admin/me is how the app discovers its own permissions; gating it on a
     * permission would make the answer unreachable for anyone who needs it.
     */
    private const ALWAYS_ALLOWED = [
        '/admin/me',
        '/admin/dropdown-options',
        // The words in dropdowns. Changing them is /admin/lists.
        '/admin/options',
        // Pickers and the search box: LookupController and AdminGlobalSearchController return only what this login may open.
        '/admin/lookup',
        '/admin/search',
        // The bell: AdminNotificationController returns only what this login may open.
        '/admin/notifications',
    ];

    /**
     * The most staff logins one company may hold.
     *
     * Counts every account that signs into the office side — employee logins
     * and full-access admin logins, active or switched off — and not customer
     * portal accounts. A deactivated login still exists and can be switched
     * back on, so it keeps its seat; deleting a login is what frees one.
     */
    public const LOGIN_LIMIT = 50;

    /** How many staff logins this company has now. */
    public static function loginCount(): int
    {
        return (int)(Database::fetch(
            "SELECT COUNT(*) AS c FROM users WHERE tenant_id = ? AND user_type NOT IN ('customer', 'dealer')",
            [Database::tenantId()]
        )['c'] ?? 0);
    }

    /** Refuses a new staff login once the company is at LOGIN_LIMIT. */
    public static function assertLoginSlot(): void
    {
        $used = self::loginCount();
        if ($used >= self::LOGIN_LIMIT) {
            Response::error(
                'Login limit reached: ' . $used . ' of ' . self::LOGIN_LIMIT . ' logins are in use. '
                . 'Delete a login that is no longer needed before creating another.',
                409
            );
        }
    }

    public static function moduleForPath(string $path): ?string
    {
        foreach (self::PATH_MAP as $prefix => $module) {
            if ($path === $prefix || str_starts_with($path, $prefix . '/') || str_starts_with($path, $prefix . '?')) {
                return $module;
            }
        }
        return null;
    }

    public static function isAlwaysAllowed(string $path): bool
    {
        foreach (self::ALWAYS_ALLOWED as $prefix) {
            if ($path === $prefix || str_starts_with($path, $prefix . '/')) {
                return true;
            }
        }
        return false;
    }

    /**
     * Every role whose access is read from `staff_role_modules` — the four
     * built-in managers above, plus every role the owner has added.
     *
     * A custom role has nowhere else its access could come from. The route
     * guards name roles literally and none of them names a role that did not
     * exist when they were written, so a custom role that were NOT
     * module-governed would fall through to a guard list it can never be on and
     * be refused everywhere, permanently. Being module-governed is what makes it
     * a role at all rather than a label — and it starts with no rows, which is
     * default-deny, so it opens nothing until the owner ticks a box.
     *
     * Behind class_exists so this helper still loads on a server where the model
     * has not been deployed: there, the answer is the four built-ins, exactly as
     * before.
     */
    public static function configurableRoles(): array
    {
        if (!class_exists('StaffRole')) {
            return self::CONFIGURABLE_ROLES;
        }
        return array_merge(self::CONFIGURABLE_ROLES, array_keys(StaffRole::custom()));
    }

    public static function isConfigurableRole(?string $role): bool
    {
        return $role !== null && in_array($role, self::configurableRoles(), true);
    }

    /**
     * Roles that live on the phone and are not admitted to the system at all.
     *
     * Being module-governed (above) is about where the answer is READ from. This
     * is about a person: a Field Technician carries a login for the /tech portal
     * and nothing else, and no arrangement of tick boxes should turn one into an
     * administrator.
     */
    public const PHONE_ONLY_ROLES = ['field_technician'];

    public static function isPhoneOnlyRole(?string $role): bool
    {
        return $role !== null && in_array($role, self::PHONE_ONLY_ROLES, true);
    }

    /**
     * Module keys that are not pages, and the page each one belongs to.
     *
     * The picker does not list these. "Movements", "Job Visits", "Stock
     * Issues" and "Asset Purchases (old bills)" are not things in the sidebar,
     * and nobody granting access thinks in them. They exist because an API
     * prefix needs a module to answer to — `/admin/machine-movements` is the
     * movement log BEHIND the Assets page, `/admin/stock-issues` is what the
     * Stock page writes.
     *
     * So they stay as enforcement keys and stay out of the picker. Each one
     * FOLLOWS its page: grant Assets and the movement log comes with it, at
     * the same level, because they are the same screen as far as anybody using
     * this system is concerned.
     *
     * An explicit row still wins. A map that already names one of these — set
     * before this rule, or by hand — is left exactly as it is.
     */
    public const IMPLIED_BY = [
        'machine_movements' => 'machines',
        'stock_issues'      => 'stock',
        'asset_purchases'   => 'purchase_requests',
        'goods_receipt'     => 'purchase_orders',
        'tech_app'          => 'tech_app',
    ];

    /**
     * Pages that share their parent's records, and the module that owns those
     * records.
     *
     * The sidebar has more pages than there are bodies of records. The
     * Operations overview and the Work Board are two ways of reading the same
     * ticket queue; Stock is the same catalogue as Items, counted. They call
     * one API each — /admin/tickets, /admin/products — so there is no second
     * permission to enforce, and pretending otherwise would let somebody grant
     * the Work Board to a person who is refused every ticket it tries to draw.
     *
     * What they DO decide is whether this person is shown that page. So the
     * grant is real, it is per page as the owner asked, and it is capped by
     * its parent: a page can never be more open than the records on it. Turn
     * Tickets off and all three Operations pages go with it, whatever their
     * own rows say — enforced on the READ, so a row stored before this rule
     * cannot contradict it.
     *
     * `inventory_overview` is the one with an endpoint of its own, so hiding
     * it closes its data as well. The other three hide the page and leave the
     * records to their parent, which is the honest description of what a menu
     * entry over a shared API can do.
     */
    public const PAGE_OF = [
        'inactive_customers' => 'customers',
        'tickets_workspace'  => 'tickets',
        'recovery'           => 'tickets',
        'stock'              => 'products',
    ];

    /** Hidden < View < Edit, for comparing two levels. */
    private const LEVEL_RANK = ['hidden' => 0, 'view' => 1, 'edit' => 2];

    /** The modules a person is actually asked about — one per page. */
    public static function pickableModules(): array
    {
        return array_diff_key(self::MODULES, self::IMPLIED_BY);
    }

    /**
     * Caps every page-level grant at the level of the records it draws.
     *
     * A page with no row of its own is hidden, exactly like any other module —
     * absence IS hidden here too, and migration 191 seeds a row for each of
     * these from whatever grant used to cover it, so no role loses a page on
     * the day they appear.
     */
    public static function withPageCaps(array $levels): array
    {
        foreach (self::PAGE_OF as $page => $parent) {
            if (!isset($levels[$page])) {
                continue;
            }
            $ceiling = $levels[$parent] ?? 'hidden';
            if ($ceiling === 'hidden') {
                unset($levels[$page]);
                continue;
            }
            if (self::LEVEL_RANK[$levels[$page]] > self::LEVEL_RANK[$ceiling]) {
                $levels[$page] = $ceiling;
            }
        }
        return $levels;
    }

    /** Lets each non-page key follow the page it belongs to. */
    public static function withImplied(array $levels): array
    {
        foreach (self::IMPLIED_BY as $key => $parent) {
            if (!array_key_exists($key, $levels) && isset($levels[$parent])) {
                $levels[$key] = $levels[$parent];
            }
        }
        return $levels;
    }

    /**
     * Modules a phone-only role can never be granted, whatever the screen says.
     *
     * These two are the system itself: `/admin/users` creates and deletes
     * logins, `/admin/settings` changes the company. Both map to a module here,
     * and for a module-governed role the module REPLACES the route's own role
     * list — so a tick in the wrong cell would hand a technician's token the
     * right to create an administrator, even though their phone has no screen
     * that shows it and never will.
     *
     * Enforced on the way in AND on the way out. Refusing the write alone would
     * leave any row already stored still being obeyed.
     *
     * Purchase Orders and Material Approvals are the CHECKER side of two
     * maker-checker flows (migration 208): confirming, editing or cancelling an
     * order, and taking job material out of stock. A technician raises requests
     * and records material — the making side — and must never hold the
     * checking side. Migration 207 copied Purchase Orders from Purchase Requests
     * for every role, technicians included, which is what this closes.
     */
    public const PHONE_ONLY_DENIED = ['user_management', 'settings', 'purchase_orders', 'material_approvals', 'live_map', 'performance', 'cash_bank', 'profit_loss', 'provider_share'];

    /**
     * Money pages: only the Owner and the Accounts role, whatever was ticked for somebody else. Photo clean-up deletes
     * files for good: only the Owner. Taken out here, on the read, so the menu, the pages and the API all agree.
     */
    public const ACCOUNTS_ONLY = ['cash_bank', 'expenses', 'other_income', 'provider_share', 'supplier_payments', 'gst', 'profit_loss'];
    public const OWNER_ONLY    = ['photo_cleanup'];

    /** Strips what a phone-only role may never hold. Safe on any level map. */
    public static function withoutDeniedModules(?string $role, array $levels): array
    {
        $levels = array_diff_key($levels, array_flip([...self::OWNER_ONLY, ...($role === 'accounts' ? [] : self::ACCOUNTS_ONLY)]));
        if (!self::isPhoneOnlyRole($role)) {
            return $levels;
        }
        foreach (self::PHONE_ONLY_DENIED as $module) {
            unset($levels[$module]);
        }
        return $levels;
    }

    /** HTTP methods that change something, and so need `edit` rather than `view`. */
    private const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

    /**
     * module_key => 'view'|'edit' for a role. Cached per request — the
     * middleware asks on every call and /admin/me asks again for the same role.
     *
     * A module missing from this map is hidden: absence IS the third level, so
     * there is no row to store for it and no way for a stale row to contradict
     * the matrix.
     */
    public static function levelsFor(string $role): array
    {
        static $cache = [];
        if (isset($cache[$role])) {
            return $cache[$role];
        }

        // The levelled read, with the pre-137 read behind it.
        //
        // This runs on EVERY request a managed role makes, so it is the one
        // query in the codebase whose failure takes the whole app down rather
        // than one page. If the code reaches a server where migration 137 has
        // not run yet — an upload in the wrong order, a rollback, a second
        // tenant migrated later — `access_level` does not exist and the query
        // throws. Falling back to the old shape keeps that server working
        // exactly as it did before, with every grant read-write, instead of
        // 500-ing every managed login until somebody notices.
        try {
            $rows = Database::fetchAll(
                'SELECT module_key, access_level FROM staff_role_modules WHERE tenant_id = ? AND staff_role = ?',
                [Database::tenantId(), $role]
            );
        } catch (\Throwable $e) {
            error_log('[StaffAccess] access_level unavailable, falling back to unlevelled grants: ' . $e->getMessage());
            $rows = Database::fetchAll(
                'SELECT module_key FROM staff_role_modules WHERE tenant_id = ? AND staff_role = ?',
                [Database::tenantId(), $role]
            );
        }

        $levels = [];
        foreach ($rows as $row) {
            $key = (string)$row['module_key'];
            if (!isset(self::MODULES[$key])) {
                continue;
            }
            // A row written before migration 137, or by an older build that did
            // not know about levels, is read-write — that is what a bare grant
            // has always meant. Defaulting the unknown to 'view' would revoke
            // access nobody asked to revoke.
            $level = strtolower(trim((string)($row['access_level'] ?? 'edit')));
            $levels[$key] = $level === 'view' ? 'view' : 'edit';
        }

        // Pages are capped by the records they draw, THEN the non-page keys
        // follow their page (so stock_issues follows the capped Stock page),
        // then the phone-only strip. All three on the READ: a row written
        // before any of these rules, or by hand, stops being obeyed rather
        // than merely stopping being writable.
        return $cache[$role] = self::withoutDeniedModules(
            $role,
            self::withImplied(self::withPageCaps($levels))
        );
    }

    /**
     * The module keys granted to a role, at any level.
     *
     * This is what decides whether a PAGE opens, so a view-only module belongs
     * in it — the page is readable, and the writes inside it are refused
     * individually by roleMay().
     */
    public static function grantedFor(string $role): array
    {
        return array_keys(self::levelsFor($role));
    }

    /** 'view' | 'edit' | 'hidden' for one module. */
    public static function levelFor(string $role, string $module): string
    {
        return self::levelsFor($role)[$module] ?? 'hidden';
    }

    /**
     * May this role make this request?
     *
     * `$method` decides which level is needed: a read needs `view` or better, a
     * write needs `edit`. Called with no method it answers the old question —
     * "is this module open at all" — so existing callers keep their meaning.
     */
    public static function roleMay(string $role, string $module, ?string $method = null): bool
    {
        $level = self::levelFor($role, $module);
        if ($level === 'hidden') {
            return false;
        }
        if ($method === null) {
            return true;
        }
        return in_array(strtoupper($method), self::WRITE_METHODS, true)
            ? $level === 'edit'
            : true;
    }

    /**
     * Replace a role's grants wholesale.
     *
     * Delete-then-insert inside a transaction rather than a diff: the matrix is
     * saved as a complete picture, and a half-applied diff would leave access
     * the owner never chose.
     */
    public static function replaceGrants(string $role, array $modules): array
    {
        $tenantId = Database::tenantId();

        // Accepts either shape: the old list of keys, ['tickets', 'hubs'], which
        // still means read-write; or the levelled map {'tickets':'edit',
        // 'hubs':'view'}. Keeping the list working matters because it is what an
        // older frontend sends, and a browser holding a cached bundle must not
        // be able to silently downgrade a role by saving the matrix.
        $clean = [];
        foreach ($modules as $key => $value) {
            $module = is_int($key) ? $value : $key;
            $level  = is_int($key) ? 'edit' : strtolower(trim((string)$value));

            if (!is_string($module) || !isset(self::MODULES[$module])) {
                continue;
            }
            // 'hidden' arrives as a real value from the matrix and means "no
            // row" — dropping it here is what makes absence the third state.
            if ($level === 'hidden') {
                continue;
            }
            $clean[$module] = $level === 'view' ? 'view' : 'edit';
        }

        // The transaction the docblock above promises. It was missing, and the
        // gap was not cosmetic: the DELETE lands first, so any failure in the
        // INSERT loop left the role holding a PARTIAL set of grants — or none at
        // all — with no error the owner would connect to it. Revoking a role's
        // access by half-saving the permission matrix is the worst outcome this
        // function has, and it was the one it reached on any mid-loop error.
        Database::beginTransaction();
        try {
            Database::execute('DELETE FROM staff_role_modules WHERE tenant_id = ? AND staff_role = ?', [$tenantId, $role]);
            foreach ($clean as $module => $level) {
                Database::execute(
                    'INSERT IGNORE INTO staff_role_modules (tenant_id, staff_role, module_key, access_level)
                     VALUES (?, ?, ?, ?)',
                    [$tenantId, $role, $module, $level]
                );
            }
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[StaffAccess] Grant replacement failed for ' . $role . ': ' . $e->getMessage());
            throw $e;
        }

        return $clean;
    }

    // -------------------------------------------------------------------------
    // Per-person grants -- migration 138.
    //
    // The role table above says what an L2 Technical may open. These say what
    // THIS L2 Technical may open, when the owner has decided that individually.
    // A login with no rows of its own follows its role, which is why every
    // account that existed before 138 keeps exactly the access it had.
    // -------------------------------------------------------------------------

    /** Cleared by replaceUserGrants so a save and the read after it agree. */
    private static array $userLevelCache = [];

    private static array $rawUserCache = [];

    /**
     * Has the owner set this person up individually?
     *
     * Distinguished from "granted nothing" on purpose. `hidden` is stored as a
     * real row here precisely so that a person locked out of everything is not
     * mistaken for a person nobody has touched -- who must keep inheriting the
     * role.
     */
    public static function hasUserOverride(int $userId): bool
    {
        return self::rawUserRows($userId) !== [];
    }

    /**
     * module_key => 'view'|'edit' for one login, falling back to its role.
     *
     * Hidden is dropped on the way out, so the shape matches levelsFor() and
     * every caller keeps the single rule "a key that is not here is hidden".
     */
    public static function levelsForUser(int $userId, string $role): array
    {
        if (isset(self::$userLevelCache[$userId])) {
            return self::$userLevelCache[$userId];
        }

        $rows = self::rawUserRows($userId);
        if ($rows === []) {
            return self::$userLevelCache[$userId] = self::levelsFor($role);
        }

        $levels = [];
        foreach ($rows as $module => $level) {
            if ($level !== 'hidden') {
                $levels[$module] = $level;
            }
        }

        // Same three rules as the role read above: a page is capped by its
        // records, the non-page keys follow their page, and a person singled
        // out on the User Management screen cannot be given what their role may
        // never hold.
        return self::$userLevelCache[$userId] = self::withoutDeniedModules(
            $role,
            self::withImplied(self::withPageCaps($levels))
        );
    }

    /** The modules this login may open at all -- see grantedFor(). */
    public static function grantedForUser(int $userId, string $role): array
    {
        return array_keys(self::levelsForUser($userId, $role));
    }

    /** 'view' | 'edit' | 'hidden' for one login and one module. */
    public static function levelForUser(int $userId, string $role, string $module): string
    {
        return self::levelsForUser($userId, $role)[$module] ?? 'hidden';
    }

    /** May this login make this request? Same rule as roleMay(), per person. */
    public static function userMay(int $userId, string $role, string $module, ?string $method = null): bool
    {
        $level = self::levelForUser($userId, $role, $module);
        if ($level === 'hidden') {
            return false;
        }
        if ($method === null) {
            return true;
        }
        return in_array(strtoupper($method), self::WRITE_METHODS, true)
            ? $level === 'edit'
            : true;
    }

    /**
     * The owner's own map for this login, unfiltered -- hidden rows included.
     * The editor needs it: a deliberate Hidden has to look different from a
     * module that is simply following the role.
     */
    public static function rawUserLevels(int $userId): array
    {
        return self::rawUserRows($userId);
    }

    /**
     * Replace one login's map wholesale.
     *
     * Delete-then-insert in a transaction, for the same reason replaceGrants()
     * does it: the editor saves a complete picture, and a half-applied diff
     * would leave a person with access nobody chose.
     *
     * An EMPTY map is not "hide everything" -- it removes the override entirely
     * and puts the person back on their role. "Hide everything" is a map of
     * explicit `hidden` values, which is what the editor sends.
     */
    public static function replaceUserGrants(int $userId, array $levels): array
    {
        $tenantId = Database::tenantId();

        $clean = [];
        foreach ($levels as $key => $value) {
            // Accepts the levelled map, and a bare list of keys for the same
            // reason replaceGrants() does -- an older bundle must not be able
            // to silently rewrite somebody's access by saving this form.
            $module = is_int($key) ? $value : $key;
            $level  = is_int($key) ? 'edit' : strtolower(trim((string)$value));

            if (!is_string($module) || !isset(self::MODULES[$module])) {
                continue;
            }
            $clean[$module] = in_array($level, ['hidden', 'view', 'edit'], true) ? $level : 'edit';
        }

        Database::beginTransaction();
        try {
            Database::execute(
                'DELETE FROM staff_user_modules WHERE tenant_id = ? AND user_id = ?',
                [$tenantId, $userId]
            );
            foreach ($clean as $module => $level) {
                Database::execute(
                    'INSERT IGNORE INTO staff_user_modules (tenant_id, user_id, module_key, access_level)
                     VALUES (?, ?, ?, ?)',
                    [$tenantId, $userId, $module, $level]
                );
            }
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[StaffAccess] Per-user grant replacement failed for user ' . $userId . ': ' . $e->getMessage());
            throw $e;
        }

        unset(self::$userLevelCache[$userId], self::$rawUserCache[$userId]);

        return $clean;
    }

    /** Drops a login's override so it follows its role again. */
    public static function clearUserGrants(int $userId): void
    {
        Database::execute(
            'DELETE FROM staff_user_modules WHERE tenant_id = ? AND user_id = ?',
            [Database::tenantId(), $userId]
        );
        unset(self::$userLevelCache[$userId], self::$rawUserCache[$userId]);
    }

    /**
     * module_key => 'hidden'|'view'|'edit' straight from the table.
     *
     * A missing table means migration 138 has not run on this server -- an
     * upload in the wrong order, a second tenant migrated later. This is read
     * on every request a managed login makes, so it degrades to "no override"
     * and the app carries on with role permissions rather than 500-ing every
     * page until somebody notices.
     */
    private static function rawUserRows(int $userId): array
    {
        if (isset(self::$rawUserCache[$userId])) {
            return self::$rawUserCache[$userId];
        }
        if ($userId <= 0) {
            return self::$rawUserCache[$userId] = [];
        }

        try {
            $rows = Database::fetchAll(
                'SELECT module_key, access_level FROM staff_user_modules WHERE tenant_id = ? AND user_id = ?',
                [Database::tenantId(), $userId]
            );
        } catch (\Throwable $e) {
            error_log('[StaffAccess] staff_user_modules unavailable, using role grants: ' . $e->getMessage());
            return self::$rawUserCache[$userId] = [];
        }

        $out = [];
        foreach ($rows as $row) {
            $key = (string)$row['module_key'];
            if (!isset(self::MODULES[$key])) {
                continue;
            }
            $level = strtolower(trim((string)($row['access_level'] ?? 'edit')));
            $out[$key] = in_array($level, ['hidden', 'view', 'edit'], true) ? $level : 'edit';
        }

        return self::$rawUserCache[$userId] = $out;
    }
}
