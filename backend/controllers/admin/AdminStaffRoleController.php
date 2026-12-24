<?php
declare(strict_types=1);

/**
 * Admin Staff Roles Controller — the roles a staff record may carry.
 *
 * GET    /admin/staff-roles          — every role, built-in and custom, with usage
 * POST   /admin/staff-roles          — add a custom role
 * DELETE /admin/staff-roles/{key}    — remove a custom role nobody holds
 *
 * The list is what the employee form's dropdown, its filter, and the attendance
 * filter are all built from, so a role added here appears in all three without a
 * second list to keep in step. Access Control builds its matrix from
 * `AdminMiddleware::validMptvRoles()`, which reads the same rows.
 *
 * Creating and deleting are owner-only. A role IS a permission boundary — it is
 * the key `staff_role_modules` hangs grants off — so being able to add one is
 * being able to add something that will be given access, and being able to
 * delete one is being able to take access away from everyone who holds it.
 * Reading the list is not gated beyond the module: everyone who can open the
 * employee form needs to know what the roles are called.
 */
class AdminStaffRoleController
{
    public function index(Request $request): void
    {
        $builtIn = StaffRole::builtInKeys();
        $rows    = [];

        foreach (StaffRole::labels() as $key => $label) {
            $custom = !in_array($key, $builtIn, true);
            $rows[] = [
                'value'        => $key,
                'label'        => $label,
                'custom'       => $custom,
                // What the delete button needs to know before it offers itself:
                // a role somebody holds cannot be removed, and saying how many
                // is more use than saying no.
                'in_use'       => StaffRole::usageCount($key),
                'configurable' => StaffAccess::isConfigurableRole($key),
                'modules'      => StaffAccess::isConfigurableRole($key)
                    ? count(StaffAccess::grantedFor($key))
                    : null,
            ];
        }

        Response::success($rows);
    }

    public function store(Request $request): void
    {
        AdminMiddleware::assertOwner($request);

        $label = trim((string)$request->input('label', ''));
        if ($label === '') {
            Response::error('Enter a name for the role.', 422);
        }
        if (mb_strlen($label) > 60) {
            Response::error('Role name must be 60 characters or fewer.', 422);
        }

        $key = StaffRole::slug($label);
        if ($key === '') {
            Response::error('Role name must contain at least one letter or number.', 422);
        }
        // The slug is the identity, so two labels that slug the same are one
        // role. Reporting the collision on the NAME is what makes that
        // understandable — "Field Technician" and "field technician" are the
        // same role, and the message has to say so rather than talk about keys.
        if (!StaffRole::isKeyAvailable($key)) {
            Response::error('A role with that name already exists.', 422);
        }

        StaffRole::create($label, (int)($request->user['user_id'] ?? 0) ?: null);
        $this->audit($request, 'staff_role_created', 0, ['role' => $key, 'label' => $label]);

        Response::success([
            'value'  => $key,
            'label'  => $label,
            'custom' => true,
        ], 'Role added. Give it access in Settings → Access Control — until then it can open nothing.');
    }

    public function destroy(Request $request): void
    {
        AdminMiddleware::assertOwner($request);

        $key = strtolower(trim((string)$request->param('key')));

        // A built-in cannot be deleted. The ticket lifecycle and the /tech
        // portal name these keys directly, so removing one from a list would not
        // remove it from the code that acts on it — it would just hide it.
        if (!StaffRole::isCustom($key)) {
            Response::error('Only a role you added can be removed.', 422);
        }

        $inUse = StaffRole::usageCount($key);
        if ($inUse > 0) {
            Response::error(
                $inUse . ' staff ' . ($inUse === 1 ? 'record has' : 'records have')
                . ' this role. Move them to another role first.',
                422
            );
        }

        StaffRole::remove($key);
        $this->audit($request, 'staff_role_deleted', 0, ['role' => $key]);

        Response::success(null, 'Role removed');
    }

    /**
     * Worth a row of its own — same reason AdminStaffAccessController keeps one.
     * Adding a role creates a permission boundary and deleting one takes the
     * grants with it, so both are changes somebody may need to explain later.
     */
    private function audit(Request $request, string $action, int $subjectId, array $detail): void
    {
        try {
            Database::execute(
                'INSERT INTO audit_log (user_id, action, table_name, old_value, new_value, ip_address, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NOW())',
                [
                    isset($request->user['user_id']) ? (int)$request->user['user_id'] : null,
                    $action,
                    'staff_roles',
                    json_encode(['subject_user_id' => $subjectId]),
                    json_encode($detail),
                    $request->ip(),
                ]
            );
        } catch (Throwable $e) {
            error_log('Staff role audit failed: ' . $e->getMessage());
        }
    }
}
