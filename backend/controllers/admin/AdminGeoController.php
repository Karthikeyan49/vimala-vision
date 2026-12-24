<?php
declare(strict_types=1);

/**
 * the business — resolving a shortened map link.
 *
 * A maps.app.goo.gl link carries no coordinates. It carries a redirect to a
 * long URL that does, and the browser cannot follow it: the request is
 * cross-origin, Google sends no CORS headers, and `fetch` therefore cannot read
 * the Location it comes back with. The desk was told to "open it in Maps and
 * copy the full URL from the address bar" — which works, and which nobody
 * remembers to do while a customer is on the phone reading out a link their
 * technician sent on WhatsApp.
 *
 * The server has no such restriction. It follows the redirect, hands back the
 * long URL, and the same parser that already reads a pasted long link reads it.
 *
 * GET /admin/geo/resolve?url=<short link>
 */
class AdminGeoController
{
    /** Only the link shorteners Maps itself hands out. Nothing else is followed. */
    private const ALLOWED_HOSTS = [
        'maps.app.goo.gl',
        'goo.gl',
        'g.co',
        'maps.google.com',
        'www.google.com',
        'google.com',
    ];

    /** Why the last resolve failed. Logged for an admin, never returned. */
    private static string $lastFailure = '';

    public function resolve(Request $request): void
    {
        $url = trim((string)$request->query('url'));
        if ($url === '') Response::error('No link given', 422);
        if (strlen($url) > 2048) Response::error('That link is too long to be a map link', 422);

        /*
         * The allowlist is the security boundary, not a convenience.
         *
         * This endpoint fetches a URL chosen by the caller, which is a
         * server-side request forgery in the making: without the check, an
         * authenticated user could aim it at 169.254.169.254 or at something on
         * the host's own network and read the reply through the error message.
         * Only hosts Google actually shortens with are followed, and the scheme
         * is forced to https so file:// and gopher:// are not options either.
         */
        $parts = parse_url($url);
        $host  = strtolower($parts['host'] ?? '');
        $scheme = strtolower($parts['scheme'] ?? '');
        if ($scheme !== 'https' && $scheme !== 'http') {
            Response::error('A map link has to start with http:// or https://', 422);
        }
        if (!in_array($host, self::ALLOWED_HOSTS, true)) {
            Response::error('Only Google Maps links can be resolved here', 422);
        }

        $final = $this->followRedirects($url);
        if ($final === null) {
            /*
             * Why it failed is in the log, not in the reply.
             *
             * "Could not be opened" covered three different causes — a dead
             * link, a PHP with no way to make an outbound HTTPS request, and a
             * curl with no CA bundle — and said none of them. The desk cannot
             * act on any of it either way, so they get the one instruction that
             * always works; whoever runs the server gets the reason.
             */
            error_log('[Geo] could not resolve ' . $url . ' — ' . (self::$lastFailure ?: 'unknown'));
            Response::error('That link could not be opened. Open it in Maps and copy the full URL instead.', 502);
        }

        Response::success(['url' => $final], 'Link resolved');
    }

    /**
     * Follow up to five redirects and return where they land.
     *
     * Hand-rolled rather than CURLOPT_FOLLOWLOCATION so every hop can be
     * re-checked against the allowlist — an open redirect on one of those hosts
     * would otherwise walk us straight out of it. HEAD rather than GET because
     * the body is a whole Maps page and none of it is wanted.
     */
    private function followRedirects(string $url): ?string
    {
        for ($hop = 0; $hop < 5; $hop++) {
            $head = $this->head($url);
            if ($head === null) return null;
            [$status, $headers] = $head;

            if ($status >= 300 && $status < 400) {
                if (!preg_match('/^Location:\s*(.+)$/mi', $headers, $m)) {
                    self::$lastFailure = 'a ' . $status . ' with no Location header';
                    return null;
                }
                $next = trim($m[1]);
                // A relative Location is resolved against the host we are on.
                if (!preg_match('#^https?://#i', $next)) {
                    $parts = parse_url($url);
                    $next  = ($parts['scheme'] ?? 'https') . '://' . ($parts['host'] ?? '') . $next;
                }
                $host = strtolower(parse_url($next, PHP_URL_HOST) ?: '');
                if (!in_array($host, self::ALLOWED_HOSTS, true)) {
                    self::$lastFailure = 'redirected off the allowlist, to ' . $host;
                    return null;
                }
                $url = $next;
                continue;
            }

            // 200, or a 405 on the HEAD — either way this is where it lands.
            return $url;
        }

        self::$lastFailure = 'more than five redirects';
        return null;
    }

    /**
     * One request, returning [status, raw headers], by whichever means the host
     * has. Null when the request could not be made at all.
     *
     * curl is preferred and a stream is the fallback: a PHP built without curl
     * but with openssl can still follow a redirect, and on a shared host that
     * is the difference between this feature working and a 502 nobody can
     * explain. Certificates are verified in both paths — this endpoint fetches
     * a URL on the caller's say-so, and turning verification off to make a
     * redirect follow would trade an SSRF guard for a man-in-the-middle.
     */
    private function head(string $url): ?array
    {
        if (function_exists('curl_init')) return $this->headViaCurl($url);
        if (ini_get('allow_url_fopen')) return $this->headViaStream($url);

        self::$lastFailure = 'this PHP has neither curl nor allow_url_fopen';
        return null;
    }

    private function headViaCurl(string $url): ?array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_NOBODY         => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER         => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_TIMEOUT        => 6,
            CURLOPT_CONNECTTIMEOUT => 4,
            // Maps serves a different redirect to a bare client.
            CURLOPT_USERAGENT      => 'Mozilla/5.0 (compatible; VimalaVision/1.0)',
            CURLOPT_PROTOCOLS      => CURLPROTO_HTTP | CURLPROTO_HTTPS,
        ]);
        $body   = curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $error  = curl_error($ch);
        curl_close($ch);

        if ($body === false) {
            // The commonest of these by far is "unable to get local issuer
            // certificate", which means this PHP has no CA bundle configured
            // (curl.cainfo) rather than anything being wrong with the link.
            self::$lastFailure = 'curl: ' . ($error ?: 'request failed');
            return null;
        }
        return [$status, (string)$body];
    }

    /** The same request through a stream, for a PHP built without curl. */
    private function headViaStream(string $url): ?array
    {
        $context = stream_context_create([
            'http' => [
                'method'          => 'HEAD',
                'follow_location' => 0,
                'ignore_errors'   => true,
                'timeout'         => 6,
                'user_agent'      => 'Mozilla/5.0 (compatible; VimalaVision/1.0)',
            ],
            'ssl' => ['verify_peer' => true, 'verify_peer_name' => true],
        ]);

        // The headers are what is wanted; $http_response_header is how a stream
        // hands them back, and it is only set once the request has been made.
        $body = @file_get_contents($url, false, $context);
        if ($body === false && !isset($http_response_header)) {
            self::$lastFailure = 'stream: the request could not be made';
            return null;
        }

        $headers = implode("\n", $http_response_header ?? []);
        $status  = 0;
        if (preg_match('#^HTTP/\S+\s+(\d{3})#', $headers, $m)) $status = (int)$m[1];
        if ($status === 0) {
            self::$lastFailure = 'stream: no status line came back';
            return null;
        }
        return [$status, $headers];
    }
}
