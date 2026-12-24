<?php
declare(strict_types=1);

/**
 * AdminMiddleware — the guard behind every `admin*` route.
 * Must be run AFTER AuthMiddleware has already attached $request->user.
 *
 * the business divergence (req.md §5.1, "role-based access control across all modules").
 * our staff — Executive Manager, Report Manager, Field Technician — sign in
 * with `user_type = 'employee'` and carry their role on `employees.staff_role`,
 * not on `users`. They need the admin app, but only parts of it, so this class
 * now admits them under two rules:
 *
 *   1. A staff login passes ONLY a guard that names its role. A bare 'admin'
 *      guard denies them. That default-deny is deliberate: there are ~200 admin
 *      routes here and only the the business block has been reviewed for staff access.
 *      Forgetting to annotate a route leaves it closed, never open.
 *   2. An `admin` user is unaffected. the business role names never constrain an admin,
 *      so annotating a route for staff cannot lock the owner out of it.
 *
 * This is a template file and the only edit the business makes to it. The alternative
 * was a role check inside all 54 the business controller methods, where one missed
 * method fails open — the opposite of what a permission check should do.
 */
class AdminMiddleware
{
    private const STAFF_ROLES = ['owner', 'accountant', 'store_keeper', 'hr', 'sales'];

    /** the business roles. These live on `employees.staff_role` — see migration 099. */
    private const MPTV_ROLES = [
        'l1_helpdesk', 'l2_technical', 'l3_lead', 'account_manager', 'field_technician',
    ];

    public static function handle(Request $request, string $guard = 'admin'): void
    {
        $userType = (string)($request->user['user_type'] ?? '');
        $allowed  = self::rolesFromGuard($guard);

        if ($userType === 'admin') {
            // Unchanged template behaviour: only template roles constrain an admin.
            $templateAllowed = array_values(array_intersect($allowed, self::STAFF_ROLES));
            if (empty($templateAllowed)) {
                return;
            }
            $staffRole = self::staffRole($request);
            if (!$staffRole || !in_array($staffRole, $templateAllowed, true)) {
                self::auditDenied($request, $guard, $staffRole ?: 'missing_role');
                Response::error('Admin role not permitted. Required: ' . implode(', ', $templateAllowed), 403);
            }
            return;
        }

        if ($userType === 'employee') {
            $role = self::mptvRole($request);

            // §5.1 — for the two manager roles the owner decides, not the source.
            // A module resolved from the path REPLACES the guard's role list, so
            // granting Payroll to a Report Manager actually opens it even though
            // that route was written with a bare 'admin' guard. That is the point
            // of the feature; the owner is told as much in User Management.
            //
            // Field Technician is not configurable and never reaches here for a
            // menu decision — it runs the fixed /tech portal — so it stays on the
            // guard list below, unchanged.
            if (self::isModuleGoverned($role)) {
                $path = $request->path();
                if (StaffAccess::isAlwaysAllowed($path)) {
                    return;
                }
                $module = StaffAccess::moduleForPath($path);
                if ($module !== null) {
                    // Migration 137 — a grant carries a level. A read needs
                    // `view`; anything that changes data needs `edit`. Passing
                    // the method here is what makes a read-only grant real:
                    // without it the module opened and every write inside it
                    // went through, which is what "view" was supposed to stop.
                    //
                    // Migration 138 — asked of the PERSON, not the role. Two
                    // people can hold the same role and still not be the same
                    // job, so the owner may set one of them individually; a
                    // login the owner has not touched has no rows of its own
                    // and userMay() answers from the role, exactly as before.
                    $userId = (int)($request->user['user_id'] ?? 0);
                    if (StaffAccess::userMay($userId, (string)$role, $module, $request->method())) {
                        return;
                    }

                    $level = StaffAccess::levelForUser($userId, (string)$role, $module);
                    if ($level === 'view') {
                        // Distinguished from a hidden module on purpose. "You
                        // cannot open this" and "you can read this but not
                        // change it" send somebody to two different people.
                        self::auditDenied($request, $guard, 'module_read_only:' . $module);
                        Response::error(
                            'You have read-only access to ' . self::moduleLabel($module)
                            . '. Ask an administrator if you need to make changes.',
                            403
                        );
                    }

                    self::auditDenied($request, $guard, 'module_not_granted:' . $module);
                    Response::error('Your role does not have access to ' . self::moduleLabel($module) . '.', 403);
                }
                // No mapping for this path — fall through to the guard, which is
                // default-deny. An unmapped route stays closed, never open.
            }

            $mptvAllowed = array_values(array_intersect($allowed, self::MPTV_ROLES));
            if (empty($mptvAllowed)) {
                self::auditDenied($request, $guard, 'staff_route_not_opened');
                Response::error('Admin access required', 403);
            }
            if (!$role || !in_array($role, $mptvAllowed, true)) {
                self::auditDenied($request, $guard, $role ?: 'missing_role');
                Response::error('Your role does not have access to this. Required: ' . implode(', ', $mptvAllowed), 403);
            }
            return;
        }

        self::auditDenied($request, $guard, 'not_admin');
        Response::error('Admin access required', 403);
    }

    /**
     * Enforce true owner-only access for an action, independent of any module grant.
     *
     * An owner-only route whose path sits under a module-mapped prefix cannot rely on
     * its `admin:owner` guard alone: for a module-governed staff role handle() lets a
     * matching module grant REPLACE the guard's role list (see §5.1 above), so a
     * non-owner with e.g. `customers = edit` would satisfy `admin:owner` for anything
     * under /admin/customers. Such actions call this from inside the controller to
     * re-assert owner access that the module grant would otherwise flatten.
     *
     * Allows the request only when the caller is an owner-level admin — an `admin`
     * user whose staff role resolves to 'owner', the same determination handle() makes
     * for an `admin:owner` guard. Everyone else is denied with 403.
     */
    public static function assertOwner(Request $request): void
    {
        $userType = (string)($request->user['user_type'] ?? '');
        if ($userType === 'admin' && self::staffRole($request) === 'owner') {
            return;
        }

        self::auditDenied($request, 'admin:owner', 'owner_required');
        Response::error('Owner access required', 403);
    }

    /**
     * The signed-in staff member's the business role, read from their employee record.
     * Resolved once per request — the guard and the ticket resolution rules in
     * AdminTicketController both ask for it on the same call.
     */
    public static function mptvRole(Request $request): ?string
    {
        static $cache = [];

        if (($request->user['user_type'] ?? '') !== 'employee') {
            return null;
        }
        $userId = (int)($request->user['user_id'] ?? 0);
        if ($userId <= 0) {
            return null;
        }
        if (array_key_exists($userId, $cache)) {
            return $cache[$userId];
        }

        $row = Database::fetch(
            'SELECT staff_role FROM employees WHERE user_id = ? AND tenant_id = ? AND status = ? LIMIT 1',
            [$userId, Database::tenantId(), 'active']
        );
        $role = strtolower(trim((string)($row['staff_role'] ?? '')));

        return $cache[$userId] = self::isKnownMptvRole($role) ? $role : null;
    }

    /**
     * A role the admin API recognises — one of the five built in above, or one
     * the owner added (migration 185).
     *
     * This filter is why a custom role could not previously work at all: an
     * unrecognised role resolved to null, the login was treated as having no
     * role, and every /admin path answered 403 regardless of what the
     * permission matrix said. Recognising the role does not grant it anything —
     * it is module-governed with no rows, which is default-deny — it only makes
     * it possible for a grant to be honoured.
     *
     * class_exists so the middleware still loads where the model is not
     * deployed; there, only the five built-ins are recognised, as before.
     */
    private static function isKnownMptvRole(string $role): bool
    {
        if (in_array($role, self::MPTV_ROLES, true)) {
            return true;
        }
        return class_exists('StaffRole') && StaffRole::isCustom($role);
    }

    /**
     * Is this role's access read from `staff_role_modules` rather than the route
     * guards? Guarded by class_exists so the middleware still loads on a server
     * where migration 113 and the helper have not been deployed yet — it simply
     * behaves as it did before.
     */
    private static function isModuleGoverned(?string $role): bool
    {
        return $role !== null
            && class_exists('StaffAccess')
            && StaffAccess::isConfigurableRole($role);
    }

    private static function moduleLabel(string $module): string
    {
        return StaffAccess::MODULES[$module]['label'] ?? $module;
    }

    public static function validStaffRoles(): array
    {
        return self::STAFF_ROLES;
    }

    /**
     * The roles the UI offers and the permission matrix lists. Includes custom
     * roles, so one added in the employee form appears in Access Control and in
     * every role filter built from this endpoint without a second list to keep
     * in step.
     */
    public static function validMptvRoles(): array
    {
        if (!class_exists('StaffRole')) {
            return self::MPTV_ROLES;
        }
        return array_merge(self::MPTV_ROLES, array_keys(StaffRole::custom()));
    }

    public static function normalizeStaffRole(mixed $role): ?string
    {
        $role = strtolower(trim((string)$role));
        if ($role === '') {
            return null;
        }

        return in_array($role, self::STAFF_ROLES, true) ? $role : null;
    }

    private static function rolesFromGuard(string $guard): array
    {
        if (!str_contains($guard, ':')) {
            return [];
        }

        [, $roles] = explode(':', $guard, 2);

        // Both vocabularies are legal in a guard — handle() then applies each set
        // only to the user type it belongs to. normalizeStaffRole() stays strict
        // to the template roles because AdminUserController uses it to validate
        // what an admin may be assigned, and no admin is a field technician.
        $valid = array_merge(self::STAFF_ROLES, self::MPTV_ROLES);

        return array_values(array_filter(array_map(
            static function (string $role) use ($valid): ?string {
                $role = strtolower(trim($role));
                return in_array($role, $valid, true) ? $role : null;
            },
            explode(',', $roles)
        )));
    }

    private static function staffRole(Request $request): ?string
    {
        $role = self::normalizeStaffRole($request->user['staff_role'] ?? null);
        if ($role !== null) {
            return $role;
        }

        // Existing admin accounts predate staff_role; treat them as owner until assigned.
        return ($request->user['user_type'] ?? '') === 'admin' ? 'owner' : null;
    }

    private static function auditDenied(Request $request, string $guard, string $reason): void
    {
        try {
            Database::execute(
                'INSERT INTO audit_log (user_id, action, table_name, old_value, new_value, ip_address, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NOW())',
                [
                    isset($request->user['user_id']) ? (int)$request->user['user_id'] : null,
                    'permission_denied',
                    'auth',
                    json_encode(['guard' => $guard]),
                    json_encode(['reason' => $reason, 'path' => $request->path()]),
                    $request->ip(),
                ]
            );
        } catch (Throwable $e) {
            error_log('Permission denial audit failed: ' . $e->getMessage());
        }
    }
}
