<?php
declare(strict_types=1);

/**
 * MD-08 Staff — the people on the shop floor (database/003_foundation.sql, database/020_hr.sql).
 *
 * One list for three uses: salespeople chosen on a POS bill (commission), shop staff who get
 * daily checklists (Teams → Daily Checklists), and field agents. A staff member may have a login
 * (user_id) or not — the cleaner who mops the floor needs no password, a field agent does.
 *
 * The employee record (joining / leaving, date of birth, ID proof, bank, emergency contact) and the
 * pay set-up (monthly or daily rate, weekly off, PF / ESI) live on the same row. Rules:
 *   • pay fields (salary type, rates, overtime rate, PF / ESI) are only sent to people with
 *     payroll.view and only changed by people with payroll.manage;
 *   • personal and bank details are sent to staff.manage and payroll.view;
 *   • the new fields are optional — a caller that does not send them leaves them as they were.
 */
class StaffController
{
    private const SORTABLE = ['code' => 's.code', 'name' => 's.name', 'location' => 'l.name', 'department' => 's.department', 'joining' => '(s.joining_date IS NULL) ASC, s.joining_date'];
    private const DEPARTMENTS = ['sales', 'operations', 'production', 'marketing', 'design', 'accounts', 'other'];
    private const ID_PROOFS = ['aadhaar' => 'Aadhaar', 'pan' => 'PAN', 'voter_id' => 'Voter ID', 'driving_licence' => 'Driving licence', 'passport' => 'Passport', 'other' => 'Other'];
    private const GENDERS = ['male', 'female', 'other'];

    /** Pay terms: only payroll.view sees them, only payroll.manage changes them. */
    public const PAY_FIELDS = ['salary_type', 'monthly_salary', 'daily_rate', 'overtime_rate', 'pf_applicable', 'esi_applicable'];
    /** Personal and bank details: staff.manage and payroll.view. */
    private const PERSONAL_FIELDS = ['dob', 'gender', 'address', 'id_proof_type', 'id_proof_no', 'bank_name', 'bank_account', 'bank_ifsc', 'emergency_name', 'emergency_phone'];

    // GET /staff?status=&department=&location_id=&salesperson=1&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', 'active');
        if ($status === 'active') $where .= ' AND s.is_active = 1';
        if ($status === 'inactive') $where .= ' AND s.is_active = 0';
        $dept = (string)$request->query('department', '');
        if (in_array($dept, self::DEPARTMENTS, true)) { $where .= ' AND s.department = ?'; $params[] = $dept; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND (s.location_id = ? OR s.location_id IS NULL)'; $params[] = $loc; }
        if ((string)$request->query('salesperson', '') === '1') $where .= ' AND s.is_salesperson = 1';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.code LIKE ? OR s.name LIKE ? OR s.phone LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            's.*, l.name AS location_name, u.name AS login_name, u.email AS login_email, sup.name AS supervisor_name, ws.name AS work_shift_name',
            'FROM staff s LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN users u ON u.user_id = s.user_id LEFT JOIN staff sup ON sup.id = s.supervisor_id LEFT JOIN work_shifts ws ON ws.id = s.work_shift_id' . $where,
            $params, self::SORTABLE, 'name');
        $c = Database::fetch('SELECT COUNT(*) AS a, COALESCE(SUM(is_active = 1),0) AS act, COALESCE(SUM(is_salesperson = 1 AND is_active = 1),0) AS sp FROM staff');
        Response::paginated(self::present($request, $rows), $pg, 200, ['summary' => ['counts' => ['all' => (int)$c['a'], 'active' => (int)$c['act'], 'salespeople' => (int)$c['sp']]]]);
    }

    // GET /staff/options?location_id=&department=&salesperson=1&q=&limit=&page= — picker rows; legacy calls still get up to 500.
    public function options(Request $request): void
    {
        $where = ' WHERE s.is_active = 1';
        $params = [];
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND (s.location_id = ? OR s.location_id IS NULL)'; $params[] = $loc; }
        $dept = trim((string)$request->query('department', ''));
        if (in_array($dept, self::DEPARTMENTS, true)) { $where .= ' AND s.department = ?'; $params[] = $dept; }
        if ((string)$request->query('salesperson', '') === '1') $where .= ' AND s.is_salesperson = 1';
        if ($id = (int)$request->query('id', 0)) { $where .= ' AND s.id = ?'; $params[] = $id; }
        if ($exclude = (int)$request->query('exclude_id', 0)) { $where .= ' AND s.id <> ?'; $params[] = $exclude; }
        if ((string)$request->query('with_login', '') === '1') $where .= ' AND s.user_id IS NOT NULL';
        $q = trim((string)$request->query('q', ''));
        if ($q !== '') { $where .= ' AND (s.name LIKE ? OR s.code LIKE ? OR s.role_title LIKE ? OR s.department LIKE ?)'; array_push($params, "%$q%", "%$q%", "%$q%", "%$q%"); }
        $limit = max(1, min(500, (int)$request->query('limit', 500)));
        $page = max(1, min(ListQuery::MAX_PAGE, (int)$request->query('page', 1)));
        $offset = ($page - 1) * $limit;
        $total = (int)Database::value("SELECT COUNT(*) FROM staff s$where", $params);
        $rows = Database::fetchAll("SELECT s.id, s.code, s.name, s.role_title, s.department, s.location_id, s.user_id, s.work_shift_id, s.is_salesperson, s.commission_pct
              FROM staff s$where ORDER BY s.name, s.id LIMIT $limit OFFSET $offset", $params);
        Response::paginated(self::cast($rows), ['total' => $total, 'page' => $page, 'per_page' => $limit, 'total_pages' => max(1, (int)ceil($total / $limit))]);
    }

    // GET /staff/{id}
    public function show(Request $request): void
    {
        $row = Database::fetch('SELECT s.*, l.name AS location_name, u.name AS login_name, sup.name AS supervisor_name, ws.name AS work_shift_name FROM staff s
              LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN users u ON u.user_id = s.user_id LEFT JOIN staff sup ON sup.id = s.supervisor_id LEFT JOIN work_shifts ws ON ws.id = s.work_shift_id WHERE s.id = ?',
            [(int)$request->param('id')]);
        if (!$row) throw AppException::notFound('Staff member');
        Response::success(self::present($request, [$row])[0]);
    }

    // POST /staff
    public function store(Request $request): void
    {
        $data = $this->read($request, null, $request->body());
        $row = Database::transaction(function () use ($request, $data) {
            $data['code'] = $data['code'] ?: Sequence::next('staff');
            if (Database::value('SELECT 1 FROM staff WHERE code = ?', [$data['code']])) throw AppException::conflict('Staff code ' . $data['code'] . ' is already used.');
            $this->assertLogin($data['user_id'], null);
            $this->assertPayRights($request, null, $data);
            $id = Database::insert('staff', $data);
            Audit::log($request, 'staff_created', 'staff', $id, null, self::auditView($request, $data));
            return Database::fetch('SELECT * FROM staff WHERE id = ?', [$id]);
        });
        Response::success(self::present($request, [$row])[0], 'Staff member added', 201);
    }

    // PUT /staff/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $body = $request->body();
        $data = $this->read($request, $id, $body);
        $loaded = EditVersion::from($body);
        $row = Database::transaction(function () use ($request, $id, $data, $loaded, $body) {
            $row = Database::fetch('SELECT * FROM staff WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Staff member');
            EditVersion::assert($row, $loaded, 'Staff member ' . $row['name']);
            if (!$data['code']) $data['code'] = $row['code'];
            if (Database::value('SELECT 1 FROM staff WHERE code = ? AND id <> ?', [$data['code'], $id])) throw AppException::conflict('Staff code ' . $data['code'] . ' is already used.');
            $this->assertLogin($data['user_id'], $id);
            $this->assertPayRights($request, $row, $data);
            // Someone who leaves gets a last day; someone brought back loses it (unless a new one is given).
            if (!array_key_exists('exit_date', $data)) {
                if ((int)$row['is_active'] === 1 && $data['is_active'] === 0 && $row['exit_date'] === null) $data['exit_date'] = date('Y-m-d');
                if ((int)$row['is_active'] === 0 && $data['is_active'] === 1) $data['exit_date'] = null;
            }
            $this->assertDates($data + ['joining_date' => $row['joining_date'], 'exit_date' => $row['exit_date']]);
            [$old, $new] = self::diff($row, $data);
            if ($new) {
                // The optimistic lock of EditVersion, written here because `staff` is not on its table list.
                $n = Database::update('staff', $data + ['version' => (int)$row['version'] + 1], ['id' => $id, 'version' => (int)$row['version']]);
                if ($n === 0) throw EditVersion::conflict('Staff member ' . $row['name']);
                Audit::log($request, 'staff_updated', 'staff', $id, self::auditView($request, $old), self::auditView($request, $new));
            }
            return Database::fetch('SELECT * FROM staff WHERE id = ?', [$id]);
        });
        Response::success(self::present($request, [$row])[0], 'Staff member saved');
    }

    /**
     * The staff record of the signed-in user, or null (phone apps: "my" checklist, "my" visits, "my" attendance).
     * Pay terms and bank details are left out: this row goes into screens other people's data shares.
     */
    public static function forUser(int $userId): ?array
    {
        $row = Database::fetch('SELECT * FROM staff WHERE user_id = ? AND is_active = 1', [$userId]);
        if (!$row) return null;
        foreach (array_merge(self::PAY_FIELDS, self::PERSONAL_FIELDS) as $k) unset($row[$k]);
        return self::cast([$row])[0];
    }

    /** The pay fields of a body, validated (shared with PayrollController::setPay). Keys present only when sent. */
    public static function readPay(Input $in): array
    {
        $out = [];
        if ($in->has('salary_type')) $out['salary_type'] = $in->enum('salary_type', ['monthly', 'daily', 'piece_rate'], false, 'monthly', 'Salary type');
        if ($in->has('monthly_salary')) $out['monthly_salary'] = $in->money('monthly_salary', false, true, 10000000, 'Monthly salary') ?? 0.0;
        if ($in->has('daily_rate')) $out['daily_rate'] = $in->money('daily_rate', false, true, 100000, 'Daily rate') ?? 0.0;
        if ($in->has('overtime_rate')) $out['overtime_rate'] = $in->money('overtime_rate', false, true, 100000, 'Overtime rate') ?? 0.0;
        if ($in->has('pf_applicable')) $out['pf_applicable'] = $in->bool('pf_applicable') ? 1 : 0;
        if ($in->has('esi_applicable')) $out['esi_applicable'] = $in->bool('esi_applicable') ? 1 : 0;
        return $out;
    }

    private function assertLogin(?int $userId, ?int $id): void
    {
        if ($userId === null) return;
        if (!Database::value('SELECT 1 FROM users WHERE user_id = ?', [$userId])) throw AppException::validation(['user_id' => 'Login not found']);
        if (Database::value('SELECT 1 FROM staff WHERE user_id = ? AND id <> ?', [$userId, $id ?? 0])) {
            throw AppException::validation(['user_id' => 'That login already belongs to another staff member']);
        }
    }

    /** Pay terms are changed by payroll.manage only; sending the same value back is harmless. */
    private function assertPayRights(Request $request, ?array $row, array $data): void
    {
        if (Permission::can($request->user, 'payroll.manage')) return;
        foreach (self::PAY_FIELDS as $k) {
            if (!array_key_exists($k, $data)) continue;
            $before = $row[$k] ?? ($k === 'salary_type' ? 'monthly' : 0);
            $same = is_numeric($data[$k]) ? abs((float)$data[$k] - (float)$before) < 0.005 : (string)$data[$k] === (string)$before;
            if (!$same) throw AppException::forbidden('Only payroll managers can change pay.');
        }
    }

    private function assertDates(array $d): void
    {
        $today = date('Y-m-d');
        $errors = [];
        if (!empty($d['dob'])) {
            if ($d['dob'] > date('Y-m-d', strtotime('-14 years'))) $errors['dob'] = 'Date of birth looks wrong (under 14 years)';
            if ($d['dob'] < '1930-01-01') $errors['dob'] = 'Date of birth looks wrong';
        }
        if (!empty($d['joining_date']) && !empty($d['dob']) && $d['joining_date'] < $d['dob']) $errors['joining_date'] = 'Joining date is before the date of birth';
        if (!empty($d['joining_date']) && $d['joining_date'] > date('Y-m-d', strtotime('+1 year'))) $errors['joining_date'] = 'Joining date is too far ahead';
        if (!empty($d['exit_date']) && !empty($d['joining_date']) && $d['exit_date'] < $d['joining_date']) $errors['exit_date'] = 'Last day is before the joining date';
        if ($errors) throw AppException::validation($errors);
        unset($today);
    }

    private function read(Request $request, ?int $id, array $body): array
    {
        $in = new Input($body);
        $code = $in->str('code', false, 20, 'Staff code');
        $data = [
            'code'           => $code ? strtoupper($code) : null,
            'name'           => $in->str('name', true, 120, 'Name'),
            'phone'          => $in->phone('phone', false),
            'role_title'     => $in->str('role_title', false, 60, 'Role'),
            'department'     => $in->enum('department', self::DEPARTMENTS, false, 'sales', 'Department'),
            'location_id'    => $in->int('location_id', false, 1),
            'user_id'        => $in->int('user_id', false, 1),
            'is_salesperson' => $in->bool('is_salesperson', false) ? 1 : 0,
            'commission_pct' => $in->num('commission_pct', false, 0, 50, 'Commission %') ?? 0,
            'supervisor_id'  => $in->int('supervisor_id', false, 1),
            'is_active'      => $in->bool('is_active', true) ? 1 : 0,
        ];
        // The employee record: sent only when the caller means to set it (a PUT from an older screen leaves it alone).
        $dates = ['joining_date' => 'Joining date', 'exit_date' => 'Last working day', 'dob' => 'Date of birth'];
        foreach ($dates as $k => $label) if ($in->has($k)) $data[$k] = $in->date($k, false, $label, 1930);
        if ($in->has('gender')) $data['gender'] = $in->enum('gender', self::GENDERS, false, null, 'Gender');
        if ($in->has('address')) $data['address'] = $in->str('address', false, 255, 'Address');
        if ($in->has('weekly_off_day')) $data['weekly_off_day'] = $in->int('weekly_off_day', false, 0, 6, 'Weekly off');
        if ($in->has('shift_hours')) $data['shift_hours'] = $in->num('shift_hours', false, 1, 16, 'Hours in a day') ?? 8;
        if ($in->has('work_shift_id')) $data['work_shift_id'] = $in->int('work_shift_id', false, 1);
        if ($in->has('id_proof_type') || $in->has('id_proof_no')) {
            $type = $in->enum('id_proof_type', array_keys(self::ID_PROOFS), false, null, 'ID proof');
            $no = $in->str('id_proof_no', false, 40, 'ID number');
            if ($type && !$no) $in->fail('id_proof_no', 'Enter the ' . self::ID_PROOFS[$type] . ' number');
            if ($no && !$type) $in->fail('id_proof_type', 'Choose the kind of ID');
            if ($no) $no = strtoupper(preg_replace('/\s+/', '', $no));
            if ($type === 'aadhaar' && $no && !preg_match('/^\d{12}$/', $no)) $in->fail('id_proof_no', 'Aadhaar is 12 digits');
            if ($type === 'pan' && $no && !Gst::validPan($no)) $in->fail('id_proof_no', 'PAN is 5 letters, 4 digits and a letter');
            $data['id_proof_type'] = $type;
            $data['id_proof_no'] = $type ? $no : null;
        }
        if ($in->has('bank_name') || $in->has('bank_account') || $in->has('bank_ifsc')) {
            $acct = $in->str('bank_account', false, 30, 'Account number');
            $ifsc = $in->str('bank_ifsc', false, 11, 'IFSC');
            if ($acct !== null) { $acct = preg_replace('/\s+/', '', $acct); if (!preg_match('/^\d{6,20}$/', $acct)) $in->fail('bank_account', 'Account number is 6 to 20 digits'); }
            if ($ifsc !== null) { $ifsc = strtoupper($ifsc); if (!Gst::validIfsc($ifsc)) $in->fail('bank_ifsc', 'IFSC is 4 letters, 0 and 6 letters or digits'); }
            if ($acct !== null && $ifsc === null) $in->fail('bank_ifsc', 'Give the IFSC of the bank branch');
            if ($ifsc !== null && $acct === null) $in->fail('bank_account', 'Give the account number');
            $data['bank_name'] = $in->str('bank_name', false, 80, 'Bank');
            $data['bank_account'] = $acct;
            $data['bank_ifsc'] = $ifsc;
        }
        if ($in->has('emergency_name') || $in->has('emergency_phone')) {
            $ename = $in->str('emergency_name', false, 120, 'Emergency contact');
            $ephone = $in->phone('emergency_phone', false, 'Emergency phone');
            if ($ephone && !$ename) $in->fail('emergency_name', 'Who is this number for?');
            $data['emergency_name'] = $ename;
            $data['emergency_phone'] = $ephone;
        }
        $data += self::readPay($in);
        $in->done();
        if ($data['supervisor_id'] !== null && $data['supervisor_id'] === $id) throw AppException::validation(['supervisor_id' => 'A person cannot supervise themselves']);
        if ($data['location_id'] && !Database::value('SELECT 1 FROM locations WHERE id = ?', [$data['location_id']])) throw AppException::validation(['location_id' => 'Location not found']);
        if (!empty($data['work_shift_id']) && !Database::value('SELECT 1 FROM work_shifts WHERE id = ?', [$data['work_shift_id']])) throw AppException::validation(['work_shift_id' => 'Work shift not found']);
        if (!$data['is_salesperson']) $data['commission_pct'] = 0;
        if (array_key_exists('exit_date', $data) && $data['exit_date'] === null && !$data['is_active'] && $id === null) $data['exit_date'] = date('Y-m-d');
        if ($id === null) $this->assertDates($data);
        return $data;
    }

    /** What changed, comparing numbers as numbers (DECIMALs come back as strings). */
    private static function diff(array $row, array $data): array
    {
        $old = $new = [];
        foreach ($data as $k => $v) {
            $before = $row[$k] ?? null;
            $same = ($v === null || $before === null) ? ($v === null && $before === null)
                : (is_numeric($v) && is_numeric($before) && !in_array($k, ['phone', 'emergency_phone', 'bank_account', 'id_proof_no', 'code'], true) ? abs((float)$v - (float)$before) < 0.00001 : (string)$v === (string)$before);
            if (!$same) { $old[$k] = $before; $new[$k] = $v; }
        }
        return [$old, $new];
    }

    /** Salary and bank numbers go into the audit trail only for the keys the actor could see anyway; here: all, but masked bank account. */
    private static function auditView(Request $request, array $data): array
    {
        if (isset($data['bank_account']) && strlen((string)$data['bank_account']) > 4) $data['bank_account'] = str_repeat('X', strlen((string)$data['bank_account']) - 4) . substr((string)$data['bank_account'], -4);
        if (isset($data['id_proof_no']) && strlen((string)$data['id_proof_no']) > 4) $data['id_proof_no'] = str_repeat('X', strlen((string)$data['id_proof_no']) - 4) . substr((string)$data['id_proof_no'], -4);
        return $data;
    }

    private static function present(Request $request, array $rows): array
    {
        $rows = self::cast($rows);
        $pay = Permission::can($request->user, 'payroll.view');
        $personal = $pay || Permission::can($request->user, 'staff.manage');
        foreach ($rows as &$r) {
            if (!$pay) foreach (self::PAY_FIELDS as $k) unset($r[$k]);
            if (!$personal) foreach (self::PERSONAL_FIELDS as $k) unset($r[$k]);
            $r['can_see_pay'] = $pay;
        }
        unset($r);
        return $rows;
    }

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, ['commission_pct', 'shift_hours', 'monthly_salary', 'daily_rate', 'overtime_rate'], ['is_salesperson', 'is_active', 'pf_applicable', 'esi_applicable'], ['location_id', 'user_id', 'supervisor_id', 'work_shift_id', 'version', 'weekly_off_day']);
    }
}
