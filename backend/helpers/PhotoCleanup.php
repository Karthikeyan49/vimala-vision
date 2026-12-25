<?php
declare(strict_types=1);

/**
 * Removes old job photos to make room. Only photos of tickets (issue, power, other), and only those taken before the
 * day. Bill photos, staff documents and everything else are never looked at. The ticket, its history and the row of
 * the photo stay: the row says when it was taken and by whom, and that it was removed.
 */
final class PhotoCleanup
{
    /** Job photos and nothing else. */
    private const JOB_PHOTOS = "a.tenant_id = ? AND a.entity_type = 'ticket' AND a.category IN ('issue_photo','power_photo','other_photo') AND a.file_path <> '' AND a.storage_disk = 'local'";

    /** Photos taken before this day are older than so many months. Six months before 31 August is 28 February. */
    public static function before(int $months): string { return Vv::addMonths(date('Y-m-d'), -$months); }

    /** @return array{photos:int,bytes:int,tickets:int} */
    public static function count(string $before): array
    {
        $x = Database::fetch('SELECT COUNT(*) AS n, COALESCE(SUM(a.size_bytes), 0) AS b, COUNT(DISTINCT a.entity_id) AS t FROM attachments a WHERE ' . self::JOB_PHOTOS . ' AND a.created_at < ?', [Vv::tenant(), $before]);
        return ['photos' => (int)$x['n'], 'bytes' => (int)$x['b'], 'tickets' => (int)$x['t']];
    }

    /** The same by month, the oldest first: one download for each. */
    public static function months(string $before): array
    {
        return array_map(static fn($x) => ['month' => $x['m'], 'photos' => (int)$x['n'], 'bytes' => (int)$x['b']], Database::fetchAll(
            "SELECT DATE_FORMAT(a.created_at, '%Y-%m') AS m, COUNT(*) AS n, COALESCE(SUM(a.size_bytes), 0) AS b FROM attachments a WHERE " . self::JOB_PHOTOS . ' AND a.created_at < ? GROUP BY m ORDER BY m', [Vv::tenant(), $before]));
    }

    private static function rows(string $before, ?string $month = null): array
    {
        return Database::fetchAll('SELECT a.attachment_id, a.entity_id, a.category, a.file_path, a.size_bytes, a.created_at, t.ticket_number FROM attachments a LEFT JOIN tickets t ON t.id = a.entity_id WHERE ' . self::JOB_PHOTOS . ' AND a.created_at < ?'
            . ($month ? " AND DATE_FORMAT(a.created_at, '%Y-%m') = ?" : '') . ' ORDER BY a.created_at, a.attachment_id', $month ? [Vv::tenant(), $before, $month] : [Vv::tenant(), $before]);
    }

    /** Sends the photos of one month as a .zip while reading them, so no second copy is made on the full disk. */
    public static function download(string $before, string $month): never
    {
        $rows = self::rows($before, $month);
        if (!$rows) Response::error('There are no photos of that month', 404);
        while (ob_get_level() > 0) ob_end_clean();
        @set_time_limit(0);
        header_remove('Content-Type'); header('Content-Type: application/zip'); header("Content-Disposition: attachment; filename=\"job-photos-$month.zip\""); header('Cache-Control: private, no-store'); header('X-Content-Type-Options: nosniff');
        $at = 0; $list = ''; $n = 0; $put = static function (string $s) use (&$at): void { echo $s; $at += strlen($s); };
        foreach ($rows as $a) {
            $file = FileStore::resolveLocalPath($a['file_path']);
            if (!$file) continue;
            $name = preg_replace('/[^A-Za-z0-9-]/', '', (string)($a['ticket_number'] ?: 'ticket-' . $a['entity_id'])) . '/' . str_replace('_photo', '', $a['category']) . '-' . date('d-m-Y', strtotime($a['created_at'])) . "-{$a['attachment_id']}." . (pathinfo($file, PATHINFO_EXTENSION) ?: 'jpg');
            $bytes = (string)file_get_contents($file); $size = strlen($bytes); $crc = crc32($bytes); $t = getdate(strtotime($a['created_at']));
            $time = ($t['hours'] << 11) | ($t['minutes'] << 5) | ($t['seconds'] >> 1); $day = (($t['year'] - 1980) << 9) | ($t['mon'] << 5) | $t['mday'];
            // Photos do not get smaller by packing: they are stored as they are.
            $head = pack('vvvvvVVVvv', 20, 0, 0, $time, $day, $crc, $size, $size, strlen($name), 0);
            $list .= "PK\x01\x02" . pack('v', 20) . $head . pack('vvvVV', 0, 0, 0, 0, $at) . $name;
            $put("PK\x03\x04" . $head . $name); $put($bytes); $n++; flush();
        }
        $start = $at; $put($list); $put("PK\x05\x06" . pack('vvvvVVv', 0, 0, $n, $n, strlen($list), $start, 0));
        exit;
    }

    /** Takes the files away. The row keeps its date and an empty path: "removed in a photo clean-up". */
    public static function run(Request $r, string $before): array
    {
        @set_time_limit(0); ignore_user_abort(true); $photos = 0; $bytes = 0;
        foreach (self::rows($before) as $a) {
            // The row first: a photo that cannot be opened must never look as if it were there.
            Database::update('attachments', ['file_path' => ''], ['attachment_id' => (int)$a['attachment_id'], 'tenant_id' => Vv::tenant()]);
            FileStore::deleteLocal($a['file_path']);
            if (FileStore::resolveLocalPath($a['file_path']) !== null) { Database::update('attachments', ['file_path' => $a['file_path']], ['attachment_id' => (int)$a['attachment_id'], 'tenant_id' => Vv::tenant()]); continue; }
            $photos++; $bytes += (int)$a['size_bytes'];
        }
        $id = Database::insert('photo_cleanups', ['tenant_id' => Vv::tenant(), 'before_date' => $before, 'photos' => $photos, 'bytes' => $bytes, 'done_by' => Vv::userId($r)]);
        Vv::audit($r, 'photo_cleanup', 'photo_cleanups', $id, null, ['before' => $before, 'photos' => $photos, 'bytes' => $bytes]);
        return ['photos' => $photos, 'bytes' => $bytes, 'left' => self::count($before)['photos']];
    }
}
