<?php
declare(strict_types=1);

/** New document editors: claim the snapshot loaded by the form, then audit the write in its transaction. */
final class RecordEdit
{
    public static function save(Request $request, string $table, array $old, array $data, string $action): void
    {
        if (!preg_match('/^[a-z_]+$/', $table)) throw new LogicException('Invalid edit table');
        $body = $request->body();
        $id = (int)$old['id'];
        unset($data['id'], $data['version'], $data['updated_at'], $data['created_at'], $data['created_by']);
        if (array_key_exists('version', $old)) {
            $loaded = EditVersion::from($body);
            if ($loaded === null) throw AppException::validation(['version' => 'Reload the record before saving']);
            EditVersion::assert($old, $loaded, 'This record');
            if (Database::update($table, $data + ['version' => $loaded + 1], ['id' => $id, 'version' => $loaded]) === 0) throw EditVersion::conflict('This record');
        } elseif (array_key_exists('updated_at', $old)) {
            if (!isset($body['updated_at'])) throw AppException::validation(['updated_at' => 'Reload the record before saving']);
            if ((string)$body['updated_at'] !== (string)$old['updated_at']) throw EditVersion::conflict('This record');
            Database::update($table, $data, ['id' => $id]);
        } else {
            Database::update($table, $data, ['id' => $id]);
        }
        // DATETIME columns have second precision; two quick saves must still invalidate the first snapshot.
        self::bumpTimestamp($table, $id, $old);
        [$before, $after] = Audit::diff($old, array_merge($old, $data));
        Audit::log($request, $action, $table, $id, $before, $after);
    }

    /** Re-apply the +1s timestamp bump when a caller updates the same row again (e.g. approval_id) in the same second. */
    public static function bumpTimestamp(string $table, int $id, array $old): void
    {
        if (!preg_match('/^[a-z_]+$/', $table)) throw new LogicException('Invalid edit table');
        if (array_key_exists('updated_at', $old)) Database::execute("UPDATE `$table` SET updated_at = GREATEST(NOW(), DATE_ADD(?, INTERVAL 1 SECOND)) WHERE id = ?", [$old['updated_at'], $id]);
    }
}
