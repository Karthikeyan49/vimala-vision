<?php
declare(strict_types=1);

/**
 * Attendance: four punches a day, each only at the office. In the morning, out and back for lunch, and out in the
 * evening. Between the first and the last one the phone sends where it is; outside of them it never does.
 */
final class Punches
{
    public const PUNCHES = ['in' => 'check_in', 'lunch_out' => 'lunch_out', 'lunch_in' => 'lunch_in', 'out' => 'check_out'];
    public const WORDS = ['in' => 'Morning in', 'lunch_out' => 'Lunch out', 'lunch_in' => 'Lunch in', 'out' => 'Evening out'];
    /** A phone that knows its place only this badly could be anywhere. */
    private const WORST_ACCURACY_M = 150;

    public static function offices(): array
    {
        return array_map(static fn(array $b): array => ['id' => (int)$b['id'], 'name' => $b['name'], 'latitude' => (float)$b['latitude'], 'longitude' => (float)$b['longitude'], 'radius_m' => (int)$b['radius_m'], 'status' => $b['status']], Database::fetchAll("SELECT * FROM attendance_boundaries WHERE tenant_id = ? AND status = 'active' ORDER BY id", [Vv::tenant()]));
    }

    public static function row(int $employeeId, ?string $day = null): ?array
    {
        return Database::fetch('SELECT * FROM hr_attendance WHERE tenant_id = ? AND employee_id = ? AND date = ?', [Vv::tenant(), $employeeId, $day ?? date('Y-m-d')]) ?: null;
    }

    /** Which punches can be made now, the usual one first. */
    public static function next(?array $a): array
    {
        if (!$a || !$a['check_in']) return ['in'];
        if ($a['check_out']) return [];
        if (!$a['lunch_out']) return ['lunch_out', 'out'];
        return $a['lunch_in'] ? ['out'] : ['lunch_in'];
    }

    /** At work now: between the morning and the evening punch of today. */
    public static function working(int $employeeId): bool
    {
        $a = self::row($employeeId);
        return $a !== null && $a['check_in'] !== null && $a['check_out'] === null;
    }

    /** @return array{0:?array,1:int} the nearest office, and how far away it is in metres */
    public static function nearest(float $lat, float $lng): array
    {
        $best = null; $far = PHP_INT_MAX;
        foreach (self::offices() as $o) { $m = (int)round(Mptv::distanceKm($lat, $lng, $o['latitude'], $o['longitude']) * 1000); if ($m < $far) { $far = $m; $best = $o; } }
        return [$best, $far];
    }

    public static function punch(Request $r, int $employeeId, string $kind, array $b): array
    {
        [$lat, $lng] = Vv::latLng($b);
        if ($lat === null) Response::error('Switch on location on this phone, then try again', 422);
        if (!self::offices()) Response::error('The office location is not set yet. Tell the office.', 409);
        $acc = is_numeric($b['accuracy'] ?? null) ? (float)$b['accuracy'] : 0;
        if ($acc > self::WORST_ACCURACY_M) Response::error('The phone does not know its place well enough yet. Step outside for a moment and try again.', 422);
        [$office, $far] = self::nearest($lat, $lng);
        if ($far > $office['radius_m']) Response::error('You are ' . ($far >= 1000 ? round($far / 1000, 1) . ' km' : "$far m") . " from {$office['name']}. Attendance is taken only there.", 409);
        return Vv::save(function () use ($r, $employeeId, $kind, $lat, $lng, $office): array {
            $day = date('Y-m-d'); $now = date('Y-m-d H:i:s');
            Database::execute("INSERT INTO hr_attendance (tenant_id, employee_id, date, status, source) VALUES (?, ?, ?, 'present', 'phone') ON DUPLICATE KEY UPDATE employee_id = VALUES(employee_id)", [Vv::tenant(), $employeeId, $day]);
            $a = Database::fetch('SELECT * FROM hr_attendance WHERE tenant_id = ? AND employee_id = ? AND date = ? FOR UPDATE', [Vv::tenant(), $employeeId, $day]);
            if (!in_array($kind, self::next($a), true)) Response::error($a[self::PUNCHES[$kind]] ? self::WORDS[$kind] . ' is saved already' : 'Do ' . self::WORDS[self::next($a)[0] ?? 'in'] . ' first', 409);
            $col = self::PUNCHES[$kind]; $place = str_starts_with($kind, 'lunch') ? $kind : $col;
            $a[$col] = $now;
            Database::update('hr_attendance', [$col => $now, "{$place}_lat" => $lat, "{$place}_lng" => $lng, 'status' => 'present', 'boundary_name' => $office['name']] + self::sums($a), ['id' => (int)$a['id']]);
            return self::row($employeeId);
        });
    }

    /** The working day of Settings, Business, in minutes after midnight. */
    public static function rules(): array { return ['start' => (int)Vv::setting('punch_in_time', '570'), 'grace' => (int)Vv::setting('late_grace_minutes', '0'), 'end' => (int)Vv::setting('punch_out_time', '1170'), 'lunch' => (int)Vv::setting('lunch_minutes', '60')]; }

    /** Late, lunch over the limit, and hours, from the punches there are. */
    public static function sums(array $a, ?array $rules = null): array
    {
        ['start' => $start, 'grace' => $grace, 'end' => $end, 'lunch' => $lunch] = $rules ?? self::rules();
        $min = static fn(?string $t): ?int => $t ? (int)date('G', strtotime($t)) * 60 + (int)date('i', strtotime($t)) : null;
        $in = $min($a['check_in'] ?? null); $out = $min($a['check_out'] ?? null); $lo = $min($a['lunch_out'] ?? null); $li = $min($a['lunch_in'] ?? null);
        $late = $in === null ? 0 : $in - $start; $took = $lo !== null && $li !== null ? $li - $lo : 0;
        return ['late_minutes' => $late > $grace ? $late : 0, 'lunch_over' => max(0, $took - $lunch), 'early_minutes' => $out === null ? 0 : max(0, $end - $out), 'hours_worked' => $in !== null && $out !== null ? round(max(0, $out - $in - $took) / 60, 2) : null];
    }

    /** One day of one person, as the phone and the office show it. */
    public static function format(?array $a): array
    {
        $out = ['late' => (int)($a['late_minutes'] ?? 0), 'lunch_over' => (int)($a['lunch_over'] ?? 0), 'early' => (int)($a['early_minutes'] ?? 0), 'hours' => isset($a['hours_worked']) ? (float)$a['hours_worked'] : null, 'note' => (string)($a['note'] ?? ''), 'source' => (string)($a['source'] ?? '')];
        foreach (self::PUNCHES as $k => $col) $out[$k] = $a[$col] ?? null;
        return $out;
    }
}
