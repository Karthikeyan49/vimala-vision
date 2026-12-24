<?php
declare(strict_types=1);

class FileStore
{
    private const MAX_LOCAL_BYTES = 8 * 1024 * 1024;
    /** Field proof is evidence, not an original camera roll archive. */
    private const ATTENDANCE_PROOF_MAX_INPUT_BYTES  = 12 * 1024 * 1024;
    private const ATTENDANCE_PROOF_MAX_STORED_BYTES = 2 * 1024 * 1024;
    private const ATTENDANCE_PROOF_MAX_PIXELS       = 12_000_000;

    /**
     * Refuse an upload PHP discarded, with the real reason.
     *
     * When a request body is bigger than `post_max_size`, PHP throws away the
     * WHOLE form — the fields and the file together — and hands the script an
     * empty $_POST and $_FILES. The next check in every upload endpoint is then
     * "which document is this?", and the answer a person was given was
     * "Document must be one of: aadhar_card, pan_card…" for a photo that was
     * simply too big. This asks the one question that tells the two apart: a
     * body arrived (Content-Length) but nothing was parsed out of it.
     */
    public static function assertUploadArrived(): void
    {
        if (empty($_POST) && empty($_FILES) && (int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
            $limit = (string)ini_get('post_max_size');
            Response::error(
                'That file is too large for the server to accept' . ($limit !== '' ? " (the limit is {$limit})" : '')
                . '. Choose a smaller one.',
                413
            );
        }
    }

    /**
     * Formats stream() will render in the browser rather than force to a
     * download. Deliberately excludes text/html, image/svg+xml and anything
     * else that carries script; see the note in stream().
     */
    private const INLINE_SAFE_MIMES = [
        'application/pdf', 'application/x-pdf',
        'image/jpeg', 'image/png', 'image/gif', 'image/webp',
        'video/mp4', 'video/quicktime', 'video/webm',
        'audio/mpeg', 'audio/mp4',
        'text/plain',
    ];

    private const DANGEROUS_EXTENSIONS = [
        'php', 'phtml', 'phar', 'exe', 'dll', 'bat', 'cmd', 'sh', 'js', 'html', 'htm', 'svg',
    ];

    private const CATEGORY_CONFIG = [
        'certificate' => [
            'module' => 'certificates',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['pdf', 'jpg', 'jpeg', 'png'],
            'mimes' => ['application/pdf', 'image/jpeg', 'image/png', 'application/octet-stream'],
        ],
        'meeting_photo' => [
            'module' => 'meetings',
            'max_bytes' => 50 * 1024 * 1024,
            'extensions' => ['jpg', 'jpeg', 'png', 'webp'],
            'mimes' => ['image/jpeg', 'image/png', 'image/webp'],
        ],
        'meeting_video' => [
            'module' => 'meetings',
            'max_bytes' => 200 * 1024 * 1024,
            'extensions' => ['mp4', 'mov', 'webm'],
            'mimes' => ['video/mp4', 'video/quicktime', 'video/webm', 'application/octet-stream'],
        ],
        'import' => [
            'module' => 'imports',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['csv', 'xls', 'xlsx'],
            'mimes' => [
                'text/csv',
                'text/plain',
                'application/vnd.ms-excel',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'application/zip',
                'application/x-zip-compressed',
                'application/octet-stream',
            ],
        ],
        'employee_doc' => [
            'module' => 'employees',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['pdf', 'jpg', 'jpeg', 'png'],
            'mimes' => ['application/pdf', 'image/jpeg', 'image/png', 'application/octet-stream'],
        ],
        'sop_document' => [
            'module' => 'sops',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt'],
            'mimes' => [
                'application/pdf',
                'application/x-pdf',
                'application/msword',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'application/vnd.ms-excel',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'application/zip',
                'application/x-zip-compressed',
                'text/plain',
                'application/octet-stream',
            ],
        ],
        'po_document' => [
            'module' => 'procurement',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'jpg', 'jpeg', 'png'],
            'mimes' => [
                'application/pdf',
                'application/msword',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'application/vnd.ms-excel',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'application/zip',
                'application/x-zip-compressed',
                'image/jpeg',
                'image/png',
                'application/octet-stream',
            ],
        ],
        /**
         * An operator's Aadhaar, PAN and MIB licence — req.md §1.8.
         *
         * PDF only, deliberately. The client scans these to PDF and nothing
         * else, and a category that also accepts images would need to say what
         * it does with a 4 MB phone photo.
         *
         * These ARE re-compressed on the way in. An earlier note here claimed
         * PDF compression "needs Ghostscript, which shared hosting does not
         * have" and settled for a cap instead — that was never checked. gs 9.54
         * is at /usr/bin/gs, and `proc_open` is absent from `disable_functions`
         * even though exec/shell_exec/system/popen are all in it. See
         * PdfCompressor, which AdminOperatorController runs before calling put().
         *
         * 5 MB, not the 8 MB default, and it is measured AFTER compression. A
         * 300 dpi scan arrives at 3-6 MB and lands under 400 KB, so this cap now
         * only catches something genuinely wrong rather than a scanner left on a
         * high setting. Across 800 operators x 3 documents that is roughly 1 GB
         * instead of 12 GB.
         */
        // Aadhaar, PAN and MIB licence: a scanned PDF, or a photo of the card
        // (JPG / PNG, already shrunk in the browser).
        'operator_document' => [
            'module' => 'mptv',
            'max_bytes' => 5 * 1024 * 1024,
            'extensions' => ['pdf', 'jpg', 'jpeg', 'png'],
            'mimes' => ['application/pdf', 'application/x-pdf', 'application/octet-stream', 'image/jpeg', 'image/png'],
        ],
        /**
         * Vehicle and employee papers may arrive as a scanner PDF or a phone
         * photo. EntityDocuments compresses either before this final stored-file
         * validation, so both formats share one strict, explicit category.
         */
        'entity_document' => [
            'module' => 'mptv',
            'max_bytes' => 5 * 1024 * 1024,
            'extensions' => ['pdf', 'jpg', 'jpeg', 'png', 'webp'],
            'mimes' => [
                'application/pdf', 'application/x-pdf',
                'image/jpeg', 'image/png', 'image/webp',
                'application/octet-stream',
            ],
        ],
        /**
         * The operator's own photograph — a portrait, not a scan.
         *
         * Separate from `operator_document` because that one is PDF-only: the
         * three §1.8 documents are scans and a photo is not one of them. The
         * browser shrinks it before it is sent (src/lib/image.ts), so the cap
         * here is about catching a wrong file rather than about storage.
         */
        'operator_photo' => [
            'module' => 'mptv',
            'max_bytes' => 8 * 1024 * 1024,
            'extensions' => ['jpg', 'jpeg', 'png', 'webp'],
            'mimes' => ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
        ],
        /**
         * Attendance completion photos use putAttendanceProof() below. Keeping
         * this category image-only protects legacy callers that still use put().
         *
         * This used to fall through to 'default', which also accepts pdf/doc/
         * xls/csv/txt. The proof is streamed back inline as job-visit-N.jpg, so
         * anything that is not an image was already broken for the viewer; the
         * only thing the wider list bought was a way to park a document in a
         * place nobody reviews. Images only.
         */
        'image' => [
            'module' => 'documents',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['jpg', 'jpeg', 'png', 'webp'],
            'mimes' => ['image/jpeg', 'image/png', 'image/webp'],
        ],
        /**
         * Purchase-request paperwork — AdminMptvPurchaseRequestController.
         *
         * The controller passes the literal 'purchase-order', which normalises
         * to 'purchase_order' and matched no entry, so it silently inherited
         * 'default'. Spelled out here as po_document plus csv/txt, which keeps
         * every file type that already worked while ending the silent fallback.
         */
        'purchase_order' => [
            'module' => 'procurement',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'jpg', 'jpeg', 'png'],
            'mimes' => [
                'application/pdf',
                'application/msword',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'application/vnd.ms-excel',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'application/zip',
                'application/x-zip-compressed',
                'text/csv',
                'text/plain',
                'image/jpeg',
                'image/png',
                'application/octet-stream',
            ],
        ],
        'default' => [
            'module' => 'documents',
            'max_bytes' => self::MAX_LOCAL_BYTES,
            'extensions' => ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'jpg', 'jpeg', 'png'],
            'mimes' => [
                'application/pdf',
                'application/msword',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'application/vnd.ms-excel',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'application/zip',
                'application/x-zip-compressed',
                'text/csv',
                'text/plain',
                'image/jpeg',
                'image/png',
                'application/octet-stream',
            ],
        ],
    ];

    public static function put(string $category, array $file, ?string $module = null): array
    {
        $category = self::normalizeSlug($category) ?: 'default';
        // An unknown category still falls back to 'default' rather than failing a
        // live upload, but it is logged: silently handing a typo'd category the
        // loosest policy in the file is how a category ends up wider than anyone
        // intended. The log is the only way that typo ever gets noticed.
        if ($category !== 'default' && !isset(self::CATEGORY_CONFIG[$category])) {
            error_log('FileStore: unknown upload category "' . $category . '" fell back to default policy');
        }
        $config = self::CATEGORY_CONFIG[$category] ?? self::CATEGORY_CONFIG['default'];
        $module = self::normalizeSlug($module ?: $config['module']) ?: $config['module'];

        self::validateUpload($file, $category, $config);

        $originalName = self::safeOriginalName((string)($file['name'] ?? 'upload.bin'));
        $extension = strtolower(pathinfo($originalName, PATHINFO_EXTENSION));
        $mime = self::detectMime((string)$file['tmp_name'], $extension);

        $directory = ROOT_PATH . '/uploads/' . $module . '/' . date('Y') . '/' . date('m');
        if (!is_dir($directory) && !mkdir($directory, 0755, true)) {
            Response::error('Could not prepare upload directory', 500);
        }

        $storedName = bin2hex(random_bytes(16)) . '.' . $extension;
        $target = $directory . '/' . $storedName;
        $tmpName = (string)$file['tmp_name'];

        $moved = is_uploaded_file($tmpName)
            ? move_uploaded_file($tmpName, $target)
            : (PHP_SAPI === 'cli' && is_file($tmpName) && rename($tmpName, $target));

        if (!$moved) {
            Response::error('Could not save uploaded file', 500);
        }

        chmod($target, 0644);

        return [
            'category' => $category,
            'module' => $module,
            'file_path' => self::relativeUploadsPath($target),
            'stored_name' => $storedName,
            'original_name' => $originalName,
            'mime_type' => $mime,
            'size_bytes' => (int)$file['size'],
            'storage_disk' => 'local',
        ];
    }

    /**
     * Store field-technician completion evidence in one strict, compact form.
     *
     * Client-side compression is only a convenience for a slow mobile network;
     * it is never a storage control. This method decodes the real image server
     * side, caps dimensions before allocating a canvas, strips EXIF metadata by
     * re-encoding, and stores JPEG only. A path can therefore never point to an
     * unvalidated original camera upload.
     */
    public static function putAttendanceProof(array $file): array
    {
        [$tmpName, $imageInfo] = self::validateAttendanceProof($file);

        if (!function_exists('imagecreatetruecolor') || !function_exists('imagejpeg')) {
            Response::error('The server cannot securely process proof photos right now', 503);
        }

        $type = (int)$imageInfo[2];
        $source = match ($type) {
            IMAGETYPE_JPEG => function_exists('imagecreatefromjpeg') ? @imagecreatefromjpeg($tmpName) : false,
            IMAGETYPE_PNG  => function_exists('imagecreatefrompng') ? @imagecreatefrompng($tmpName) : false,
            IMAGETYPE_WEBP => function_exists('imagecreatefromwebp') ? @imagecreatefromwebp($tmpName) : false,
            default        => false,
        };
        if (!$source) {
            Response::error('The proof photo could not be decoded', 422);
        }

        $temporaryOutput = null;
        try {
            if ($type === IMAGETYPE_JPEG) {
                $source = self::orientAttendanceProof($source, $tmpName);
            }

            // The later attempts trade a little resolution for a guaranteed
            // compact evidence file. 1024px is still enough to inspect a repair
            // photo on an office screen, while the stored ceiling stays firm.
            $attempts = [
                ['edge' => 1920, 'quality' => 78],
                ['edge' => 1600, 'quality' => 74],
                ['edge' => 1280, 'quality' => 70],
                ['edge' => 1024, 'quality' => 66],
            ];
            $compressedBytes = 0;

            foreach ($attempts as $attempt) {
                $canvas = self::resizeAttendanceProof($source, (int)$attempt['edge']);
                if (!$canvas) {
                    Response::error('The proof photo could not be resized', 422);
                }

                $temporaryOutput = tempnam(sys_get_temp_dir(), 'mptv-proof-');
                if ($temporaryOutput === false || !@imagejpeg($canvas, $temporaryOutput, (int)$attempt['quality'])) {
                    if ($canvas) imagedestroy($canvas);
                    Response::error('The proof photo could not be compressed', 500);
                }
                imagedestroy($canvas);

                $compressedBytes = (int)(filesize($temporaryOutput) ?: 0);
                if ($compressedBytes > 0 && $compressedBytes <= self::ATTENDANCE_PROOF_MAX_STORED_BYTES) {
                    break;
                }

                @unlink($temporaryOutput);
                $temporaryOutput = null;
            }

            if ($temporaryOutput === null || $compressedBytes <= 0 || $compressedBytes > self::ATTENDANCE_PROOF_MAX_STORED_BYTES) {
                Response::error('The proof photo is too detailed to store safely. Take a closer photo and try again.', 422);
            }

            $directory = ROOT_PATH . '/uploads/mptv-attendance/' . date('Y') . '/' . date('m');
            if (!is_dir($directory) && !mkdir($directory, 0755, true)) {
                Response::error('Could not prepare proof photo storage', 500);
            }

            $storedName = bin2hex(random_bytes(16)) . '.jpg';
            $target = $directory . '/' . $storedName;
            if (!@rename($temporaryOutput, $target)) {
                if (!@copy($temporaryOutput, $target)) {
                    Response::error('Could not save the proof photo', 500);
                }
                @unlink($temporaryOutput);
            }
            $temporaryOutput = null;
            chmod($target, 0640);

            return [
                'category'      => 'attendance_proof',
                'module'        => 'mptv-attendance',
                'file_path'     => self::relativeUploadsPath($target),
                'stored_name'   => $storedName,
                'original_name' => self::safeOriginalName((string)($file['name'] ?? 'proof.jpg')),
                'mime_type'     => 'image/jpeg',
                'size_bytes'    => $compressedBytes,
                'storage_disk'  => 'local',
            ];
        } finally {
            if ($temporaryOutput !== null && is_file($temporaryOutput)) {
                @unlink($temporaryOutput);
            }
            if ($source) imagedestroy($source);
        }
    }

    public static function createAttachment(
        string $entityType,
        int $entityId,
        string $category,
        array $storedFile,
        ?int $uploadedBy = null
    ): int {
        return Database::insertTenant('attachments', [
            'entity_type'  => self::normalizeSlug($entityType),
            'entity_id'    => $entityId,
            'category'     => self::normalizeSlug($category),
            'file_path'    => $storedFile['file_path'],
            'original_name' => $storedFile['original_name'] ?? null,
            'mime_type'    => $storedFile['mime_type'] ?? null,
            'size_bytes'   => $storedFile['size_bytes'] ?? null,
            'storage_disk' => $storedFile['storage_disk'] ?? 'local',
            'uploaded_by'  => $uploadedBy,
            'created_at'   => date('Y-m-d H:i:s'),
        ]);
    }

    public static function resolveLocalPath(string $relativePath): ?string
    {
        $relativePath = ltrim(str_replace('\\', '/', trim($relativePath)), '/');
        if ($relativePath === '' || str_contains($relativePath, '../')) {
            return null;
        }

        $uploadsRoot = realpath(ROOT_PATH . '/uploads');
        $candidate = ROOT_PATH . '/' . $relativePath;
        $realFile = realpath($candidate);

        if (!$uploadsRoot || !$realFile || !is_file($realFile)) {
            return null;
        }

        $uploadsRoot = rtrim(str_replace('\\', '/', $uploadsRoot), '/');
        $realFileNormalized = str_replace('\\', '/', $realFile);

        if ($realFileNormalized !== $uploadsRoot && !str_starts_with($realFileNormalized, $uploadsRoot . '/')) {
            return null;
        }

        return $realFile;
    }

    public static function stream(string $relativePath, ?string $downloadName, ?string $mimeType, bool $download): void
    {
        $realFile = self::resolveLocalPath($relativePath);
        if (!$realFile) {
            Response::error('Attachment file not found', 404);
        }

        while (ob_get_level() > 0) {
            ob_end_clean();
        }

        $name = self::safeDownloadName($downloadName ?: basename($realFile));
        $mime = $mimeType ?: self::detectMime($realFile, strtolower(pathinfo($realFile, PATHINFO_EXTENSION)));
        // Inline rendering is limited to formats a browser cannot be talked into
        // running script from. $mimeType is whatever the caller read out of
        // attachments.mime_type, so a row written by some other code path — an
        // import, a legacy upload, a controller that trusted $_FILES['type'] —
        // could name text/html or image/svg+xml and get it executed on this
        // origin, where the session cookie lives. Anything off the list still
        // downloads, so previews of PDFs, images and video are unaffected.
        $disposition = ($download || !in_array($mime, self::INLINE_SAFE_MIMES, true))
            ? 'attachment'
            : 'inline';
        $size = filesize($realFile);

        header_remove('Content-Type');
        header('Content-Type: ' . $mime);
        header('Content-Disposition: ' . $disposition . '; filename="' . addcslashes($name, '"\\') . '"');
        header('Cache-Control: private, no-store, max-age=0');
        // Without this the browser may sniff past the declared type and render a
        // disguised HTML payload, which would undo the allow-list above.
        header('X-Content-Type-Options: nosniff');
        // Advertise byte-range support so browsers can stream/seek video & audio
        // instead of downloading the whole file before playback.
        header('Accept-Ranges: bytes');

        $start = 0;
        $end = $size - 1;
        $rangeHeader = $_SERVER['HTTP_RANGE'] ?? '';
        $isPartial = false;

        if ($rangeHeader !== '' && preg_match('/^bytes=(\d*)-(\d*)$/', trim($rangeHeader), $m)) {
            $reqStart = $m[1] === '' ? null : (int) $m[1];
            $reqEnd   = $m[2] === '' ? null : (int) $m[2];

            if ($reqStart === null && $reqEnd !== null) {
                // suffix range: last N bytes
                $start = max(0, $size - $reqEnd);
            } else {
                $start = $reqStart ?? 0;
                if ($reqEnd !== null) $end = min($reqEnd, $size - 1);
            }

            if ($start > $end || $start >= $size) {
                header('HTTP/1.1 416 Range Not Satisfiable');
                header('Content-Range: bytes */' . $size);
                exit;
            }
            $isPartial = true;
        }

        $length = $end - $start + 1;

        if ($isPartial) {
            header('HTTP/1.1 206 Partial Content');
            header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
        }
        header('Content-Length: ' . $length);

        $fp = fopen($realFile, 'rb');
        if ($fp === false) {
            Response::error('Could not open attachment file', 500);
        }
        if ($start > 0) fseek($fp, $start);

        $remaining = $length;
        $chunkSize = 8192;
        while ($remaining > 0 && !feof($fp)) {
            $read = fread($fp, (int) min($chunkSize, $remaining));
            if ($read === false) break;
            echo $read;
            flush();
            $remaining -= strlen($read);
        }
        fclose($fp);
        exit;
    }

    public static function deleteLocal(string $relativePath): void
    {
        $realFile = self::resolveLocalPath($relativePath);
        if ($realFile) {
            @unlink($realFile);
        }
    }

    public static function isExternalUrl(string $path): bool
    {
        return (bool)filter_var($path, FILTER_VALIDATE_URL);
    }

    /** @return array{0: string, 1: array{0: int, 1: int, 2: int, mime?: string}} */
    private static function validateAttendanceProof(array $file): array
    {
        if (($file['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_NO_FILE) {
            Response::error('A completion photo is required', 422);
        }
        if (($file['error'] ?? UPLOAD_ERR_OK) !== UPLOAD_ERR_OK) {
            Response::error('Proof photo upload failed with code ' . (string)$file['error'], 422);
        }

        $tmpName = (string)($file['tmp_name'] ?? '');
        if ($tmpName === '' || !is_file($tmpName)) {
            Response::error('The proof photo is not available', 422);
        }

        $bytes = (int)(filesize($tmpName) ?: 0);
        if ($bytes <= 0) {
            Response::error('The proof photo is empty', 422);
        }
        if ($bytes > self::ATTENDANCE_PROOF_MAX_INPUT_BYTES) {
            Response::error('The original proof photo must be 12 MB or less', 422);
        }

        $imageInfo = @getimagesize($tmpName);
        if ($imageInfo === false) {
            Response::error('The upload is not a valid image', 422);
        }

        $width  = (int)($imageInfo[0] ?? 0);
        $height = (int)($imageInfo[1] ?? 0);
        $type   = (int)($imageInfo[2] ?? 0);
        if ($width < 1 || $height < 1 || $width * $height > self::ATTENDANCE_PROOF_MAX_PIXELS) {
            Response::error('The proof photo dimensions are too large. Use a standard camera photo and try again.', 422);
        }

        $allowedTypes = [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP];
        if (!in_array($type, $allowedTypes, true)) {
            Response::error('Proof photos must be JPG, PNG, or WebP images', 422);
        }

        $expectedMime = match ($type) {
            IMAGETYPE_JPEG => 'image/jpeg',
            IMAGETYPE_PNG  => 'image/png',
            IMAGETYPE_WEBP => 'image/webp',
        };
        if (($imageInfo['mime'] ?? '') !== $expectedMime) {
            Response::error('The proof photo type could not be verified', 422);
        }

        return [$tmpName, $imageInfo];
    }

    /** @param resource|\GdImage $source @return resource|\GdImage|false */
    private static function resizeAttendanceProof($source, int $maxEdge)
    {
        $sourceWidth  = imagesx($source);
        $sourceHeight = imagesy($source);
        $scale = min(1, $maxEdge / max($sourceWidth, $sourceHeight));
        $width  = max(1, (int)round($sourceWidth * $scale));
        $height = max(1, (int)round($sourceHeight * $scale));

        $canvas = imagecreatetruecolor($width, $height);
        if (!$canvas) return false;

        // JPEG has no alpha channel. Filling white keeps transparent PNG/WebP
        // screenshots readable rather than replacing transparent pixels with black.
        $white = imagecolorallocate($canvas, 255, 255, 255);
        imagefill($canvas, 0, 0, $white);
        if (!imagecopyresampled($canvas, $source, 0, 0, 0, 0, $width, $height, $sourceWidth, $sourceHeight)) {
            imagedestroy($canvas);
            return false;
        }

        return $canvas;
    }

    /** @param resource|\GdImage $source @return resource|\GdImage */
    private static function orientAttendanceProof($source, string $path)
    {
        if (!function_exists('exif_read_data') || !function_exists('imagerotate')) {
            return $source;
        }

        $exif = @exif_read_data($path, 'IFD0');
        $orientation = is_array($exif) ? (int)($exif['Orientation'] ?? 1) : 1;
        $degrees = match ($orientation) {
            3 => 180,
            6 => -90,
            8 => 90,
            default => 0,
        };
        if ($degrees === 0) return $source;

        $rotated = @imagerotate($source, $degrees, 0);
        if (!$rotated) return $source;
        imagedestroy($source);
        return $rotated;
    }

    private static function validateUpload(array $file, string $category, array $config): void
    {
        if (($file['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_NO_FILE) {
            Response::error('File is required', 422);
        }

        if (($file['error'] ?? UPLOAD_ERR_OK) !== UPLOAD_ERR_OK) {
            Response::error('Upload failed with code ' . (string)$file['error'], 422);
        }

        $tmpName = (string)($file['tmp_name'] ?? '');
        if ($tmpName === '' || !is_file($tmpName)) {
            Response::error('Uploaded file is not available', 422);
        }

        // filesize() on the temp file, not $file['size']. PHP fills that in for a
        // real multipart upload, but put() also accepts a hand-built $file array
        // on the CLI import path, where the size is whatever the caller claimed.
        $size = (int)(filesize($tmpName) ?: 0);
        if ($size <= 0) {
            Response::error('Uploaded file is empty', 422);
        }
        if ($size > (int)$config['max_bytes']) {
            Response::error("{$category} file must be " . self::formatBytes((int)$config['max_bytes']) . ' or less', 422);
        }

        $originalName = self::safeOriginalName((string)($file['name'] ?? ''));
        $extension = strtolower(pathinfo($originalName, PATHINFO_EXTENSION));
        if ($extension === '' || in_array($extension, self::DANGEROUS_EXTENSIONS, true)) {
            Response::error('This file type is not allowed', 422);
        }
        if (!in_array($extension, $config['extensions'], true)) {
            Response::error("{$category} file extension is not allowed", 422);
        }

        $mime = self::detectMime($tmpName, $extension);
        if (!in_array($mime, $config['mimes'], true)) {
            Response::error("{$category} file MIME type is not allowed", 422);
        }

        self::assertContentMatchesExtension($tmpName, $extension);
    }

    /**
     * Confirm the bytes actually are what the extension claims.
     *
     * detectMime() prefers finfo, but when the fileinfo extension is missing it
     * falls back to a lookup keyed on the extension — which makes the MIME check
     * above circular, since the name decides both sides of the comparison. This
     * reads the file header instead, so the check holds either way.
     *
     * Only formats with an unambiguous signature are checked. doc/xls/csv/txt are
     * deliberately skipped: plenty of real-world .xls files are HTML or TSV (this
     * codebase's own export writes one), and rejecting those would break uploads
     * that work today.
     */
    private static function assertContentMatchesExtension(string $path, string $extension): void
    {
        $handle = fopen($path, 'rb');
        if ($handle === false) {
            return;
        }
        $head = (string)fread($handle, 1024);
        fclose($handle);

        $ok = match ($extension) {
            // The PDF spec tolerates leading bytes before the header, and scanners
            // do emit them, so search the first block rather than demanding offset 0.
            'pdf' => str_contains($head, '%PDF-'),
            'jpg', 'jpeg' => str_starts_with($head, "\xFF\xD8\xFF"),
            'png' => str_starts_with($head, "\x89PNG\r\n\x1A\n"),
            'webp' => str_starts_with($head, 'RIFF') && substr($head, 8, 4) === 'WEBP',
            default => true,
        };

        if (!$ok) {
            Response::error('File contents do not match the .' . $extension . ' file type', 422);
        }
    }

    private static function detectMime(string $path, string $extension): string
    {
        if (function_exists('finfo_open')) {
            $finfo = finfo_open(FILEINFO_MIME_TYPE);
            if ($finfo) {
                $mime = finfo_file($finfo, $path);
                finfo_close($finfo);
                if (is_string($mime) && $mime !== '') {
                    return $mime;
                }
            }
        }

        return match ($extension) {
            'pdf' => 'application/pdf',
            'doc' => 'application/msword',
            'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'xls' => 'application/vnd.ms-excel',
            'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'csv' => 'text/csv',
            'txt' => 'text/plain',
            'jpg', 'jpeg' => 'image/jpeg',
            'png' => 'image/png',
            'webp' => 'image/webp',
            'mp4' => 'video/mp4',
            'mov' => 'video/quicktime',
            'webm' => 'video/webm',
            default => 'application/octet-stream',
        };
    }

    private static function relativeUploadsPath(string $absolutePath): string
    {
        $root = rtrim(str_replace('\\', '/', ROOT_PATH), '/');
        $path = str_replace('\\', '/', $absolutePath);

        return ltrim(str_replace($root, '', $path), '/');
    }

    private static function safeOriginalName(string $name): string
    {
        $name = trim(basename(str_replace('\\', '/', $name)));
        $name = preg_replace('/[\x00-\x1F\x7F]+/', '', $name) ?: 'upload.bin';

        return substr($name, 0, 255);
    }

    private static function safeDownloadName(string $name): string
    {
        $name = self::safeOriginalName($name);

        return $name !== '' ? $name : 'attachment';
    }

    private static function normalizeSlug(string $value): string
    {
        $value = strtolower(trim($value));
        $value = preg_replace('/[^a-z0-9_]+/', '_', $value) ?? '';

        return trim($value, '_');
    }

    private static function formatBytes(int $bytes): string
    {
        if ($bytes >= 1024 * 1024) {
            return (string)round($bytes / 1024 / 1024, 1) . ' MB';
        }

        return (string)round($bytes / 1024, 1) . ' KB';
    }
}
