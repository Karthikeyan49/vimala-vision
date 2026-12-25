<?php
declare(strict_types=1);

/**
 * A connection is one RailWire, BSNL, TIC or TCCL line of a customer. Everything about its state, its plan dates and
 * the customer it belongs to is decided here, so every screen says the same.
 */
final class Connections
{
    /** "Ending soon": the plan ends today or in the next 3 days. */
    public const ENDING_DAYS = 3;
    /** Inactive: 3 months after the plan's END date, so somebody who paid for 12 months is never inactive early. */
    public const INACTIVE_MONTHS = 3;

    public const STATES = ['pending', 'active', 'ending', 'expired', 'inactive', 'no_plan', 'disconnected'];

    /** Rows that are really there: `removed` is what an undone upload leaves behind. */
    public const REAL = "('pending','active','disconnected')";

    /** The state of a connection as SQL. $k is the table's alias. */
    public static function stateSql(string $k = 'k'): string
    {
        return "(CASE WHEN $k.status = 'pending' THEN 'pending'
                      WHEN $k.status = 'disconnected' THEN 'disconnected'
                      WHEN $k.plan_end IS NULL THEN 'no_plan'
                      WHEN CURDATE() >= DATE_ADD($k.plan_end, INTERVAL " . self::INACTIVE_MONTHS . " MONTH) THEN 'inactive'
                      WHEN $k.plan_end < CURDATE() THEN 'expired'
                      WHEN $k.plan_end <= DATE_ADD(CURDATE(), INTERVAL " . self::ENDING_DAYS . " DAY) THEN 'ending'
                      ELSE 'active' END)";
    }

    /** The same rule in PHP. */
    public static function state(string $status, ?string $planEnd, ?string $today = null): string
    {
        $today ??= date('Y-m-d');
        if ($status === 'pending' || $status === 'disconnected') return $status;
        if (!$planEnd) return 'no_plan';
        if ($today >= Vv::addMonths($planEnd, self::INACTIVE_MONTHS)) return 'inactive';
        if ($planEnd < $today) return 'expired';
        return $planEnd <= Vv::addDays($today, self::ENDING_DAYS) ? 'ending' : 'active';
    }

    /**
     * The next paid period. A running plan continues from the day after it ends; an expired one starts on the day it is
     * recharged. `$carried`: the customer was given the month and pays later, so the periods stay in one line.
     * @return array{0:string,1:string} first and last day
     */
    public static function nextPeriod(?string $planEnd, int $months, ?string $on = null, bool $carried = false): array
    {
        $on ??= date('Y-m-d');
        $start = $planEnd !== null && ($planEnd >= $on || $carried) ? Vv::addDays($planEnd, 1) : $on;
        return [$start, Vv::addDays(Vv::addMonths($start, max(1, $months)), -1)];
    }

    /** A MAC as A0:B1:C2:D3:E4:F5. Refuses anything that is not 12 letters and numbers. */
    public static function mac(array $b, string $key = 'mac', bool $required = false): string
    {
        $raw = Vv::text($b, $key, 'MAC', 40, $required);
        if ($raw === '') return '';
        $hex = self::macHex($raw);
        if ($hex === null) Vv::fail($key, 'A MAC has 12 numbers and letters A to F, like A0:B1:C2:D3:E4:F5');
        return implode(':', str_split($hex, 2));
    }

    public static function macHex(string $raw): ?string
    {
        $hex = strtoupper(preg_replace('/[\s:.\-]/', '', $raw) ?? '');
        return preg_match('/^[0-9A-F]{12}$/', $hex) ? $hex : null;
    }

    /** User IDs are compared without spaces and in one case, so "abc 12" and "ABC12" are one customer. */
    public static function ref(string $raw): string { return strtoupper(preg_replace('/\s+/', '', trim($raw)) ?? ''); }

    // ── Reading ───────────────────────────────────────────────────────────────

    public static function format(array $k): array
    {
        return [
            'id'              => (int)$k['id'],
            'customer_id'     => (int)$k['customer_id'],
            'service'         => $k['service'],
            'user_ref'        => $k['user_ref'],
            'plan_id'         => $k['plan_id'] !== null ? (int)$k['plan_id'] : null,
            'plan_name'       => $k['plan_name'],
            'amount'          => (float)$k['amount'],
            'months'          => (int)$k['months'],
            'plan_start'      => $k['plan_start'],
            'plan_end'        => $k['plan_end'],
            'status'          => $k['status'],
            'state'           => $k['state'] ?? self::state($k['status'], $k['plan_end']),
            'address'         => $k['address'],
            'hub_id'          => $k['hub_id'] !== null ? (int)$k['hub_id'] : null,
            'hub_name'        => $k['hub_name'] ?? null,
            'latitude'        => $k['latitude'] !== null ? (float)$k['latitude'] : null,
            'longitude'       => $k['longitude'] !== null ? (float)$k['longitude'] : null,
            'technology'      => $k['technology'],
            'make'            => $k['make'],
            'mac'             => $k['mac'],
            'power_level'     => $k['power_level'],
            'connected_on'    => $k['connected_on'],
            'disconnect_on'   => $k['disconnect_on'],
            'disconnected_on' => $k['disconnected_on'],
        ];
    }

    public static function of(int $customerId): array
    {
        return array_map([self::class, 'format'], Database::fetchAll(
            'SELECT k.*, h.name AS hub_name, ' . self::stateSql() . " AS state
               FROM customer_connections k LEFT JOIN hubs h ON h.id = k.hub_id
              WHERE k.customer_id = ? AND k.tenant_id = ? AND k.status IN " . self::REAL . "
              ORDER BY FIELD(k.status, 'active', 'pending', 'disconnected'), k.id",
            [$customerId, Vv::tenant()]
        ));
    }

    public static function one(int $id): array
    {
        $k = Database::fetch(
            'SELECT k.*, h.name AS hub_name, c.name AS customer_name, c.phone AS customer_phone, c.customer_code, ' . self::stateSql() . " AS state
               FROM customer_connections k JOIN customers c ON c.id = k.customer_id LEFT JOIN hubs h ON h.id = k.hub_id
              WHERE k.id = ? AND k.tenant_id = ? AND k.status IN " . self::REAL,
            [$id, Vv::tenant()]
        );
        if (!$k) Response::error('Connection not found', 404);
        return self::format($k) + ['customer_name' => $k['customer_name'], 'customer_phone' => $k['customer_phone'], 'customer_code' => $k['customer_code']];
    }

    // ── Writing ───────────────────────────────────────────────────────────────

    /**
     * Reads and checks the connection part of a form. `$old` is the saved row when editing.
     * A map location is not needed here: it is required when an installation is finished.
     */
    public static function read(array $b, ?array $old = null, bool $needRef = true): array
    {
        $service = Vv::oneOf($b, 'service', 'the service', Vv::SERVICES, $old['service'] ?? null);
        $refName = $service === 'BSNL' ? 'Landline number' : 'User ID';
        $ref     = self::ref(Vv::text($b, 'user_ref', $refName, 80, $needRef));
        if ($ref !== '') self::assertFree($service, $ref, (int)($old['id'] ?? 0), $refName);

        $planId = Vv::id($b, 'plan_id', 'a plan');
        $plan   = $planId ? Vv::find('mptv_recharge_plans', $planId, 'Plan') : null;
        if ($plan && $plan['service'] !== '' && $plan['service'] !== $service) Vv::fail('plan_id', "That plan is for {$plan['service']}");
        $amount = ($b['amount'] ?? '') === '' ? (float)($plan['amount'] ?? 0) : Vv::money($b, 'amount', 'Amount');
        $months = ($b['months'] ?? '') === '' ? (int)($plan['months'] ?? 1) : (int)Vv::number($b, 'months', 'Months', 1, 36);

        $start = Vv::date($b, 'plan_start', 'Plan start');
        $end   = Vv::date($b, 'plan_end', 'Plan end');
        if ($start && $end && $end < $start) Vv::fail('plan_end', 'Plan end cannot be before plan start');

        $hubId = Vv::id($b, 'hub_id', 'an area');
        if ($hubId) Vv::find('hubs', $hubId, 'Area');
        [$lat, $lng] = Vv::latLng($b);

        return [
            'service'      => $service,
            'user_ref'     => $ref === '' ? null : $ref,
            'plan_id'      => $planId,
            'plan_name'    => $plan['name'] ?? Vv::text($b, 'plan_name', 'Plan', 150),
            'amount'       => $amount,
            'months'       => $months,
            'plan_start'   => $start,
            'plan_end'     => $end,
            'address'      => Vv::text($b, 'address', 'Installation address', 500),
            'hub_id'       => $hubId,
            'latitude'     => $lat,
            'longitude'    => $lng,
            'technology'   => Vv::oneOf($b, 'technology', 'EPON or GPON', ['EPON', 'GPON', ''], ''),
            'make'         => Vv::text($b, 'make', 'Make', 80),
            'mac'          => self::mac($b),
            'power_level'  => Vv::text($b, 'power_level', 'Power level', 20),
            'connected_on' => Vv::date($b, 'connected_on', 'Connected on'),
        ];
    }

    private static function assertFree(string $service, string $ref, int $exceptId, string $refName): void
    {
        $other = Database::fetch(
            'SELECT k.id, k.status, c.name FROM customer_connections k JOIN customers c ON c.id = k.customer_id
              WHERE k.tenant_id = ? AND k.service = ? AND k.user_ref = ? AND k.id <> ? LIMIT 1',
            [Vv::tenant(), $service, $ref, $exceptId]
        );
        if ($other) Vv::fail('user_ref', "$refName $ref is already saved for {$other['name']}");
    }

    public static function note(int $customerId, ?int $connectionId, string $kind, string $note, string $by, mixed $old = null, mixed $new = null): void
    {
        Database::insert('connection_history', [
            'tenant_id' => Vv::tenant(), 'customer_id' => $customerId, 'connection_id' => $connectionId, 'kind' => $kind,
            'note' => mb_substr($note, 0, 500), 'old_value' => $old === null ? null : (is_string($old) ? $old : json_encode($old, JSON_UNESCAPED_UNICODE)),
            'new_value' => $new === null ? null : (is_string($new) ? $new : json_encode($new, JSON_UNESCAPED_UNICODE)), 'done_by' => mb_substr($by, 0, 120),
        ]);
    }

    /**
     * The customer record repeats the address, area, map location and service of the customer's main connection, because
     * bills, sales and the area pages read them from there. Called after every change to a connection.
     */
    public static function syncCustomer(int $customerId): void
    {
        $k = Database::fetch(
            "SELECT * FROM customer_connections WHERE customer_id = ? AND tenant_id = ? AND status IN " . self::REAL . "
              ORDER BY FIELD(status, 'active', 'pending', 'disconnected'), id LIMIT 1",
            [$customerId, Vv::tenant()]
        );
        if (!$k) return;
        Database::update('customers', [
            'customer_type' => $k['service'], 'code' => (string)$k['user_ref'], 'address' => $k['address'], 'hub_id' => $k['hub_id'],
            'latitude' => $k['latitude'] ?? 0, 'longitude' => $k['longitude'] ?? 0, 'connection_date' => $k['connected_on'],
            'plan_id' => $k['plan_id'], 'recharge_amount' => $k['amount'],
        ], ['id' => $customerId, 'tenant_id' => Vv::tenant()]);
    }
}
