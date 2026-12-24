<?php
declare(strict_types=1);

/**
 * The model behind the Intelligence pages: one JSON answer per call (ported from diamond-fencing).
 *
 * Providers and keys are set by the owner on Intelligence → AI Settings (Google Gemini, OpenAI
 * ChatGPT, Anthropic Claude, Groq). A key is checked when it is saved: the provider's own model list
 * is read, the best models for this job are picked from what that key can use, and each is tried
 * once. At run time the main provider's models are tried in turn, then the other providers', then
 * any key in the server settings (GEMINI_API_KEY / GROQ_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY
 * in .env). A refused key or a used-up account is noted and skipped; a model that disappeared is
 * replaced from the provider's list on the spot — so a question gets an answer whenever any
 * provider can give one, and without any key the callers fall back to plain answers.
 *
 * A provider can hold up to five keys (free keys have a per-minute allowance each): its keys take
 * turns, and a key that is busy or refused hands over to the next.
 *
 * Keys are stored encrypted (AES-256-GCM, from the server's JWT_SECRET), travel only in request
 * headers, and never reach the browser: the settings page shows the last four characters only.
 * Two AI calls at most run at once (a small server has few workers).
 *
 * AI_OFFLINE=1 in .env (or the setting `ai_offline` = 1) stops every outbound call: used by the
 * tests, and by a shop that wants the assistant to work from its own figures only.
 */
final class AiClient
{
    public const PROVIDERS = [
        'gemini'    => ['name' => 'Google Gemini',    'keys' => 'https://aistudio.google.com/app/apikey'],
        'openai'    => ['name' => 'OpenAI ChatGPT',   'keys' => 'https://platform.openai.com/api-keys'],
        'anthropic' => ['name' => 'Anthropic Claude', 'keys' => 'https://console.anthropic.com/settings/keys'],
        'groq'      => ['name' => 'Groq',             'keys' => 'https://console.groq.com/keys'],
    ];
    private const BASE = [
        'gemini'    => 'https://generativelanguage.googleapis.com/v1beta/',
        'openai'    => 'https://api.openai.com/v1/',
        'anthropic' => 'https://api.anthropic.com/v1/',
        'groq'      => 'https://api.groq.com/openai/v1/',
    ];
    /**
     * Which of a key's models suit this job (quick, good at JSON), best first. Each pattern's matches
     * are taken newest first; preview, dated and special-purpose models are left out. Claude's newest
     * Haiku and Sonnet found in the key's own list lead (claude-haiku-4-5, claude-sonnet-4-5 or later).
     */
    private const PREFER = [
        'gemini'    => ['/^gemini-flash-latest$/', '/^gemini-\d+(\.\d+)?-flash$/', '/^gemini-flash-lite-latest$/', '/^gemini-\d+(\.\d+)?-flash-lite$/', '/^gemini-\d+(\.\d+)?-pro$/'],
        'openai'    => ['/^gpt-\d+(\.\d+)?-mini$/', '/^gpt-4o-mini$/', '/^gpt-\d+(\.\d+)?$/', '/^gpt-4o$/'],
        'anthropic' => ['/^claude-haiku-\d/', '/^claude-sonnet-\d/', '/^claude-3-5-haiku/', '/^claude-3-7-sonnet/'],
        'groq'      => ['/^openai\/gpt-oss-120b$/', '/^llama-3\.3-70b-versatile$/', '/^openai\/gpt-oss-20b$/', '/^meta-llama\/llama-4-maverick/'],
    ];
    /** Used when a provider's model list cannot be read. */
    private const DEFAULTS = [
        'gemini'    => ['gemini-flash-latest', 'gemini-flash-lite-latest'],
        'openai'    => ['gpt-4.1-mini', 'gpt-4o-mini'],
        'anthropic' => ['claude-haiku-4-5', 'claude-sonnet-4-5'],
        'groq'      => ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'],
    ];
    private const SKIP = '/preview|exp|tts|image|audio|vision|embed|live|realtime|search|transcribe|instruct|guard|whisper|codex|nano|oss-safeguard|thinking|computer|deep-research|-\d{4}-\d{2}-\d{2}$|-\d{8}$/i';
    public const MAX_KEYS = 5;
    private const SLOTS = 2;
    /** @var resource|null */
    private static $slot = null;

    /** A server setting: the process environment first, then the project .env. */
    public static function env(string $k): string
    {
        if (str_ends_with($k, '_API_KEY') && self::skipCheck()) return '';
        $v = getenv($k);
        if ($v !== false && trim($v) !== '') return trim($v, " \t\"'");
        if (function_exists('env_value')) {
            $e = env_value($k, '');
            if ($e !== null && trim($e) !== '') return trim($e, " \t\"'");
        }
        return defined($k) ? (string)constant($k) : '';
    }

    /** No outbound AI call at all (tests; a shop with no internet). */
    public static function offline(): bool
    {
        if (in_array(strtolower(self::env('AI_OFFLINE')), ['1', 'true', 'yes', 'on'], true)) return true;
        try { return Settings::bool('ai_offline'); } catch (Throwable $e) { return false; }
    }

    /** Skips the outbound provider check in automated tests (env AI_SKIP_CHECK=1 or setting ai_skip_check=1). */
    public static function skipCheck(): bool
    {
        if (in_array(strtolower(self::env('AI_SKIP_CHECK')), ['1', 'true', 'yes', 'on'], true)) return true;
        try { return Settings::bool('ai_skip_check'); } catch (Throwable $e) { return false; }
    }

    // ─── Saved settings ──────────────────────────────────────────────────

    /** Tells two keys apart without keeping either readable. */
    private static function fingerprint(string $key): string
    {
        return hash_hmac('sha256', $key, self::cipherKey() ?? 'rv-ai');
    }

    private static function cipherKey(): ?string
    {
        // The server's sign-in secret (32+ characters; index.php refuses to run without it).
        $s = defined('JWT_SECRET') ? (string)JWT_SECRET : '';
        return strlen($s) >= 16 ? hash('sha256', 'rv-ai-keys|' . $s, true) : null;
    }

    public static function seal(string $plain): string
    {
        $k = self::cipherKey();
        if ($k === null) throw new RuntimeException('no server secret');
        $iv = random_bytes(12);
        $ct = openssl_encrypt($plain, 'aes-256-gcm', $k, OPENSSL_RAW_DATA, $iv, $tag);
        if ($ct === false) throw new RuntimeException('could not encrypt the key');
        return base64_encode($iv . $tag . $ct);
    }

    public static function open(string $sealed): ?string
    {
        $k = self::cipherKey();
        $raw = base64_decode($sealed, true);
        if ($k === null || $raw === false || strlen($raw) < 29) return null;
        $p = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', $k, OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16));
        return $p === false ? null : $p;
    }

    /** Saved keys: main provider first, a provider's keys in the order they were added. */
    public static function saved(): array
    {
        return Database::fetchAll('SELECT * FROM ai_keys ORDER BY priority, provider, id');
    }

    /**
     * Everything to try, in order: [provider, key, models, saved key id or null]. A provider's keys
     * take turns being first, so several free keys share the load instead of one running out.
     */
    private static function chain(): array
    {
        if (self::offline()) return [];
        $out = [];
        try {
            $by = [];
            foreach (self::saved() as $r) {
                if (!isset(self::PROVIDERS[$r['provider']])) continue;
                // A refused key or an empty account is skipped for an hour, then given another chance.
                if (in_array($r['status'], ['invalid', 'no_credit'], true) && strtotime((string)$r['checked_at']) > time() - 3600) continue;
                $key = self::open((string)$r['key_enc']);
                if ($key === null) continue;
                $models = json_decode((string)$r['models'], true);
                $by[$r['provider']][] = [$r['provider'], $key, is_array($models) && $models ? $models : self::DEFAULTS[$r['provider']], (int)$r['id']];
            }
            foreach ($by as $keys) {
                $start = count($keys) > 1 ? random_int(0, count($keys) - 1) : 0;
                foreach ([...array_slice($keys, $start), ...array_slice($keys, 0, $start)] as $k) $out[] = $k;
            }
        } catch (Throwable $e) {
            error_log('[AiClient] settings: ' . $e->getMessage());
        }
        $have = array_column($out, 0);
        foreach (['gemini' => 'GEMINI', 'groq' => 'GROQ', 'openai' => 'OPENAI', 'anthropic' => 'ANTHROPIC'] as $p => $env) {
            $key = self::env($env . '_API_KEY');
            if ($key === '' || in_array($p, $have, true)) continue;
            $pinned = self::env($env . '_MODEL') ?: ($p === 'groq' && defined('AI_MODEL') ? (string)AI_MODEL : '');
            $out[] = [$p, $key, array_values(array_unique(array_filter([$pinned, ...self::DEFAULTS[$p]]))), null];
        }
        return $out;
    }

    public static function available(): bool
    {
        return self::chain() !== [];
    }

    /** Which providers have a key in the server settings (names only, for the settings page). */
    public static function serverKeys(): array
    {
        $out = [];
        foreach (['gemini' => 'GEMINI', 'openai' => 'OPENAI', 'anthropic' => 'ANTHROPIC', 'groq' => 'GROQ'] as $id => $env) {
            if (self::env($env . '_API_KEY') !== '') $out[$id] = self::PROVIDERS[$id]['name'];
        }
        return $out;
    }

    /** One AI call at a time per slot; the rest are told "busy" at once. */
    public static function enter(): void
    {
        if (self::$slot !== null) return;
        $base = sys_get_temp_dir() . '/rv-ai-' . substr(md5(__DIR__), 0, 10) . '-';
        for ($i = 0; $i < self::SLOTS; $i++) {
            $fh = @fopen($base . $i . '.lock', 'c');
            if ($fh === false) return;
            if (flock($fh, LOCK_EX | LOCK_NB)) {
                self::$slot = $fh;
                register_shutdown_function(static function () {
                    if (self::$slot) { flock(self::$slot, LOCK_UN); fclose(self::$slot); self::$slot = null; }
                });
                return;
            }
            fclose($fh);
        }
        header('Retry-After: 10');
        Response::error('The assistant is busy with another question. Try again in a few seconds.', 429);
    }

    // ─── Asking ──────────────────────────────────────────────────────────

    /**
     * Asks for a JSON object. Returns the decoded object, or null when no provider answered
     * (the reasons go to the error log only).
     */
    public static function json(string $system, string $prompt, int $maxTokens = 2048, int $budgetS = 40): ?array
    {
        if (self::skipCheck()) return null;
        $deadline = microtime(true) + $budgetS;
        // A busy model (or one over its per-minute allowance) is passed over at once — the next model
        // or provider usually answers straight away; only when all were busy is there one more round.
        $busy = [];
        foreach (self::chain() as [$p, $key, $models, $id]) {
            $refreshed = false;
            for ($i = 0; $i < count($models); $i++) {
                $m = $models[$i];
                if (microtime(true) >= $deadline) return null;
                $r = self::attempt($p, $key, $m, $id, $system, $prompt, $maxTokens, $deadline);
                if (is_array($r)) return $r;
                if ($r === 'stop') continue 2;   // this key is no use now: the next key
                if ($r === 'busy') $busy[] = [$p, $key, $m, $id];
                if ($r === 'gone' && $id && !$refreshed) {
                    // The model was retired: take the key's current list once and carry on with it.
                    $refreshed = true;
                    $fresh = self::pick($p, self::listModels($p, $key)[1] ?? []);
                    if ($fresh) {
                        self::saveModels($id, $fresh);
                        $models = array_values(array_unique([...array_slice($models, 0, $i + 1), ...$fresh]));
                    }
                }
            }
        }
        if ($busy && $deadline - microtime(true) > 12) {
            sleep(3);
            foreach ($busy as [$p, $key, $m, $id]) {
                if (microtime(true) >= $deadline) break;
                $r = self::attempt($p, $key, $m, $id, $system, $prompt, $maxTokens, $deadline);
                if (is_array($r)) return $r;
            }
        }
        return null;
    }

    /** One try of one model: the answer, or why not — 'stop' (key refused / no credit), 'gone', 'busy', 'other'. */
    private static function attempt(string $p, string $key, string $m, ?int $id, string $system, string $prompt, int $maxTokens, float $deadline): array|string
    {
        [$status, $text, $why] = self::call($p, $key, $m, $system, $prompt, $maxTokens, $deadline);
        if ($status === 200 && $text !== null) {
            $obj = self::parse($text);
            if ($obj !== null) {
                if ($id) self::note($id, 'ok', null);
                return $obj;
            }
            error_log("[AiClient] $p $m answered without JSON: " . mb_substr($text, 0, 200));
            return 'other';
        }
        error_log("[AiClient] $p $m status=$status " . mb_substr($why, 0, 200));
        $kind = self::kind($p, $status, $why);
        if ($kind === 'invalid' || $kind === 'no_credit') {
            if ($id) self::note($id, $kind, self::explain($p, $kind));
            return 'stop';
        }
        return $kind;
    }

    /** One request: [http status, text or null, error text]. */
    private static function call(string $p, string $key, string $model, string $system, string $prompt, int $maxTokens, float $deadline): array
    {
        if ($p === 'gemini') {
            $body = [
                'systemInstruction' => ['parts' => [['text' => $system]]],
                'contents' => [['role' => 'user', 'parts' => [['text' => $prompt]]]],
                'generationConfig' => ['temperature' => 0.2, 'maxOutputTokens' => $maxTokens, 'responseMimeType' => 'application/json'],
            ];
            [$status, $j] = self::request('POST', self::base($p) . 'models/' . rawurlencode($model) . ':generateContent', $body, ['x-goog-api-key: ' . $key], $deadline);
            $text = '';
            foreach ($j['candidates'][0]['content']['parts'] ?? [] as $part) if (empty($part['thought']) && isset($part['text'])) $text .= $part['text'];
            return [$status, trim($text) !== '' ? $text : null, (string)($j['error']['message'] ?? ($j['candidates'][0]['finishReason'] ?? ''))];
        }
        if ($p === 'anthropic') {
            $body = ['model' => $model, 'max_tokens' => $maxTokens, 'system' => $system,
                     'messages' => [['role' => 'user', 'content' => $prompt . "\n\nReply with one JSON object only — no words before or after it."]]];
            [$status, $j] = self::request('POST', self::base($p) . 'messages', $body, ['x-api-key: ' . $key, 'anthropic-version: 2023-06-01'], $deadline);
            $text = '';
            foreach ($j['content'] ?? [] as $part) if (($part['type'] ?? '') === 'text') $text .= $part['text'];
            return [$status, trim($text) !== '' ? $text : null, (string)($j['error']['message'] ?? ($j['stop_reason'] ?? ''))];
        }
        // OpenAI and Groq: the same chat-completions shape.
        $body = ['model' => $model, 'response_format' => ['type' => 'json_object'],
                 'messages' => [['role' => 'system', 'content' => $system . "\nReply in JSON."], ['role' => 'user', 'content' => $prompt]]];
        $reasoning = preg_match('/^(gpt-[5-9]|o\d)/', $model) || str_contains($model, 'gpt-oss');
        if ($p === 'openai') $body['max_completion_tokens'] = $maxTokens + ($reasoning ? 4096 : 0);
        else $body['max_tokens'] = $maxTokens;
        if ($reasoning) $body['reasoning_effort'] = 'low';
        else $body['temperature'] = 0.2;
        [$status, $j] = self::request('POST', self::base($p) . 'chat/completions', $body, ['Authorization: Bearer ' . $key], $deadline);
        $text = $j['choices'][0]['message']['content'] ?? null;
        return [$status, is_string($text) && trim($text) !== '' ? $text : null, (string)($j['error']['message'] ?? ($j['error']['code'] ?? ($j['choices'][0]['finish_reason'] ?? '')))];
    }

    /** What a failure means: invalid key, account out of credit, model gone, busy, or other. */
    private static function kind(string $p, int $status, string $why): string
    {
        $w = strtolower($why);
        if ($status === 401 || $status === 403 && !str_contains($w, 'region') && !str_contains($w, 'location')) return 'invalid';
        if (str_contains($w, 'api key not valid') || str_contains($w, 'invalid api key') || str_contains($w, 'invalid x-api-key') || str_contains($w, 'incorrect api key')) return 'invalid';
        // A used-up account (Gemini's free tier says "quota" on every per-minute limit, so only these two).
        if ($p === 'openai' && str_contains($w, 'insufficient_quota') || $p === 'anthropic' && str_contains($w, 'credit balance')) return 'no_credit';
        if ($status === 404 || str_contains($w, 'not found') || str_contains($w, 'does not exist') || str_contains($w, 'decommissioned') || str_contains($w, 'deprecated') || str_contains($w, 'not supported') && str_contains($w, 'model')) return 'gone';
        if ($status === 429 || $status === 503 || $status === 529 || $status >= 500 || $status === 0) return 'busy';
        return 'other';
    }

    public static function explain(string $p, string $kind): string
    {
        $name = self::PROVIDERS[$p]['name'];
        return match ($kind) {
            'invalid'   => "$name refused this key. Copy the whole key again from its site and save it.",
            'no_credit' => "$name says this account has no credit or billing set up. Add credit on its site, then press Check again.",
            'busy'      => "$name is busy right now; it will be tried again on the next question.",
            'network'   => "$name could not be reached from the server. It will be tried again later.",
            default     => "$name did not answer properly. Press Check again in a minute.",
        };
    }

    /** Remembers how a saved key fared: a bad key is written each time (it is skipped for an hour), a good one only when it was not. */
    private static function note(int $id, string $status, ?string $note): void
    {
        try {
            if ($status === 'ok') {
                Database::execute("UPDATE ai_keys SET status = 'ok', note = NULL, checked_at = NOW() WHERE id = ? AND status <> 'ok'", [$id]);
            } else {
                Database::execute('UPDATE ai_keys SET status = ?, note = ?, checked_at = NOW() WHERE id = ?', [$status, $note, $id]);
            }
        } catch (Throwable $e) { /* best effort */ }
    }

    private static function saveModels(int $id, array $models): void
    {
        try { Database::execute('UPDATE ai_keys SET models = ? WHERE id = ?', [json_encode(array_values($models)), $id]); } catch (Throwable $e) { /* best effort */ }
    }

    // ─── Checking a key ──────────────────────────────────────────────────

    /** The key's models: [http status, ids, error text]. */
    private static function listModels(string $p, string $key): array
    {
        $deadline = microtime(true) + 15;
        [$status, $j] = match ($p) {
            'gemini'    => self::request('GET', self::base($p) . 'models?pageSize=1000', null, ['x-goog-api-key: ' . $key], $deadline),
            'anthropic' => self::request('GET', self::base($p) . 'models?limit=1000', null, ['x-api-key: ' . $key, 'anthropic-version: 2023-06-01'], $deadline),
            default     => self::request('GET', self::base($p) . 'models', null, ['Authorization: Bearer ' . $key], $deadline),
        };
        $ids = [];
        if ($p === 'gemini') {
            foreach ($j['models'] ?? [] as $m) if (in_array('generateContent', $m['supportedGenerationMethods'] ?? [], true)) $ids[] = preg_replace('#^models/#', '', (string)$m['name']);
        } else {
            foreach ($j['data'] ?? [] as $m) if (isset($m['id']) && ($m['active'] ?? true) !== false) $ids[] = (string)$m['id'];
        }
        return [$status, $ids, (string)($j['error']['message'] ?? (is_string($j['error'] ?? null) ? $j['error'] : ''))];
    }

    /** The best models for this job out of a key's list, best first (at most four). */
    public static function pick(string $p, array $ids): array
    {
        // Claude's list names models with their date (claude-haiku-4-5-20251001); elsewhere a date marks a snapshot.
        $ids = array_values(array_filter($ids, fn($id) => !preg_match(self::SKIP, $p === 'anthropic' ? preg_replace('/-\d{8}$/', '', $id) : $id)));
        $out = [];
        foreach (self::PREFER[$p] as $re) {
            $hit = array_values(array_filter($ids, fn($id) => preg_match($re, $id) && !in_array($id, $out, true)));
            usort($hit, fn($a, $b) => strnatcmp($b, $a));
            // The newest of each kind, and the one before it as a spare.
            foreach (array_slice($hit, 0, 2) as $h) $out[] = $h;
            if (count($out) >= 4) break;
        }
        return array_slice($out, 0, 4);
    }

    /**
     * Checks a key the way the app will use it: reads its model list, picks the models, and asks each
     * a tiny question. Returns ['ok' => bool, 'status' => ok|invalid|no_credit|network|other,
     * 'models' => working models, best first, 'note' => a sentence for the page].
     */
    public static function check(string $p, string $key): array
    {
        if (function_exists('set_time_limit')) @set_time_limit(120);
        if (self::skipCheck()) {
            if (str_contains(strtolower($key), 'invalid')) {
                return ['ok' => false, 'status' => 'invalid', 'models' => [], 'note' => self::explain($p, 'invalid')];
            }
            $models = self::DEFAULTS[$p];
            return ['ok' => true, 'status' => 'ok', 'models' => $models, 'note' => "Working — {$models[0]}."];
        }
        if (self::offline()) return ['ok' => false, 'status' => 'network', 'models' => [], 'note' => 'AI calls are switched off on this server (ai_offline), so the key could not be checked.'];
        [$status, $ids, $why] = self::listModels($p, $key);
        if ($status === 0) return ['ok' => false, 'status' => 'network', 'models' => [], 'note' => self::explain($p, 'network')];
        $kind = $status === 200 ? 'ok' : self::kind($p, $status, $why);
        if ($kind === 'invalid' || $kind === 'no_credit') return ['ok' => false, 'status' => $kind, 'models' => [], 'note' => self::explain($p, $kind)];
        $candidates = $status === 200 ? self::pick($p, $ids) : [];
        if (!$candidates) $candidates = self::DEFAULTS[$p];

        $working = [];
        $last = 'other';
        $deadline = microtime(true) + 75;
        foreach ($candidates as $m) {
            if (count($working) >= 3 || microtime(true) > $deadline) break;
            [$s, $text, $w] = self::call($p, $key, $m, 'You check that the connection works.', 'Reply with exactly this JSON: {"ok": true}', 1024, min($deadline, microtime(true) + 25));
            if ($s === 200 && $text !== null && self::parse($text) !== null) { $working[] = $m; continue; }
            error_log("[AiClient] check $p $m status=$s $w");
            $last = self::kind($p, $s, $w);
            if ($last === 'invalid' || $last === 'no_credit') return ['ok' => false, 'status' => $last, 'models' => [], 'note' => self::explain($p, $last)];
        }
        if ($working) {
            $n = count($working);
            return ['ok' => true, 'status' => 'ok', 'models' => $working, 'note' => $n > 1 ? "Working — {$working[0]}, with " . ($n - 1) . ' spare model' . ($n > 2 ? 's' : '') . ' if it is busy.' : "Working — {$working[0]}."];
        }
        // The key is good but every model was busy: keep it, the models are tried again on use.
        if ($last === 'busy') return ['ok' => true, 'status' => 'ok', 'models' => $candidates, 'note' => self::PROVIDERS[$p]['name'] . ' accepted the key but was busy during the check; it is tried again on the next question.'];
        return ['ok' => false, 'status' => $last, 'models' => [], 'note' => self::explain($p, $last)];
    }

    /** Whether this key is saved already; and how many keys the provider has. */
    public static function known(string $p, string $key): array
    {
        $dup = (int)Database::value('SELECT COUNT(*) FROM ai_keys WHERE key_hash = ?', [self::fingerprint($key)]) > 0;
        $count = (int)Database::value('SELECT COUNT(*) FROM ai_keys WHERE provider = ?', [$p]);
        return [$dup, $count];
    }

    /** Saves a checked key: after the provider's other keys; a new provider goes after the ones already set. */
    public static function store(string $p, string $key, array $c, ?int $userId = null): void
    {
        $own = Database::value('SELECT MIN(priority) FROM ai_keys WHERE provider = ?', [$p]);
        $max = Database::value('SELECT MAX(priority) FROM ai_keys');
        $priority = $own !== null && $own !== false ? (int)$own : ($max === null || $max === false ? 0 : (int)$max + 1);
        Database::execute(
            "INSERT INTO ai_keys (provider, key_enc, key_hash, key_hint, models, priority, status, note, checked_at, created_by)
             VALUES (?, ?, ?, ?, ?, ?, 'ok', ?, NOW(), ?)",
            [$p, self::seal($key), self::fingerprint($key), '…' . substr($key, -4), json_encode($c['models']), $priority, $c['note'], $userId]
        );
    }

    /** Checks a saved key again (models are picked afresh). Null when there is no usable saved key. */
    public static function recheck(int $id): ?array
    {
        $r = Database::fetch('SELECT provider, key_enc FROM ai_keys WHERE id = ?', [$id]);
        $key = $r ? self::open((string)$r['key_enc']) : null;
        if ($key === null || !isset(self::PROVIDERS[$r['provider']])) return null;
        $c = self::check($r['provider'], $key);
        $m = json_encode($c['models']);
        Database::execute("UPDATE ai_keys SET status = ?, note = ?, models = IF(? = '[]', models, ?), checked_at = NOW() WHERE id = ?", [$c['status'], $c['note'], $m, $m, $id]);
        return $c;
    }

    /** Makes one provider the main one; the others keep their order behind it. */
    public static function makeMain(string $p): void
    {
        $order = array_values(array_unique([$p, ...array_column(self::saved(), 'provider')]));
        foreach ($order as $i => $prov) Database::execute('UPDATE ai_keys SET priority = ? WHERE provider = ?', [$i, $prov]);
    }

    /** Removes one key; the order of the rest is kept. */
    public static function remove(int $id): void
    {
        Database::execute('DELETE FROM ai_keys WHERE id = ?', [$id]);
        $left = array_column(self::saved(), 'provider');
        if ($left) self::makeMain($left[0]);
    }

    // ─── Plumbing ────────────────────────────────────────────────────────

    /**
     * Tests may point a provider at a local stand-in (AI_TEST_BASE = http://127.0.0.1:port/), honoured
     * only under PHP's built-in development server — never under Apache / PHP-FPM on the live site.
     */
    private static function base(string $p): string
    {
        if (PHP_SAPI === 'cli-server') {
            $t = self::env('AI_TEST_BASE');
            if ($t !== '' && preg_match('#^http://127\.0\.0\.1:\d+/#', $t)) return rtrim($t, '/') . '/' . $p . '/';
        }
        return self::BASE[$p];
    }

    /** Models sometimes wrap their JSON in a fence or a sentence: dig it out. */
    public static function parse(string $text): ?array
    {
        $t = trim((string)preg_replace(['/^```(?:json)?\s*/i', '/\s*```$/'], '', trim($text)));
        $o = json_decode($t, true);
        if (!is_array($o) && preg_match('/\{[\s\S]*\}/', $t, $m)) $o = json_decode($m[0], true);
        return is_array($o) ? $o : null;
    }

    /** [http status (0 = not reached), decoded JSON or []]. */
    private static function request(string $method, string $url, ?array $body, array $headers, float $deadline): array
    {
        if (self::offline() || !function_exists('curl_init')) return [0, []];
        $left = max(2, (int)floor($deadline - microtime(true)));
        $ch = curl_init($url);
        $opts = [
            CURLOPT_HTTPHEADER => array_merge(['Content-Type: application/json'], $headers),
            CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => min(5, $left), CURLOPT_TIMEOUT => min(45, $left),
        ];
        if ($method === 'POST') { $opts[CURLOPT_POST] = true; $opts[CURLOPT_POSTFIELDS] = json_encode($body, JSON_UNESCAPED_UNICODE); }
        curl_setopt_array($ch, $opts);
        $raw = curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        $j = is_string($raw) ? json_decode($raw, true) : null;
        return [$raw === false ? 0 : $status, is_array($j) ? $j : []];
    }
}
