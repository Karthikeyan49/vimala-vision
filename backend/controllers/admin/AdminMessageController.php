<?php
declare(strict_types=1);

/** Messages to the customers of an area, and what became of each. The rules are in helpers/Messages.php. */
class AdminMessageController
{
    private const COUNTS = "(SELECT COUNT(*) FROM area_message_people p WHERE p.message_id = m.id) AS people, (SELECT COUNT(*) FROM area_message_people p WHERE p.message_id = m.id AND p.status = 'sent') AS sent,
        (SELECT COUNT(*) FROM area_message_people p WHERE p.message_id = m.id AND p.status = 'failed') AS failed, (SELECT COUNT(*) FROM area_message_people p WHERE p.message_id = m.id AND p.status = 'waiting') AS waiting, u.name AS sent_by";
    private const FROM = 'FROM area_messages m LEFT JOIN users u ON u.user_id = m.created_by';

    public function setup(Request $r): void { $s = Messages::sender(); Response::success(['sender' => $s ? ['name' => $s['name'], 'channel' => $s['channel']] : null]); }

    /** GET /admin/messages/count?hub_id=&service=: who would get it now. */
    public function count(Request $r): void
    {
        $x = Messages::people((int)$r->query('hub_id', 0) ?: null, Vv::service($r));
        Response::success(['numbers' => count($x['people']), 'customers' => $x['customers'], 'no_mobile' => $x['no_mobile'], 'first' => array_column(array_slice($x['people'], 0, 5), 'name')]);
    }

    public function store(Request $r): void
    {
        $b = $r->body(); $body = Vv::text($b, 'body', 'Message', 1000, true); $hub = Vv::id($b, 'hub_id', 'the area'); $service = Vv::oneOf($b, 'service', 'the service', Vv::SERVICES, '');
        $area = $hub ? Vv::find('hubs', $hub, 'Area')['name'] : 'All areas'; $sender = Messages::sender();
        if (!$sender) Response::error('No SMS or WhatsApp account is set. Nothing was sent.', 409);
        $x = Messages::people($hub, $service ?: null); $n = count($x['people']);
        if (!$n) Vv::fail('hub_id', 'No customer here has a mobile number');
        if (isset($b['expected']) && (int)$b['expected'] !== $n) Vv::warn($b, "$n customers will get it now, not " . (int)$b['expected'] . '.');
        $again = Database::fetch('SELECT created_at FROM area_messages WHERE tenant_id = ? AND body = ? AND COALESCE(hub_id, 0) = ? AND service = ? AND created_at > ? ORDER BY id DESC LIMIT 1', [Vv::tenant(), $body, (int)$hub, $service, date('Y-m-d H:i:s', time() - 86400)]);
        if ($again) Vv::warn($b, "The same message was sent to $area on " . date('d-m-Y, g:i a', strtotime($again['created_at'])) . '.');
        $id = Vv::save(static function () use ($r, $body, $hub, $area, $service, $sender, $x): int {
            $id = Database::insert('area_messages', ['tenant_id' => Vv::tenant(), 'hub_id' => $hub, 'area_name' => $area, 'service' => $service, 'body' => $body, 'channel' => $sender['channel'], 'sender' => $sender['key'], 'created_by' => Vv::userId($r)]);
            foreach ($x['people'] as $p) Database::insert('area_message_people', ['tenant_id' => Vv::tenant(), 'message_id' => $id] + $p);
            Vv::audit($r, 'send', 'area_messages', $id, null, ['area' => $area, 'service' => $service, 'people' => count($x['people'])]);
            return $id;
        });
        Messages::send($id);
        Response::success($this->one($id), 'Message sent', 201);
    }

    /** Goes on with those still waiting; with `failed`, also tries the failed ones once more. */
    public function resend(Request $r): void
    {
        $id = (int)$r->param('id'); Vv::find('area_messages', $id, 'Message');
        if (!Messages::sender()) Response::error('No SMS or WhatsApp account is set. Nothing was sent.', 409);
        if (Vv::flag($r->body(), 'failed')) Database::execute("UPDATE area_message_people SET status = 'waiting', error = '' WHERE message_id = ? AND tenant_id = ? AND status = 'failed'", [$id, Vv::tenant()]);
        Messages::send($id);
        Response::success($this->one($id), 'Done');
    }

    public function index(Request $r): void
    {
        $w = 'm.tenant_id = ?'; $p = [Vv::tenant()];
        if ($h = (int)$r->query('hub_id', 0)) { $w .= ' AND m.hub_id = ?'; $p[] = $h; }
        if ($s = Vv::service($r)) { $w .= " AND m.service IN (?, '')"; $p[] = $s; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND DATE(m.created_at) $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (m.body LIKE ? OR m.area_name LIKE ?)'; array_push($p, $l, $l); }
        [$rows, $page] = ListQuery::run($r, 'm.*, ' . self::COUNTS, self::FROM . " WHERE $w", $p, ['date' => 'm.created_at', 'area' => 'm.area_name'], 'date', 'desc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page);
    }

    private static function format(array $m): array
    {
        return ['id' => (int)$m['id'], 'area' => $m['area_name'], 'service' => $m['service'], 'body' => $m['body'], 'channel' => $m['channel'], 'created_at' => $m['created_at'], 'sent_by' => $m['sent_by'], 'people' => (int)$m['people'], 'sent' => (int)$m['sent'], 'failed' => (int)$m['failed'], 'waiting' => (int)$m['waiting']];
    }

    private function one(int $id): array
    {
        $m = Database::fetch('SELECT m.*, ' . self::COUNTS . ' ' . self::FROM . ' WHERE m.id = ? AND m.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$m) Response::error('Message not found', 404);
        return self::format($m);
    }

    public function show(Request $r): void { Response::success($this->one((int)$r->param('id'))); }

    /** GET /admin/messages/{id}/people?status=: each customer with sent or failed. */
    public function people(Request $r): void
    {
        $id = (int)$r->param('id'); Vv::find('area_messages', $id, 'Message'); $w = 'p.message_id = ? AND p.tenant_id = ?'; $p = [$id, Vv::tenant()];
        if (in_array($s = (string)$r->query('status', ''), ['sent', 'failed', 'waiting', 'sending'], true)) { $w .= ' AND p.status = ?'; $p[] = $s; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (p.name LIKE ? OR p.phone LIKE ?)'; array_push($p, $l, $l); }
        [$rows, $page] = ListQuery::run($r, 'p.*', "FROM area_message_people p WHERE $w", $p, ['name' => 'p.name', 'status' => "FIELD(p.status,'failed','sending','waiting','sent')"], 'status', 'asc');
        Response::paginated(array_map(static fn($x) => ['id' => (int)$x['id'], 'customer_id' => (int)$x['customer_id'], 'name' => $x['name'], 'phone' => $x['phone'], 'status' => $x['status'], 'error' => $x['error'], 'sent_at' => $x['sent_at']], $rows), $page);
    }
}
