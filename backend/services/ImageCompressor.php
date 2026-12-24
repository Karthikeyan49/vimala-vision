<?php
declare(strict_types=1);

/**
 * Shrink an uploaded photo in place, before it is stored.
 *
 * The sibling of PdfCompressor, for the files it deliberately will not touch.
 * PdfCompressor's own note says photos skip it because Ghostscript is a PDF
 * tool and running it over a JPEG either no-ops or corrupts the file — which
 * was true, and left every image document stored exactly as it arrived. A
 * profile photo off a modern phone is 3-6 MB of 4000x3000 pixels to show a
 * face in a 40px circle.
 *
 * ## The contract is PdfCompressor's, deliberately
 *
 * `compress()` rewrites the file at `$path` and returns [bool, why]. It NEVER
 * throws and never fails an upload: a photo that cannot be shrunk is a photo
 * stored at its original size, not a document the desk could not file. Every
 * failure mode — GD absent, an unreadable file, a format nothing can decode —
 * returns [false, reason] and leaves the original untouched.
 *
 * ## What it does
 *
 * Caps the long edge and re-encodes as JPEG at a quality that keeps a scanned
 * ID legible. Re-encoding also strips EXIF, which is worth having on its own:
 * a phone photo carries the GPS coordinates of wherever it was taken.
 *
 * Transparency is flattened onto white rather than kept. These are photographs
 * and scans of documents; a transparent PNG of an Aadhaar card does not exist,
 * and flattening is what makes JPEG's much smaller output available.
 */
class ImageCompressor
{
    /**
     * Long edge, in pixels. 1600 keeps the small print on a scanned ID card
     * readable at full-screen zoom, which is what a verifier actually does
     * with it, while cutting a 4000px phone photo to a sixth of its area.
     */
    private const MAX_EDGE = 1600;

    /** JPEG quality. 82 is where re-encoding artefacts stop being visible. */
    private const QUALITY = 82;

    /**
     * Anything smaller is already tighter than a re-encode will manage, and the
     * decode costs more than it saves.
     */
    private const SKIP_BELOW_BYTES = 120 * 1024;

    /**
     * Refuse to decode anything that would allocate an absurd canvas. A 30000 x
     * 30000 PNG is ~3.6 GB decoded — small on disk, fatal in memory — so the
     * dimensions are checked before a single pixel is allocated.
     */
    private const MAX_INPUT_PIXELS = 40_000_000;

    /**
     * @return array{0: bool, 1: string} [was it rewritten, why / why not]
     */
    public static function compress(string $path): array
    {
        if (!is_file($path) || !is_readable($path) || !is_writable($path)) {
            return [false, 'file not readable/writable'];
        }

        $before = (int)filesize($path);
        if ($before <= 0)                     return [false, 'empty file'];
        if ($before < self::SKIP_BELOW_BYTES) return [false, 'already small (' . $before . ' B)'];

        if (!function_exists('imagecreatetruecolor') || !function_exists('imagejpeg')) {
            return [false, 'GD not available'];
        }

        $info = @getimagesize($path);
        if (!is_array($info) || ($info[0] ?? 0) < 1 || ($info[1] ?? 0) < 1) {
            // Not an image, or one nothing here can read. It must reach
            // FileStore's own validation untouched so it is rejected there
            // rather than silently mangled here.
            return [false, 'not a readable image'];
        }

        [$width, $height] = [(int)$info[0], (int)$info[1]];
        if ($width * $height > self::MAX_INPUT_PIXELS) {
            return [false, 'image too large to decode safely (' . $width . 'x' . $height . ')'];
        }

        $source = match ((int)($info[2] ?? 0)) {
            IMAGETYPE_JPEG => function_exists('imagecreatefromjpeg') ? @imagecreatefromjpeg($path) : false,
            IMAGETYPE_PNG  => function_exists('imagecreatefrompng')  ? @imagecreatefrompng($path)  : false,
            IMAGETYPE_WEBP => function_exists('imagecreatefromwebp') ? @imagecreatefromwebp($path) : false,
            default        => false,
        };
        if ($source === false) return [false, 'unsupported image format'];

        try {
            $scale  = min(1.0, self::MAX_EDGE / max($width, $height));
            $target = [max(1, (int)round($width * $scale)), max(1, (int)round($height * $scale))];

            $canvas = @imagecreatetruecolor($target[0], $target[1]);
            if ($canvas === false) return [false, 'could not allocate canvas'];

            // White, not black: a scan with a transparent margin should come out
            // looking like paper, and JPEG has no alpha to keep either way.
            $white = imagecolorallocate($canvas, 255, 255, 255);
            if ($white !== false) imagefilledrectangle($canvas, 0, 0, $target[0], $target[1], $white);

            $ok = @imagecopyresampled($canvas, $source, 0, 0, 0, 0, $target[0], $target[1], $width, $height);
            if (!$ok) {
                imagedestroy($canvas);
                return [false, 'resample failed'];
            }

            // To a temp file first. Writing over the upload in place would leave
            // a truncated file behind if the encode failed halfway, and that
            // file is what would then get stored.
            $tmp = @tempnam(sys_get_temp_dir(), 'imgc');
            if ($tmp === false) {
                imagedestroy($canvas);
                return [false, 'could not create temp file'];
            }

            $encoded = @imagejpeg($canvas, $tmp, self::QUALITY);
            imagedestroy($canvas);

            $after = $encoded ? (int)(filesize($tmp) ?: 0) : 0;
            if (!$encoded || $after <= 0) {
                @unlink($tmp);
                return [false, 'encode failed'];
            }

            // Keep the original when the re-encode is no smaller — an already
            // well-compressed JPEG can come out bigger, and storing the larger
            // of the two would be the opposite of the point.
            if ($after >= $before) {
                @unlink($tmp);
                return [false, 'no saving (' . $before . ' B -> ' . $after . ' B)'];
            }

            if (!@rename($tmp, $path) && !@copy($tmp, $path)) {
                @unlink($tmp);
                return [false, 'could not replace the original'];
            }
            @unlink($tmp);

            return [true, $before . ' B -> ' . $after . ' B at ' . $target[0] . 'x' . $target[1]];
        } finally {
            if ($source instanceof \GdImage) imagedestroy($source);
        }
    }
}
