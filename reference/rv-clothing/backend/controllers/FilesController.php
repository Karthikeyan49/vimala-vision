<?php
declare(strict_types=1);

/**
 * Upload / list / stream / remove stored files (PO attachments, supplier bills,
 * transfer proofs, personalisation logos and proofs, return photos).
 *
 *   POST   /files               multipart: file, thumb?, entity_type, entity_id, kind, caption?
 *   GET    /files?entity_type=&entity_id=
 *   GET    /files/{id}?variant=thumb|full[&download=1]
 *   DELETE /files/{id}
 *
 * Access is decided by the OWNING record's permission (FileStore::ENTITY_ACCESS).
 */
class FilesController
{
    public function upload(Request $request): void
    {
        $in = new Input($request->body());
        $entityType = $in->enum('entity_type', array_keys(FileStore::ENTITY_KINDS), true);
        $entityId   = $in->int('entity_id', true, 1);
        $kind       = $in->enum('kind', array_merge(FileStore::IMAGE_KINDS, FileStore::DOC_KINDS), true);
        $caption    = $in->str('caption', false, 255);
        $in->done();

        if (!in_array($kind, FileStore::ENTITY_KINDS[$entityType], true)) {
            throw AppException::validation(['kind' => "A $kind cannot be attached to a " . str_replace('_', ' ', $entityType)]);
        }
        if ($entityType === 'field_visit') FieldController::assertVisitPhoto($request, $entityId, true);
        else Permission::assert($request, FileStore::ENTITY_ACCESS[$entityType][1]);
        if ($entityType === 'supplier_bill') AccountsController::assertBillScope($request, $entityId);
        $table = FileStore::ENTITY_TABLES[$entityType];
        if (!Database::value("SELECT 1 FROM `$table` WHERE id = ?", [$entityId])) {
            throw AppException::notFound(ucfirst(str_replace('_', ' ', $entityType)));
        }
        if ($entityType === 'attendance') self::assertAttendanceAccess($request, $entityId);

        $upload = $_FILES['file'] ?? null;
        if (!is_array($upload) || is_array($upload['name'] ?? null)) {
            throw AppException::validation(['file' => 'Choose one file to upload']);
        }
        $thumb = isset($_FILES['thumb']) && is_array($_FILES['thumb']) && !is_array($_FILES['thumb']['name'] ?? null) ? $_FILES['thumb'] : null;

        $maxBytes = $entityType === 'item' ? FileStore::MAX_ITEM_PHOTO_BYTES : FileStore::MAX_UPLOAD_BYTES;
        $stored = FileStore::store($upload, $kind, $thumb, $maxBytes);

        $row = Database::transaction(function () use ($request, $entityType, $entityId, $kind, $caption, $stored) {
            if ($entityType === 'item') {
                // One photo per item: retire any previous item photo row and record image_path on items.
                Database::execute(
                    "UPDATE files SET deleted_at = NOW(), deleted_by = ? WHERE entity_type = 'item' AND entity_id = ? AND deleted_at IS NULL",
                    [(int)$request->user['user_id'], $entityId]
                );
            }
            $id = Database::insert('files', [
                'entity_type'   => $entityType,
                'entity_id'     => $entityId,
                'kind'          => $kind,
                'stored_path'   => $stored['stored_path'],
                'thumb_path'    => $stored['thumb_path'],
                'original_name' => $stored['original_name'],
                'mime_type'     => $stored['mime_type'],
                'size_bytes'    => $stored['size_bytes'],
                'caption'       => $caption,
                'uploaded_by'   => (int)$request->user['user_id'],
            ]);
            if ($entityType === 'item') {
                Database::execute('UPDATE items SET image_path = ? WHERE id = ?', [$stored['stored_path'], $entityId]);
            }
            Audit::log($request, 'file_uploaded', 'files', $id, null, ['entity' => $entityType, 'entity_id' => $entityId, 'kind' => $kind]);
            return Database::fetch('SELECT * FROM files WHERE id = ?', [$id]);
        });

        Response::success(self::present($row), 'Uploaded', 201);
    }

    public function index(Request $request): void
    {
        $in = new Input(['entity_type' => $request->query('entity_type'), 'entity_id' => $request->query('entity_id')]);
        $entityType = $in->enum('entity_type', array_keys(FileStore::ENTITY_KINDS), true);
        $entityId   = $in->int('entity_id', true, 1);
        $in->done();
        if ($entityType === 'attendance') self::assertAttendanceAccess($request, $entityId);
        elseif ($entityType === 'field_visit') FieldController::assertVisitPhoto($request, $entityId, false);
        else Permission::assert($request, FileStore::ENTITY_ACCESS[$entityType][0]);
        if ($entityType === 'supplier_bill') AccountsController::assertBillScope($request, $entityId);

        $rows = Database::fetchAll(
            'SELECT * FROM files WHERE entity_type = ? AND entity_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 200',
            [$entityType, $entityId]
        );
        Response::success(array_map([self::class, 'present'], $rows));
    }

    public function show(Request $request): void
    {
        $file = Database::fetch('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL', [(int)$request->param('id')]);
        if (!$file) throw AppException::notFound('File');
        if ($file['entity_type'] === 'attendance') {
            self::assertAttendanceAccess($request, (int)$file['entity_id']);
        } elseif ($file['entity_type'] === 'field_visit') {
            FieldController::assertVisitPhoto($request, (int)$file['entity_id'], false);
        } else {
            $need = FileStore::ENTITY_ACCESS[$file['entity_type']][0] ?? null;
            if ($need === null || !Permission::can($request->user, $need)) {
                Audit::denied($request, 'files.read:' . $file['entity_type']);
                throw AppException::forbidden();
            }
        }
        if ($file['entity_type'] === 'supplier_bill') AccountsController::assertBillScope($request, (int)$file['entity_id']);
        FileStore::stream($file, $request->query('variant') === 'thumb', $request->query('download') === '1');
    }

    public function destroy(Request $request): void
    {
        $id = (int)$request->param('id');
        $file = Database::fetch('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL', [$id]);
        if (!$file) throw AppException::notFound('File');
        if ($file['entity_type'] === 'field_visit') FieldController::assertVisitPhoto($request, (int)$file['entity_id'], true);
        else Permission::assert($request, FileStore::ENTITY_ACCESS[$file['entity_type']][1] ?? 'settings.manage');
        if ($file['entity_type'] === 'attendance') self::assertAttendanceAccess($request, (int)$file['entity_id']);
        if ($file['entity_type'] === 'supplier_bill') AccountsController::assertBillScope($request, (int)$file['entity_id']);

        Database::transaction(function () use ($request, $file, $id) {
            Database::execute('UPDATE files SET deleted_at = NOW(), deleted_by = ? WHERE id = ?', [(int)$request->user['user_id'], $id]);
            if ($file['entity_type'] === 'item') {
                Database::execute('UPDATE items SET image_path = NULL WHERE id = ? AND image_path = ?', [(int)$file['entity_id'], $file['stored_path']]);
            }
            Audit::log($request, 'file_deleted', 'files', $id, ['entity' => $file['entity_type'], 'entity_id' => (int)$file['entity_id'], 'kind' => $file['kind']], null);
        });
        Response::success(null, 'Removed');
    }

    /** Metadata only — never the stored path. */
    public static function present(array $f): array
    {
        return [
            'id'            => (int)$f['id'],
            'entity_type'   => $f['entity_type'],
            'entity_id'     => (int)$f['entity_id'],
            'kind'          => $f['kind'],
            'original_name' => $f['original_name'],
            'mime_type'     => $f['mime_type'],
            'size_bytes'    => (int)$f['size_bytes'],
            'has_thumb'     => $f['thumb_path'] !== null,
            'caption'       => $f['caption'],
            'created_at'    => $f['created_at'],
        ];
    }

    private static function assertAttendanceAccess(Request $request, int $attendanceId): void
    {
        if (Permission::can($request->user, 'attendance.manage')) return;
        if (Permission::can($request->user, 'attendance.mark')) {
            $own = Database::value(
                'SELECT 1 FROM attendance_records ar JOIN staff s ON s.id = ar.staff_id WHERE ar.id = ? AND s.user_id = ?',
                [$attendanceId, (int)$request->user['user_id']]
            );
            if ($own) return;
        }
        Audit::denied($request, 'files.attendance');
        throw AppException::forbidden();
    }
}
