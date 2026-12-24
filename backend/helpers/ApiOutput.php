<?php
declare(strict_types=1);

/**
 * Holds the API's answer until the request ends, then (1) lets RequestKeys
 * keep a copy of a save's answer, and (2) gzips JSON (checklist 4.2).
 *
 * Why here and not in Apache: the server-wide deflate list on the VPS leaves
 * out application/json, it is shared by every site on the machine, and a
 * site-level .htaccess attempt broke the compression of the JS files. Doing it
 * in PHP touches nothing but this API.
 *
 * File downloads (FileStore::stream, the import error CSV) close every buffer
 * before they write, so they never come through here and keep their exact
 * Content-Length.
 */
final class ApiOutput
{
    /** Below this a gzip header costs about what it saves. */
    private const MIN_GZIP_BYTES = 1024;

    private static int $level = 0;

    /** @var list<callable(string, int): void> */
    private static array $finishers = [];

    public static function start(): void
    {
        ob_start();
        self::$level = ob_get_level();
        register_shutdown_function([self::class, 'finish']);
    }

    /** Called with the body and status code just before the answer is sent. */
    public static function onFinish(callable $finisher): void
    {
        self::$finishers[] = $finisher;
    }

    public static function finish(): void
    {
        // A download closed our buffer and has already sent its bytes.
        if (self::$level === 0 || ob_get_level() < self::$level) {
            return;
        }
        // Anything a controller opened on top of ours belongs to the answer.
        while (ob_get_level() > self::$level) {
            ob_end_flush();
        }
        $body   = (string) ob_get_contents();
        $status = http_response_code() ?: 200;

        $fatal = error_get_last();
        if ($fatal !== null && in_array($fatal['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
            $status = 500;
        }

        foreach (self::$finishers as $finisher) {
            try {
                $finisher($body, $status);
            } catch (\Throwable $e) {
                error_log('[ApiOutput] ' . $e->getMessage());
            }
        }

        if (!self::shouldGzip($body)) {
            ob_end_flush();
            return;
        }
        $gz = gzencode($body, 5);
        if ($gz === false) {
            ob_end_flush();
            return;
        }
        ob_end_clean();
        header('Content-Encoding: gzip');
        header('Vary: Accept-Encoding', false);
        header('Content-Length: ' . strlen($gz));
        echo $gz;
    }

    private static function shouldGzip(string $body): bool
    {
        if (headers_sent() || strlen($body) < self::MIN_GZIP_BYTES || !function_exists('gzencode')) {
            return false;
        }
        if (ini_get('zlib.output_compression')) {
            return false;
        }
        if (!str_contains(strtolower((string) ($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '')), 'gzip')) {
            return false;
        }
        $json = false;
        foreach (headers_list() as $header) {
            $h = strtolower($header);
            if (str_starts_with($h, 'content-encoding:') || str_starts_with($h, 'content-length:')) {
                return false;
            }
            if (str_starts_with($h, 'content-type:') && str_contains($h, 'application/json')) {
                $json = true;
            }
        }
        return $json;
    }
}
