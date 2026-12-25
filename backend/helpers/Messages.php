<?php
declare(strict_types=1);

/**
 * One message to the customers of an area. Who gets it is decided and stored first, one row for each mobile number;
 * then the rows are sent one by one, and each keeps what became of it.
 *
 * There is no SMS or WhatsApp account yet, so there is no real sender here: sender() says none, and nothing is sent.
 * When the client has an account, its sender goes into sendOne(), its name into the setting `message_sender`, and its
 * keys into .env, never into the database. Both SMS (DLT) and WhatsApp may ask for approved message texts.
 */
final class Messages
{
    /** One request sends for at most this long. The page asks again until nobody is waiting. */
    private const SECONDS = 20;

    /**
     * The account messages go through, or null. `fake` marks messages as sent without sending anything; it works only on
     * PHP's own test server, never on a real web server.
     */
    public static function sender(): ?array
    {
        return Vv::setting('message_sender') === 'fake' && in_array(PHP_SAPI, ['cli', 'cli-server'], true)
            ? ['key' => 'fake', 'name' => 'Test only. Nothing is really sent.', 'channel' => 'test'] : null;
    }

    /**
     * Customers of an area with a running connection of the service. Not those who were disconnected or are inactive.
     * Somebody with two connections, or two customers with one mobile, get it once.
     * @return array{people:array<string,array{customer_id:int,name:string,phone:string}>,customers:int,no_mobile:int}
     */
    public static function people(?int $hubId, ?string $service): array
    {
        $w = 'k.tenant_id = ? AND ' . Connections::stateSql() . " NOT IN ('pending','disconnected','inactive')"; $p = [Vv::tenant()];
        if ($hubId) { $w .= ' AND k.hub_id = ?'; $p[] = $hubId; }
        if ($service) { $w .= ' AND k.service = ?'; $p[] = $service; }
        $people = []; $none = 0; $all = Database::fetchAll("SELECT DISTINCT c.id, c.name, c.phone, c.phone2 FROM customer_connections k JOIN customers c ON c.id = k.customer_id WHERE $w AND c.status <> 'removed' ORDER BY c.id", $p);
        foreach ($all as $c) {
            $phone = '';
            foreach ([$c['phone'], $c['phone2']] as $x) if ($phone === '' && Phone::isValid($n = Phone::normalise((string)$x))) $phone = $n;
            if ($phone === '') $none++; else $people[$phone] ??= ['customer_id' => (int)$c['id'], 'name' => $c['name'], 'phone' => $phone];
        }
        return ['people' => $people, 'customers' => count($all), 'no_mobile' => $none];
    }

    /** Sends to those still waiting. Each row is taken first, so two people pressing Send do not send twice. */
    public static function send(int $messageId): void
    {
        $sender = self::sender();
        if (!$sender) Response::error('No SMS or WhatsApp account is set. Nothing was sent.', 409);
        $m = Vv::find('area_messages', $messageId, 'Message'); $until = microtime(true) + self::SECONDS;
        ignore_user_abort(true); @set_time_limit(self::SECONDS + 40);
        while (microtime(true) < $until) {
            $p = Database::fetch("SELECT * FROM area_message_people WHERE message_id = ? AND tenant_id = ? AND status = 'waiting' ORDER BY id LIMIT 1", [$messageId, Vv::tenant()]);
            if (!$p) return;
            if (Database::execute("UPDATE area_message_people SET status = 'sending', tries = tries + 1 WHERE id = ? AND status = 'waiting'", [(int)$p['id']]) !== 1) continue;
            try { [$ok, $say] = self::sendOne($sender['key'], $p['phone'], $m['body']); } catch (\Throwable $e) { error_log('[Messages] ' . $e->getMessage()); [$ok, $say] = [false, 'The account did not answer']; }
            Database::update('area_message_people', $ok ? ['status' => 'sent', 'provider_ref' => mb_substr($say, 0, 120), 'error' => '', 'sent_at' => date('Y-m-d H:i:s')] : ['status' => 'failed', 'error' => mb_substr($say, 0, 255)], ['id' => (int)$p['id']]);
        }
    }

    /** @return array{0:bool,1:string} sent, and the account's reference or why not */
    private static function sendOne(string $sender, string $phone, string $body): array
    {
        // The test sender refuses numbers ending in 99, so that "failed" can be seen.
        if ($sender === 'fake') return str_ends_with($phone, '99') ? [false, 'This number is not in use (test)'] : [true, 'TEST-' . substr(sha1($phone . $body), 0, 10)];
        return [false, 'No account'];
    }
}
