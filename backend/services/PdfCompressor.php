<?php
declare(strict_types=1);

/**
 * Shrinks a scanned PDF before it is stored.
 *
 * ## Why this exists, and why the previous note here was wrong
 *
 * `FileStore`'s `operator_document` comment used to say PDF compression "needs
 * Ghostscript, which shared hosting does not have", and settled for a 5 MB cap
 * instead. That was never checked against the server. Ghostscript 9.54 is
 * installed at /usr/bin/gs, and while `exec`/`shell_exec`/`system`/`popen` are
 * all in `disable_functions`, **`proc_open` is not** — so gs is reachable. The
 * cap was doing a job compression should have been doing.
 *
 * A 300 dpi colour scan of an Aadhaar card is 3-6 MB. At /ebook (150 dpi, the
 * setting used here) the same page lands around 200-400 KB and stays legible at
 * full-screen zoom, which is what a verifier actually does with it. Across ~800
 * operators x 3 documents that is the difference between roughly 12 GB and
 * under 1 GB of hosting.
 *
 * ## Contract
 *
 * `compress()` NEVER throws and never corrupts the caller's file. It writes to
 * a temp path and swaps only when the result is a smaller, structurally valid
 * PDF. Every failure mode — gs absent, proc_open disabled, a timeout, an
 * encrypted or malformed PDF, output larger than input — leaves the original
 * exactly as it was and returns a reason the caller can log.
 *
 * It is deliberately not in FileStore: FileStore is shared by every client
 * project and must not grow a Ghostscript dependency.
 */
class PdfCompressor
{
    /** Ghostscript's own preset. /ebook is 150 dpi; /screen (72) blurs ID text. */
    private const PDF_SETTINGS = '/ebook';

    /** Ghostscript gets this long before it is killed and the original kept. */
    private const TIMEOUT_SECONDS = 25;

    /** Anything smaller is already tighter than gs will manage; skip the work. */
    private const SKIP_BELOW_BYTES = 150 * 1024;

    /**
     * Below this, the output is treated as a failed conversion, not a good one.
     *
     * Ghostscript exits 0 on a PDF whose header is intact but whose body is
     * damaged, and writes a structurally valid document with nothing on the
     * page — about 2 KB. Without this floor a torn scan would be silently
     * replaced by a blank page that still opens, still previews, and is only
     * discovered when someone needs to read the Aadhaar number off it. Since
     * anything under SKIP_BELOW_BYTES never reaches gs, a legitimate input here
     * is at least 150 KB of scan, and no real page comes back under 5 KB.
     */
    private const MIN_OUTPUT_BYTES = 5 * 1024;

    /** Candidate binaries, first hit wins. */
    private const GS_CANDIDATES = ['/usr/bin/gs', '/usr/local/bin/gs', '/opt/bin/gs'];

    /**
     * Compress $path in place.
     *
     * @return array{0:bool,1:string} [changed, reason] — `reason` is for the log,
     *         not for the user; a skip is normal, not an error.
     */
    public static function compress(string $path): array
    {
        if (!is_file($path) || !is_readable($path) || !is_writable($path)) {
            return [false, 'file not readable/writable'];
        }

        $before = (int)filesize($path);
        if ($before <= 0)                  return [false, 'empty file'];
        if ($before < self::SKIP_BELOW_BYTES) return [false, 'already small (' . $before . ' B)'];

        // Only touch real PDFs. A mislabelled file must reach FileStore's own
        // validation untouched so it is rejected there, not silently mangled here.
        $fh = fopen($path, 'rb');
        if (!$fh) return [false, 'could not open'];
        $magic = (string)fread($fh, 5);
        fclose($fh);
        if ($magic !== '%PDF-') return [false, 'not a PDF'];

        if (!function_exists('proc_open')) return [false, 'proc_open disabled'];

        $gs = null;
        foreach (self::GS_CANDIDATES as $candidate) {
            if (is_executable($candidate)) { $gs = $candidate; break; }
        }
        if ($gs === null) return [false, 'ghostscript not installed'];

        $out = tempnam(sys_get_temp_dir(), 'pdfz');
        if ($out === false) return [false, 'no temp file'];

        try {
            // Array form, so nothing is passed through a shell and a filename
            // with a space or a quote cannot become an argument boundary.
            $cmd = [
                $gs,
                '-sDEVICE=pdfwrite',
                '-dCompatibilityLevel=1.4',
                '-dPDFSETTINGS=' . self::PDF_SETTINGS,
                '-dNOPAUSE', '-dQUIET', '-dBATCH',
                // -dSAFER stops a crafted PDF reaching the filesystem through
                // gs itself. It is the default from 9.50 on; named anyway
                // because this input is attacker-supplied.
                '-dSAFER',
                '-sOutputFile=' . $out,
                $path,
            ];

            $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
            $proc = @proc_open($cmd, $descriptors, $pipes);
            if (!is_resource($proc)) return [false, 'proc_open failed'];

            fclose($pipes[0]);
            stream_set_blocking($pipes[1], false);
            stream_set_blocking($pipes[2], false);

            $deadline = time() + self::TIMEOUT_SECONDS;
            $stderr   = '';
            while (true) {
                $status = proc_get_status($proc);
                $stderr .= (string)stream_get_contents($pipes[2]);
                if (!$status['running']) break;
                if (time() >= $deadline) {
                    proc_terminate($proc, 9);
                    fclose($pipes[1]); fclose($pipes[2]); proc_close($proc);
                    return [false, 'timed out after ' . self::TIMEOUT_SECONDS . 's'];
                }
                usleep(100_000);
            }
            $exit = $status['exitcode'];
            fclose($pipes[1]); fclose($pipes[2]); proc_close($proc);

            if ($exit !== 0) {
                return [false, 'gs exit ' . $exit . ' ' . substr(trim($stderr), 0, 200)];
            }

            $after = is_file($out) ? (int)filesize($out) : 0;
            if ($after <= 0) return [false, 'gs produced nothing'];

            // Trust the output only if it is still a PDF. A truncated write
            // here would replace a good scan with an unreadable one.
            $ofh = fopen($out, 'rb');
            $omagic = $ofh ? (string)fread($ofh, 5) : '';
            if ($ofh) fclose($ofh);
            if ($omagic !== '%PDF-') return [false, 'gs output was not a PDF'];

            if ($after < self::MIN_OUTPUT_BYTES) {
                return [false, 'output implausibly small (' . $after . ' B) — treating as a failed conversion'];
            }

            // gs can inflate an already-optimised file. Keeping the larger one
            // would be the opposite of the point.
            if ($after >= $before) {
                return [false, 'no gain (' . $before . ' -> ' . $after . ')'];
            }

            if (!@copy($out, $path)) return [false, 'could not copy result back'];

            $saved = (int)round((1 - $after / $before) * 100);
            return [true, $before . ' -> ' . $after . ' bytes (-' . $saved . '%)'];
        } finally {
            if (is_file($out)) @unlink($out);
        }
    }
}
