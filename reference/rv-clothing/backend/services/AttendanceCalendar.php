<?php
declare(strict_types=1);

/**
 * What each person's day was — the one place that decides it (attendance register, leave day counts,
 * payroll, reports all read this, so they can never disagree).
 *
 * A day's status is, in order:
 *   na         before the joining date or after the last working day: not employed, neither paid nor absent
 *   <record>   present, absent, half_day, on_leave, holiday, week_off — whatever an attendance row says
 *   holiday    no row, and the business (or the person's location) is closed that day
 *   week_off   no row, and it is the person's weekly off (own day, else the business setting)
 *   upcoming   no row, and the day has not come yet
 *   absent     no row, in the past or today (`recorded` is false: nobody marked it)
 */
final class AttendanceCalendar
{
    public const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    /** Register letters (month grid, Staff app). */
    public const CODES = ['present' => 'P', 'absent' => 'A', 'half_day' => 'HD', 'on_leave' => 'L', 'holiday' => 'H', 'week_off' => 'WO', 'na' => '-', 'upcoming' => ''];

    public static function weeklyOffDefault(): int
    {
        $v = (int)Settings::get('weekly_off_day', '0');
        return $v >= 0 && $v <= 6 ? $v : 0;
    }

    /** "09:30" */
    public static function workStart(): string
    {
        $v = (string)Settings::get('work_start_time', '09:30');
        return preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $v) ? $v : '09:30';
    }

    public static function lateGrace(): int
    {
        return max(0, (int)Settings::get('late_after_minutes', '15'));
    }

    /** The person's work shift (brief v2 P5), or null: the business's start time and the person's shift hours apply. */
    public static function shiftFor(int $staffId): ?array
    {
        $s = Database::fetch('SELECT w.* FROM staff s JOIN work_shifts w ON w.id = s.work_shift_id AND w.is_active = 1 WHERE s.id = ?', [$staffId]);
        return $s ?: null;
    }

    /** Minutes late for a check-in time: 0 up to and including the grace period, else minutes past the work start (the shift's, when the person has one). */
    public static function lateMinutes(string $checkInAt, ?array $shift = null): int
    {
        $ts = strtotime($checkInAt);
        $start = strtotime(substr($checkInAt, 0, 10) . ' ' . ($shift ? substr((string)$shift['start_time'], 0, 5) : self::workStart()) . ':00');
        if ($ts === false || $start === false) return 0;
        $grace = ($shift ? (int)$shift['grace_minutes'] : self::lateGrace()) * 60;
        return $ts > $start + $grace ? (int)floor(($ts - $start) / 60) : 0;
    }

    /**
     * Against a shift: minutes left before its end (early) and worked after it (overtime). A shift ending before it starts runs past midnight.
     * @return array{early:int, overtime:int}
     */
    public static function shiftOut(array $shift, string $checkInAt, string $checkOutAt): array
    {
        $day = substr($checkInAt, 0, 10);
        $start = strtotime($day . ' ' . $shift['start_time']);
        $end = strtotime($day . ' ' . $shift['end_time']);
        if ($end <= $start) $end += 86400;
        $out = strtotime($checkOutAt);
        return ['early' => $out < $end ? (int)floor(($end - $out) / 60) : 0, 'overtime' => $out > $end ? (int)floor(($out - $end) / 60) : 0];
    }

    /** @return string[] every date from..to */
    public static function dates(string $from, string $to): array
    {
        $out = [];
        for ($t = strtotime($from . ' 12:00:00'), $end = strtotime($to . ' 12:00:00'); $t <= $end; $t += 86400) $out[] = date('Y-m-d', $t);
        return $out;
    }

    /** date => [[name, location_id|null], …] */
    public static function holidayMap(string $from, string $to): array
    {
        $map = [];
        foreach (Database::fetchAll('SELECT holiday_date, name, location_id FROM holidays WHERE holiday_date BETWEEN ? AND ? ORDER BY id', [$from, $to]) as $h) {
            $map[$h['holiday_date']][] = [$h['name'], $h['location_id'] === null ? null : (int)$h['location_id']];
        }
        return $map;
    }

    /** The holiday's name for a person at $locationId on $date: a business-wide one, or one for their location. */
    public static function holidayName(array $map, string $date, ?int $locationId): ?string
    {
        foreach ($map[$date] ?? [] as [$name, $loc]) {
            if ($loc === null || $loc === $locationId) return $name;
        }
        return null;
    }

    /** staff_id => date => attendance row (with the leave's type, paid flag and half-day flag). */
    public static function records(array $staffIds, string $from, string $to): array
    {
        if (!$staffIds) return [];
        $rows = Database::fetchAll(
            'SELECT ar.*, lr.req_no AS leave_req_no, lr.half_day AS leave_half, lt.paid AS leave_paid, lt.code AS leave_code, lt.name AS leave_type_name
               FROM attendance_records ar
               LEFT JOIN leave_requests lr ON lr.id = ar.leave_request_id
               LEFT JOIN leave_types lt ON lt.id = lr.leave_type_id
              WHERE ar.work_date BETWEEN ? AND ? AND ar.staff_id IN (' . Database::placeholders($staffIds) . ')',
            array_merge([$from, $to], $staffIds));
        $out = [];
        foreach ($rows as $r) $out[(int)$r['staff_id']][$r['work_date']] = $r;
        return $out;
    }

    /**
     * One person-day.
     * @return array{date:string,status:string,recorded:bool,holiday:?string,record_id:?int,check_in_at:?string,check_out_at:?string,late_minutes:int,early_minutes:int,worked_minutes:int,overtime_minutes:int,source:?string,note:?string,leave_code:?string,leave_req_no:?string,leave_paid:?bool,leave_half:bool}
     */
    public static function cell(array $staff, string $date, ?array $rec, ?string $holiday, string $today, int $defaultOff): array
    {
        $cell = ['date' => $date, 'status' => 'absent', 'recorded' => false, 'holiday' => $holiday, 'record_id' => null, 'check_in_at' => null, 'check_out_at' => null,
            'late_minutes' => 0, 'early_minutes' => 0, 'worked_minutes' => 0, 'overtime_minutes' => 0, 'overtime_status' => 'none', 'overtime_note' => null,
            'source' => null, 'note' => null,
            'leave_code' => null, 'leave_req_no' => null, 'leave_paid' => null, 'leave_half' => false, 'half_worked' => false];
        $joined = $staff['joining_date'] ?? null;
        $left = $staff['exit_date'] ?? null;
        if (($joined && $date < $joined) || ($left && $date > $left)) { $cell['status'] = 'na'; return $cell; }
        if ($rec) {
            $cell['status'] = (string)$rec['status'];
            $cell['recorded'] = true;
            $cell['record_id'] = (int)$rec['id'];
            $cell['check_in_at'] = $rec['check_in_at'];
            $cell['check_out_at'] = $rec['check_out_at'];
            $cell['late_minutes'] = (int)$rec['late_minutes'];
            $cell['early_minutes'] = (int)($rec['early_minutes'] ?? 0);
            $cell['worked_minutes'] = (int)$rec['worked_minutes'];
            $cell['overtime_minutes'] = (int)$rec['overtime_minutes'];
            $rawOtStatus = (string)($rec['overtime_status'] ?? 'none');
            $cell['overtime_status'] = ($cell['overtime_minutes'] > 0 && ($rawOtStatus === '' || $rawOtStatus === 'none')) ? 'approved' : $rawOtStatus;
            $cell['overtime_note'] = $rec['overtime_note'] ?? null;
            $cell['source'] = $rec['source'];
            $cell['note'] = $rec['note'];
            if ($rec['status'] === 'on_leave') {
                $cell['leave_code'] = $rec['leave_code'] ?? null;
                $cell['leave_req_no'] = $rec['leave_req_no'] ?? null;
                $cell['leave_paid'] = isset($rec['leave_paid']) ? (bool)(int)$rec['leave_paid'] : null;
                $cell['leave_half'] = !empty($rec['leave_half']);
                $cell['half_worked'] = $cell['leave_half'] && ($rec['check_in_at'] !== null || (int)$rec['worked_minutes'] > 0);
            }
            return $cell;
        }
        if ($holiday !== null) { $cell['status'] = 'holiday'; return $cell; }
        $off = isset($staff['weekly_off_day']) && $staff['weekly_off_day'] !== null ? (int)$staff['weekly_off_day'] : $defaultOff;
        if ((int)date('w', strtotime($date . ' 12:00:00')) === $off) { $cell['status'] = 'week_off'; return $cell; }
        if ($date > $today) { $cell['status'] = 'upcoming'; return $cell; }
        return $cell;
    }

    /**
     * Cells for several people over a range.
     * @param array[] $staffRows rows with id, location_id, joining_date, exit_date, weekly_off_day
     * @return array<int, array<string, array>> staff_id => date => cell
     */
    public static function build(array $staffRows, string $from, string $to): array
    {
        $ids = array_map(fn($s) => (int)$s['id'], $staffRows);
        $records = self::records($ids, $from, $to);
        $holidays = self::holidayMap($from, $to);
        $dates = self::dates($from, $to);
        $today = date('Y-m-d');
        $default = self::weeklyOffDefault();
        $out = [];
        foreach ($staffRows as $s) {
            $loc = $s['location_id'] === null ? null : (int)$s['location_id'];
            foreach ($dates as $d) {
                $out[(int)$s['id']][$d] = self::cell($s, $d, $records[(int)$s['id']][$d] ?? null, self::holidayName($holidays, $d, $loc), $today, $default);
            }
        }
        return $out;
    }

    /** The register letter for a cell, with "!" after P when late and "HL" for a half-day leave. */
    public static function code(array $cell): string
    {
        $s = $cell['status'];
        if ($s === 'on_leave' && $cell['leave_half']) return 'HL';
        $c = self::CODES[$s] ?? '';
        if ($s === 'present' && $cell['late_minutes'] > 0) $c .= '!';
        return $c;
    }

    /** Counts over a set of cells (a person's month): the register's totals. */
    public static function totals(array $cells): array
    {
        $t = ['present' => 0.0, 'half_day' => 0, 'absent' => 0, 'leave' => 0.0, 'week_off' => 0, 'holiday' => 0, 'late' => 0, 'late_minutes' => 0, 'worked_minutes' => 0, 'overtime_minutes' => 0, 'pending_overtime_minutes' => 0, 'not_marked' => 0];
        foreach ($cells as $c) {
            switch ($c['status']) {
                case 'present': $t['present'] += 1; break;
                case 'half_day': $t['half_day']++; break;
                case 'absent': $t['absent']++; if (!$c['recorded']) $t['not_marked']++; break;
                case 'on_leave':
                    $t['leave'] += $c['leave_half'] ? 0.5 : 1;
                    if ($c['leave_half']) {
                        $workedHalf = !empty($c['half_worked']) || ($c['check_in_at'] ?? null) !== null || (int)($c['worked_minutes'] ?? 0) > 0;
                        if ($workedHalf) $t['present'] += 0.5;
                        else $t['absent'] += 0.5;
                    }
                    break;
                case 'week_off': $t['week_off']++; break;
                case 'holiday': $t['holiday']++; break;
            }
            if ($c['late_minutes'] > 0 && in_array($c['status'], ['present', 'half_day'], true)) { $t['late']++; $t['late_minutes'] += $c['late_minutes']; }
            $t['worked_minutes'] += $c['worked_minutes'];
            $otStatus = (string)($c['overtime_status'] ?? 'none');
            if ($c['overtime_minutes'] > 0 && ($otStatus === '' || $otStatus === 'none' || $otStatus === 'approved')) {
                $t['overtime_minutes'] += $c['overtime_minutes'];
            } elseif ($otStatus === 'pending') {
                $t['pending_overtime_minutes'] += $c['overtime_minutes'];
            }
        }
        return $t;
    }

    /** The staff that a manager's register covers: employed that day, in their locations. */
    public static function staffFor(Request $request, string $from, string $to, ?int $locationId = null, string $search = '', ?int $staffId = null): array
    {
        $where = ' WHERE (s.joining_date IS NULL OR s.joining_date <= ?) AND ((s.is_active = 1 AND (s.exit_date IS NULL OR s.exit_date >= ?)) OR (s.is_active = 0 AND s.exit_date IS NOT NULL AND s.exit_date >= ?))';
        $params = [$to, $from, $from];
        $ids = Scope::locations($request->user);
        if ($ids !== null) {
            if (!$ids) { $where .= ' AND s.location_id IS NULL'; }
            else { $where .= ' AND (s.location_id IS NULL OR s.location_id IN (' . Database::placeholders($ids) . '))'; array_push($params, ...$ids); }
        }
        if ($locationId) { $where .= ' AND s.location_id = ?'; $params[] = $locationId; }
        if ($staffId) { $where .= ' AND s.id = ?'; $params[] = $staffId; }
        if ($search !== '') { $where .= ' AND (s.code LIKE ? OR s.name LIKE ? OR s.role_title LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        return Database::fetchAll('SELECT s.id, s.user_id, s.code, s.name, s.role_title, s.department, s.location_id, s.joining_date, s.exit_date, s.weekly_off_day, s.shift_hours, s.is_active, l.name AS location_name
              FROM staff s LEFT JOIN locations l ON l.id = s.location_id' . $where . ' ORDER BY s.name, s.id LIMIT 1000', $params);
    }
}
