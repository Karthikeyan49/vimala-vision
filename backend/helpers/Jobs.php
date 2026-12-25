<?php
declare(strict_types=1);

/**
 * New connections and shifting. A new connection goes: application, allotted, materials issued, installed, active.
 * Shifting goes: requested, allotted, materials issued, moved. The connection itself changes only when the work is done.
 */
final class Jobs
{
    public const OPEN = "('application','allotted','materials','installed')";
    private const FROM = 'FROM connection_jobs j JOIN customers c ON c.id = j.customer_id JOIN customer_connections k ON k.id = j.connection_id LEFT JOIN hubs h ON h.id = j.hub_id LEFT JOIN employees e ON e.id = j.employee_id LEFT JOIN employees e2 ON e2.id = j.employee2_id WHERE j.tenant_id = ?';
    private const COLUMNS = 'j.*, c.name AS customer_name, c.phone AS customer_phone, c.phone2 AS customer_phone2, c.customer_code, k.user_ref, k.plan_id, k.plan_name, k.amount, k.months, k.plan_start, k.plan_end, k.mac AS k_mac, k.make AS k_make, h.name AS hub_name, e.name AS staff1, e.phone AS staff1_phone, e2.name AS staff2, e2.phone AS staff2_phone';

    /** @return array{0:array,1:array,2:array} rows, paging, counts of the tabs */
    public static function list(Request $r, string $kind, ?int $employeeId = null): array
    {
        $w = self::FROM . ' AND j.kind = ?'; $p = [Vv::tenant(), $kind];
        Vv::byService($r, 'j.service', $w, $p);
        if ($employeeId) { $w .= ' AND (j.employee_id = ? OR j.employee2_id = ?)'; array_push($p, $employeeId, $employeeId); }
        if ($e = (int)$r->query('employee_id', 0)) { $w .= ' AND (j.employee_id = ? OR j.employee2_id = ?)'; array_push($p, $e, $e); }
        if ($h = (int)$r->query('hub_id', 0)) { $w .= ' AND j.hub_id = ?'; $p[] = $h; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (j.job_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR k.user_ref LIKE ?)'; array_push($p, $l, $l, $l, Vv::like(Connections::ref($q))); }
        $counts = Vv::counts(Database::fetchAll("SELECT j.status AS k, COUNT(*) AS n $w GROUP BY j.status", $p));
        $counts['open'] = ($counts['application'] ?? 0) + ($counts['allotted'] ?? 0) + ($counts['materials'] ?? 0) + ($counts['installed'] ?? 0);
        $tab = (string)$r->query('status', 'open');
        if ($tab === 'open') $w .= ' AND j.status IN ' . self::OPEN;
        elseif ($tab !== 'all' && $tab !== '') { $w .= ' AND j.status = ?'; $p[] = $tab; }
        [$rows, $page] = ListQuery::run($r, self::COLUMNS, $w, $p, ['number' => 'j.id', 'customer' => 'c.name', 'visit' => 'j.visit_on', 'area' => 'h.name', 'status' => "FIELD(j.status,'application','allotted','materials','installed','moved','active','cancelled')"], 'number', 'desc');
        return [array_map([self::class, 'format'], $rows), $page, $counts];
    }

    public static function format(array $j): array
    {
        $num = static fn($v) => $v === null ? null : (float)$v;
        return [
            'id' => (int)$j['id'], 'job_no' => $j['job_no'], 'kind' => $j['kind'], 'status' => $j['status'], 'service' => $j['service'], 'customer_id' => (int)$j['customer_id'], 'customer_name' => $j['customer_name'], 'customer_phone' => $j['customer_phone'], 'customer_phone2' => $j['customer_phone2'], 'customer_code' => $j['customer_code'],
            'connection_id' => (int)$j['connection_id'], 'user_ref' => $j['user_ref'], 'plan_id' => $j['plan_id'] === null ? null : (int)$j['plan_id'], 'plan_name' => $j['plan_name'], 'amount' => (float)$j['amount'], 'months' => (int)$j['months'], 'plan_start' => $j['plan_start'], 'plan_end' => $j['plan_end'],
            'staff' => array_values(array_filter([$j['employee_id'] ? ['id' => (int)$j['employee_id'], 'name' => $j['staff1'], 'phone' => $j['staff1_phone']] : null, $j['employee2_id'] ? ['id' => (int)$j['employee2_id'], 'name' => $j['staff2'], 'phone' => $j['staff2_phone']] : null])),
            'visit_on' => $j['visit_on'], 'offer' => $j['offer'], 'old_address' => $j['old_address'], 'address' => $j['address'], 'hub_id' => $j['hub_id'] === null ? null : (int)$j['hub_id'], 'hub_name' => $j['hub_name'], 'latitude' => $num($j['latitude']), 'longitude' => $num($j['longitude']),
            'reused' => $j['reused'] === '' ? [] : explode(', ', $j['reused']), 'power_level' => $j['power_level'], 'make' => $j['make'], 'mac' => $j['mac'], 'technology' => $j['technology'], 'note' => $j['note'],
            'current_make' => $j['k_make'], 'current_mac' => $j['k_mac'], 'allotted_at' => $j['allotted_at'], 'materials_at' => $j['materials_at'], 'installed_at' => $j['installed_at'], 'active_at' => $j['active_at'], 'cancelled_at' => $j['cancelled_at'], 'cancel_reason' => $j['cancel_reason'], 'created_at' => $j['created_at'],
        ];
    }

    public static function detail(int $id): array
    {
        $j = Database::fetch('SELECT ' . self::COLUMNS . ' ' . self::FROM . ' AND j.id = ?', [Vv::tenant(), $id]);
        if (!$j) Response::error('Not found', 404);
        $adv = Database::fetchAll("SELECT id, receipt_no, amount, method, collected_on FROM collections WHERE tenant_id = ? AND job_id = ? AND status = 'posted' ORDER BY id", [Vv::tenant(), $id]);
        return self::format($j) + [
            'advance' => round((float)array_sum(array_column($adv, 'amount')), 2), 'bills' => array_map(static fn($x) => ['id' => (int)$x['id'], 'amount' => (float)$x['amount']] + $x, $adv),
            'materials' => Database::fetchAll('SELECT m.id, m.quantity AS qty, m.uom, m.status, p.name, m.notes AS mac, m.recorded_at, e.name AS by_name FROM ticket_materials m JOIN products p ON p.id = m.product_id LEFT JOIN employees e ON e.id = m.employee_id WHERE m.job_id = ? AND m.status <> \'rejected\' ORDER BY m.id', [$id]),
            'indents' => Database::fetchAll('SELECT i.id, i.indent_no, i.status, i.created_at, (SELECT GROUP_CONCAT(CONCAT(p.name, \' × \', TRIM(TRAILING \'.\' FROM TRIM(TRAILING \'0\' FROM l.qty)), IF(l.mac <> \'\', CONCAT(\' (\', l.mac, \')\'), \'\')) SEPARATOR \', \') FROM indent_items l JOIN products p ON p.id = l.product_id WHERE l.indent_id = i.id) AS items FROM indents i WHERE i.job_id = ? AND i.status <> \'cancelled\' ORDER BY i.id', [$id]),
            'history' => Database::fetchAll('SELECT id, done_by, note, created_at FROM job_notes WHERE job_id = ? ORDER BY id DESC', [$id]),
        ];
    }

    public static function log(int $id, string $note, string $by): void
    {
        Database::insert('job_notes', ['tenant_id' => Vv::tenant(), 'job_id' => $id, 'done_by' => mb_substr($by, 0, 120), 'note' => mb_substr($note, 0, 500)]);
    }

    /** Address, area and map location, as both forms send them. */
    private static function place(array $b, bool $required): array
    {
        $hub = Vv::id($b, 'hub_id', 'an area'); if ($hub) Vv::find('hubs', $hub, 'Area');
        [$lat, $lng] = Vv::latLng($b);
        return ['address' => Vv::text($b, 'address', $required ? 'New address' : 'Installation address', 500, true), 'hub_id' => $hub, 'latitude' => $lat, 'longitude' => $lng];
    }

    private static function visit(array $b): ?string
    {
        $d = Vv::date($b, 'visit_on', 'Visit date');
        if ($d && $d < date('Y-m-d')) Vv::fail('visit_on', 'The visit date cannot be before today');
        return $d;
    }

    private static function insert(Request $r, array $d, array $staff): int
    {
        [$id] = Mptv::insertWithCode('connection_jobs', 'job_no', $d['kind'] === 'new' ? 'NEW' : 'SHF', Vv::tenant(), $d + ['tenant_id' => Vv::tenant(), 'status' => $staff ? 'allotted' : 'application', 'allotted_at' => $staff ? date('Y-m-d H:i:s') : null, 'employee_id' => $staff[0] ?? null, 'employee2_id' => $staff[1] ?? null, 'created_by' => Vv::userId($r)]);
        return $id;
    }

    /** The application. The connection exists from now on as "pending", with no user ID yet. */
    public static function newConnection(Request $r, array $b): int
    {
        $cid = Vv::id($b, 'customer_id', 'the customer', true); $c = Vv::find('customers', $cid, 'Customer');
        if ($c['status'] === 'removed') Response::error('Customer not found', 404);
        $place = self::place($b, false);
        $conn = Connections::read(['make' => '', 'mac' => '', 'power_level' => ''] + $b, null, false);
        if (!$conn['plan_id'] && $conn['amount'] <= 0) Vv::fail('plan_id', 'Choose the plan');
        $staff = Tickets::readStaff($b); $visit = self::visit($b);
        $advance = Vv::money($b, 'advance', 'Advance'); $method = $advance > 0 ? Vv::oneOf($b, 'method', 'how the advance was paid', array_keys(Money::METHODS)) : '';
        $same = Database::fetch("SELECT job_no FROM connection_jobs WHERE tenant_id = ? AND customer_id = ? AND service = ? AND kind = 'new' AND status IN " . self::OPEN . ' LIMIT 1', [Vv::tenant(), $cid, $conn['service']]);
        if ($same) Vv::warn($b, "{$c['name']} already has an open {$conn['service']} application: {$same['job_no']}.");
        return (int)Vv::save(function () use ($r, $b, $cid, $c, $conn, $place, $staff, $visit, $advance, $method): int {
            $kid = Database::insert('customer_connections', ['status' => 'pending', 'plan_start' => null, 'plan_end' => null] + $conn + ['tenant_id' => Vv::tenant(), 'customer_id' => $cid, 'created_by' => Vv::userId($r)]);
            $id = self::insert($r, ['kind' => 'new', 'customer_id' => $cid, 'connection_id' => $kid, 'service' => $conn['service'], 'offer' => Vv::text($b, 'offer', 'Offer', 150), 'visit_on' => $visit, 'note' => Vv::text($b, 'note', 'Note', 1000), 'technology' => $conn['technology']] + $place, $staff);
            self::log($id, 'Application saved', Vv::userName($r));
            if ($staff) self::log($id, 'Given to ' . self::names($staff), Vv::userName($r));
            if ($advance > 0) Recharges::bill($r, ['customer_id' => $cid, 'connection_id' => $kid, 'service' => $conn['service'], 'method' => $method, 'reference' => Vv::text($b, 'reference', 'Reference', 80), 'collected_on' => date('Y-m-d'), 'job_id' => $id], [['recharge_id' => null, 'kind' => 'advance', 'description' => 'Advance for a new ' . $conn['service'] . ' connection', 'amount' => $advance]], null);
            Connections::note($cid, $kid, 'added', "Applied for {$conn['service']}, {$conn['plan_name']}", Vv::userName($r));
            Connections::syncCustomer($cid);
            return $id;
        });
    }

    public static function shifting(Request $r, array $b): int
    {
        $k = Connections::one(Vv::id($b, 'connection_id', 'the customer', true));
        if ($k['status'] !== 'active') Vv::fail('connection_id', 'Only an active connection can be shifted');
        $place = self::place($b, true); $staff = Tickets::readStaff($b); $visit = self::visit($b);
        $open = Database::fetch("SELECT job_no FROM connection_jobs WHERE tenant_id = ? AND connection_id = ? AND status IN " . self::OPEN . ' LIMIT 1', [Vv::tenant(), $k['id']]);
        if ($open) Response::error("This connection already has an open job: {$open['job_no']}", 409);
        $reused = self::reused($b);
        return (int)Vv::save(function () use ($r, $b, $k, $place, $staff, $visit, $reused): int {
            $id = self::insert($r, ['kind' => 'shifting', 'customer_id' => $k['customer_id'], 'connection_id' => $k['id'], 'service' => $k['service'], 'old_address' => $k['address'], 'old_hub_id' => $k['hub_id'], 'old_latitude' => $k['latitude'], 'old_longitude' => $k['longitude'], 'visit_on' => $visit, 'reused' => $reused, 'note' => Vv::text($b, 'note', 'Note', 1000)] + $place, $staff);
            self::log($id, 'Shifting asked for', Vv::userName($r));
            if ($staff) self::log($id, 'Given to ' . self::names($staff), Vv::userName($r));
            return $id;
        });
    }

    private static function reused(array $b): string
    {
        return mb_substr(implode(', ', array_filter(array_map(static fn($x) => str_replace(',', ' ', trim((string)$x)), (array)($b['reused'] ?? [])))), 0, 500);
    }

    private static function names(array $staff): string
    {
        return implode(' and ', array_map(static fn($e) => (string)(Database::fetch('SELECT name FROM employees WHERE id = ?', [$e])['name'] ?? '?'), $staff));
    }

    private static function open(int $id): array
    {
        $j = Vv::lock('connection_jobs', $id, 'Job');
        if (!in_array($j['status'], ['application', 'allotted', 'materials', 'installed'], true)) Response::error('This job is finished', 409);
        return $j;
    }

    /** Who goes, and when. Can be changed until the work is done. */
    public static function allot(Request $r, int $id, array $b): void
    {
        $staff = Tickets::readStaff($b, true); $visit = self::visit($b);
        Vv::save(function () use ($r, $id, $staff, $visit): void {
            $j = self::open($id);
            if ($j['status'] === 'installed') Response::error('The installation is done already', 409);
            Database::update('connection_jobs', ['employee_id' => $staff[0], 'employee2_id' => $staff[1] ?? null, 'visit_on' => $visit ?? $j['visit_on'], 'allotted_at' => $j['allotted_at'] ?? date('Y-m-d H:i:s')] + ($j['status'] === 'application' ? ['status' => 'allotted'] : []), ['id' => $id]);
            self::log($id, 'Given to ' . self::names($staff) . ($visit ? ', visit on ' . Vv::show($visit) : ''), Vv::userName($r));
        });
        foreach ($staff as $e) try { WebPush::sendJobAssigned(Vv::tenant(), $e, $id, 'Job', 'New work for you'); } catch (\Throwable $x) { error_log('[Jobs] push: ' . $x->getMessage()); }
    }

    /** Asks the store for the items of this job. */
    public static function askMaterials(Request $r, int $id, array $lines, string $note): int
    {
        return (int)Vv::save(function () use ($r, $id, $lines, $note): int {
            $j = self::open($id);
            if (!$j['employee_id']) Response::error('Choose the staff first', 409);
            $in = Materials::request($r, ['employee_id' => (int)$j['employee_id'], 'customer_id' => (int)$j['customer_id'], 'connection_id' => (int)$j['connection_id'], 'job_id' => $id, 'reason' => $j['kind'] === 'new' ? 'new' : 'shifting', 'note' => $note], $lines);
            self::log($id, 'Items asked from the store: ' . Database::fetch('SELECT indent_no FROM indents WHERE id = ?', [$in])['indent_no'], Vv::userName($r));
            return $in;
        });
    }

    /** Called when the store gives out an indent of this job. */
    public static function materialsGiven(Request $r, int $id, string $ref): void
    {
        $j = Vv::lock('connection_jobs', $id, 'Job');
        if (in_array($j['status'], ['application', 'allotted'], true)) Database::update('connection_jobs', ['status' => 'materials', 'materials_at' => date('Y-m-d H:i:s')], ['id' => $id]);
        self::log($id, $ref !== '' ? "Items given out: $ref" : 'The staff have the items already', Vv::userName($r));
    }

    /**
     * The installation record. It cannot be saved without the map location, power level, make and MAC. $b also carries
     * `items`: what was used. $employeeId: the technician, or null when the office writes it for them.
     */
    public static function install(Request $r, int $id, array $b, ?int $employeeId): void
    {
        [$lat, $lng] = Vv::latLng($b);
        if ($lat === null) Vv::fail('latitude', 'The map location is needed');
        $power = Vv::text($b, 'power_level', 'Power level', 20, true);
        $lines = Materials::readLines($b, 'items', true, false);
        // The ONT given by the store fills its own make and MAC.
        $ont = null; foreach ($lines as $l) if ($l['unit'] && ($ont === null || strcasecmp((string)$ont['product']['category'], 'Router') === 0)) $ont = $l;
        if ($ont) $b = ['make' => $ont['unit']['make'] ?: ($b['make'] ?? ''), 'mac' => $ont['unit']['mac_address']] + $b;
        $make = Vv::text($b, 'make', 'Make', 80, true); $mac = Connections::mac($b, 'mac', true);
        $tech = Vv::oneOf($b, 'technology', 'EPON or GPON', ['EPON', 'GPON', ''], '');
        Vv::save(function () use ($r, $id, $b, $employeeId, $lat, $lng, $power, $lines, $make, $mac, $tech): void {
            $j = self::open($id);
            if ($j['status'] === 'installed') Response::error('The installation is saved already', 409);
            if (!$j['employee_id']) Response::error('Choose the staff first', 409);
            if ($j['status'] !== 'materials') Response::error('The items are not given out yet. If the staff have them already, press "Staff have the items".', 409);
            $staff = array_values(array_filter([$employeeId ?? (int)$j['employee_id'], (int)$j['employee_id'], (int)$j['employee2_id']]));
            Materials::use($r, ['staff' => array_values(array_unique($staff)), 'job_id' => $id, 'customer_id' => (int)$j['customer_id'], 'connection_id' => (int)$j['connection_id'], 'reason' => $j['kind'] === 'new' ? 'new' : 'shifting'], $lines);
            $done = $j['kind'] === 'new' ? 'installed' : 'moved'; $now = date('Y-m-d H:i:s');
            Database::update('connection_jobs', ['status' => $done, 'installed_at' => $now, 'installed_by' => $staff[0], 'latitude' => $lat, 'longitude' => $lng, 'power_level' => $power, 'make' => $make, 'mac' => $mac, 'technology' => $tech ?: $j['technology']]
                + (array_key_exists('reused', $b) ? ['reused' => self::reused($b)] : []) + ($j['kind'] === 'shifting' ? ['active_at' => $now] : []), ['id' => $id]);
            Database::update('customer_connections', ['address' => $j['address'], 'hub_id' => $j['hub_id'], 'latitude' => $lat, 'longitude' => $lng, 'power_level' => $power, 'make' => $make, 'mac' => $mac] + ($tech !== '' ? ['technology' => $tech] : []) + ($j['kind'] === 'new' ? ['connected_on' => date('Y-m-d')] : []), ['id' => (int)$j['connection_id']]);
            self::log($id, ($j['kind'] === 'new' ? 'Installed' : 'Moved') . ". Power $power, $make $mac", Vv::userName($r));
            if ($j['kind'] === 'shifting') Connections::note((int)$j['customer_id'], (int)$j['connection_id'], 'address', "Shifted to {$j['address']}. Before: {$j['old_address']}", Vv::userName($r), $j['old_address'], $j['address']);
            Connections::syncCustomer((int)$j['customer_id']);
        });
    }

    /** The provider's portal has it running: user ID and first plan dates. The advance pays the first month. */
    public static function activate(Request $r, int $id, array $b): void
    {
        $j0 = self::detail($id);
        $ref = Connections::ref(Vv::text($b, 'user_ref', $j0['service'] === 'BSNL' ? 'Landline number' : 'User ID', 80, true));
        $start = Vv::date($b, 'plan_start', 'Plan start', true); $amount = Vv::money($b, 'amount', 'First recharge', true);
        $months = (int)Vv::number($b, 'months', 'Months', 1, 36);
        Vv::save(function () use ($r, $id, $ref, $start, $amount, $months): void {
            $j = self::open($id);
            if ($j['kind'] !== 'new' || $j['status'] !== 'installed') Response::error('Finish the installation first', 409);
            $k = Vv::lock('customer_connections', (int)$j['connection_id'], 'Connection');
            $other = Database::fetch('SELECT c.name FROM customer_connections x JOIN customers c ON c.id = x.customer_id WHERE x.tenant_id = ? AND x.service = ? AND x.user_ref = ? AND x.id <> ? LIMIT 1', [Vv::tenant(), $k['service'], $ref, (int)$k['id']]);
            if ($other) Vv::fail('user_ref', "$ref is already saved for {$other['name']}");
            Database::update('customer_connections', ['user_ref' => $ref, 'status' => 'active', 'amount' => $amount, 'months' => $months, 'connected_on' => $k['connected_on'] ?? $start], ['id' => (int)$k['id']]);
            $k = ['plan_end' => null, 'months' => $months] + $k;
            $end = Vv::addDays(Vv::addMonths($start, $months), -1);
            $rid = Recharges::give($r, $k, $amount, $months, $start, ['period_start' => $start, 'period_end' => $end, 'source' => 'new']);
            self::useAdvance($id, $rid, $amount);
            // BSNL customers pay BSNL themselves. Without this the first month would stay unpaid for ever: nobody may collect it.
            if ($k['service'] === 'BSNL' && (float)Vv::find('recharges', $rid, 'Month')['paid_amount'] <= 0) { Database::update('recharges', ['note' => 'Paid online'], ['id' => $rid]); Recharges::paid($rid, $amount, min($start, date('Y-m-d')), 'online'); }
            Database::update('connection_jobs', ['status' => 'active', 'active_at' => date('Y-m-d H:i:s')], ['id' => $id]);
            self::log($id, "Active. $ref, plan " . Vv::show($start) . ' to ' . Vv::show($end), Vv::userName($r));
            Connections::note((int)$j['customer_id'], (int)$k['id'], 'added', "{$k['service']} $ref is active", Vv::userName($r));
            Connections::syncCustomer((int)$j['customer_id']);
        });
    }

    /** The advance first pays the first month. What is left over is the installation charge. */
    private static function useAdvance(int $jobId, int $rechargeId, float $amount): void
    {
        $need = $amount;
        foreach (Database::fetchAll("SELECT l.*, c.collected_on FROM collection_lines l JOIN collections c ON c.id = l.collection_id WHERE c.tenant_id = ? AND c.job_id = ? AND c.status = 'posted' AND l.kind = 'advance' ORDER BY l.id", [Vv::tenant(), $jobId]) as $l) {
            $use = round(min($need, (float)$l['amount']), 2); $rest = round((float)$l['amount'] - $use, 2);
            if ($use > 0) {
                Database::update('collection_lines', ['kind' => 'recharge', 'recharge_id' => $rechargeId, 'description' => 'First month', 'amount' => $use], ['id' => (int)$l['id']]);
                Recharges::paid($rechargeId, $use, $l['collected_on'], 'office'); $need = round($need - $use, 2);
                if ($rest > 0) Database::insert('collection_lines', ['tenant_id' => Vv::tenant(), 'collection_id' => (int)$l['collection_id'], 'kind' => 'installation', 'description' => 'Installation', 'amount' => $rest]);
            } else Database::update('collection_lines', ['kind' => 'installation', 'description' => 'Installation'], ['id' => (int)$l['id']]);
        }
    }

    public static function cancel(Request $r, int $id, string $reason): void
    {
        Vv::save(function () use ($r, $id, $reason): void {
            $j = self::open($id);
            if ($j['status'] === 'installed') Response::error('The installation is done already. Raise a recovery ticket to collect the items.', 409);
            if ($x = Database::fetch("SELECT receipt_no FROM collections WHERE job_id = ? AND status = 'posted' LIMIT 1", [$id])) Response::error("Give the advance back first: cancel bill {$x['receipt_no']}", 409);
            Database::update('connection_jobs', ['status' => 'cancelled', 'cancelled_at' => date('Y-m-d H:i:s'), 'cancel_reason' => $reason], ['id' => $id]);
            Database::execute("UPDATE indents SET status = 'cancelled', cancel_reason = ? WHERE job_id = ? AND status = 'requested'", [$reason, $id]);
            if ($j['kind'] === 'new') { Database::update('customer_connections', ['status' => 'removed'], ['id' => (int)$j['connection_id']]); Connections::syncCustomer((int)$j['customer_id']); }
            Connections::note((int)$j['customer_id'], (int)$j['connection_id'], 'cancelled', ($j['kind'] === 'new' ? 'Application' : 'Shifting') . " {$j['job_no']} cancelled: $reason", Vv::userName($r));
            self::log($id, "Cancelled: $reason", Vv::userName($r));
        });
    }
}
