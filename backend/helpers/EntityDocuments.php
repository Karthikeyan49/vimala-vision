<?php
declare(strict_types=1);

/**
 * Documents filed against a record — the same four operations, whatever the
 * record is.
 *
 * The operator side of this (§1.8: Aadhaar, PAN, MIB licence) has worked for
 * versions, and it is ~150 lines of upload rules, PDF shrinking, streaming and
 * completeness accounting living inside AdminOperatorController. Vehicles now
 * need the same thing for insurance and the RC book, and employees for Aadhaar
 * and PAN — and a third and fourth copy of that code is three and four places
 * for the same bug.
 *
 * So the behaviour moves here and each controller supplies only what differs:
 * the entity type, the table its ids come from, and which slots it accepts.
 *
 * ## What is deliberately kept from the operator version
 *
 * - PDFs are compressed BEFORE the size rule is applied, not after: a 300 dpi
 *   scan arrives at 3-6 MB and comes out around 300 KB, so compressing first is
 *   what lets a real scan through the cap rather than bouncing it back at the
 *   desk. A compression failure is not an upload failure.
 * - Photos take ImageCompressor, not Ghostscript. Ghostscript is a PDF tool
 *   and running it over a JPEG either no-ops or corrupts it — which is why
 *   images went uncompressed for so long. They are capped, re-encoded and
 *   stripped of EXIF now, on the same "a failure is not an upload failure"
 *   contract.
 * - Reading a file goes through the owning module's own route, not a generic
 *   attachment download, so whoever was allowed to upload it is allowed to read
 *   it back.
 * - Deleting removes the row first and unlinks the blob best-effort: the row is
 *   the record, and a failed unlink must not leave a row claiming a file that
 *   is gone.
 */
class EntityDocuments
{
    /**
     * @param string                $entityType  `attachments.entity_type`
     * @param array<string,string>  $required    slot key => label, counted for completeness
     * @param array<string,string>  $optional    slot key => label, not counted
     * @param array<string,string>  $imageSlots  subset of the above stored as images, not PDFs
     */
    public function __construct(
        private string $entityType,
        private string $table,
        private array $required,
        private array $optional = [],
        private array $imageSlots = [],
    ) {}

    /** Every slot this entity accepts, required or not. */
    public function allowed(): array
    {
        return $this->required + $this->optional;
    }

    /** 404s unless the record exists and belongs to this tenant. */
    public function requireOwner(int $id, int $tenantId): void
    {
        $row = Database::fetch(
            'SELECT id FROM `' . $this->table . '` WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error(ucfirst($this->entityType) . ' not found', 404);
    }

    /** GET — what is on file and what is still wanted. */
    public function index(int $id, int $tenantId): void
    {
        $this->requireOwner($id, $tenantId);
        Response::success($this->status($id, $tenantId));
    }

    /** POST — multipart with `category` and `file`. */
    public function upload(int $id, int $tenantId, ?int $actor): void
    {
        $this->requireOwner($id, $tenantId);
        FileStore::assertUploadArrived();

        $allowed  = $this->allowed();
        $category = strtolower(trim((string)($_POST['category'] ?? '')));
        if (!isset($allowed[$category])) {
            Response::error('Document must be one of: ' . implode(', ', array_keys($allowed)), 422);
        }
        if (empty($_FILES['file'])) Response::error('No file was uploaded', 422);

        $isImageSlot = isset($this->imageSlots[$category]);
        $tmpPath = (string)($_FILES['file']['tmp_name'] ?? '');
        $detectedMime = is_file($tmpPath) ? (string)(@mime_content_type($tmpPath) ?: '') : '';
        // Ordinary entity documents may be either a scan exported to PDF
        // or a phone photo. Dedicated portrait slots remain image-only.
        $isImage = $isImageSlot || str_starts_with($detectedMime, 'image/');

        try {
            // Everything filed here is compressed before it is stored — PDFs
            // through Ghostscript, photos through GD. Images used to skip this
            // entirely, so a multi-megabyte phone scan stayed at full size.
            //
            // Neither compressor can fail an upload: both return [false, why]
            // and leave the original alone, because a document the desk could
            // not file is a worse outcome than one stored at full size.
            [$shrunk, $why] = $isImage
                ? ImageCompressor::compress($tmpPath)
                : PdfCompressor::compress($tmpPath);
            if ($shrunk) {
                // FileStore reads the size from $_FILES, which PHP filled in
                // before the file was rewritten. Left stale, the attachment
                // row records the pre-compression size and every byte count
                // in the UI is wrong.
                $_FILES['file']['size'] = (int)filesize($_FILES['file']['tmp_name']);
                // A re-encoded photo is a JPEG whatever arrived. FileStore
                // sniffs the real bytes for the mime, but it takes the stored
                // file's EXTENSION from the uploaded name — so without this a
                // converted PNG is written to disk as `.png` containing JPEG.
                if ($isImage) {
                    $_FILES['file']['type'] = 'image/jpeg';
                    $base = pathinfo((string)($_FILES['file']['name'] ?? 'photo'), PATHINFO_FILENAME);
                    $_FILES['file']['name'] = ($base !== '' ? $base : 'photo') . '.jpg';
                }
                error_log('[' . $this->entityType . '] document compressed: ' . $why);
            } elseif ($why !== '') {
                error_log('[' . $this->entityType . '] document not compressed: ' . $why);
            }

            $stored = FileStore::put(
                $isImageSlot ? 'operator_photo' : 'entity_document',
                $_FILES['file'],
                'mptv'
            );
            FileStore::createAttachment($this->entityType, $id, $category, $stored, $actor);
        } catch (\Throwable $e) {
            error_log('[' . $this->entityType . '] document upload failed: ' . $e->getMessage());
            Response::error($e->getMessage() ?: 'Could not store that file', 422);
        }

        Response::success($this->status($id, $tenantId), $allowed[$category] . ' uploaded', 201);
    }

    /** GET — stream one back. */
    public function file(int $id, int $attId, int $tenantId, bool $asDownload): void
    {
        $row = Database::fetch(
            'SELECT file_path, original_name, mime_type FROM attachments
              WHERE attachment_id = ? AND entity_type = ? AND entity_id = ? AND tenant_id = ? LIMIT 1',
            [$attId, $this->entityType, $id, $tenantId]
        );
        if (!$row) Response::error('Document not found', 404);

        FileStore::stream(
            (string)$row['file_path'],
            $row['original_name'] ?? null,
            $row['mime_type'] ?? null,
            $asDownload
        );
    }

    /** DELETE — remove one. */
    public function delete(int $id, int $attId, int $tenantId): void
    {
        $row = Database::fetch(
            'SELECT attachment_id, file_path FROM attachments
              WHERE attachment_id = ? AND entity_type = ? AND entity_id = ? AND tenant_id = ? LIMIT 1',
            [$attId, $this->entityType, $id, $tenantId]
        );
        if (!$row) Response::error('Document not found', 404);

        Database::execute('DELETE FROM attachments WHERE attachment_id = ? AND tenant_id = ?', [$attId, $tenantId]);
        // Best effort: the row is the record, the blob is a convenience.
        try { FileStore::deleteLocal((string)$row['file_path']); } catch (\Throwable $e) {}

        Response::success($this->status($id, $tenantId), 'Document removed');
    }

    /**
     * What is on file, and what is still missing.
     *
     * The shape is exactly what the shared `<EntityDocuments>` React component
     * reads, so any entity that uses this helper gets the same panel for free.
     */
    public function status(int $id, int $tenantId): array
    {
        $rows = Database::fetchAll(
            'SELECT attachment_id, category, original_name, mime_type, size_bytes, created_at
               FROM attachments
              WHERE entity_type = ? AND entity_id = ? AND tenant_id = ?
              ORDER BY created_at DESC',
            [$this->entityType, $id, $tenantId]
        );

        $have = [];
        foreach ($rows as $r) $have[(string)$r['category']] = true;

        $missing = [];
        foreach ($this->required as $key => $label) {
            if (!isset($have[$key])) $missing[] = ['key' => $key, 'label' => $label];
        }

        $slotList = static fn(array $slots) => array_map(
            static fn(string $k, string $l): array => [
                'key'     => $k,
                'label'   => $l,
                'on_file' => isset($have[$k]),
            ],
            array_keys($slots),
            array_values($slots),
        );

        $allowed = $this->allowed();
        return [
            'required'  => $slotList($this->required),
            'optional'  => $slotList($this->optional),
            'documents' => array_map(static fn(array $r): array => [
                'attachment_id' => (int)$r['attachment_id'],
                'category'      => $r['category'],
                'label'         => $allowed[$r['category']]
                                    ?? ucwords(str_replace('_', ' ', (string)$r['category'])),
                'original_name' => $r['original_name'],
                'mime_type'     => $r['mime_type'],
                'size_bytes'    => $r['size_bytes'] !== null ? (int)$r['size_bytes'] : null,
                'created_at'    => $r['created_at'],
            ], $rows),
            'missing'   => $missing,
            'complete'  => count($missing) === 0,
        ];
    }
}
