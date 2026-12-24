<?php
declare(strict_types=1);

/** Login accounts. */
class User
{
    public static function findForLogin(?string $email, ?string $phone): ?array
    {
        if ($email !== null && $email !== '') {
            return Database::fetch('SELECT * FROM users WHERE email = ? LIMIT 1', [strtolower(trim($email))]);
        }
        $digits = Phone::normalise((string)$phone);
        return $digits === '' ? null : Database::fetch('SELECT * FROM users WHERE phone = ? LIMIT 1', [$digits]);
    }

    public static function findById(int $id): ?array
    {
        return Database::fetch(
            'SELECT user_id, name, email, phone, role, all_locations, pos_allowed, approver_level, is_active, last_login_at
               FROM users WHERE user_id = ? LIMIT 1',
            [$id]
        );
    }

    public static function verifyPassword(string $plain, string $hash): bool
    {
        return $hash !== '' && password_verify($plain, $hash);
    }

    public static function hashPassword(string $plain): string
    {
        return password_hash($plain, PASSWORD_BCRYPT, ['cost' => BCRYPT_COST]);
    }

    public static function updatePassword(int $userId, string $plain): void
    {
        Database::execute('UPDATE users SET password_hash = ? WHERE user_id = ?', [self::hashPassword($plain), $userId]);
    }

    /** Password policy shared by change-password and the Users page. */
    public static function passwordProblem(string $plain): ?string
    {
        if (mb_strlen($plain) < 8) return 'Password must be at least 8 characters';
        if (mb_strlen($plain) > 128) return 'Password is too long';
        if (!preg_match('/[A-Za-z]/', $plain) || !preg_match('/\d/', $plain)) return 'Password must contain letters and numbers';
        return null;
    }

    /** What the browser is told about the signed-in user. Never the hash. */
    public static function profile(array $user): array
    {
        $role = (string)$user['role'];
        $all = (int)($user['all_locations'] ?? 0) === 1;
        $locations = Database::fetchAll(
            $all
                ? "SELECT id, code, name, type, pos_enabled FROM locations WHERE is_active = 1 AND type <> 'online' ORDER BY FIELD(type,'warehouse','shop','stall','unit'), name"
                : 'SELECT l.id, l.code, l.name, l.type, l.pos_enabled FROM user_locations ul JOIN locations l ON l.id = ul.location_id
                    WHERE ul.user_id = ? AND l.is_active = 1 ORDER BY l.name',
            $all ? [] : [(int)$user['user_id']]
        );
        return [
            'user_id'        => (int)$user['user_id'],
            'name'           => (string)$user['name'],
            'email'          => $user['email'] ?? null,
            'phone'          => $user['phone'] ?? null,
            'role'           => $role,
            'role_label'     => Permission::ROLES[$role] ?? $role,
            'all_locations'  => $all,
            'pos_allowed'    => (int)($user['pos_allowed'] ?? 0) === 1,
            'approver_level' => (int)($user['approver_level'] ?? 0),
            'locations'      => array_map(fn($l) => [
                'id' => (int)$l['id'], 'code' => $l['code'], 'name' => $l['name'], 'type' => $l['type'], 'pos_enabled' => (bool)$l['pos_enabled'],
            ], $locations),
            'permissions'    => Permission::forRole($role),
        ];
    }
}
