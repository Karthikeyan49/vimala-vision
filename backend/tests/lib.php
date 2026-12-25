<?php
declare(strict_types=1);

/** Small helpers for the tests: ask the API as somebody, and check the answer. */
final class T
{
    public static string $base; public static PDO $pdo; public static int $count = 0; public static array $bad = [];
    /** Login name => token, and the staff record of each. */
    public static array $token = []; public static array $staff = [];
    public const PASSWORD = 'Test-Only-2026';

    public static function ok(string $what, bool $ok, mixed $got = null): void
    {
        self::$count++;
        if ($ok) { echo "  ok  $what\n"; return; }
        $g = $got === null ? '' : ' (got ' . mb_substr(is_string($got) ? $got : (string)json_encode($got, JSON_UNESCAPED_UNICODE), 0, 400) . ')';
        self::$bad[] = $what . $g; echo "  BAD $what$g\n";
    }

    public static function same(string $what, mixed $want, mixed $got): void
    {
        // 200 and 200.0 are the same amount: JSON does not keep them apart.
        $plain = static function (mixed $v) use (&$plain): mixed { return is_array($v) ? array_map($plain, $v) : (is_int($v) || is_float($v) ? round((float)$v, 2) : $v); };
        $eq = is_float($want) && is_numeric($got) ? abs($want - (float)$got) < 0.005 : $plain($want) === $plain($got);
        self::ok($what, $eq, ['want' => $want, 'got' => $got]);
    }

    /** One request. @return array{code:int,data:mixed,message:string,errors:array,raw:array} */
    public static function ask(string $who, string $method, string $path, mixed $body = null, array $files = []): array
    {
        $c = curl_init(self::$base . $path);
        $head = ['Accept: application/json'];
        if ($who !== '') $head[] = 'Authorization: Bearer ' . (self::$token[$who] ?? '');
        if ($files) { foreach ($files as $k => [$name, $mime, $bytes]) $body[$k] = new CURLStringFile($bytes, $name, $mime); }
        elseif ($method !== 'GET') { $head[] = 'Content-Type: application/json'; $body = json_encode($body ?? new stdClass()); }
        curl_setopt_array($c, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $head, CURLOPT_TIMEOUT => 20] + ($method === 'GET' ? [] : [CURLOPT_POSTFIELDS => $body]));
        $raw = (string)curl_exec($c); $code = (int)curl_getinfo($c, CURLINFO_RESPONSE_CODE);
        $j = json_decode($raw, true);
        return ['code' => $code, 'data' => $j['data'] ?? null, 'message' => (string)($j['message'] ?? mb_substr($raw, 0, 200)), 'errors' => (array)($j['errors'] ?? []), 'raw' => is_array($j) ? $j : []];
    }

    public static function get(string $who, string $path): mixed { $r = self::ask($who, 'GET', $path); if ($r['code'] !== 200) self::ok("GET $path as $who", false, $r['code'] . ' ' . $r['message']); return $r['data']; }

    /** A save that must work; gives back what the server saved. */
    public static function save(string $who, string $path, array $body = [], string $method = 'POST'): mixed
    {
        $r = self::ask($who, $method, $path, $body);
        if ($r['code'] < 200 || $r['code'] > 299) { self::ok("$method $path as $who", false, $r['code'] . ' ' . $r['message']); throw new RuntimeException("$method $path: {$r['code']} {$r['message']}"); }
        return $r['data'];
    }

    /** A save that must be refused, with its reason. */
    public static function refused(string $what, string $who, string $path, array $body, int $code, string $words = '', string $method = 'POST'): array
    {
        $r = self::ask($who, $method, $path, $body);
        self::ok($what, $r['code'] === $code && ($words === '' || stripos($r['message'], $words) !== false), $r['code'] . ' ' . $r['message']);
        return $r;
    }

    public static function one(string $sql, array $p = []): mixed { $s = self::$pdo->prepare($sql); $s->execute($p); return $s->fetchColumn(); }
    public static function row(string $sql, array $p = []): array { $s = self::$pdo->prepare($sql); $s->execute($p); return $s->fetch() ?: []; }
    public static function sql(string $sql, array $p = []): void { self::$pdo->prepare($sql)->execute($p); }
    public static function day(int $n): string { return date('Y-m-d', strtotime(($n >= 0 ? '+' : '') . "$n days")); }

    /** A small real picture, different every time. */
    public static function photo(): array
    {
        $i = imagecreatetruecolor(320, 240); imagefilledrectangle($i, 0, 0, 320, 240, imagecolorallocate($i, random_int(0, 255), random_int(0, 255), random_int(0, 255)));
        ob_start(); imagejpeg($i, null, 80); return ['photo.jpg', 'image/jpeg', (string)ob_get_clean()];
    }

    public static function login(string $who, string $id): void
    {
        $r = self::ask('', 'POST', '/auth/login', [str_contains($id, '@') ? 'email' : 'phone' => $id, 'password' => self::PASSWORD]);
        self::$token[$who] = $r['data']['token'] ?? $r['data']['access_token'] ?? '';
        if (self::$token[$who] === '') throw new RuntimeException("no login for $who: {$r['message']}");
    }

    /** The owner and one login of each role; three technicians. */
    public static function people(): void
    {
        self::sql("INSERT INTO users (name, email, phone, password_hash, user_type, tenant_id) VALUES ('Owner Test', 'owner@example.com', '9000000001', ?, 'admin', 1)", [password_hash(self::PASSWORD, PASSWORD_BCRYPT, ['cost' => 4])]);
        self::login('owner', 'owner@example.com');
        foreach (['office' => 'office', 'store' => 'store', 'accounts' => 'accounts', 'tech1' => 'field_technician', 'tech2' => 'field_technician', 'tech3' => 'field_technician'] as $who => $role) {
            $n = 9000000010 + count(self::$staff);
            $e = self::save('owner', '/admin/employees', ['name' => ucfirst($who) . ' Test', 'phone' => (string)$n, 'staff_role' => $role]);
            self::$staff[$who] = (int)$e['id'];
            self::save('owner', '/admin/staff-access', ['employee_id' => $e['id'], 'staff_role' => $role, 'phone' => (string)$n, 'password' => self::PASSWORD]);
            self::login($who, (string)$n);
        }
    }

    private static int $n = 0;
    /** A made-up customer with one connection. Person and connection fields may be given together. */
    public static function customer(array $more = []): array
    {
        $n = ++self::$n;
        $person = array_intersect_key($more, ['name' => 1, 'phone' => 1, 'phone2' => 1, 'email' => 1, 'permanent_address' => 1]) + ['name' => "Customer $n", 'phone' => (string)(9100000000 + $n)];
        return self::save('office', '/admin/customers', $person + ['confirm' => true, 'connection' => array_diff_key($more, $person) + ['service' => 'RailWire', 'user_ref' => "TEST$n", 'address' => "$n Test Street"]]);
    }
}
