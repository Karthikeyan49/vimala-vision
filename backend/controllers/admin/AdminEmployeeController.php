<?php
declare(strict_types=1);

/** Staff: Employees. The person's record; their login and what it may open is under Settings, Users and roles. */
class AdminEmployeeController
{
    private const SORT = ['name' => 'e.name', 'role' => 'e.staff_role', 'phone' => 'e.phone', 'joined' => 'e.date_of_joining', 'open' => 'open_tickets'];
    private const OPEN_SQL = "(SELECT COUNT(DISTINCT t.id) FROM tickets t LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id WHERE t.tenant_id = e.tenant_id AND t.status IN ('new','assigned','accepted') AND (t.assigned_employee_id = e.id OR tt.employee_id = e.id))";
    private const SELECT = 'e.*, h.name AS hub_name, u.is_active AS login_on, ' . self::OPEN_SQL . ' AS open_tickets';
    private const FROM = 'FROM employees e LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id LEFT JOIN users u ON u.user_id = e.user_id AND u.tenant_id = e.tenant_id WHERE e.tenant_id = ?';

    public function index(Request $r): void
    {
        $sql = self::FROM; $args = [Vv::tenant()];
        $status = (string)$r->query('status');
        if ($status === 'active' || $status === 'inactive') { $sql .= ' AND e.status = ?'; $args[] = $status; }
        if (($role = (string)$r->query('staff_role')) !== '') { $sql .= ' AND e.staff_role = ?'; $args[] = $role; }
        if (($hub = (int)$r->query('hub_id')) > 0) { $sql .= ' AND (e.hub_id = ? OR EXISTS (SELECT 1 FROM employee_hubs eh WHERE eh.employee_id = e.id AND eh.hub_id = ?))'; array_push($args, $hub, $hub); }
        if (($q = trim((string)$r->query('search'))) !== '') { $l = Vv::like($q); $sql .= ' AND (e.name LIKE ? OR e.phone LIKE ? OR e.email LIKE ? OR e.designation LIKE ?)'; array_push($args, $l, $l, $l, $l); }
        [$rows, $page] = ListQuery::run($r, self::SELECT, $sql, $args, self::SORT, 'name', 'asc');
        Response::paginated(array_map([$this, 'format'], $rows), $page);
    }

    public function show(Request $r): void { Response::success($this->one((int)$r->param('id'), true)); }

    private function one(int $id, bool $full = false): array
    {
        $t = Vv::tenant();
        $e = Database::fetch('SELECT ' . self::SELECT . ' ' . self::FROM . ' AND e.id = ?', [$t, $id]);
        if (!$e) Response::error('Employee not found', 404);
        $out = $this->format($e);
        $out['areas'] = Database::fetchAll('SELECT h.id, h.name FROM hubs h WHERE h.tenant_id = ? AND (h.id = ? OR h.id IN (SELECT hub_id FROM employee_hubs WHERE employee_id = ?)) ORDER BY h.id = ? DESC, h.name', [$t, (int)$e['hub_id'], $id, (int)$e['hub_id']]);
        $out['hub_ids'] = array_map(static fn($h) => (int)$h['id'], $out['areas']);
        if (!$full) return $out;
        $out['tickets'] = Database::fetchAll("SELECT DISTINCT t.id, t.ticket_number, t.kind, t.title, t.status, t.temp_fix, t.created_at, c.name AS customer_name FROM tickets t LEFT JOIN ticket_technicians tt ON tt.ticket_id = t.id LEFT JOIN customers c ON c.id = t.customer_id WHERE t.tenant_id = ? AND (t.assigned_employee_id = ? OR tt.employee_id = ?) ORDER BY t.id DESC LIMIT 15", [$t, $id, $id]);
        $out['units'] = Database::fetchAll("SELECT m.id, COALESCE(p.name, m.name) AS name, m.make, m.mac_address AS mac, m.product_id FROM machines m LEFT JOIN products p ON p.id = m.product_id WHERE m.tenant_id = ? AND m.employee_id = ? AND m.status = 'issued' AND m.inventory_class = 'stock' ORDER BY m.id", [$t, $id]);
        $out['held'] = Database::fetchAll('SELECT p.id, p.name, p.unit, SUM(s.qty_issued - s.qty_returned - s.qty_consumed) AS qty FROM stock_issues s JOIN products p ON p.id = s.product_id WHERE s.tenant_id = ? AND s.employee_id = ? AND s.closed_at IS NULL GROUP BY p.id, p.name, p.unit HAVING qty > 0 ORDER BY p.name', [$t, $id]);
        $out['assets'] = Database::fetchAll("SELECT m.id, m.machine_id AS code, m.name, m.make, m.model, m.serial_no FROM machines m JOIN machine_movements mm ON mm.id = (SELECT MAX(x.id) FROM machine_movements x WHERE x.machine_id = m.id) WHERE m.tenant_id = ? AND m.inventory_class = 'asset' AND mm.direction = 'out' AND mm.employee_id = ? ORDER BY m.id", [$t, $id]);
        $out['cash'] = (float)(Database::fetch('SELECT COALESCE(SUM(amount), 0) AS v FROM collections WHERE tenant_id = ? AND with_staff = 1 AND status = "posted" AND employee_id = ?', [$t, $id])['v'] ?? 0);
        return $out;
    }

    /** The boxes of the form. Nothing changes a login here except its mobile number, when it was the same as the person's. */
    private function read(array $b, ?array $old): array
    {
        $f = ['name' => Vv::text($b, 'name', 'Name', 150, true), 'phone' => Vv::phone($b, 'phone', 'Mobile', true)];
        $f['email'] = strtolower(Vv::text($b, 'email', 'Email', 100));
        if ($f['email'] !== '' && !filter_var($f['email'], FILTER_VALIDATE_EMAIL)) Vv::fail('email', 'That email address is not valid');
        $f['staff_role'] = (string)($b['staff_role'] ?? ($old['staff_role'] ?? ''));
        if (!StaffRole::isValid($f['staff_role'])) Vv::fail('staff_role', 'Choose the role');
        $f['designation'] = Vv::text($b, 'designation', 'Job title', 100); $f['notes'] = Vv::text($b, 'notes', 'Notes', 1000);
        $dup = Database::fetch('SELECT name FROM employees WHERE tenant_id = ? AND phone = ? AND id <> ? LIMIT 1', [Vv::tenant(), $f['phone'], (int)($old['id'] ?? 0)]);
        if ($dup) Vv::fail('phone', "{$dup['name']} already has this mobile number");
        return $f + $this->kycFields($b, $old === null);
    }

    /** @return int[] */
    private function areas(array $b): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', (array)($b['hub_ids'] ?? [])), static fn($n) => $n > 0)));
        foreach ($ids as $id) Mptv::requireHub($id, Vv::tenant(), 'Area');
        return $ids;
    }

    public function store(Request $r): void
    {
        $b = $r->body(); $f = $this->read($b, null); $areas = $this->areas($b); $t = Vv::tenant();
        // An owner's record opens everything once it has a login, so only an owner may make one.
        if ($f['staff_role'] === 'admin') AdminMiddleware::assertOwner($r);
        $id = Vv::save(function () use ($r, $f, $areas, $t): int {
            $id = Database::insert('employees', ['tenant_id' => $t, 'hub_id' => $areas[0] ?? null, 'status' => 'active'] + $f);
            $this->setAreas($id, $areas);
            Vv::audit($r, 'create', 'employees', $id, [], ['name' => $f['name'], 'role' => $f['staff_role']]);
            return $id;
        });
        Response::success($this->one($id), 'Employee saved', 201);
    }

    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); $b = $r->body(); $t = Vv::tenant();
        $old = Vv::find('employees', $id, 'Employee');
        $f = $this->read($b, $old); $areas = array_key_exists('hub_ids', $b) ? $this->areas($b) : null;
        $role = $f['staff_role'] !== $old['staff_role'];
        if ($role && ($f['staff_role'] === 'admin' || $old['staff_role'] === 'admin')) AdminMiddleware::assertOwner($r);
        $user = (int)($old['user_id'] ?? 0);
        $login = $user ? Database::fetch('SELECT phone, email FROM users WHERE user_id = ? AND tenant_id = ?', [$user, $t]) : null;
        $moves = $login && $login['phone'] === $old['phone'] && $f['phone'] !== $old['phone'];
        if ($moves && User::existsByPhoneExcluding($f['phone'], $user)) Vv::fail('phone', 'Another login already uses this mobile number');
        Vv::save(function () use ($r, $id, $old, $f, $areas, $t, $role, $user, $moves, $login): void {
            Database::update('employees', $f + ($areas === null ? [] : ['hub_id' => $areas[0] ?? null]), ['id' => $id, 'tenant_id' => $t]);
            if ($areas !== null) $this->setAreas($id, $areas);
            if ($user && $role) Database::execute("UPDATE users SET user_type = ? WHERE user_id = ? AND tenant_id = ? AND user_type IN ('employee','admin')", [$f['staff_role'] === 'admin' ? 'admin' : 'employee', $user, $t]);
            if ($moves) Database::execute('UPDATE users SET phone = ?, email = ? WHERE user_id = ? AND tenant_id = ?', [$f['phone'], str_ends_with((string)$login['email'], '@noemail.vimalavision.local') ? $f['phone'] . '@noemail.vimalavision.local' : $login['email'], $user, $t]);
            Vv::audit($r, 'update', 'employees', $id, array_intersect_key($old, ['name' => 1, 'phone' => 1, 'staff_role' => 1]), array_intersect_key($f, ['name' => 1, 'phone' => 1, 'staff_role' => 1]));
        });
        Response::success($this->one($id), 'Employee saved');
    }

    private function setAreas(int $id, array $areas): void
    {
        Database::execute('DELETE FROM employee_hubs WHERE employee_id = ? AND tenant_id = ?', [$id, Vv::tenant()]);
        foreach ($areas as $a) Database::insert('employee_hubs', ['tenant_id' => Vv::tenant(), 'employee_id' => $id, 'hub_id' => $a]);
    }

    /** What must be cleared before somebody leaves: open tickets, items and cash in their name. @return string[] */
    private function open(int $id): array
    {
        $e = $this->one($id, true); $out = [];
        $say = static function (int $n, string $one, string $many) use (&$out): void { if ($n) $out[] = $n . ' ' . ($n === 1 ? $one : $many); };
        $say((int)$e['open_tickets'], 'open ticket', 'open tickets');
        $say(count($e['units']) + count($e['held']) + count($e['assets']), 'item', 'items');
        if ($e['cash'] > 0) $out[] = Vv::inr($e['cash']) . ' cash';
        return $out;
    }

    /** Left the company: out of the lists and dropdowns, history kept, and the login stops. */
    public function leave(Request $r): void
    {
        $id = (int)$r->param('id'); $e = Vv::find('employees', $id, 'Employee'); $t = Vv::tenant();
        if ($e['staff_role'] === 'admin') AdminMiddleware::assertOwner($r);
        if ((int)$e['user_id'] === Vv::userId($r)) Response::error('This is your own record.', 409);
        if ($o = $this->open($id)) Response::error("{$e['name']} still has " . implode(', ', $o) . '. Clear these first.', 409);
        Vv::save(function () use ($r, $id, $e, $t): void {
            Database::update('employees', ['status' => 'inactive'], ['id' => $id, 'tenant_id' => $t]);
            if ($e['user_id']) { Database::execute('UPDATE users SET is_active = 0 WHERE user_id = ? AND tenant_id = ?', [(int)$e['user_id'], $t]); DeviceSessions::endAll((int)$e['user_id'], 'deactivated', null); }
            Vv::audit($r, 'leave', 'employees', $id, ['status' => 'active'], ['status' => 'inactive']);
        });
        Response::success($this->one($id), $e['user_id'] ? 'Marked as left. Their login is switched off.' : 'Marked as left');
    }

    public function back(Request $r): void
    {
        $id = (int)$r->param('id'); Vv::find('employees', $id, 'Employee');
        Vv::save(function () use ($r, $id): void { Database::update('employees', ['status' => 'active'], ['id' => $id, 'tenant_id' => Vv::tenant()]); Vv::audit($r, 'back', 'employees', $id, ['status' => 'inactive'], ['status' => 'active']); });
        Response::success($this->one($id), 'Back in the list. Switch their login on under Users and roles.');
    }

    // Papers: Aadhaar, PAN, certificate and a photo.

    public const REQUIRED_DOCS = [
        'aadhar_card' => 'Aadhaar Card',
        'pan_card'    => 'PAN Card',
    ];

    public const OPTIONAL_DOCS = [
        'certificate' => 'Certificate',
    ];

    public const PHOTO_DOCS = [
        'employee_photo' => 'Photograph',
    ];

    private static function docs(): EntityDocuments
    {
        return new EntityDocuments(
            'employee', 'employees',
            self::REQUIRED_DOCS, self::OPTIONAL_DOCS + self::PHOTO_DOCS,
            self::PHOTO_DOCS,
        );
    }

    public function documents(Request $request): void
    {
        self::docs()->index((int)$request->param('id'), Database::tenantId());
    }

    public function uploadDocument(Request $request): void
    {
        self::docs()->upload(
            (int)$request->param('id'),
            Database::tenantId(),
            (int)($request->user['user_id'] ?? 0) ?: null
        );
    }

    public function documentFile(Request $request): void
    {
        self::docs()->file(
            (int)$request->param('id'),
            (int)$request->param('attachment_id'),
            Database::tenantId(),
            $request->query('download') === '1'
        );
    }

    public function deleteDocument(Request $request): void
    {
        self::docs()->delete(
            (int)$request->param('id'),
            (int)$request->param('attachment_id'),
            Database::tenantId()
        );
    }

    private function format(array $e): array
    {
        $out = ['id' => (int)$e['id'], 'user_id' => $e['user_id'] === null ? null : (int)$e['user_id'], 'login' => $e['user_id'] === null ? 'none' : ((int)$e['login_on'] ? 'on' : 'off'), 'role_label' => Mptv::staffRoleLabel((string)$e['staff_role']), 'open_tickets' => (int)$e['open_tickets'], 'hub_id' => $e['hub_id'] === null ? null : (int)$e['hub_id']];
        foreach (['name', 'phone', 'staff_role', 'hub_name', 'status', 'date_of_joining', 'date_of_birth'] as $k) $out[$k] = $e[$k];
        foreach (['email', 'designation', 'notes', 'address', 'blood_group', 'pan_no', 'aadhaar_no', 'epf_no', 'bank_account_no', 'bank_ifsc', 'bank_name', 'bank_account_name'] as $k) $out[$k] = (string)($e[$k] ?? '');
        return $out;
    }

    /** Identity and bank boxes: checked only for their shape, all optional. */
    private function kycFields(array $body, bool $requireAll): array
    {
        $out  = [];
        $take = static fn (string $key): bool => $requireAll || array_key_exists($key, $body);

        foreach (['epf_no', 'bank_name', 'bank_account_name'] as $f) {
            if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
        }

        if ($take('aadhaar_no')) {
            $aadhaar = preg_replace('/\D+/', '', (string)($body['aadhaar_no'] ?? ''));
            if ($aadhaar !== '' && strlen($aadhaar) !== 12) {
                Response::error('Aadhaar number must be 12 digits', 422);
            }
            $out['aadhaar_no'] = $aadhaar;
        }

        if ($take('pan_no')) {
            $pan = strtoupper(trim((string)($body['pan_no'] ?? '')));
            if ($pan !== '' && !preg_match('/^[A-Z]{5}[0-9]{4}[A-Z]$/', $pan)) {
                Response::error('PAN must look like ABCDE1234F', 422);
            }
            $out['pan_no'] = $pan;
        }

        if ($take('bank_account_no')) {
            $acc = preg_replace('/\s+/', '', (string)($body['bank_account_no'] ?? ''));
            if ($acc !== '' && !preg_match('/^[A-Za-z0-9]{9,18}$/', $acc)) {
                Response::error('Bank account number must be 9 to 18 letters or digits', 422);
            }
            $out['bank_account_no'] = $acc;
        }

        if ($take('bank_ifsc')) {
            $ifsc = strtoupper(trim((string)($body['bank_ifsc'] ?? '')));
            if ($ifsc !== '' && !preg_match('/^[A-Z]{4}0[A-Z0-9]{6}$/', $ifsc)) {
                Response::error('IFSC must look like SBIN0001234', 422);
            }
            $out['bank_ifsc'] = $ifsc;
        }

        if ($take('date_of_birth')) {
            $dob = trim((string)($body['date_of_birth'] ?? ''));
            if ($dob === '') {
                $out['date_of_birth'] = null;
            } else {
                $d = DateTime::createFromFormat('Y-m-d', $dob);
                if (!$d || $d->format('Y-m-d') !== $dob) {
                    Response::error('Date of birth must be a real date ', 422);
                }
                if ($d > new DateTime('today')) {
                    Response::error('Date of birth cannot be in the future', 422);
                }
                $out['date_of_birth'] = $dob;
            }
        }

        if ($take('date_of_joining')) {
            $doj = trim((string)($body['date_of_joining'] ?? ''));
            if ($doj === '') {
                $out['date_of_joining'] = null;
            } else {
                $d = DateTime::createFromFormat('Y-m-d', $doj);
                if (!$d || $d->format('Y-m-d') !== $doj) {
                    Response::error('Date of joining must be a real date ', 422);
                }
                $out['date_of_joining'] = $doj;
            }
        }
        if ($take('address')) {
            $out['address'] = trim((string)($body['address'] ?? '')) ?: null;
        }
        if ($take('blood_group')) {
            $bg = trim((string)($body['blood_group'] ?? ''));
            if (strlen($bg) > 20) {
                Response::error('Blood group is too long', 422);
            }
            $out['blood_group'] = $bg ?: null;
        }

        return $out;
    }
}
