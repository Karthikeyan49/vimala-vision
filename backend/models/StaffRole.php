<?php
declare(strict_types=1);

/**
 * The staff roles this tenant may put on an employee — the six built into the
 * code, plus any the owner has added.
 *
 * ## The problem this solves
 *
 * "Role" was a closed list of six in `Mptv::STAFF_ROLES`, and four different
 * places checked against it independently: the employee form's validation, the
 * attendance filter's validation, the middleware's list of roles allowed to
 * reach the admin API, and the permission matrix. A seventh role therefore was
 * not a matter of adding a string to a dropdown — it had to become true in all
 * four, or it would be rejected on save, or saved and then locked out, or
 * locked out and invisible in the matrix that would have opened it.
 *
 * This class is the single answer those four now ask, so a role added once is a
 * role everywhere.
 *
 * ## Built-in vs custom
 *
 * The built-ins are NOT copied into the table. `StaffAccess::TICKET_ACTIONS`
 * and the /tech portal name them individually — `field_technician` in
 * particular means "runs a different app", which is a fact about the code and
 * not a setting. Copying them into an editable table would create a second list
 * that drifts from the first. So the table holds only what the owner typed, and
 * emptying it returns the system to how it shipped.
 *
 * ## Caching
 *
 * Every request a staff member makes resolves their role through the
 * middleware, so this is read on the hot path. The rows are fetched once per
 * request and held; nothing in a single request adds a role and then asks
 * whether it exists, except `create()`, which busts the cache itself.
 */
class StaffRole
{
    /** Keys that cannot be taken by a custom role — reserved elsewhere in the code. */
    private const RESERVED = [
        // The template's own admin vocabulary, used by AdminMiddleware for
        // `user_type = 'admin'` logins. A custom role colliding with one of
        // these would be read as a template role in one branch of the
        // middleware and an the business role in the other.
        'owner', 'accountant', 'store_keeper', 'hr', 'sales',
        // Retired the business roles. Rows in `staff_role_modules` still carry these
        // keys from migration 113's seed, so reusing the name would silently
        // adopt a permission set nobody chose in this screen.
        'executive_manager', 'report_manager',
    ];

    /** @var array<string,string>|null role_key => label, custom only. Per-request. */
    private static ?array $custom = null;

    /** Built-in role keys, in the order the code declares them. */
    public static function builtInKeys(): array
    {
        return Mptv::STAFF_ROLES;
    }

    /** @return array<string,string> role_key => label, custom roles only. */
    public static function custom(): array
    {
        if (self::$custom !== null) {
            return self::$custom;
        }

        // Behind a try: this is called from the middleware on every request, so
        // reaching a server where migration 185 has not run yet must degrade to
        // "no custom roles" rather than 500 every staff login.
        try {
            $rows = Database::fetchAll(
                'SELECT role_key, label FROM staff_roles WHERE tenant_id = ? ORDER BY label ASC',
                [Database::tenantId()]
            );
        } catch (\Throwable $e) {
            error_log('[StaffRole] staff_roles unavailable, custom roles disabled: ' . $e->getMessage());
            return self::$custom = [];
        }

        $out = [];
        foreach ($rows as $row) {
            $key = strtolower(trim((string)$row['role_key']));
            // A row whose key collides with a built-in is ignored rather than
            // allowed to rename it. The built-in list is what TICKET_ACTIONS and
            // the /tech portal read, and a stored label must never be able to
            // change what one of those keys means.
            if ($key === '' || in_array($key, Mptv::STAFF_ROLES, true)) {
                continue;
            }
            $out[$key] = (string)$row['label'];
        }

        return self::$custom = $out;
    }

    /** Forget the cached rows — called after any write. */
    public static function flush(): void
    {
        self::$custom = null;
    }

    /** Every role key that may sit on `employees.staff_role`, built-ins first. */
    public static function allKeys(): array
    {
        return array_merge(self::builtInKeys(), array_keys(self::custom()));
    }

    /** @return array<string,string> role_key => label for every role, built-ins first. */
    public static function labels(): array
    {
        $out = [];
        foreach (self::builtInKeys() as $key) {
            $out[$key] = Mptv::STAFF_ROLE_LABELS[$key] ?? ucwords(str_replace('_', ' ', $key));
        }
        return $out + self::custom();
    }

    public static function isCustom(?string $role): bool
    {
        return $role !== null && isset(self::custom()[strtolower(trim($role))]);
    }

    /** True for a built-in or a custom role. The one check every validator makes. */
    public static function isValid(?string $role): bool
    {
        $role = strtolower(trim((string)$role));
        return $role !== '' && in_array($role, self::allKeys(), true);
    }

    /**
     * The label for a custom role, or null. Built-ins answer from
     * `Mptv::STAFF_ROLE_LABELS`, which is where every existing caller looks.
     */
    public static function customLabel(?string $role): ?string
    {
        return self::custom()[strtolower(trim((string)$role))] ?? null;
    }

    /**
     * A role key from what the owner typed.
     *
     * Lowercase, underscores, nothing else — the key ends up in URLs
     * (/admin/staff-access/roles/{role}), in a VARCHAR(40) column, and in
     * comparisons all over the codebase that were written against keys of
     * exactly this shape. "QC Auditor" becomes `qc_auditor`; the label keeps
     * the capitals, so nobody has to look at the key.
     */
    public static function slug(string $label): string
    {
        $slug = strtolower(trim($label));
        $slug = preg_replace('/[^a-z0-9]+/', '_', $slug) ?? '';
        $slug = trim($slug, '_');
        return substr($slug, 0, 40);
    }

    /** Is this key free to take? Built-ins, reserved names and existing rows are not. */
    public static function isKeyAvailable(string $key): bool
    {
        return $key !== ''
            && !in_array($key, Mptv::STAFF_ROLES, true)
            && !in_array($key, self::RESERVED, true)
            && !isset(self::custom()[$key]);
    }

    /**
     * Add a role. Returns its key.
     *
     * No permissions are granted here, and that is the point — see migration
     * 185. A role created from a dropdown that arrived holding access would be
     * a way to grant permissions by typing a name.
     */
    public static function create(string $label, ?int $userId = null): string
    {
        $label = trim(preg_replace('/\s+/', ' ', $label) ?? '');
        $key   = self::slug($label);

        Database::execute(
            'INSERT INTO staff_roles (tenant_id, role_key, label, created_by) VALUES (?, ?, ?, ?)',
            [Database::tenantId(), $key, $label, $userId]
        );
        self::flush();

        return $key;
    }

    /** How many active staff hold this role — what stops a role in use being deleted. */
    public static function usageCount(string $key): int
    {
        return Database::count(
            // Aliased `cnt` — Database::count() reads that key and nothing else,
            // so an unaliased COUNT(*) silently answers 0, which here would read
            // as "nobody holds this role" and let it be deleted out from under
            // the staff who do.
            'SELECT COUNT(*) AS cnt FROM employees WHERE tenant_id = ? AND staff_role = ?',
            [Database::tenantId(), $key]
        );
    }

    /**
     * Remove a custom role and the module grants that hang off it.
     *
     * Both, in one transaction. Leaving the grants behind would mean a role
     * recreated under the same name silently inherits the access the deleted
     * one had — the exact surprise `RESERVED` exists to prevent for the retired
     * built-ins.
     */
    public static function remove(string $key): void
    {
        Database::beginTransaction();
        try {
            Database::execute(
                'DELETE FROM staff_role_modules WHERE tenant_id = ? AND staff_role = ?',
                [Database::tenantId(), $key]
            );
            Database::execute(
                'DELETE FROM staff_roles WHERE tenant_id = ? AND role_key = ?',
                [Database::tenantId(), $key]
            );
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            throw $e;
        }
        self::flush();
    }
}
