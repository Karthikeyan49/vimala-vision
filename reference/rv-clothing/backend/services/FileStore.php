<?php
declare(strict_types=1);

/**
 * Secure storage for PO attachments, supplier bills, transfer proofs,
 * personalisation logos / proofs and return evidence. Carried over from
 * chennis-raymondshop unchanged in its rules (random stored names,
 * dangerous-extension refusal, nosniff streaming, inline only for safe types):
 *
 *   * The CONTENT decides the type — magic bytes, plus getimagesize() for
 *     images (both work without the fileinfo/gd extensions). The client's
 *     filename and MIME header are not trusted.
 *   * Images are JPEG/PNG/WebP only; documents add PDF. No SVG, no HTML, ever.
 *   * Stored under STORAGE_PATH (api/storage/uploads, denied by .htaccess),
 *     named by 32 random hex chars — never a predictable public URL.
 *   * A small thumbnail is kept beside every image, so lists and search never
 *     download an original (§31). The browser sends one it generated; if the
 *     server has GD it makes its own when none arrives.
 */
final class FileStore
{
    public const IMAGE_KINDS = ['logo', 'proof', 'photo'];
    public const DOC_KINDS   = ['document', 'voucher'];

    /** Which kinds each owning record accepts. */
    public const ENTITY_KINDS = [
        'purchase_order'   => ['document'],
        'goods_receipt'    => ['voucher', 'document', 'photo'],
        'supplier_bill'    => ['voucher', 'document'],
        'stock_transfer'   => ['document', 'photo'],
        'work_order'       => ['document', 'photo'],
        'sales_order'      => ['document'],
        'sales_order_line' => ['logo', 'proof'],
        'dispatch'         => ['document', 'photo'],
        'sales_return'     => ['photo', 'document'],
        // ERP standard (docs/ERP-GAP-ANALYSIS.md): each table is created by its workstream's migration
        'party'            => ['document'],
        'requisition'      => ['document'],
        'rfq'              => ['document'],
        'rfq_sample'       => ['photo'],
        'purchase_return'  => ['document', 'photo'],
        'debit_note'       => ['document'],
        'stock_count'      => ['document', 'photo'],
        'jw_challan'       => ['document'],
        'expense'          => ['voucher', 'document', 'photo'],
        'cheque'           => ['photo'],
        'staff'            => ['document', 'photo'],
        'leave_request'    => ['document'],
        'attendance'       => ['photo'],
        'item'             => ['photo'],
        'product_dev'      => ['photo', 'document'],
        'task'             => ['photo', 'document'],
        'checklist_run'    => ['photo'],
        'field_visit'      => ['photo'],
        'school_agreement' => ['document', 'photo'],
    ];

    /** The permission that may read (view) / attach (manage) each kind of owning record. */
    public const ENTITY_ACCESS = [
        'purchase_order'   => ['purchase.view', 'purchase.manage'],
        'goods_receipt'    => ['purchase.view', 'purchase.receive'],
        'supplier_bill'    => ['accounts.view', 'accounts.manage'],
        'stock_transfer'   => ['stock.view', 'stock.transfer'],
        'work_order'       => ['production.view', 'production.manage'],
        'sales_order'      => ['sales.view', 'sales.manage'],
        'sales_order_line' => ['sales.view', 'sales.manage'],
        'dispatch'         => ['sales.view', 'sales.dispatch'],
        'sales_return'     => ['sales.view', 'sales.return'],
        'party'            => ['masters.view', 'contacts.manage'],
        'requisition'      => ['purchase.view', 'purchase.requisition'],
        'rfq'              => ['purchase.view', 'purchase.manage'],
        'rfq_sample'       => ['purchase.view', 'purchase.manage'],
        'purchase_return'  => ['purchase.view', 'purchase.receive'],
        'debit_note'       => ['purchase.view', 'purchase.manage'],
        'stock_count'      => ['stock.view', 'stock.count'],
        'jw_challan'       => ['production.view', 'production.issue'],
        'expense'          => ['expenses.record', 'expenses.record'],
        'cheque'           => ['accounts.view', 'banking.manage'],
        'staff'            => ['staff.manage', 'staff.manage'],
        'leave_request'    => ['leave.approve', 'leave.request'],
        'attendance'       => ['attendance.manage', 'attendance.mark'],
        'item'             => ['masters.view', 'masters.manage'],
        'product_dev'      => ['productdev.view', 'productdev.manage'],
        'task'             => ['tasks.do', 'tasks.do'],
        'checklist_run'    => ['checklists.do', 'checklists.do'],
        'field_visit'      => ['field.log', 'field.log'],   // plus FieldController::assertVisitPhoto: own visits, or the desk
        'school_agreement' => ['schools.view', 'schools.manage'],
    ];

    /** The table each owning record lives in, to confirm it exists before attaching. */
    public const ENTITY_TABLES = [
        'purchase_order' => 'purchase_orders', 'goods_receipt' => 'goods_receipts', 'supplier_bill' => 'supplier_bills',
        'stock_transfer' => 'stock_transfers', 'work_order' => 'work_orders', 'sales_order' => 'sales_orders',
        'sales_order_line' => 'sales_order_lines', 'dispatch' => 'dispatches', 'sales_return' => 'sales_returns',
        'party' => 'parties', 'requisition' => 'purchase_requisitions', 'rfq' => 'rfqs', 'rfq_sample' => 'rfq_samples', 'purchase_return' => 'purchase_returns',
        'debit_note' => 'debit_notes', 'stock_count' => 'stock_counts', 'jw_challan' => 'jobwork_challans', 'expense' => 'expenses',
        'cheque' => 'cheques', 'staff' => 'staff', 'leave_request' => 'leave_requests', 'attendance' => 'attendance_records',
        'item' => 'items', 'product_dev' => 'product_dev_items', 'task' => 'tasks', 'checklist_run' => 'checklist_runs', 'field_visit' => 'field_visits',
        'school_agreement' => 'school_agreements',
    ];

    /** Photos arrive at 20 KB or less (compressed in the browser); this caps a PDF voucher. */
    public const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
    public const MAX_ITEM_PHOTO_BYTES = 2 * 1024 * 1024;
    private const MAX_PIXELS     = 40_000_000;
    private const MAX_THUMB_BYTES = 512 * 1024;
    private const THUMB_EDGE     = 320;

    /**
     * Validate and store an upload (+ optional client thumbnail).
     * @return array{stored_path:string,thumb_path:?string,mime_type:string,size_bytes:int,original_name:string}
     */
    public static function store(array $upload, string $kind, ?array $thumbUpload = null, int $maxBytes = self::MAX_UPLOAD_BYTES): array
    {
        self::assertUploadOk($upload, 'file');
        $actualSize = max((int)$upload['size'], (int)(@filesize((string)$upload['tmp_name']) ?: 0));
        if ($actualSize > $maxBytes) {
            throw AppException::validation(['file' => 'File is larger than ' . round($maxBytes / 1048576, 1) . ' MB']);
        }

        $sniff = self::sniff((string)$upload['tmp_name']);
        $allowedTypes = in_array($kind, self::IMAGE_KINDS, true) ? ['image'] : ['image', 'pdf'];
        if (!$sniff || !in_array($sniff['type'], $allowedTypes, true)) {
            throw AppException::validation(['file' => in_array($kind, self::IMAGE_KINDS, true)
                ? 'Upload a JPEG, PNG or WebP photo'
                : 'Upload a PDF, JPEG, PNG or WebP file']);
        }

        $dirRel = date('Y') . '/' . date('m');
        $dirAbs = STORAGE_PATH . '/' . $dirRel;
        if (!is_dir($dirAbs) && !mkdir($dirAbs, 0750, true) && !is_dir($dirAbs)) {
            throw new AppException('Could not prepare upload directory', 500, 'server_error');
        }
        $base = bin2hex(random_bytes(16));
        $storedRel = $dirRel . '/' . $base . '.' . $sniff['ext'];
        self::moveInto((string)$upload['tmp_name'], STORAGE_PATH . '/' . $storedRel);

        $thumbRel = null;
        if ($sniff['type'] === 'image') {
            if ($thumbUpload && ($thumbUpload['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_OK) {
                self::assertUploadOk($thumbUpload, 'thumb');
                $t = self::sniff((string)$thumbUpload['tmp_name']);
                if (!$t || $t['type'] !== 'image' || (int)$thumbUpload['size'] > self::MAX_THUMB_BYTES
                    || max($t['width'], $t['height']) > 800) {
                    throw AppException::validation(['thumb' => 'Thumbnail must be a small image']);
                }
                $thumbRel = $dirRel . '/' . $base . '_t.' . $t['ext'];
                self::moveInto((string)$thumbUpload['tmp_name'], STORAGE_PATH . '/' . $thumbRel);
            } elseif (function_exists('imagecreatefromstring')) {
                $thumbRel = self::makeThumb(STORAGE_PATH . '/' . $storedRel, $dirRel . '/' . $base . '_t.jpg');
            }
        }

        return [
            'stored_path'   => $storedRel,
            'thumb_path'    => $thumbRel,
            'mime_type'     => $sniff['mime'],
            'size_bytes'    => (int)$upload['size'],
            'original_name' => self::safeName((string)($upload['name'] ?? 'upload')),
        ];
    }

    /**
     * Identify a file by its bytes.
     * @return array{type:string,mime:string,ext:string,width:int,height:int}|null
     */
    public static function sniff(string $path): ?array
    {
        $fh = @fopen($path, 'rb');
        if (!$fh) return null;
        $head = (string)fread($fh, 16);
        fclose($fh);

        if (str_starts_with($head, '%PDF-')) {
            return ['type' => 'pdf', 'mime' => 'application/pdf', 'ext' => 'pdf', 'width' => 0, 'height' => 0];
        }
        $map = null;
        if (str_starts_with($head, "\xFF\xD8\xFF"))                              $map = ['image/jpeg', 'jpg', IMAGETYPE_JPEG];
        elseif (str_starts_with($head, "\x89PNG\r\n\x1A\n"))                       $map = ['image/png', 'png', IMAGETYPE_PNG];
        elseif (substr($head, 0, 4) === 'RIFF' && substr($head, 8, 4) === 'WEBP') $map = ['image/webp', 'webp', IMAGETYPE_WEBP];
        if (!$map) return null;

        $info = @getimagesize($path);
        if (!$info || $info[2] !== $map[2] || $info[0] < 1 || $info[1] < 1 || $info[0] * $info[1] > self::MAX_PIXELS) {
            return null;
        }
        return ['type' => 'image', 'mime' => $map[0], 'ext' => $map[1], 'width' => (int)$info[0], 'height' => (int)$info[1]];
    }

    /** Absolute path of a stored file, only if it resolves inside STORAGE_PATH. */
    public static function absolute(?string $relative): ?string
    {
        if ($relative === null || $relative === '' || str_contains($relative, '..') || str_contains($relative, "\0")) return null;
        $root = realpath(STORAGE_PATH);
        $real = realpath(STORAGE_PATH . '/' . ltrim(str_replace('\\', '/', $relative), '/'));
        if (!$root || !$real || !is_file($real)) return null;
        $root = rtrim(str_replace('\\', '/', $root), '/') . '/';
        return str_starts_with(str_replace('\\', '/', $real), $root) ? $real : null;
    }

    /** Stream a stored file. Files never change (a new upload is a new id), so the browser may keep them privately. */
    public static function stream(array $file, bool $thumb, bool $download = false): never
    {
        $rel  = $thumb && !empty($file['thumb_path']) ? $file['thumb_path'] : $file['stored_path'];
        $path = self::absolute($rel);
        if (!$path) Response::error('File not found', 404);

        $mime = $rel === $file['stored_path'] ? (string)$file['mime_type'] : ((self::sniff($path)['mime'] ?? 'application/octet-stream'));
        $inline = !$download && in_array($mime, ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], true);

        while (ob_get_level() > 0) ob_end_clean();
        header_remove('Content-Type');
        header('Content-Type: ' . $mime);
        header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . '; filename="' . addcslashes((string)$file['original_name'], '"\\') . '"');
        header('Content-Length: ' . filesize($path));
        header('Cache-Control: private, max-age=604800, immutable');
        header('X-Content-Type-Options: nosniff');
        header("Content-Security-Policy: default-src 'none'; sandbox");
        readfile($path);
        exit;
    }

    private static function assertUploadOk(array $f, string $field): void
    {
        $err = (int)($f['error'] ?? UPLOAD_ERR_NO_FILE);
        if ($err !== UPLOAD_ERR_OK) {
            $msg = match ($err) {
                UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE => 'File is too large',
                UPLOAD_ERR_NO_FILE => 'Choose a file to upload',
                UPLOAD_ERR_PARTIAL => 'Upload was interrupted — try again',
                default => 'Upload failed',
            };
            throw AppException::validation([$field => $msg]);
        }
        if (empty($f['tmp_name']) || (!is_uploaded_file((string)$f['tmp_name']) && PHP_SAPI !== 'cli')) {
            throw AppException::validation([$field => 'Invalid upload']);
        }
    }

    private static function moveInto(string $tmp, string $target): void
    {
        $ok = is_uploaded_file($tmp) ? move_uploaded_file($tmp, $target) : (PHP_SAPI === 'cli' && rename($tmp, $target));
        if (!$ok) throw new AppException('Could not save uploaded file', 500, 'server_error');
        @chmod($target, 0640);
    }

    private static function makeThumb(string $srcAbs, string $thumbRel): ?string
    {
        try {
            $img = @imagecreatefromstring((string)file_get_contents($srcAbs));
            if (!$img) return null;
            $w = imagesx($img); $h = imagesy($img);
            $scale = min(1, self::THUMB_EDGE / max($w, $h));
            $tw = max(1, (int)round($w * $scale)); $th = max(1, (int)round($h * $scale));
            $dst = imagecreatetruecolor($tw, $th);
            imagecopyresampled($dst, $img, 0, 0, 0, 0, $tw, $th, $w, $h);
            $ok = imagejpeg($dst, STORAGE_PATH . '/' . $thumbRel, 78);
            // No imagedestroy(): a no-op since PHP 8.0 and deprecated in 8.5 (live), where it threw in local mode.
            return $ok ? $thumbRel : null;
        } catch (Throwable $e) {
            error_log('[FileStore] thumbnail failed: ' . $e->getMessage());
            return null;
        }
    }

    private static function safeName(string $name): string
    {
        $name = basename(str_replace('\\', '/', $name));
        $name = preg_replace('/[\x00-\x1F\x7F"<>:|?*]+/u', '', $name) ?? 'upload';
        $name = trim($name) === '' ? 'upload' : $name;
        return mb_substr($name, 0, 150);
    }
}
