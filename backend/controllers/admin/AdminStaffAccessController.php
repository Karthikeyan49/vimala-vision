<?php
declare(strict_types=1);

/**
 * Staff logins and what each PERSON may open — req.md §5.1, migration 138.
 *
 * GET    /admin/staff-access        — every staff login, with its module map
 * POST   /admin/staff-access        — create a login for an employee
 * PUT    /admin/staff-access/{id}   — change one (role, contact, password,
 *                                     active, modules). {id} is users.user_id
 * DELETE /admin/staff-access/{id}   — remove the login (the employee stays)
 *
 * Why per person rather than only per role. `staff_role_modules` answers "what
 * may an L2 Technical open", which is the right default and stays the default.
 * It cannot answer the question the owner actually asks while creating a login:
 * "what may THIS person open". Until now the only way to say that was to invent
 * a role, and roles here carry the ticket lifecycle (StaffAccess::TICKET_ACTIONS)
 * — inventing one to hide the Payroll page would also decide who can resolve a
 * ticket. The two decisions are now separate: the role stays the job, the module
 * map is the person.
 *
 * Admin only, and deliberately so — same reasoning as AdminAccessControlController:
 * this is the endpoint that decides every other endpoint's answer. Its path has
 * no entry in StaffAccess::PATH_MAP, so a manager cannot reach it even if the
 * owner grants them User Management.
 */
class AdminStaffAccessController
{
    /**
     * A role may only ever be one the business actually has.
     *
     * It is written straight onto `employees.staff_role`, which is the field
     * AdminMiddleware reads to decide what an account may do, so an invented
     * string would land in the column and resolve to "no role" — a login that
     * authenticates and is then refused everywhere, with nothing to explain it.
     */
    private function normalizeRole(mixed $role): string
    {
        $value = strtolower(trim((string)$role));
        if (!in_array($value, self::loginRoles(), true)) {
            Response::error(
                'Unknown role. Use one of: ' . implode(', ', self::loginRoles()),
                422
            );
        }
        return $value;
    }

    /**
     * The roles a login may carry. The module-governed staff roles, PLUS `admin`
     * — a full-access login (user_type='admin', the owner-level bypass), which is
     * not module-governed and so is not in AdminMiddleware::validMptvRoles().
     * Choosing it here creates an account with entire access; see store().
     */
    private static function loginRoles(): array
    {
        return array_merge(AdminMiddleware::validMptvRoles(), ['admin']);
    }

    /** An admin login is the owner-level bypass — full access, no module map. */
    private static function isAdminRole(?string $role): bool
    {
        return $role === 'admin';
    }

    /** users.user_id from the route, or a 422 rather than a silent 0. */
    private function userIdParam(Request $request): int
    {
        $id = (int)$request->param('id');
        if ($id <= 0) {
            Response::error('A user id is required', 422);
        }
        return $id;
    }

    /**
     * The employee this login belongs to, in this tenant.
     *
     * Every write here goes through it. A login with no employee row is not a
     * staff login — it is the owner's own admin account or something from
     * another module — and this endpoint must not be able to reset its password
     * or deactivate it.
     */
    private function staffRow(int $userId): array
    {
        $row = Database::fetch(
            'SELECT e.id AS employee_id, e.name, e.staff_role, e.designation,
                    u.user_id, u.email, u.phone, u.is_active
               FROM employees e
               JOIN users u ON u.user_id = e.user_id AND u.tenant_id = e.tenant_id
              WHERE e.user_id = ? AND e.tenant_id = ? AND u.user_type IN (?, ?)
              LIMIT 1',
            [$userId, Database::tenantId(), 'employee', 'admin']
        );
        if (!$row) {
            Response::error('No staff login found for that id.', 404);
        }
        return $row;
    }

    /**
     * What this person types into the login box.
     *
     * A staff member with no email address gets a synthesised
     * `<phone>@noemail.vimalavision.local` stored on the users row (see
     * AdminUserController::store). Showing that back would be a lie — they do
     * not type it, and it is not an address anyone can reach — so the list
     * reports the phone instead, exactly as the Staff tab already does.
     */
    private static function loginIdentity(?string $email, string $phone): array
    {
        $value = trim((string)$email);
        if ($value === '' || str_ends_with($value, '@noemail.vimalavision.local')) {
            return ['login_id' => $phone, 'login_via' => 'phone', 'email' => null];
        }
        return ['login_id' => $value, 'login_via' => 'email', 'email' => $value];
    }

    /** The module catalogue, in the shape the picker groups by. */
    private static function catalogue(): array
    {
        // Pages only, one entry per sidebar item. The keys that exist to gate
        // an API prefix behind a page — the movement log, stock issues, the old
        // purchase bills — follow that page and are not asked about separately.
        // See StaffAccess::IMPLIED_BY.
        $modules = [];
        foreach (StaffAccess::pickableModules() as $key => $meta) {
            // A page that shares another module's records can never be more
            // open than they are (StaffAccess::PAGE_OF). The picker is told so
            // it can say which page that is, rather than letting somebody set
            // Work Board to Edit beside a hidden Tickets and wonder why.
            $parent = StaffAccess::PAGE_OF[$key] ?? null;
            $modules[] = [
                'key'      => $key,
                'label'    => $meta['label'],
                'section'  => $meta['section'],
                'warning'  => self::warningFor($key),
                'needs'    => $parent,
                'needs_label' => $parent === null ? null : StaffAccess::MODULES[$parent]['label'],
            ];
        }
        return $modules;
    }

    private static function warningFor(string $key): ?string
    {
        return match ($key) {
            'user_management' => 'Lets this person create logins and set passwords — including an admin login.',
            'employees'       => 'Shows salary terms on each staff record.',
            'settings'        => 'Company-wide settings, including numbering and escalation timers.',
            default           => null,
        };
    }

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $rows = Database::fetchAll(
            'SELECT e.id AS employee_id, e.name, e.designation, e.department,
                    e.staff_role, e.status AS employee_status, e.hub_id,
                    h.name AS hub_name,
                    u.user_id, u.email, u.phone, u.is_active
               FROM employees e
               JOIN users u ON u.user_id = e.user_id AND u.tenant_id = e.tenant_id
               LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
              WHERE e.tenant_id = ? AND e.user_id IS NOT NULL AND u.user_type IN (?, ?)
              ORDER BY e.name ASC',
            [$tenantId, 'employee', 'admin']
        );

        $staff = [];
        foreach ($rows as $row) {
            $userId = (int)$row['user_id'];
            $role   = (string)$row['staff_role'];
            $ident  = self::loginIdentity($row['email'] ?? null, (string)$row['phone']);

            $staff[] = array_merge([
                'user_id'      => $userId,
                'employee_id'  => (int)$row['employee_id'],
                'name'         => (string)$row['name'],
                'phone'        => (string)$row['phone'],
                'designation'  => $row['designation'],
                'department'   => $row['department'],
                'hub_name'     => $row['hub_name'],
                'staff_role'   => $role,
                'role_label'   => Mptv::staffRoleLabel($role),
                'status'       => (string)$row['employee_status'],
                'is_active'    => (bool)$row['is_active'],
                // The map the picker opens with: this person's own if the owner
                // has set one, otherwise the role's, so the first edit starts
                // from what they actually have rather than from nothing.
                'permissions'  => StaffAccess::levelsForUser($userId, $role),
                // Whether that map is theirs or their role's. Shown on the row,
                // because "why can she see Payroll when he cannot" is the
                // question this page exists to answer.
                'custom'       => StaffAccess::hasUserOverride($userId),
                'configurable' => StaffAccess::isConfigurableRole($role),
                // A Field Technician runs the fixed /tech portal. Their grants
                // are real and editable in Access Control — what the phone may
                // read and change — but this screen does not offer them, because
                // singling out one technician for extra system access is not a
                // thing that should be one click away.
                'phone_only'   => StaffAccess::isPhoneOnlyRole($role),
                // A full-access admin login: no module map, opens everything.
                'full_access'  => self::isAdminRole($role),
            ], $ident);
        }

        Response::success([
            'staff'   => $staff,
            // Seats: the Add login button stops at the limit and says why.
            'login_limit' => ['limit' => StaffAccess::LOGIN_LIMIT, 'used' => StaffAccess::loginCount()],
            'modules' => self::catalogue(),
            'roles'   => array_map(
                static fn (string $r): array => [
                    'value' => $r,
                    'label' => Mptv::staffRoleLabel($r),
                    'configurable' => StaffAccess::isConfigurableRole($r),
                    // Phone portal only. The per-person editor hides its module
                    // section for these, and the two system modules are refused
                    // for them everywhere — see StaffAccess::PHONE_ONLY_DENIED.
                    'phone_only'   => StaffAccess::isPhoneOnlyRole($r),
                    // Full-access admin: choosing this creates an owner-level login.
                    'full_access'  => self::isAdminRole($r),
                ],
                self::loginRoles()
            ),
        ]);
    }

    /**
     * GET /admin/staff-access/roles — the ROLE matrix, for Access Control.
     *
     * The per-person map is `index()` above, and it is what User Management
     * edits. This is the layer under it: what a role gets before anybody is
     * singled out. Both read the same `StaffAccess` catalogue, so a module added
     * there shows up in both screens without a second list to keep in step.
     *
     * Access Control had no endpoint of its own and rendered `Role::CATALOG`
     * instead — a generic ERP list (sales.manage, procurement.view) that nothing
     * in this codebase has ever checked. Ticking those boxes changed nothing.
     */
    public function roleMatrix(Request $request): void
    {
        $levels = [];
        foreach (StaffAccess::configurableRoles() as $role) {
            $levels[$role] = StaffAccess::levelsFor($role);
        }

        Response::success([
            'modules' => self::catalogue(),
            'roles'   => array_map(
                static fn (string $r): array => [
                    'value'        => $r,
                    'label'        => Mptv::staffRoleLabel($r),
                    'configurable' => StaffAccess::isConfigurableRole($r),
                    'phone_only'   => StaffAccess::isPhoneOnlyRole($r),
                    // The cells this role may never hold, so the matrix can draw
                    // them locked rather than let a click appear to work.
                    'denied'       => StaffAccess::isPhoneOnlyRole($r)
                                        ? StaffAccess::PHONE_ONLY_DENIED : [],
                ],
                AdminMiddleware::validMptvRoles()
            ),
            'levels'  => $levels,
        ]);
    }

    /**
     * PUT /admin/staff-access/roles/{role} — replace one role's module grants.
     *
     * A whole map at a time, not one checkbox: the matrix is edited as a unit
     * and `StaffAccess::replaceGrants` is transactional, so a half-applied save
     * cannot leave a role holding part of its access.
     */
    public function updateRoleMatrix(Request $request): void
    {
        $role = (string)$request->param('role');
        if (!StaffAccess::isConfigurableRole($role)) {
            Response::error('That role does not carry a module map.', 422);
        }

        $levels = $request->input('permissions');
        if (!is_array($levels)) {
            Response::error('permissions must be an object of module => level', 422);
        }

        $unknown = array_values(array_diff(array_keys($levels), array_keys(StaffAccess::MODULES)));
        if ($unknown !== []) {
            Response::error('Unknown module: ' . implode(', ', $unknown), 422);
        }

        // A phone-only role is refused the system modules outright rather than
        // having them quietly dropped: a screen that appears to save a grant and
        // does not is worse than one that says no.
        if (StaffAccess::isPhoneOnlyRole($role)) {
            $denied = array_values(array_intersect(
                array_keys(array_filter($levels, static fn ($l): bool => $l !== 'hidden')),
                StaffAccess::PHONE_ONLY_DENIED
            ));
            if ($denied !== []) {
                Response::error(
                    Mptv::staffRoleLabel($role) . ' uses the phone portal and cannot be given '
                    . implode(', ', $denied) . '.',
                    422
                );
            }
        }

        $applied = StaffAccess::replaceGrants($role, $levels);
        $this->audit($request, 'staff_role_access_updated', 0, [
            'role' => $role, 'modules' => $applied,
        ]);

        Response::success(['role' => $role, 'permissions' => $applied], 'Role access updated');
    }

    public function store(Request $request): void
    {
        $tenantId   = Database::tenantId();
        $employeeId = (int)$request->input('employee_id');
        if ($employeeId <= 0) {
            Response::error('Choose the employee this login belongs to', 422);
        }

        $employee = Database::fetch(
            'SELECT id, name, email, phone, user_id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$employeeId, $tenantId]
        );
        if (!$employee) {
            Response::error('That employee does not exist.', 404);
        }
        if (!empty($employee['user_id'])) {
            Response::error((string)$employee['name'] . ' already has a login. Edit it instead of creating a second one.', 409);
        }

        $role     = $this->normalizeRole($request->input('staff_role', 'l1_helpdesk'));
        $password = (string)$request->input('password', '');
        if (strlen($password) < 8) {
            Response::error('Password must be at least 8 characters', 422);
        }

        // Phone is the fallback login identifier, so it cannot be blank even
        // when an email is present. Falls back to the employee record, which is
        // where the number already lives.
        // Normalised through Phone rather than a bare digit strip: that strip
        // kept a +91 or a leading 0, and the resulting eleven- or twelve-digit
        // row is one User::findByPhone can never match — a login nobody can use.
        $phone = Phone::required(
            (string)($request->input('phone') ?: $employee['phone']),
            'Phone',
        );

        $rawEmail = trim((string)($request->input('email') ?? ''));
        if ($rawEmail !== '' && !filter_var($rawEmail, FILTER_VALIDATE_EMAIL)) {
            Response::error('Email is not valid', 422);
        }
        $email = $rawEmail !== '' ? $rawEmail : $phone . '@noemail.vimalavision.local';

        // Checked before the account exists. Response::error() never returns, so
        // rejecting the map after User::create() would leave a login made and
        // linked with nobody having chosen what it may open — and the form that
        // would fix it reports a failed save.
        // An admin login carries no module map — it is the owner-level bypass and
        // may open everything by virtue of user_type, so there is nothing to pick.
        $levels = self::isAdminRole($role) ? [] : $this->validatePermissions($request->input('permissions'), $role);

        // At most StaffAccess::LOGIN_LIMIT staff logins per company.
        StaffAccess::assertLoginSlot();

        try {
            $userId = User::create([
                'name'      => (string)$employee['name'],
                'email'     => $email,
                'phone'     => $phone,
                'user_type' => self::isAdminRole($role) ? 'admin' : 'employee',
                'password'  => $password,
            ]);
        } catch (AppException $e) {
            Response::error($e->getMessage(), $e->getCode());
        }

        // Link and role in one statement. An unlinked account cannot sign in —
        // AdminMiddleware resolves the role through this link — so leaving the
        // two apart would create a login that authenticates and then fails
        // everywhere with nothing on screen to explain it.
        Database::execute(
            'UPDATE employees SET user_id = ?, staff_role = ? WHERE id = ? AND tenant_id = ?',
            [$userId, $role, $employeeId, $tenantId]
        );

        $saved = self::isAdminRole($role) ? ['*' => 'edit'] : $this->writePermissions((int)$userId, $levels);
        $this->audit($request, 'staff_login_created', (int)$userId, ['role' => $role, 'levels' => $saved]);

        $ident = self::loginIdentity($rawEmail !== '' ? $rawEmail : null, $phone);
        Response::success(
            array_merge(['user_id' => (int)$userId, 'employee_id' => $employeeId, 'staff_role' => $role], $ident),
            (string)$employee['name'] . ' can now sign in with ' . $ident['login_id'],
            201
        );
    }

    public function update(Request $request): void
    {
        $userId   = $this->userIdParam($request);
        $existing = $this->staffRow($userId);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $role = (string)$existing['staff_role'];
        if (array_key_exists('staff_role', $body)) {
            $role = $this->normalizeRole($body['staff_role']);
        }

        $changes = [];

        if (array_key_exists('phone', $body) || array_key_exists('email', $body)) {
            $phone = array_key_exists('phone', $body)
                ? Phone::required((string)$body['phone'])
                : (string)$existing['phone'];

            if (array_key_exists('email', $body)) {
                $rawEmail = trim((string)($body['email'] ?? ''));
                if ($rawEmail !== '' && !filter_var($rawEmail, FILTER_VALIDATE_EMAIL)) {
                    Response::error('Email is not valid', 422);
                }
                // Clearing the email puts them back on the synthesised address
                // rather than leaving the column blank, so they keep a login and
                // it is the phone number they type. Blanking the column would
                // make /auth/login's email lookup match every such account.
                $email = $rawEmail !== '' ? $rawEmail : $phone . '@noemail.vimalavision.local';
            } else {
                $email = (string)$existing['email'];
            }

            if (User::existsByPhoneExcluding($phone, $userId)) {
                Response::error('Another account already uses that phone number', 409);
            }
            if (User::existsByEmailExcluding($email, $userId)) {
                Response::error('Another account already uses that email address', 409);
            }

            Database::execute(
                'UPDATE users SET phone = ?, email = ? WHERE user_id = ? AND tenant_id = ?',
                [$phone, $email, $userId, $tenantId]
            );
            $changes[] = 'contact';
        }

        if (array_key_exists('password', $body) && (string)$body['password'] !== '') {
            $password = (string)$body['password'];
            if (strlen($password) < 8) {
                Response::error('Password must be at least 8 characters', 422);
            }
            User::updatePassword($userId, $password);
            // The person is signed out everywhere and signs in with the new
            // password. Not the owner's own device, when this is their login.
            $keep = $userId === (int)($request->user['user_id'] ?? 0)
                ? DeviceSessions::idFromToken($request->bearerToken())
                : null;
            DeviceSessions::endAll($userId, 'password_changed', $keep);
            $changes[] = 'password';
        }

        if (array_key_exists('is_active', $body)) {
            $active = filter_var($body['is_active'], FILTER_VALIDATE_BOOLEAN) ? 1 : 0;
            Database::execute(
                'UPDATE users SET is_active = ? WHERE user_id = ? AND tenant_id = ?',
                [$active, $userId, $tenantId]
            );
            $changes[] = $active ? 'activated' : 'deactivated';
        }

        if (array_key_exists('staff_role', $body) && $role !== (string)$existing['staff_role']) {
            Database::execute(
                'UPDATE employees SET staff_role = ? WHERE id = ? AND tenant_id = ?',
                [$role, (int)$existing['employee_id'], $tenantId]
            );
            // Access follows user_type, not the role name: promoting to admin turns
            // this login into the owner-level bypass (full access), demoting hands
            // it back to the module-governed staff pool. Admin's own module rows are
            // never consulted, so any left behind are inert until a later demotion.
            Database::execute(
                'UPDATE users SET user_type = ? WHERE user_id = ? AND tenant_id = ?',
                [self::isAdminRole($role) ? 'admin' : 'employee', $userId, $tenantId]
            );
            $changes[] = 'role';
        }

        // An admin carries no module map, so a permissions payload is ignored for one.
        if (array_key_exists('permissions', $body) && !self::isAdminRole($role)) {
            $this->writePermissions($userId, $this->validatePermissions($body['permissions'], $role));
            $changes[] = 'permissions';
        }

        if (!$changes) {
            Response::error('Nothing to update', 422);
        }

        $this->audit($request, 'staff_login_updated', $userId, ['role' => $role, 'changed' => $changes]);
        Response::success(['user_id' => $userId, 'staff_role' => $role, 'changed' => $changes],
            (string)$existing['name'] . ' updated');
    }

    public function destroy(Request $request): void
    {
        $userId   = $this->userIdParam($request);
        $existing = $this->staffRow($userId);
        $tenantId = Database::tenantId();

        // Refusing to delete your own login is not politeness — an owner who
        // removes the account they are signed in with is locked out of the page
        // that could put it back.
        if ((int)($request->user['user_id'] ?? 0) === $userId) {
            Response::error('You cannot delete the login you are signed in with.', 422);
        }

        // The employee record stays. Only the ability to sign in goes, which is
        // what the button says — deleting the person would take their
        // attendance, payroll and job history with it.
        Database::beginTransaction();
        try {
            Database::execute(
                'UPDATE employees SET user_id = NULL WHERE id = ? AND tenant_id = ?',
                [(int)$existing['employee_id'], $tenantId]
            );
            Database::execute(
                'DELETE FROM staff_user_modules WHERE tenant_id = ? AND user_id = ?',
                [$tenantId, $userId]
            );
            Database::execute(
                'DELETE FROM users WHERE user_id = ? AND tenant_id = ?',
                [$userId, $tenantId]
            );
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            error_log('[StaffAccess] Login removal failed for user ' . $userId . ': ' . $e->getMessage());
            Response::error('Could not remove that login.', 500);
        }

        $this->audit($request, 'staff_login_deleted', $userId, ['employee_id' => (int)$existing['employee_id']]);
        Response::success(['user_id' => $userId], (string)$existing['name'] . '\'s login was removed');
    }

    /**
     * Check the module map the form sent, and answer with what to store.
     *
     * An omitted or empty map is an empty result, which removes the override
     * and puts the person back on their role — a real answer the editor gives
     * ("follow the role"), and a different one from "hide everything", which
     * arrives as a map of explicit `hidden` values.
     *
     * A Field Technician never gets a map. Their portal is fixed, so a stored
     * one would be rows nothing reads — which is how a permission table starts
     * quietly disagreeing with what the app does.
     */
    private function validatePermissions(mixed $levels, string $role): array
    {
        if (!StaffAccess::isConfigurableRole($role) || !is_array($levels) || $levels === []) {
            return [];
        }
        if (count($levels) > 500) {
            Response::error('Cannot save more than 500 module entries', 422);
        }

        $unknown = array_values(array_diff(array_keys($levels), array_keys(StaffAccess::MODULES)));
        if ($unknown) {
            Response::error('Unknown module: ' . implode(', ', $unknown), 422);
        }
        // The same refusal as the role matrix. Singling somebody out must not be
        // a way around a rule their role is subject to.
        if (StaffAccess::isPhoneOnlyRole($role)) {
            $denied = array_values(array_intersect(
                array_keys(array_filter($levels, static fn ($l): bool => $l !== 'hidden')),
                StaffAccess::PHONE_ONLY_DENIED
            ));
            if ($denied) {
                Response::error(
                    Mptv::staffRoleLabel($role) . ' uses the phone portal and cannot be given '
                    . implode(', ', $denied) . '.',
                    422
                );
            }
        }
        $badLevel = array_values(array_diff(
            array_map(static fn ($v): string => strtolower(trim((string)$v)), array_values($levels)),
            ['view', 'edit', 'hidden']
        ));
        if ($badLevel) {
            Response::error('Level must be view, edit or hidden. Got: ' . implode(', ', $badLevel), 422);
        }

        return $levels;
    }

    /** Stores a checked map, or drops the override when it is empty. */
    private function writePermissions(int $userId, array $levels): array
    {
        if ($levels === []) {
            StaffAccess::clearUserGrants($userId);
            return [];
        }
        return StaffAccess::replaceUserGrants($userId, $levels);
    }

    /**
     * Worth a row of its own: this is the change that explains why somebody
     * could see a page last week and cannot today.
     */
    private function audit(Request $request, string $action, int $userId, array $detail): void
    {
        try {
            Database::execute(
                'INSERT INTO audit_log (user_id, action, table_name, old_value, new_value, ip_address, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NOW())',
                [
                    isset($request->user['user_id']) ? (int)$request->user['user_id'] : null,
                    $action,
                    'staff_user_modules',
                    json_encode(['subject_user_id' => $userId]),
                    json_encode($detail),
                    $request->ip(),
                ]
            );
        } catch (Throwable $e) {
            error_log('Staff access audit failed: ' . $e->getMessage());
        }
    }
}
