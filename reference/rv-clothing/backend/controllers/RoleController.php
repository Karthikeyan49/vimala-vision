<?php
declare(strict_types=1);

/**
 * ST-05 Roles & Permissions. The built-in roles (helpers/Permission.php) are read-only; an owner makes
 * a role of their own by copying one, ticking permissions by module, and assigning it to users
 * (Users & Access). A custom role's permissions are read from the database on every request
 * (Permission::forRole), so a change applies to its users at once, and its users pass route guards
 * exactly like users of a built-in role.
 *
 *   GET    /roles            built-in and custom roles with their permissions, grouped by module
 *   GET    /roles/{key}      one role with its users and how it differs from the role it was copied from
 *   POST   /roles            { label, based_on?, description? }       copies the base role's permissions
 *   PUT    /roles/{key}      { label, description, permissions[], is_active?, version? }
 *   DELETE /roles/{key}      only while no user holds it
 *
 * Safeguards: a key never clashes with a built-in role; '*' and unknown permissions cannot be granted;
 * someone who is not an owner can grant only permissions they hold themselves (no climbing the ladder
 * by editing a role); a role in use cannot be deleted or switched off.
 */
class RoleController
{
    /** permission prefix => the module name shown on the Roles screen. */
    private const MODULES = [
        'dashboard' => 'Dashboard', 'masters' => 'Masters', 'contacts' => 'Contacts', 'prices' => 'Price rules', 'purchase' => 'Purchase',
        'stock' => 'Inventory', 'replenish' => 'Replenishment', 'production' => 'Production', 'cutting' => 'Cutting', 'labels' => 'Labels',
        'sales' => 'Sales', 'targets' => 'Sales targets', 'leads' => 'Leads & quotations', 'pos' => 'Counter (POS)', 'vouchers' => 'Credit vouchers',
        'schools' => 'Schools', 'stalls' => 'Stalls', 'deliveries' => 'School deliveries', 'students' => 'Students', 'advances' => 'Advances', 'refunds' => 'Refunds',
        'accounts' => 'Accounts', 'payments' => 'Payments', 'settlements' => 'Day close', 'expenses' => 'Expenses', 'banking' => 'Cash & bank',
        'gst' => 'GST', 'costing' => 'Costing', 'reports' => 'Reports', 'staff' => 'Staff', 'checklists' => 'Checklists', 'field' => 'Field work',
        'attendance' => 'Attendance', 'leave' => 'Leave', 'payroll' => 'Payroll', 'productdev' => 'Product development',
        'users' => 'Users & access', 'roles' => 'Roles', 'settings' => 'Settings', 'integrations' => 'Integrations', 'sync' => 'Sync', 'data' => 'Data import & backup',
        'files' => 'Files', 'ai' => 'AI assistant',
    ];

    // GET /roles
    public function index(Request $request): void
    {
        $counts = $this->userCounts();
        $roles = array_map(fn($r) => $this->present($r['role'], $counts), Permission::matrix());
        Response::success(['roles' => $roles, 'permissions' => $this->permissionList(), 'modules' => $this->moduleList()]);
    }

    // GET /roles/{key}
    public function show(Request $request): void
    {
        $key = (string)$request->param('key');
        if (!Permission::roleExists($key)) throw AppException::notFound('Role');
        $role = $this->present($key, $this->userCounts());
        $role['users'] = Cast::rows(Database::fetchAll(
            'SELECT user_id, name, email, phone, is_active FROM users WHERE role = ? ORDER BY is_active DESC, name', [$key]), [], ['is_active'], ['user_id']);
        if ($role['based_on'] && Permission::roleExists($role['based_on'])) {
            $base = Permission::forRole($role['based_on']);
            $role['difference'] = [
                'added'   => array_values(array_diff($role['permissions'], $base)),
                'removed' => array_values(array_diff($base, $role['permissions'])),
            ];
        } else {
            $role['difference'] = null;
        }
        Response::success($role);
    }

    // POST /roles { label, based_on?, description? }
    public function store(Request $request): void
    {
        $in = new Input($request->body());
        $label = $in->str('label', true, 80, 'Role name');
        $basedOn = $in->str('based_on', false, 30, 'Copy of');
        $description = $in->str('description', false, 255, 'Description');
        $in->done();
        if ($basedOn !== null && !Permission::roleExists($basedOn)) throw AppException::validation(['based_on' => 'Role to copy not found']);

        $key = Database::transaction(function () use ($request, $label, $basedOn, $description) {
            Permission::lockGrantRoles($request->user['role'], ...($basedOn === null ? [] : [$basedOn]));
            Permission::assert($request, 'roles.manage');
            if ($basedOn !== null && !Permission::roleExists($basedOn)) throw AppException::validation(['based_on' => 'Role to copy not found']);
            $permissions = $basedOn !== null ? Permission::forRole($basedOn) : [];
            $this->assertMayGrant($request, $permissions, []);
            $this->assertLabelFree($label, null);
            $key = $this->makeKey($label);
            $id = Database::insert('custom_roles', [
                'role_key' => $key, 'label' => $label, 'based_on' => $basedOn, 'description' => $description,
                'is_active' => 1, 'created_by' => (int)$request->user['user_id'],
            ]);
            $this->writePermissions($key, $permissions);
            Audit::log($request, 'role_created', 'custom_roles', $id, null, ['role' => $key, 'label' => $label, 'based_on' => $basedOn, 'permissions' => count($permissions)]);
            return $key;
        });
        Permission::forgetCustomRoles();
        Response::success($this->present($key, $this->userCounts()), 'Role created', 201);
    }

    // PUT /roles/{key} { label, description, permissions[], is_active?, version? }
    public function update(Request $request): void
    {
        $key = (string)$request->param('key');
        $this->assertCustom($key);
        $in = new Input($request->body());
        $label = $in->str('label', true, 80, 'Role name');
        $description = $in->str('description', false, 255, 'Description');
        $active = $in->bool('is_active', true);
        $requested = $this->readPermissions($in);
        $in->done();
        $loaded = EditVersion::from($request->body());

        Database::transaction(function () use ($request, $key, $label, $description, $active, $requested, $loaded) {
            Permission::lockGrantRoles($request->user['role'], $key);
            Permission::assert($request, 'roles.manage');
            $row = Database::fetch('SELECT * FROM custom_roles WHERE role_key = ? FOR UPDATE', [$key]);
            if (!$row) throw AppException::notFound('Role');
            EditVersion::assert($row, $loaded, 'Role ' . $row['label']);
            $this->assertLabelFree($label, $key);
            $current = Database::fetchColumn('SELECT permission FROM custom_role_permissions WHERE role_key = ?', [$key]);
            $this->assertMayGrant($request, $requested, $active && !(int)$row['is_active'] ? [] : $current);
            if ($active !== (bool)$row['is_active'] || array_diff($requested, $current) || array_diff($current, $requested)) {
                $this->assertMayChangeAssignedGrants($request, $key);
            }
            if (!$active && (int)$row['is_active'] === 1
                && ($n = (int)Database::value('SELECT COUNT(*) FROM users WHERE role = ? AND is_active = 1', [$key])) > 0) {
                throw AppException::businessRule("$n active user" . ($n === 1 ? ' has' : 's have') . ' this role. Move them to another role before switching it off.');
            }
            $added = array_values(array_diff($requested, $current));
            $removed = array_values(array_diff($current, $requested));
            $this->writePermissions($key, $requested);
            Database::execute('UPDATE custom_roles SET label = ?, description = ?, is_active = ?, version = version + 1 WHERE role_key = ?',
                [$label, $description, $active ? 1 : 0, $key]);
            [$old, $new] = Audit::diff(['label' => $row['label'], 'description' => $row['description'], 'is_active' => $row['is_active']],
                ['label' => $label, 'description' => $description, 'is_active' => $active ? 1 : 0]);
            if ($added) $new['permissions_added'] = $added;
            if ($removed) $new['permissions_removed'] = $removed;
            if ($new) Audit::log($request, 'role_updated', 'custom_roles', (int)$row['id'], $old ?: null, $new);
        });
        Permission::forgetCustomRoles();
        Response::success($this->present($key, $this->userCounts()), 'Role saved');
    }

    // DELETE /roles/{key}
    public function destroy(Request $request): void
    {
        $key = (string)$request->param('key');
        $this->assertCustom($key);
        Database::transaction(function () use ($request, $key) {
            $row = Database::fetch('SELECT * FROM custom_roles WHERE role_key = ? FOR UPDATE', [$key]);
            if (!$row) throw AppException::notFound('Role');
            $n = (int)Database::value('SELECT COUNT(*) FROM users WHERE role = ?', [$key]);
            if ($n > 0) throw AppException::businessRule("$n user" . ($n === 1 ? ' has' : 's have') . ' this role. Move them to another role before deleting it.');
            Database::execute('DELETE FROM custom_role_permissions WHERE role_key = ?', [$key]);
            Database::execute('DELETE FROM custom_roles WHERE role_key = ?', [$key]);
            Audit::log($request, 'role_deleted', 'custom_roles', (int)$row['id'], ['role' => $key, 'label' => $row['label']], null);
        });
        Permission::forgetCustomRoles();
        Response::success(null, 'Role deleted');
    }

    // ── helpers ───────────────────────────────────────────────────────────────

    private function assertCustom(string $key): void
    {
        if (Permission::isBuiltInRole($key)) throw AppException::businessRule('Built-in roles cannot be changed. Make a copy to adjust one.');
        if (!isset(Permission::customRoles()[$key])) throw AppException::notFound('Role');
    }

    /** One role as the screens want it. */
    private function present(string $key, array $counts): array
    {
        $system = Permission::isBuiltInRole($key);
        $row = $system ? null : Database::fetch('SELECT * FROM custom_roles WHERE role_key = ?', [$key]);
        return [
            'role'           => $key,
            'label'          => Permission::roleLabel($key),
            'system'         => $system,
            'based_on'       => $row['based_on'] ?? null,
            'based_on_label' => !empty($row['based_on']) ? Permission::roleLabel((string)$row['based_on']) : null,
            'description'    => $row['description'] ?? null,
            'is_active'      => $system ? true : (bool)($row['is_active'] ?? false),
            'version'        => $system ? null : (int)($row['version'] ?? 1),
            'user_count'     => $counts[$key] ?? 0,
            'permissions'    => Permission::forRole($key),
        ];
    }

    private function userCounts(): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT role, COUNT(*) AS c FROM users GROUP BY role') as $r) $out[$r['role']] = (int)$r['c'];
        return $out;
    }

    private function permissionList(): array
    {
        $out = [];
        foreach (Permission::ALL as $k => $label) $out[] = ['key' => $k, 'label' => $label, 'module' => explode('.', $k)[0]];
        return $out;
    }

    private function moduleList(): array
    {
        $count = [];
        foreach (array_keys(Permission::ALL) as $k) { $m = explode('.', $k)[0]; $count[$m] = ($count[$m] ?? 0) + 1; }
        $out = [];
        foreach ($count as $m => $n) $out[] = ['key' => $m, 'label' => self::MODULES[$m] ?? ucfirst($m), 'count' => $n];
        return $out;
    }

    /** The permissions of a body: known keys only, no '*', each once. */
    private function readPermissions(Input $in): array
    {
        $raw = $in->raw('permissions');
        if (!is_array($raw)) { $in->fail('permissions', 'Choose the permissions this role holds'); return []; }
        $out = [];
        $bad = [];
        foreach ($raw as $p) {
            if (!is_string($p) || $p === '*' || !isset(Permission::ALL[$p])) { $bad[] = is_string($p) ? $p : '?'; continue; }
            $out[$p] = true;
        }
        if ($bad) $in->fail('permissions', 'Unknown permission: ' . implode(', ', array_slice($bad, 0, 5)));
        return array_keys($out);
    }

    /** Someone who is not an owner can add only permissions they hold themselves. */
    private function assertMayGrant(Request $request, array $requested, array $current): void
    {
        $beyond = Permission::ungrantable($request->user, $requested, $current);
        if ($beyond) {
            throw AppException::validation(['permissions' => 'You can give a role only permissions you hold yourself: ' . implode(', ', array_slice($beyond, 0, 5)) . (count($beyond) > 5 ? '…' : '')]);
        }
    }

    private function assertMayChangeAssignedGrants(Request $request, string $role): void
    {
        if (Scope::locations($request->user) === null) return;
        foreach (Database::fetchAll('SELECT user_id, all_locations FROM users WHERE role = ? FOR UPDATE', [$role]) as $user) {
            $locations = array_map('intval', Database::fetchColumn('SELECT location_id FROM user_locations WHERE user_id = ?', [(int)$user['user_id']]));
            Permission::assertGrantLocations($request->user, (bool)$user['all_locations'], $locations);
        }
    }

    private function writePermissions(string $key, array $permissions): void
    {
        Database::execute('DELETE FROM custom_role_permissions WHERE role_key = ?', [$key]);
        foreach ($permissions as $p) Database::execute('INSERT INTO custom_role_permissions (role_key, permission) VALUES (?, ?)', [$key, $p]);
    }

    private function assertLabelFree(string $label, ?string $exceptKey): void
    {
        foreach (Permission::ROLES as $k => $l) {
            if (mb_strtolower($l) === mb_strtolower($label) || $k === $this->slug($label)) {
                throw AppException::validation(['label' => '"' . $l . '" is a built-in role. Choose another name.']);
            }
        }
        if (Database::value('SELECT 1 FROM custom_roles WHERE label = ? AND role_key <> ?', [$label, $exceptKey ?? ''])) {
            throw AppException::conflict('A role called "' . $label . '" already exists.');
        }
    }

    private function slug(string $label): string
    {
        $s = trim((string)preg_replace('/[^a-z0-9]+/', '_', strtolower(iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $label) ?: $label)), '_');
        return substr($s !== '' ? $s : 'role', 0, 26);
    }

    /** A free role key from the name: store_supervisor, store_supervisor_2 … */
    private function makeKey(string $label): string
    {
        $base = $this->slug($label);
        $key = $base;
        for ($n = 2; Permission::isBuiltInRole($key) || Database::value('SELECT 1 FROM custom_roles WHERE role_key = ?', [$key]); $n++) {
            $key = $base . '_' . $n;
        }
        return $key;
    }
}
