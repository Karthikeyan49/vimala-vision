<?php
declare(strict_types=1);

/**
 * Who may open what — req.md §5.1, set by the owner.
 *
 * GET /admin/access-control        — the catalogue and the current grants,
 *                                    each grant carrying its level
 * PUT /admin/access-control/{role} — replace one role's grants
 *
 * Admin only, and deliberately so: this is the endpoint that decides every other
 * endpoint's answer. It carries a bare 'admin' guard, and because that guard has
 * no module mapping in StaffAccess, a manager cannot reach it even if the owner
 * grants them User Management.
 */
class AdminAccessControlController
{
    public function show(Request $request): void
    {
        $modules = [];
        foreach (StaffAccess::MODULES as $key => $meta) {
            $modules[] = [
                'key'     => $key,
                'label'   => $meta['label'],
                'section' => $meta['section'],
                // The owner should be told which boxes hand over more than they
                // appear to, at the moment of ticking rather than afterwards.
                'warning' => self::warningFor($key),
            ];
        }

        $roles = [];
        foreach (StaffAccess::configurableRoles() as $role) {
            $roles[] = [
                'role'    => $role,
                'label'   => Mptv::staffRoleLabel($role),
                // Kept for any client still reading a flat list of keys — it
                // answers "which pages open", which is what it always meant.
                'modules' => StaffAccess::grantedFor($role),
                // The levelled view: module_key => 'view'|'edit'. A module
                // absent from this map is hidden.
                'levels'  => StaffAccess::levelsFor($role),
            ];
        }

        Response::success([
            'modules' => $modules,
            'roles'   => $roles,
            // Named so the UI can say why these two and not the other two,
            // rather than leaving the omission looking like a bug.
            'fixed'   => [
                [
                    'role'   => 'admin',
                    'label'  => 'Admin',
                    'reason' => 'The owner. Always has everything, including this page.',
                ],
                [
                    'role'   => 'field_technician',
                    'label'  => 'Field Technician',
                    'reason' => 'Uses the phone portal — four screens built around the job loop, with no menu to hide.',
                ],
            ],
        ]);
    }

    public function update(Request $request): void
    {
        $role = (string)$request->param('role');
        if (!StaffAccess::isConfigurableRole($role)) {
            Response::error('That role\'s access is not editable.', 422);
        }

        $body = $request->body();

        // Two accepted shapes. `levels` is the levelled map the matrix sends;
        // `modules` is the older flat list, which still means read-write. The
        // old shape is honoured rather than rejected because a browser running
        // a cached bundle must not be able to fail the save — or, worse, save
        // a role's access as something nobody chose.
        $levels  = $body['levels']  ?? null;
        $modules = $body['modules'] ?? null;

        $payload = is_array($levels) ? $levels : $modules;
        if (!is_array($payload)) {
            Response::error('Send `levels` as a module_key => view|edit map, or `modules` as an array of keys', 422);
        }
        if (count($payload) > 500) {
            Response::error('Cannot save more than 500 module entries', 422);
        }

        $keys    = is_array($levels) ? array_keys($payload) : $payload;
        $unknown = array_values(array_diff($keys, array_keys(StaffAccess::MODULES)));
        if ($unknown) {
            Response::error('Unknown module: ' . implode(', ', $unknown), 422);
        }

        if (is_array($levels)) {
            $badLevel = array_values(array_diff(
                array_map(static fn ($v): string => strtolower(trim((string)$v)), array_values($payload)),
                ['view', 'edit', 'hidden']
            ));
            if ($badLevel) {
                Response::error('Level must be view, edit or hidden. Got: ' . implode(', ', $badLevel), 422);
            }
        }

        $saved = StaffAccess::replaceGrants($role, $payload);

        // Worth an audit row of its own: this is the change that explains why
        // somebody could see a page last week and cannot today.
        try {
            Database::execute(
                'INSERT INTO audit_log (user_id, action, table_name, old_value, new_value, ip_address, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NOW())',
                [
                    isset($request->user['user_id']) ? (int)$request->user['user_id'] : null,
                    'access_control_updated',
                    'staff_role_modules',
                    json_encode(['role' => $role]),
                    // The levels, not just the keys: "who could see what" is
                    // only half the question this row exists to answer.
                    json_encode(['levels' => $saved]),
                    $request->ip(),
                ]
            );
        } catch (Throwable $e) {
            error_log('Access control audit failed: ' . $e->getMessage());
        }

        Response::success(
            ['role' => $role, 'modules' => array_keys($saved), 'levels' => $saved],
            Mptv::staffRoleLabel($role) . ' access updated'
        );
    }

    private static function warningFor(string $key): ?string
    {
        return match ($key) {
            'user_management' => 'Lets this role create logins and set passwords — including an admin login.',
            'employees'       => 'Shows salary terms on each staff record.',
            'settings'        => 'Company-wide settings, including numbering and escalation timers.',
            default           => null,
        };
    }
}
