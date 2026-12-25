<?php
declare(strict_types=1);

/**
 * The daily portal file of one service: preview, Apply, and undo.
 *
 * Rules: nothing changes before Apply. A blank cell never wipes what is saved. A customer missing from the file is only
 * listed. The same file twice changes nothing. What the office corrected by hand stays until the portal itself sends
 * something new, because each connection remembers the last value its portal sent (`portal`).
 *
 * Paid in advance: until somebody recharges it, the portal still shows the end date before the paid month. That is no
 * mistake, so nothing is reported. As soon as the file shows the new date, the month counts as recharged.
 * Recharge now, pay later: when the file shows the recharge before the office has marked the ticket, the ticket's month is
 * given, unpaid, with the promised day, and the ticket is closed. So it is never given twice.
 */
final class Uploads
{
    /** What a column of the file can be. Only the user ID is needed. */
    public const FIELDS = ['user_ref' => 'User ID or landline', 'name' => 'Name', 'phone' => 'Mobile', 'phone2' => 'Second mobile', 'address' => 'Installation address', 'area' => 'Area', 'plan' => 'Plan', 'amount' => 'Amount', 'plan_start' => 'Plan start', 'plan_end' => 'Plan end', 'email' => 'Email', 'mac' => 'MAC'];
    public const KINDS = ['new', 'recharged', 'expired', 'changed', 'not_matched', 'missing', 'check', 'same'];
    /** Our own date and the portal's may differ by a few days for one and the same recharge. The portal is right then. */
    private const SAME_RECHARGE_DAYS = 7;
    /** A paid month that was recharged late ends later than planned. More than this is one more recharge. */
    private const LATE_RECHARGE_DAYS = 20;
    /** What a row may change about the end of the plan. */
    private const DATES = ['plan_end' => 1, 'recharge' => 1, 'portal' => 1, 'running_end' => 1];
    public const MAX_ROWS = 20000;

    // ── Reading a cell ────────────────────────────────────────────────────────

    /** 25-12-2026, 25/12/26, 2026-12-25, 25 Dec 2026, with or without a time, or Excel's own day number. False: not a date. */
    public static function date(string $v, string $order = 'dmy'): string|false|null
    {
        $v = trim($v);
        if ($v === '' || $v === '-' || strcasecmp($v, 'NA') === 0 || strcasecmp($v, 'N/A') === 0) return null;
        if (preg_match('/^\d{5}(\.\d+)?$/', $v) && (int)$v > 36500 && (int)$v < 73000) return gmdate('Y-m-d', ((int)$v - 25569) * 86400);
        if (preg_match('/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/', $v, $m)) [$y, $mo, $d] = [$m[1], $m[2], $m[3]];
        elseif (preg_match('/^(\d{1,2})[-\/.\s](\d{1,2})[-\/.\s](\d{4}|\d{2})(?!\d)/', $v, $m)) [$y, $mo, $d] = $order === 'mdy' ? [$m[3], $m[1], $m[2]] : [$m[3], $m[2], $m[1]];
        elseif (preg_match('/^(\d{1,2})[-\/.\s]*([A-Za-z]{3,9})[-\/.,\s]*(\d{4}|\d{2})(?!\d)/', $v, $m) || preg_match('/^([A-Za-z]{3,9})[\s.]+(\d{1,2})[,\s]+(\d{4})/', $v, $n)) {
            [$d, $word, $y] = isset($n) ? [$n[2], $n[1], $n[3]] : [$m[1], $m[2], $m[3]];
            $mo = array_search(strtolower(substr($word, 0, 3)), ['', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], true);
            if (!$mo) return false;
        } else return false;
        $y = strlen((string)$y) === 2 ? '20' . $y : (string)$y;
        return checkdate((int)$mo, (int)$d, (int)$y) && (int)$y >= 2000 && (int)$y <= 2099 ? sprintf('%04d-%02d-%02d', $y, $mo, $d) : false;
    }

    private static function money(string $v): float|false|null
    {
        $v = trim(preg_replace('/(rs\.?|inr|₹|,|\/-|\s)/iu', '', $v) ?? '');
        if ($v === '' || $v === '-') return null;
        return is_numeric($v) && (float)$v >= 0 && (float)$v < 1000000 ? round((float)$v, 2) : false;
    }

    /** One row of the file as our own fields. Blank cells are left out. @return array{0:array,1:string} values, problem */
    private static function read(array $cells, array $map): array
    {
        $v = []; $bad = '';
        foreach (self::FIELDS as $f => $label) {
            if (!isset($map[$f]) || $map[$f] === '') continue;
            $raw = trim((string)($cells[(int)$map[$f]] ?? ''));
            if ($raw === '') continue;
            switch ($f) {
                case 'user_ref': $v[$f] = Connections::ref(preg_match('/^\d+\.0$/', $raw) ? substr($raw, 0, -2) : $raw); break;
                case 'phone': case 'phone2': $n = Phone::normalise($raw); if (Phone::isValid($n)) $v[$f] = $n; elseif ($f === 'phone') $bad = "Mobile not understood: $raw"; break;
                case 'plan_start': case 'plan_end': $d = self::date($raw, $map['date_order'] ?? 'dmy'); if ($d === false) $bad = "$label not understood: $raw"; elseif ($d) $v[$f] = $d; break;
                case 'amount': $m = self::money($raw); if ($m === false) $bad = "Amount not understood: $raw"; elseif ($m !== null) $v[$f] = $m; break;
                case 'mac': $h = Connections::macHex($raw); if ($h) $v[$f] = implode(':', str_split($h, 2)); break;
                case 'email': if (filter_var($raw, FILTER_VALIDATE_EMAIL)) $v[$f] = strtolower($raw); break;
                default: $v[$f] = mb_substr(preg_replace('/\s+/', ' ', $raw) ?? $raw, 0, $f === 'address' ? 500 : 150);
            }
        }
        return [$v, $bad];
    }

    // ── Preview ───────────────────────────────────────────────────────────────

    public static function preview(Request $r, string $service, string $file, array $rows, array $map): int
    {
        $plans = []; foreach (Database::fetchAll('SELECT id, name, amount, months FROM mptv_recharge_plans WHERE tenant_id = ? AND service = ?', [Vv::tenant(), $service]) as $p) $plans[mb_strtolower($p['name'])] = $p;
        $areas = array_change_key_case(array_column(Database::fetchAll('SELECT id, name FROM hubs WHERE tenant_id = ?', [Vv::tenant()]), 'id', 'name'));
        $have = []; foreach (Database::fetchAll("SELECT k.*, c.name, c.phone, c.phone2, c.email FROM customer_connections k JOIN customers c ON c.id = k.customer_id WHERE k.tenant_id = ? AND k.service = ? AND k.user_ref IS NOT NULL AND k.status IN ('active','disconnected')", [Vv::tenant(), $service]) as $k) $have[$k['user_ref']] = $k;
        $people = []; foreach (Database::fetchAll("SELECT id, name, phone FROM customers WHERE tenant_id = ? AND status <> 'removed'", [Vv::tenant()]) as $c) $people[$c['phone']][] = $c;
        // Somebody was asked to collect, for this end of the plan: the new month is not paid yet.
        $owes = array_flip(array_map('intval', array_column(Database::fetchAll("SELECT connection_id FROM tickets WHERE tenant_id = ? AND kind = 'collection' AND status IN " . Tickets::OPEN . " UNION SELECT l.connection_id FROM call_logs l JOIN customer_connections k ON k.id = l.connection_id AND k.plan_end = l.plan_end WHERE l.tenant_id = ? AND l.result = 'send' AND DATE(l.called_at) >= DATE_SUB(l.plan_end, INTERVAL " . Connections::ENDING_DAYS . ' DAY) AND l.id = (SELECT MAX(x.id) FROM call_logs x WHERE x.connection_id = l.connection_id)', [Vv::tenant(), Vv::tenant()]), 'connection_id')));
        $asked = array_column(Database::fetchAll("SELECT id, connection_id, ticket_number, pay_on, ask_amount FROM tickets WHERE tenant_id = ? AND kind = 'recharge' AND status IN " . Tickets::OPEN, [Vv::tenant()]), null, 'connection_id');
        $ahead = []; foreach (Database::fetchAll('SELECT id, connection_id, period_start, period_end, before_end FROM recharges WHERE tenant_id = ? AND service = ? AND portal_due IS NOT NULL AND portal_done_at IS NULL ORDER BY connection_id, period_start, id', [Vv::tenant(), $service]) as $x) $ahead[(int)$x['connection_id']][] = $x;

        $seen = []; $out = []; $counts = array_fill_keys(self::KINDS, 0); $today = date('Y-m-d');
        foreach ($rows as $n => $cells) {
            if (!is_array($cells) || trim(implode('', array_map('strval', $cells))) === '') continue;
            [$v, $bad] = self::read($cells, $map); $no = $n + 1; $ref = $v['user_ref'] ?? '';
            $line = ['row_no' => $no, 'user_ref' => $ref, 'name' => $v['name'] ?? '', 'connection_id' => null, 'customer_id' => null, 'data' => $v, 'note' => ''];
            if ($ref === '') { $line['kind'] = 'check'; $line['note'] = 'No user ID in this row'; }
            elseif (isset($seen[$ref])) { $line['kind'] = 'check'; $line['note'] = "The same user ID is in row {$seen[$ref]}"; }
            elseif (!isset($have[$ref])) {
                $seen[$ref] = $no;
                if ($bad !== '') { $line['kind'] = 'check'; $line['note'] = $bad; }
                elseif (empty($v['name']) || empty($v['phone'])) { $line['kind'] = 'not_matched'; $line['note'] = 'Not in our list, and the file has no ' . (empty($v['name']) ? 'name' : 'mobile') . ' to add it with'; }
                else {
                    $line['kind'] = 'new'; $line['note'] = 'New customer';
                    foreach ($people[$v['phone']] ?? [] as $c) if (self::plain($c['name']) === self::plain($v['name'])) { $line['customer_id'] = (int)$c['id']; $line['note'] = "One more connection for {$c['name']}"; break; }
                }
            } else {
                $k = $have[$ref]; $seen[$ref] = $no;
                $line['connection_id'] = (int)$k['id']; $line['customer_id'] = (int)$k['customer_id']; $line['name'] = $k['name'];
                if ($bad !== '') { $line['kind'] = 'check'; $line['note'] = $bad; }
                else self::compare($line, $k, $v, $plans, $areas, isset($owes[(int)$k['id']]) && $service !== 'BSNL', $today, $ahead[(int)$k['id']] ?? [], $asked[(int)$k['id']] ?? null);
            }
            $counts[$line['kind']]++;
            if ($line['kind'] !== 'same') $out[] = $line;
        }
        if (!$seen) Response::error('No user ID was found in this file. Check which column is the user ID.', 422);
        foreach ($have as $ref => $k) if (!isset($seen[$ref]) && $k['status'] === 'active') { $counts['missing']++; $out[] = ['row_no' => 0, 'kind' => 'missing', 'user_ref' => $ref, 'name' => $k['name'], 'connection_id' => (int)$k['id'], 'customer_id' => (int)$k['customer_id'], 'data' => [], 'note' => 'In our list, but not in this file']; }

        return (int)Vv::save(function () use ($r, $service, $file, $rows, $map, $out, $counts): int {
            Database::execute("DELETE FROM uploads WHERE tenant_id = ? AND service = ? AND status = 'preview'", [Vv::tenant(), $service]);
            $id = Database::insert('uploads', ['tenant_id' => Vv::tenant(), 'service' => $service, 'file_name' => mb_substr($file, 0, 255), 'file_hash' => hash('sha256', json_encode($rows)), 'status' => 'preview', 'row_count' => count($rows), 'counts' => json_encode($counts), 'mapping' => json_encode($map), 'created_by' => Vv::userId($r)]);
            foreach (array_chunk($out, 200) as $part) {
                $args = []; foreach ($part as $l) array_push($args, Vv::tenant(), $id, $l['row_no'], $l['kind'], $l['connection_id'], $l['customer_id'], mb_substr($l['user_ref'], 0, 80), mb_substr($l['name'], 0, 150), mb_substr($l['note'], 0, 500), json_encode($l['data'], JSON_UNESCAPED_UNICODE));
                Database::execute('INSERT INTO upload_rows (tenant_id, upload_id, row_no, kind, connection_id, customer_id, user_ref, name, note, data) VALUES ' . implode(',', array_fill(0, count($part), '(?,?,?,?,?,?,?,?,?,?)')), $args);
            }
            Database::execute('INSERT INTO upload_columns (tenant_id, service, mapping, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE mapping = VALUES(mapping), updated_by = VALUES(updated_by)', [Vv::tenant(), $service, json_encode($map), Vv::userId($r)]);
            return $id;
        });
    }

    private static function plain(string $s): string { return preg_replace('/[^a-z0-9]/', '', mb_strtolower($s)) ?? ''; }

    /** What is new in this row for a connection we have. Fills kind, note, and data['set'] with only what will change. */
    private static function compare(array &$line, array $k, array $v, array $plans, array $areas, bool $owes, string $today, array $ahead, ?array $asked): void
    {
        $portal = json_decode((string)($k['portal'] ?? ''), true) ?: []; $set = []; $say = [];
        $label = ['name' => 'Name', 'phone' => 'Mobile', 'phone2' => 'Second mobile', 'email' => 'Email', 'address' => 'Address', 'mac' => 'MAC'];
        foreach ($label as $f => $word) {
            if (!isset($v[$f])) continue;
            $saved = (string)($k[$f] ?? '');
            $same = $f === 'name' || $f === 'address' ? self::plain($saved) === self::plain((string)$v[$f]) : $saved === (string)$v[$f];
            if ($same || (isset($portal[$f]) && $portal[$f] === $v[$f])) continue;
            $set[$f] = $v[$f]; $say[] = $saved === '' ? "$word added: {$v[$f]}" : "$word: $saved to {$v[$f]}";
        }
        if (isset($v['area']) && $k['hub_id'] === null && isset($areas[mb_strtolower($v['area'])])) { $set['hub_id'] = (int)$areas[mb_strtolower($v['area'])]; $say[] = "Area added: {$v['area']}"; }
        if (isset($v['plan']) && self::plain($v['plan']) !== self::plain($k['plan_name']) && ($portal['plan'] ?? null) !== $v['plan']) { $p = $plans[mb_strtolower($v['plan'])] ?? null; $set['plan_name'] = $v['plan']; $set['plan_id'] = $p ? (int)$p['id'] : null; if ($p) $set['months'] = (int)$p['months']; $say[] = "Plan: " . ($k['plan_name'] ?: 'none') . " to {$v['plan']}"; }
        if (isset($v['amount']) && $v['amount'] > 0 && abs($v['amount'] - (float)$k['amount']) > 0.004 && (float)($portal['amount'] ?? -1) !== (float)$v['amount']) { $set['amount'] = $v['amount']; $say[] = 'Amount: ' . Vv::inr((float)$k['amount']) . ' to ' . Vv::inr($v['amount']); }

        $end = $v['plan_end'] ?? null; $kind = null;
        if ($end && $ahead) {
            // What the portal shows as long as nothing is recharged, then after the first paid month, after the second, …
            // Somebody who paid some days after the plan ended has a gap: the portal still shows the old end.
            $steps = [$ahead[0]['before_end'] ?? Vv::addDays($ahead[0]['period_start'], -1), ...array_column($ahead, 'period_end')]; $done = 0; $gap = Vv::addDays($steps[0], 1) !== $ahead[0]['period_start'];
            foreach ($steps as $i => $s) if ($s <= Vv::addDays($end, self::SAME_RECHARGE_DAYS)) $done = $i;
            $off = Vv::days($steps[$done], $end); $until = Vv::show($k['plan_end']);
            if ($done === 0 && abs($off) > self::SAME_RECHARGE_DAYS) { $line['kind'] = 'check'; $line['note'] = 'The file says the plan ends ' . Vv::show($end) . ', but ' . Vv::show($steps[0]) . ' was expected. It is paid until ' . $until . '. Not changed.'; return; }
            $more = $done === count($ahead) && $off > self::LATE_RECHARGE_DAYS;
            if ($done > 0) {
                $set['portal'] = ['ids' => array_map('intval', array_column(array_slice($ahead, 0, $done), 'id')), 'end' => $more ? $steps[$done] : $end]; $kind = 'recharged';
                $say[] = 'Recharged in the portal, paid before' . ($done > 1 ? " ($done months)" : '') . '. Plan ends ' . Vv::show($set['portal']['end']);
                if ($more) { $set['recharge'] = ['end' => $end, 'start' => null, 'paid' => !$owes]; $say[] = 'One more recharge until ' . Vv::show($end) . '. ' . ($owes ? 'To be collected' : 'Paid online'); }
            } elseif ($off !== 0 && !$gap) { $set['running_end'] = [$steps[0], $end]; $say[] = 'Plan ends ' . Vv::show($end) . ', not ' . Vv::show($steps[0]) . '. The month that is paid already moves with it'; }
            elseif ($end < $today) $say[] = 'Paid already. Recharge it in the portal';
        }
        elseif ($end && $k['plan_end'] === null) { $set['plan_end'] = $end; $say[] = 'Plan end added: ' . Vv::show($end); }
        elseif ($end && $end !== $k['plan_end']) {
            $diff = Vv::days($k['plan_end'], $end);
            if (abs($diff) <= self::SAME_RECHARGE_DAYS) { $set['plan_end'] = $end; $say[] = 'Plan end: ' . Vv::show($k['plan_end']) . ' to ' . Vv::show($end); }
            elseif ($diff > 0 && $asked) { $kind = 'recharged'; $set['recharge'] = ['end' => $end, 'start' => $v['plan_start'] ?? null, 'paid' => false, 'ticket' => (int)$asked['id']]; array_unshift($say, 'Plan now ends ' . Vv::show($end) . ' (was ' . Vv::show($k['plan_end']) . "). {$asked['ticket_number']}, pays later: " . Vv::inr((float)$asked['ask_amount']) . ($asked['pay_on'] ? ' on ' . Vv::show($asked['pay_on']) : ' with next month') . '. To be collected'); }
            elseif ($diff > 0) { $kind = 'recharged'; $set['recharge'] = ['end' => $end, 'start' => $v['plan_start'] ?? null, 'paid' => !$owes]; array_unshift($say, 'Plan now ends ' . Vv::show($end) . ' (was ' . Vv::show($k['plan_end']) . '). ' . ($owes ? 'To be collected' : 'Paid online')); }
            else { $line['kind'] = 'check'; $line['note'] = 'The file says the plan ended ' . Vv::show($end) . ', but here it runs until ' . Vv::show($k['plan_end']) . '. Not changed.'; return; }
        }
        $kind ??= $set ? 'changed' : (($e = $end ?? $k['plan_end']) && $e < $today ? 'expired' : 'same');
        if ($kind === 'expired') $say[] = 'Plan ended ' . Vv::show($end ?? $k['plan_end']);
        // The end date this was worked out from. If somebody gives a month before Apply, the date is left alone.
        if (array_intersect_key($set, self::DATES)) $set['was'] = $k['plan_end'];
        $line['kind'] = $kind; $line['note'] = implode('. ', $say); $line['data'] = $v + ['set' => $set];
    }

    // ── Apply ─────────────────────────────────────────────────────────────────

    /** @return array<string,int> how many of each kind were applied */
    public static function apply(Request $r, int $id): array
    {
        return Vv::save(function () use ($r, $id): array {
            $u = Vv::lock('uploads', $id, 'Upload');
            if ($u['status'] !== 'preview') Response::error('This upload is ' . $u['status'] . ' already', 409);
            $n = ['new' => 0, 'recharged' => 0, 'changed' => 0]; $by = Vv::userName($r) . ', upload';
            foreach (Database::fetchAll("SELECT * FROM upload_rows WHERE upload_id = ? AND kind IN ('new','recharged','changed','expired') AND left_out = 0 ORDER BY id", [$id]) as $row) {
                $v = json_decode((string)$row['data'], true) ?: [];
                $undo = $row['kind'] === 'new' ? self::add($r, $u, $row, $v, $by) : self::change($r, $u, $row, $v, $by);
                if ($undo) { Database::update('upload_rows', ['before_values' => json_encode($undo, JSON_UNESCAPED_UNICODE)] + ($row['kind'] === 'new' ? ['customer_id' => $undo['customer_id'], 'connection_id' => $undo['connection_id']] : []), ['id' => (int)$row['id']]); if (isset($n[$row['kind']])) $n[$row['kind']]++; }
            }
            Database::update('uploads', ['status' => 'applied', 'applied_by' => Vv::userId($r), 'applied_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            Vv::audit($r, 'apply', 'uploads', $id, null, $n);
            return $n;
        });
    }

    private static function portal(array $v): string { return json_encode(array_intersect_key($v, array_flip(['name', 'phone', 'phone2', 'email', 'address', 'mac', 'plan', 'amount'])), JSON_UNESCAPED_UNICODE); }

    private static function add(Request $r, array $u, array $row, array $v, string $by): ?array
    {
        $plan = isset($v['plan']) ? Database::fetch('SELECT id, amount, months FROM mptv_recharge_plans WHERE tenant_id = ? AND service = ? AND name = ? LIMIT 1', [Vv::tenant(), $u['service'], $v['plan']]) : null;
        $area = isset($v['area']) ? Database::fetch('SELECT id FROM hubs WHERE tenant_id = ? AND name = ? LIMIT 1', [Vv::tenant(), $v['area']]) : null;
        $conn = ['service' => $u['service'], 'user_ref' => $v['user_ref'], 'plan_id' => $plan['id'] ?? null, 'plan_name' => $v['plan'] ?? '', 'amount' => $v['amount'] ?? $plan['amount'] ?? 0, 'months' => $plan['months'] ?? 1, 'plan_start' => $v['plan_start'] ?? null, 'plan_end' => $v['plan_end'] ?? null, 'address' => $v['address'] ?? '', 'hub_id' => $area['id'] ?? null, 'mac' => $v['mac'] ?? '', 'status' => 'active', 'created_by_upload' => (int)$u['id'], 'last_upload_id' => (int)$u['id'], 'portal' => self::portal($v)];
        // An upload that was undone left this one behind, hidden. It comes back instead of being added twice.
        $gone = Database::fetch('SELECT k.id, k.customer_id, k.status, c.status AS c_status FROM customer_connections k JOIN customers c ON c.id = k.customer_id WHERE k.tenant_id = ? AND k.service = ? AND k.user_ref = ?', [Vv::tenant(), $u['service'], $v['user_ref']]);
        if ($gone && $gone['status'] !== 'removed') return null;
        $cid = $row['customer_id'] ? (int)$row['customer_id'] : ($gone && $gone['c_status'] === 'removed' ? (int)$gone['customer_id'] : null); $made = false;
        if ($cid === null || ($gone && $gone['c_status'] === 'removed' && $cid === (int)$gone['customer_id'])) {
            $person = ['name' => $v['name'], 'phone' => $v['phone'], 'phone2' => $v['phone2'] ?? '', 'email' => $v['email'] ?? null, 'status' => 'active']; $made = true;
            if ($cid !== null) Database::update('customers', $person, ['id' => $cid]);
            else [$cid] = Mptv::insertWithCode('customers', 'customer_code', 'CUST', Vv::tenant(), $person + ['tenant_id' => Vv::tenant(), 'user_id' => null]);
        }
        if ($gone) { $kid = (int)$gone['id']; Database::update('customer_connections', $conn + ['customer_id' => $cid], ['id' => $kid]); }
        else $kid = Database::insert('customer_connections', $conn + ['tenant_id' => Vv::tenant(), 'customer_id' => $cid, 'created_by' => Vv::userId($r)]);
        Connections::note($cid, $kid, 'added', "Added from the {$u['service']} file: {$v['user_ref']}", $by);
        Connections::syncCustomer($cid);
        return ['customer_id' => $cid, 'connection_id' => $kid, 'made_customer' => $made, 'made_connection' => true];
    }

    private static function change(Request $r, array $u, array $row, array $v, string $by): ?array
    {
        $set = $v['set'] ?? []; $kid = (int)$row['connection_id'];
        $k = Vv::lock('customer_connections', $kid, 'Connection'); $c = Vv::lock('customers', (int)$k['customer_id'], 'Customer');
        $undo = ['connection' => ['last_upload_id' => $k['last_upload_id'], 'portal' => $k['portal']], 'customer' => []];
        // A bill, a ticket or a mark in between: the month is here already, so it is not given a second time.
        if (array_key_exists('was', $set) && $set['was'] !== $k['plan_end']) { $set = array_diff_key($set, self::DATES); $row['kind'] = 'changed'; $row['note'] = 'The plan was changed here after the preview, so its end date was left alone'; }
        if (isset($set['portal'])) {
            $left = array_intersect(array_map('intval', array_column(Recharges::ahead($kid), 'id')), $set['portal']['ids']);
            if (!$left) unset($set['portal']); else $set['portal']['done'] = count($left);
        }
        $conn = ['last_upload_id' => (int)$u['id'], 'portal' => json_encode((json_decode(self::portal($v), true) ?: []) + (json_decode((string)$k['portal'], true) ?: []), JSON_UNESCAPED_UNICODE)];
        foreach (['address', 'mac', 'plan_name', 'plan_id', 'months', 'amount', 'hub_id'] as $f) if (array_key_exists($f, $set)) { $undo['connection'][$f] = $k[$f]; $conn[$f] = $set[$f]; }
        $person = []; foreach (['name', 'phone', 'phone2', 'email'] as $f) if (isset($set[$f])) { $undo['customer'][$f] = $c[$f]; $person[$f] = $set[$f]; }
        if (isset($set['plan_end'])) {
            $undo['connection'] += ['plan_start' => $k['plan_start'], 'plan_end' => $k['plan_end']]; $conn['plan_end'] = $set['plan_end'];
        }
        // The rows whose days may move, as they are now, for undo.
        if (array_intersect_key($set, self::DATES)) $undo['rows'] = self::rowsNow($kid, $k['plan_end']);
        Database::update('customer_connections', $conn, ['id' => $kid]);
        if (isset($set['plan_end']) && $k['plan_end'] !== null) Recharges::moveEnd($kid, $k['plan_end'], $set['plan_end']);
        if (isset($set['portal'])) { Recharges::recharged($kid, (int)$set['portal']['done'], $set['portal']['end'], 'Daily upload'); $undo['connection'] += ['plan_start' => $k['plan_start'], 'plan_end' => $k['plan_end']]; $k = Vv::lock('customer_connections', $kid, 'Connection'); }
        if (isset($set['running_end'])) { [$was, $is] = $set['running_end']; Recharges::moveEnd($kid, $was, $is); Recharges::layOut($kid, Vv::addDays($is, 1), $is); $undo['connection'] += ['plan_start' => $k['plan_start'], 'plan_end' => $k['plan_end']]; }
        if ($person) Database::update('customers', $person, ['id' => (int)$c['id']]);
        if (isset($set['recharge'])) {
            $undo['connection'] += ['plan_start' => $k['plan_start'], 'plan_end' => $k['plan_end']];
            $k = array_merge($k, array_intersect_key($conn, ['plan_id' => 1, 'plan_name' => 1, 'amount' => 1, 'months' => 1]));
            $s = $set['recharge']; [$from] = Connections::nextPeriod($k['plan_end'], 1, $s['start'] && $s['start'] > $k['plan_end'] ? $s['start'] : null);
            if ($s['start'] && $s['start'] > $k['plan_end'] && $s['start'] < $s['end']) $from = $s['start'];
            if ($from > $s['end']) $from = Vv::addDays($k['plan_end'], 1);
            $paid = $s['paid'] && !$row['unpaid']; $amount = (float)$k['amount'];
            // A ticket made after the preview counts too: the customer said they pay us later.
            $t = Recharges::askedTicket($kid);
            if ($t && (!$paid || empty($s['ticket']))) {
                // Asked to recharge now and pay later: the ticket's plan, amount and day, the portal's dates.
                $undo['recharge'] = Recharges::giveLater($r, $t, $from, $s['end'], ['period_start' => $from, 'source' => 'upload', 'upload_id' => (int)$u['id'], 'portal_done_by' => 'Daily upload']);
                $undo['ticket'] = (int)$t['id']; Tickets::closeRecharge($r, (int)$t['id'], 'Recharged ' . Vv::show($from) . ' to ' . Vv::show($s['end']) . ', seen in the daily upload. ' . Vv::inr((float)$t['ask_amount']) . ' to be paid ' . ($t['pay_on'] ? 'on ' . Vv::show($t['pay_on']) : 'with next month'), null);
            } else {
                if ($t) { $undo['ticket'] = (int)$t['id']; Tickets::closeRecharge($r, (int)$t['id'], 'The customer paid online, seen in the daily upload', null); }
                $undo['recharge'] = Recharges::give($r, $k, $amount, max(1, (int)round(Vv::days($from, $s['end']) / 30)), $from, ['period_start' => $from, 'period_end' => $s['end'], 'source' => 'upload', 'upload_id' => (int)$u['id'], 'note' => $paid ? 'Paid online' : ''] + ($paid ? ['paid_amount' => $amount, 'status' => 'paid', 'paid_on' => min($from, date('Y-m-d')), 'paid_via' => 'online'] : []));
            }
        }
        if ($row['note'] !== '' && $row['kind'] !== 'expired') Connections::note((int)$c['id'], $kid, $row['kind'] === 'recharged' ? 'recharge' : 'changed', $row['note'], $by, $undo['customer'] + array_diff_key($undo['connection'], ['portal' => 1, 'last_upload_id' => 1]), array_diff_key($set, ['recharge' => 1, 'portal' => 1, 'running_end' => 1, 'was' => 1]));
        Connections::syncCustomer((int)$c['id']);
        return $undo;
    }

    /** @return array<int,array> by id: the months that wait for the portal, those paid with the next month, and the running one */
    private static function rowsNow(int $kid, ?string $planEnd): array
    {
        return array_map(static fn(array $x): array => array_diff_key($x, ['id' => 1]), array_column(Database::fetchAll('SELECT id, period_start, period_end, portal_due, portal_done_at, portal_done_by, before_end, pay_on FROM recharges WHERE tenant_id = ? AND connection_id = ? AND ((portal_due IS NOT NULL AND portal_done_at IS NULL) OR (pay_next = 1 AND status IN ' . Recharges::UNPAID . ') OR period_end = ? OR period_end = (SELECT DATE_SUB(MIN(f.period_start), INTERVAL 1 DAY) FROM recharges f WHERE f.connection_id = ? AND f.portal_due IS NOT NULL AND f.portal_done_at IS NULL))', [Vv::tenant(), $kid, $planEnd, $kid]), null, 'id'));
    }

    // ── Undo ──────────────────────────────────────────────────────────────────

    /**
     * Puts back what the newest applied file of a service changed. A row that somebody has worked on since (a bill, a
     * ticket, another change) stays as it is and is counted as kept. @return array{undone:int,kept:int}
     */
    public static function undo(Request $r, int $id): array
    {
        return Vv::save(function () use ($r, $id): array {
            $u = Vv::lock('uploads', $id, 'Upload');
            if ($u['status'] !== 'applied') Response::error('Only an applied upload can be undone', 409);
            if ($later = Database::fetch("SELECT file_name, applied_at FROM uploads WHERE tenant_id = ? AND service = ? AND status = 'applied' AND applied_at >= ? AND id > ? LIMIT 1", [Vv::tenant(), $u['service'], $u['applied_at'], $id])) Response::error("A later {$u['service']} file is applied: {$later['file_name']}. Undo that one first.", 409);
            $n = ['undone' => 0, 'kept' => 0]; $by = Vv::userName($r) . ', upload';
            foreach (Database::fetchAll('SELECT * FROM upload_rows WHERE upload_id = ? AND before_values IS NOT NULL ORDER BY id DESC', [$id]) as $row) {
                $why = self::undoRow($row, json_decode((string)$row['before_values'], true) ?: [], $id, $by);
                if ($why === null) $n['undone']++; else { $n['kept']++; Database::update('upload_rows', ['note' => mb_substr("Not undone: $why. " . $row['note'], 0, 500)], ['id' => (int)$row['id']]); }
            }
            Database::update('uploads', ['status' => 'undone', 'undone_by' => Vv::userId($r), 'undone_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            Vv::audit($r, 'undo', 'uploads', $id, null, $n);
            return $n;
        });
    }

    /** @return string|null why the row was kept, or null when it was put back */
    private static function undoRow(array $row, array $undo, int $uploadId, string $by): ?string
    {
        $kid = (int)$row['connection_id']; $k = Vv::lock('customer_connections', $kid, 'Connection'); $cid = (int)$k['customer_id'];
        if ((int)$k['last_upload_id'] !== $uploadId) return 'a later file changed it';
        if (!empty($undo['made_connection'])) {
            foreach (['tickets' => 'a ticket', 'recharges' => 'a recharge', 'collections' => 'a bill', 'connection_jobs' => 'a job', 'call_logs' => 'a call'] as $table => $what) if (Database::fetch("SELECT id FROM $table WHERE connection_id = ? LIMIT 1", [$kid])) return "it has $what now";
            Database::update('customer_connections', ['status' => 'removed'], ['id' => $kid]);
            if ($undo['made_customer'] && !Database::fetch('SELECT id FROM customer_connections WHERE customer_id = ? AND status IN ' . Connections::REAL . ' LIMIT 1', [$cid])) Database::update('customers', ['status' => 'removed'], ['id' => $cid]);
            Connections::note($cid, $kid, 'undone', 'Upload undone: removed from the list', $by);
            Connections::syncCustomer($cid);
            return null;
        }
        $rows = $undo['rows'] ?? [];
        if ($rows && (int)Database::fetch('SELECT COUNT(*) AS n FROM recharges WHERE id IN (' . implode(',', array_map('intval', array_keys($rows))) . ')')['n'] !== count($rows)) return 'a bill was changed after the upload';
        foreach ($rows as $xid => $x) {
            $is = Database::fetch('SELECT portal_done_at, portal_done_by, pay_next FROM recharges WHERE id = ?', [$xid]);
            if ($is['portal_done_at'] !== null && $x['portal_done_at'] === null && $is['portal_done_by'] !== 'Daily upload') return 'it was marked as recharged after the upload';
            if (!(int)$is['pay_next']) unset($rows[$xid]['pay_on']);
        }
        if ($rows && Database::fetch('SELECT id FROM recharges WHERE connection_id = ? AND id <> ? AND created_at > (SELECT applied_at FROM uploads WHERE id = ?) LIMIT 1', [$kid, (int)($undo['recharge'] ?? 0), $uploadId])) return 'it was recharged after the upload';
        if (!empty($undo['recharge'])) {
            $x = Database::fetch('SELECT * FROM recharges WHERE id = ?', [$undo['recharge']]);
            if ($x) {
                if (Database::fetch('SELECT id FROM collection_lines WHERE recharge_id = ? LIMIT 1', [$x['id']])) return 'a bill was made for the new month';
                if ($k['plan_end'] !== $x['period_end']) return 'the plan date was changed after the upload';
                Database::execute('DELETE FROM recharges WHERE id = ?', [$x['id']]);
            }
        } elseif (isset($undo['connection']['plan_end']) && Database::fetch('SELECT id FROM recharges WHERE connection_id = ? AND created_at > (SELECT applied_at FROM uploads WHERE id = ?) LIMIT 1', [$kid, $uploadId])) return 'it was recharged after the upload';
        if (!empty($undo['recharge_end'])) Database::update('recharges', ['period_end' => $undo['recharge_end'][1]], ['id' => $undo['recharge_end'][0]]);
        if ($rows) Recharges::write($rows);
        if (!empty($undo['ticket'])) { Database::update('tickets', ['status' => 'new', 'accepted_at' => null, 'resolved_at' => null, 'closed_at' => null, 'finished_by' => null, 'found' => ''], ['id' => (int)$undo['ticket']]); Tickets::log((int)$undo['ticket'], 'Open again: the upload was undone', $by); }
        // Only what still holds the file's value is put back: a later correction by hand is not touched.
        $v = json_decode((string)$row['data'], true) ?: []; $set = $v['set'] ?? []; $c = Vv::lock('customers', $cid, 'Customer');
        $conn = array_filter($undo['connection'], static fn($old, $f) => !array_key_exists($f, $set) || (string)$k[$f] === (string)$set[$f] || in_array($f, ['plan_end', 'amount'], true), ARRAY_FILTER_USE_BOTH);
        $person = array_filter($undo['customer'], static fn($old, $f) => (string)$c[$f] === (string)$set[$f], ARRAY_FILTER_USE_BOTH);
        Database::update('customer_connections', $conn, ['id' => $kid]);
        if ($person) Database::update('customers', $person, ['id' => $cid]);
        if ($row['kind'] !== 'expired') Connections::note($cid, $kid, 'undone', 'Upload undone: ' . $row['note'], $by);
        Connections::syncCustomer($cid);
        return null;
    }

    // ── Reading ───────────────────────────────────────────────────────────────

    public static function format(array $u): array
    {
        return ['id' => (int)$u['id'], 'service' => $u['service'], 'file_name' => $u['file_name'], 'status' => $u['status'], 'row_count' => (int)$u['row_count'], 'counts' => json_decode((string)$u['counts'], true) ?: [], 'created_at' => $u['created_at'], 'created_by' => $u['maker'] ?? null, 'applied_at' => $u['applied_at'], 'applied_by' => $u['applier'] ?? null, 'undone_at' => $u['undone_at'], 'undone_by' => $u['undoer'] ?? null];
    }

    public static function one(int $id): array
    {
        $u = Database::fetch('SELECT u.*, a.name AS maker, b.name AS applier, c.name AS undoer FROM uploads u LEFT JOIN users a ON a.user_id = u.created_by LEFT JOIN users b ON b.user_id = u.applied_by LEFT JOIN users c ON c.user_id = u.undone_by WHERE u.id = ? AND u.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$u) Response::error('Upload not found', 404);
        $same = Database::fetch("SELECT applied_at FROM uploads WHERE tenant_id = ? AND service = ? AND file_hash = ? AND status = 'applied' AND id <> ? ORDER BY id DESC LIMIT 1", [Vv::tenant(), $u['service'], $u['file_hash'], $id]);
        $last = $u['status'] === 'applied' && !Database::fetch("SELECT id FROM uploads WHERE tenant_id = ? AND service = ? AND status = 'applied' AND id > ? LIMIT 1", [Vv::tenant(), $u['service'], $id]);
        return self::format($u) + ['applied_before' => $u['status'] === 'preview' ? ($same['applied_at'] ?? null) : null, 'can_undo' => $last];
    }
}
