<?php
declare(strict_types=1);

/**
 * ST-01 Users & Access (+ business rules and numbering). Checks (blueprint ST-01):
 *   • shop staff cannot change head-office prices (roles; prices.manage)
 *   • a disabled user loses session access at once (refresh tokens deleted;
 *     AuthMiddleware checks is_active on every request)
 *   • the audit log keeps who changed quantities, prices and payments
 */
class AdminController
{
    // GET /users?status=&role=&search=
    public function users(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', '');
        if ($status === 'active') $where .= ' AND u.is_active = 1';
        if ($status === 'disabled') $where .= ' AND u.is_active = 0';
        $role = (string)$request->query('role', '');
        if ($role !== '' && Permission::roleExists($role)) { $where .= ' AND u.role = ?'; $params[] = $role; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            "u.user_id AS id, u.user_id, u.name, u.email, u.phone, u.role, u.all_locations, u.pos_allowed, u.approver_level, u.is_active, u.last_login_at, u.version,
             IF(u.all_locations = 1, 'All locations', (SELECT GROUP_CONCAT(l.name ORDER BY l.name SEPARATOR ', ') FROM user_locations ul JOIN locations l ON l.id = ul.location_id WHERE ul.user_id = u.user_id)) AS sites,
             (SELECT GROUP_CONCAT(ul.location_id) FROM user_locations ul WHERE ul.user_id = u.user_id) AS location_ids",
            'FROM users u' . $where, $params, ['name' => 'u.name', 'role' => 'u.role', 'login' => '(u.last_login_at IS NULL) ASC, u.last_login_at'], 'name', 'asc', '', null, 'u.user_id');
        $rows = array_map(function ($r) {
            $r = Cast::row($r, [], ['all_locations', 'pos_allowed', 'is_active'], ['id', 'user_id', 'approver_level', 'version']);
            $r['role_label'] = Permission::roleLabel($r['role']);
            $r['custom_role'] = !Permission::isBuiltInRole($r['role']);
            $r['location_ids'] = $r['location_ids'] ? array_map('intval', explode(',', $r['location_ids'])) : [];
            return $r;
        }, $rows);
        Response::paginated($rows, $pg);
    }

    // GET /users/{id} — one user as the list shows it (the Edit user page loads it). Never the password hash.
    public function user(Request $request): void
    {
        $r = Database::fetch(
            "SELECT u.user_id AS id, u.user_id, u.name, u.email, u.phone, u.role, u.all_locations, u.pos_allowed, u.approver_level, u.is_active, u.last_login_at, u.version,
                    IF(u.all_locations = 1, 'All locations', (SELECT GROUP_CONCAT(l.name ORDER BY l.name SEPARATOR ', ') FROM user_locations ul JOIN locations l ON l.id = ul.location_id WHERE ul.user_id = u.user_id)) AS sites,
                    (SELECT GROUP_CONCAT(ul.location_id) FROM user_locations ul WHERE ul.user_id = u.user_id) AS location_ids
               FROM users u WHERE u.user_id = ?", [(int)$request->param('id')]);
        if (!$r) throw AppException::notFound('User');
        $r = Cast::row($r, [], ['all_locations', 'pos_allowed', 'is_active'], ['id', 'user_id', 'approver_level', 'version']);
        $r['role_label'] = Permission::roleLabel($r['role']);
        $r['custom_role'] = !Permission::isBuiltInRole($r['role']);
        $r['location_ids'] = $r['location_ids'] ? array_map('intval', explode(',', $r['location_ids'])) : [];
        Response::success($r);
    }

    // POST /users { name, email?, phone?, role, password, all_locations?, location_ids[], pos_allowed?, approver_level?, is_active? }
    public function createUser(Request $request): void
    {
        [$data, $locs, $password] = $this->readUser($request, true);
        $user = Database::transaction(function () use ($request, $data, $locs, $password) {
            Permission::lockGrantRoles($request->user['role'], $data['role']);
            Permission::assert($request, 'users.manage');
            $this->assertRoleUsable($data['role'], null);
            $this->assertUserGrant($request, $data, $locs);
            $this->assertUnique($data, null);
            $data['password_hash'] = User::hashPassword($password);
            $id = Database::insert('users', $data);
            $this->writeLocations($id, $locs);
            unset($data['password_hash']);
            Audit::log($request, 'user_created', 'users', $id, null, $data + ['locations' => $locs]);
            return User::findById($id);
        });
        Response::success(User::profile($user), 'User invited', 201);
    }

    // PUT /users/{id}
    public function updateUser(Request $request): void
    {
        $id = (int)$request->param('id');
        [$data, $locs, $password] = $this->readUser($request, false);
        $loaded = EditVersion::from($request->body());
        $user = Database::transaction(function () use ($request, $id, $data, $locs, $password, $loaded) {
            $row = Database::fetch('SELECT * FROM users WHERE user_id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('User');
            EditVersion::assert($row, $loaded, 'User ' . $row['name']);
            if ($id === (int)$request->user['user_id'] && (!$data['is_active'] || $data['role'] !== $row['role'])) {
                throw AppException::businessRule('You cannot disable yourself or change your own role.');
            }
            Permission::lockGrantRoles($request->user['role'], $row['role'], $data['role']);
            Permission::assert($request, 'users.manage');
            $oldLocs = array_map('intval', Database::fetchColumn('SELECT location_id FROM user_locations WHERE user_id = ? ORDER BY location_id', [$id]));
            $this->assertUserGrant($request, $row, $oldLocs);
            $this->assertRoleUsable($data['role'], $row['role']);
            $this->assertUserGrant($request, $data, $locs);
            if ($row['role'] === 'owner' && ($data['role'] !== 'owner' || !$data['is_active'])
                && !Database::fetchColumn("SELECT user_id FROM users WHERE role = 'owner' AND is_active = 1 AND user_id <> ? FOR UPDATE", [$id])) {
                throw AppException::businessRule('Keep at least one active owner.');
            }
            $this->assertUnique($data, $id);
            $before = array_intersect_key($row, $data);
            $data['version'] = (int)$row['version'] + 1;
            if ($password !== null) $data['password_hash'] = User::hashPassword($password);
            Database::update('users', $data, ['user_id' => $id]);
            $this->writeLocations($id, $locs);
            Scope::forget($id);
            // Disabled, re-roled, moved or given a new password: every session of the user ends now.
            if (!$data['is_active'] || $data['role'] !== $row['role'] || $password !== null || $oldLocs != $locs || (int)$data['all_locations'] !== (int)$row['all_locations']) {
                Database::execute('DELETE FROM refresh_tokens WHERE user_id = ?', [$id]);
            }
            unset($data['password_hash'], $data['version']);
            [$old, $new] = Audit::diff($before, $data);
            if ($oldLocs != $locs) { $old['locations'] = $oldLocs; $new['locations'] = $locs; }
            if ($password !== null) $new['password'] = 'reset';
            Audit::log($request, !$data['is_active'] && (int)$row['is_active'] ? 'user_disabled' : 'user_updated', 'users', $id, $old, $new);
            return User::findById($id);
        });
        Response::success(User::profile($user), 'User saved');
    }

    // GET /audit-log?entity=&entity_id=&user_id=&action=&from=&to=&search=
    public function audit(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($e = trim((string)$request->query('entity', ''))) { $where .= ' AND a.entity = ?'; $params[] = $e; }
        if ($eid = (int)$request->query('entity_id', 0)) { $where .= ' AND a.entity_id = ?'; $params[] = $eid; }
        $uidRaw = trim((string)$request->query('user_id', ''));
        if ($uidRaw === 'system') {
            $where .= ' AND a.user_id IS NULL';
        } elseif ((int)$uidRaw > 0) {
            $where .= ' AND a.user_id = ?';
            $params[] = (int)$uidRaw;
        }
        if ($act = trim((string)$request->query('action', ''))) { $where .= ' AND a.action = ?'; $params[] = $act; }
        $f = trim((string)$request->query('from', ''));
        if ($f !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $f)) { $where .= ' AND a.created_at >= ?'; $params[] = $f . ' 00:00:00'; }
        $t = trim((string)$request->query('to', ''));
        if ($t !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $t)) { $where .= ' AND a.created_at <= ?'; $params[] = $t . ' 23:59:59'; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (a.action LIKE ? OR a.entity LIKE ? OR u.name LIKE ? OR CAST(a.entity_id AS CHAR) = ? OR a.old_value LIKE ? OR a.new_value LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", $search, "%$search%", "%$search%");
        }
        [$rows, $pg] = ListQuery::run($request, 'a.*, u.name AS user_name',
            'FROM audit_log a LEFT JOIN users u ON u.user_id = a.user_id' . $where, $params, ['date' => 'a.created_at'], 'date', 'desc');
        $rows = Cast::rows($rows, [], [], ['user_id', 'entity_id']);
        foreach ($rows as &$r) {
            $r['old_value'] = Audit::redactJsonString($r['old_value'] !== null ? (string)$r['old_value'] : null);
            $r['new_value'] = Audit::redactJsonString($r['new_value'] !== null ? (string)$r['new_value'] : null);
            $r['changes'] = Audit::structuredDiff($r['old_value'], $r['new_value']);
        }
        unset($r);
        $entities = Database::fetchColumn("SELECT DISTINCT entity FROM audit_log WHERE entity IS NOT NULL AND entity <> '' ORDER BY entity LIMIT 100");
        $actions = Database::fetchColumn("SELECT DISTINCT action FROM audit_log WHERE action IS NOT NULL AND action <> '' ORDER BY action LIMIT 200");
        $actors = Cast::rows(Database::fetchAll('SELECT DISTINCT u.user_id AS id, u.name FROM audit_log a JOIN users u ON u.user_id = a.user_id ORDER BY u.name LIMIT 200'), [], [], ['id']);
        $facets = [
            'entities' => $entities,
            'actions' => $actions,
            'users' => $actors,
            'retention_months_recommended' => 12,
        ];
        Response::paginated($rows, $pg, 200, [
            'facets' => $facets,
            'summary' => ['facets' => $facets],
        ]);
    }

    /** setting key => the group of the business-rules form it sits in ('profile' keys live on Business Profile instead). */
    private const SETTING_GROUPS = [
        'Counter (POS)'   => ['allow_split_tender', 'offline_oversell', 'devices_per_login', 'pos_cash_out_limit', 'voucher_validity_days'],
        'Stock'           => ['default_low_stock_pcs', 'default_low_stock_m', 'adjustment_approval_qty', 'stall_damage_approval_pcs', 'transfer_approval', 'count_approval_value', 'stock_writeoff_approval_value', 'min_usable_remnant_m', 'roll_end_loss_m', 'size_history_min_pct', 'velocity_days', 'cover_days_target', 'label_cost_code_letters'],
        'Purchase'        => ['po_approval_amount', 'grn_over_receipt_pct', 'default_lead_days', 'purchase_default_margin_pct'],
        'Production'      => ['overproduction_tolerance_pct', 'job_card_return_days', 'unit_extra_days'],
        'Sales'           => ['garment_gst_limit', 'garment_gst_above', 'quantity_price_all_sizes', 'booking_min_advance', 'credit_check_mode', 'reservation_priority', 'reservation_expiry_days', 'default_buffer_days', 'production_min_days'],
        'Accounts'        => ['expense_approval_amount', 'write_off_approval_amount'],
        'Staff and pay'   => ['weekly_off_day', 'work_start_time', 'late_after_minutes', 'field_location_interval_minutes', 'pf_pct', 'esi_pct', 'pf_wage_cap', 'esi_wage_cap', 'employer_pf_pct', 'employer_esi_pct'],
        'General'         => ['sidebar_all_modules', 'current_season'],
    ];

    /** Keys the Business Profile screen owns (identity, bank, documents, financial year, printing). */
    public static function isProfileSetting(string $key): bool
    {
        return str_starts_with($key, 'business_') || str_starts_with($key, 'print_')
            || in_array($key, ['invoice_footer', 'invoice_terms', 'invoice_declaration', 'authorised_signatory', 'fy_start_month'], true);
    }

    private const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    private const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    private const ENUM_LABELS = [
        'credit_check_mode' => ['off' => 'Off', 'warn' => 'Warn', 'block' => 'Block'],
        'reservation_priority' => ['required_date' => 'Needed first (required date)', 'order_date' => 'Ordered first (order date)'],
        'print_invoice_copies' => ['1' => 'Original only', '2' => 'Original and duplicate', '3' => 'Original, duplicate and triplicate'],
    ];

    /** The choices of a setting of a fixed list type, as [{value,label}]; null for free types. */
    private function settingOptions(string $key, string $type): ?array
    {
        $pair = fn(array $m) => array_map(fn($k, $v) => ['value' => (string)$k, 'label' => $v], array_keys($m), $m);
        if ($type === 'month') return $pair(array_combine(range(1, 12), self::MONTHS));
        if ($type === 'policy') return $pair(Settings::OVERSELL_POLICIES);
        if ($type === 'state') return array_map(fn($c, $n) => ['value' => (string)$c, 'label' => "$c - $n"], array_keys(Gst::STATES), Gst::STATES);
        if (str_starts_with($type, 'enum:')) {
            $values = explode('|', substr($type, 5));
            if ($key === 'weekly_off_day') return array_map(fn($v) => ['value' => $v, 'label' => self::WEEKDAYS[(int)$v] ?? $v], $values);
            return array_map(fn($v) => ['value' => $v, 'label' => self::ENUM_LABELS[$key][$v] ?? $v], $values);
        }
        return null;
    }

    private function settingGroup(string $key): string
    {
        if (self::isProfileSetting($key)) return 'profile';
        foreach (self::SETTING_GROUPS as $group => $keys) if (in_array($key, $keys, true)) return $group;
        return 'General';
    }

    // GET /settings
    public function settings(Request $request): void
    {
        $all = Settings::all();
        $out = [];
        foreach (Settings::EDITABLE as $key => [$type, $label]) {
            $out[] = ['key' => $key, 'type' => $type, 'label' => $label, 'value' => $all[$key] ?? null,
                'group' => $this->settingGroup($key), 'options' => $this->settingOptions($key, $type)];
        }
        $sequences = [];
        foreach (Database::fetchAll('SELECT doc_type, prefix, next_value, padding, fy, version FROM document_sequences ORDER BY doc_type') as $r) {
            $e = Sequence::effective($r);
            $sequences[] = [
                'doc_type' => $r['doc_type'], 'prefix' => $r['prefix'], 'next_value' => (int)$e['next_value'], 'padding' => (int)$r['padding'],
                'uses_fy' => Sequence::usesFy((string)$r['prefix']), 'fy' => $e['fy'] ?? null, 'version' => (int)$r['version'],
                'next_number' => Sequence::preview((string)$r['prefix'], (int)$e['next_value'], (int)$r['padding']),
            ];
        }
        Response::success([
            'settings' => $out, 'versions' => Settings::versions(),
            'groups' => array_keys(self::SETTING_GROUPS),
            'oversell_policies' => array_map(fn($k, $v) => ['value' => $k, 'label' => $v], array_keys(Settings::OVERSELL_POLICIES), Settings::OVERSELL_POLICIES),
            'sequences' => $sequences,
            'financial_year' => ['start_month' => Sequence::fyStartMonth(), 'label' => Sequence::fyLabel()],
        ]);
    }

    // PUT /settings { values: {key: value}, versions?: {key: n} }
    public function saveSettings(Request $request): void
    {
        $values = $request->input('values');
        $versions = $request->input('versions');
        if (!is_array($values)) throw AppException::validation(['values' => 'Nothing to save']);
        Settings::update($values, $request, is_array($versions) ? $versions : []);
        $this->settings($request);
    }

    // PUT /settings/sequences/{docType} { prefix, next_value }
    public function saveSequence(Request $request): void
    {
        $doc = (string)$request->param('docType');
        $in = new Input($request->body());
        $prefix = $in->str('prefix', true, 20, 'Prefix');
        $next = $in->int('next_value', true, 1, 99999999, 'Next number');
        $in->done();
        // {FY} is the only token; a stray brace would be printed on documents.
        $plain = str_replace(Sequence::FY_TOKEN, '', $prefix);
        if (str_contains($plain, '{') || str_contains($plain, '}')) throw AppException::validation(['prefix' => 'Only {FY} may be written in braces (it becomes the financial year, like 26-27).']);
        if (substr_count($prefix, Sequence::FY_TOKEN) > 1) throw AppException::validation(['prefix' => 'Use {FY} once in a prefix.']);
        Database::transaction(function () use ($request, $doc, $prefix, $next) {
            $row = Database::fetch('SELECT * FROM document_sequences WHERE doc_type = ? FOR UPDATE', [$doc]);
            if (!$row) throw AppException::notFound('Numbering');
            // A counter left in an earlier financial year is already back at 1; compare with that.
            $standing = (int)Sequence::effective($row)['next_value'];
            $sameNumbers = Sequence::expandPrefix($prefix) === Sequence::expandPrefix((string)$row['prefix'], Sequence::usesFy((string)$row['prefix']) ? Sequence::effective($row)['fy'] : null);
            if ($next < $standing && $sameNumbers) throw AppException::businessRule('The next number can only move forward with the same prefix (numbers already issued would repeat).');
            EditVersion::claim('document_sequences', ['doc_type' => $doc], EditVersion::from($request->body()), 'This numbering');
            Sequence::setNext($doc, $next, $prefix);
            Audit::log($request, 'numbering_changed', 'document_sequences', null, $row, ['prefix' => $prefix, 'next_value' => $next]);
        });
        Response::success(null, 'Numbering saved');
    }

    private function assertRoleUsable(string $role, ?string $current): void
    {
        if ($role === $current) return; // a user may keep a role that was switched off since
        if (!Permission::roleExists($role)) throw AppException::validation(['role' => 'Role not found']);
        $c = Permission::customRoles()[$role] ?? null;
        if ($c && !$c['is_active']) throw AppException::validation(['role' => 'This role is switched off. Choose another role.']);
    }

    private function assertUserGrant(Request $request, array $user, array $locations): void
    {
        $actor = $request->user;
        if ($actor['role'] === 'owner') return;
        if ($user['role'] === 'owner') throw AppException::forbidden('Only an owner can assign or change an owner account.');
        if (Permission::ungrantable($actor, Permission::forRole($user['role']))) {
            throw AppException::validation(['role' => 'You can assign only roles whose permissions you hold yourself.']);
        }
        Permission::assertGrantLocations($actor, (bool)$user['all_locations'], $locations);
    }

    private function readUser(Request $request, bool $creating): array
    {
        $in = new Input($request->body());
        $email = $in->str('email', false, 190, 'Email');
        $data = [
            'name'           => $in->str('name', true, 120, 'Full name'),
            'email'          => $email !== null ? strtolower($email) : null,
            'phone'          => $in->phone('phone', false, 'Mobile'),
            'role'           => $in->enum('role', array_keys(Permission::roleOptions(false)), true, null, 'Role'),
            'all_locations'  => $in->bool('all_locations') ? 1 : 0,
            'pos_allowed'    => $in->bool('pos_allowed') ? 1 : 0,
            'is_active'      => $in->bool('is_active', true) ? 1 : 0,
        ];
        if ($in->has('approver_level')) $data['approver_level'] = $in->int('approver_level', false, 0, 9) ?? 0;
        $locs = $in->ids('location_ids', false, 100, 'location');
        $password = $in->str('password', $creating, 128, 'Password');
        $in->done();
        if ($data['email'] === null && $data['phone'] === null) throw AppException::validation(['email' => 'Give a mobile or email to sign in with']);
        if ($data['email'] !== null && !filter_var($data['email'], FILTER_VALIDATE_EMAIL)) throw AppException::validation(['email' => 'Email is not valid']);
        if ($password !== null && ($p = User::passwordProblem($password))) throw AppException::validation(['password' => $p]);
        if ($data['role'] === 'owner') $data['all_locations'] = 1;
        if (!$data['all_locations'] && !$locs) throw AppException::validation(['location_ids' => 'Choose the locations this user works at']);
        foreach ($locs as $l) if (!Database::value('SELECT 1 FROM locations WHERE id = ?', [$l])) throw AppException::validation(['location_ids' => 'Location not found']);
        sort($locs);
        return [$data, $data['all_locations'] ? [] : $locs, $password];
    }

    private function assertUnique(array $data, ?int $id): void
    {
        if ($data['email'] && Database::value('SELECT 1 FROM users WHERE email = ? AND user_id <> ?', [$data['email'], $id ?? 0])) throw AppException::conflict('Another user signs in with this email.');
        if ($data['phone'] && Database::value('SELECT 1 FROM users WHERE phone = ? AND user_id <> ?', [$data['phone'], $id ?? 0])) throw AppException::conflict('Another user signs in with this mobile.');
    }

    private function writeLocations(int $userId, array $locs): void
    {
        Database::execute('DELETE FROM user_locations WHERE user_id = ?', [$userId]);
        foreach ($locs as $l) Database::execute('INSERT INTO user_locations (user_id, location_id) VALUES (?, ?)', [$userId, $l]);
    }
}
