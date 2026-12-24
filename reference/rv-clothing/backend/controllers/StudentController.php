<?php
declare(strict_types=1);

/**
 * MD-07 Customers (database/005_pos_students.sql, 024_customers_measurements.sql). One register of people the
 * business sells to, each found at the counter by the phone:
 *
 *   kind student     a school's student: school, class (for a season), boy / girl, parent; the school's student ID or
 *                    the dhobi number also find them (meeting 2: advances for student orders)
 *   kind corporate   a corporate client's staff member: the client, department, designation, employee ID
 *   kind regular     a regular customer: name and mobile
 *
 * Their advance balance is read from the ledger (AdvanceController), never stored. What they bought is read from
 * their bills and orders: each bill keeps the class and boy / girl at the sale, so the history keeps the class a
 * piece was bought in after the student moves up. Moving up a class is proposed each season (class + 1),
 * confirmed or changed, and kept (customer_class_moves).
 */
class StudentController
{
    private const SORT = ['name' => 's.name', 'code' => 's.student_code', 'school' => 'sc.name', 'class' => 's.class_name', 'balance' => 'balance', 'spent' => 'spent', 'last' => '(' . self::LAST_SQL . ' IS NULL) ASC, ' . self::LAST_SQL, 'client' => 'cp.name'];
    public const KINDS = ['student', 'corporate', 'regular'];
    private const HISTORY_LIMIT = 500;

    /** Σdeposit − Σapplied − Σrefund for a student, as SQL on alias s. */
    public const BALANCE_SQL = "(SELECT COALESCE(SUM(CASE a.kind WHEN 'deposit' THEN a.amount ELSE -a.amount END),0) FROM student_advances a WHERE a.student_id = s.id)";
    /** Pending advance refund requests waiting for approval, as SQL on alias s. */
    public const PENDING_REFUND_SQL = "(SELECT COALESCE(SUM(ar.amount),0) FROM approval_requests ar WHERE ar.kind = 'advance_refund' AND ar.ref_type = 'student' AND ar.ref_id = s.id AND ar.status = 'pending_approval')";
    /** Spendable student advance after holding open refund requests, as SQL on alias s. */
    public const AVAILABLE_BALANCE_SQL = "(GREATEST(0, " . self::BALANCE_SQL . " - " . self::PENDING_REFUND_SQL . "))";

    /** What a customer has spent: counter bills (not voided) and their own orders (confirmed, not cancelled), as SQL on alias s. */
    public const SPENT_SQL = "(GREATEST(0, (SELECT COALESCE(SUM(b.net_amount),0) FROM pos_bills b WHERE b.student_id = s.id AND b.status <> 'void')
        + (SELECT COALESCE(SUM(so.total),0) FROM sales_orders so WHERE so.student_id = s.id AND so.status NOT IN ('draft','cancelled'))
        - (SELECT COALESCE(SUM(ROUND(x.qty * (CASE WHEN pl.id IS NOT NULL AND pl.qty > 0 THEN pl.line_total / pl.qty ELSE x.rate END) * (CASE WHEN rb.subtotal > 0 THEN rb.net_amount / rb.subtotal ELSE 1 END), 2) - x.claw), 0)
             FROM sales_returns sr JOIN pos_bills rb ON rb.id = sr.source_id JOIN sales_return_lines x ON x.return_id = sr.id LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
            WHERE sr.source_type = 'pos_bill' AND rb.student_id = s.id AND rb.status <> 'void' AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%'))
        - (SELECT COALESCE(SUM(ci.total), 0) FROM invoices ci JOIN sales_orders cso ON cso.id = ci.so_id
            WHERE cso.student_id = s.id AND ci.doc_type = 'credit_note' AND ci.status <> 'cancelled')))";
    private const LAST_SQL = "(SELECT MAX(b.billed_at) FROM pos_bills b WHERE b.student_id = s.id AND b.status <> 'void')";
    private const FROM = 'FROM students s LEFT JOIN schools sc ON sc.id = s.school_id LEFT JOIN parties cp ON cp.id = s.party_id';
    private const COLS = 's.*, sc.name AS school_name, cp.name AS client_name';

    // GET /students?kind=&school_id=&party_id=&class=&has_advance=1&search=&sort=spent — the register; sort=spent lists who spends the most.
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE s.is_active = 1';
        if ((string)$request->query('status', '') === 'inactive') $where = ' WHERE s.is_active = 0';
        $kind = (string)$request->query('kind', '');
        if (in_array($kind, self::KINDS, true)) { $where .= ' AND s.kind = ?'; $params[] = $kind; }
        if ($sch = (int)$request->query('school_id', 0)) { $where .= ' AND s.school_id = ?'; $params[] = $sch; }
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND s.party_id = ?'; $params[] = $pid; }
        if ($cls = trim((string)$request->query('class', ''))) { $where .= ' AND s.class_name = ?'; $params[] = $cls; }
        if ((string)$request->query('has_advance', '') === '1') $where .= ' AND ' . self::BALANCE_SQL . ' > 0';
        if ((string)$request->query('bought', '') === '1') $where .= ' AND ' . self::SPENT_SQL . ' > 0';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            // The phone is searched only when the term holds enough digits to be a number: a name has none, so "%%" used to match every phone.
            $digits = Phone::searchDigits($search);
            $where .= ' AND (s.name LIKE ? OR s.student_code = ? OR s.admission_no = ? OR s.dhobi_no = ? OR s.loyalty_card_no = ?' . ($digits !== null ? ' OR s.phone LIKE ?' : '') . ' OR s.parent_name LIKE ?)';
            array_push($params, "%$search%", $search, $search, $search, $search);
            if ($digits !== null) $params[] = "%$digits%";
            $params[] = "%$search%";
        }
        [$rows, $pg] = ListQuery::run($request,
            self::COLS . ', ' . self::BALANCE_SQL . ' AS balance, ' . self::PENDING_REFUND_SQL . ' AS pending_refund_amount, ' . self::AVAILABLE_BALANCE_SQL . ' AS available_balance, ' . self::SPENT_SQL . ' AS spent, ' . self::LAST_SQL . ' AS last_bought,
             (SELECT COUNT(*) FROM pos_bills b WHERE b.student_id = s.id AND b.status <> \'void\') AS bills',
            self::FROM . $where, $params, self::SORT, 'name');
        $c = Database::fetch("SELECT COUNT(*) AS a, SUM(kind = 'student') AS st, SUM(kind = 'corporate') AS co, SUM(kind = 'regular') AS re,
              (SELECT COUNT(*) FROM students s WHERE s.is_active = 1 AND " . self::BALANCE_SQL . " > 0) AS adv,
              (SELECT COALESCE(SUM(CASE kind WHEN 'deposit' THEN amount ELSE -amount END),0) FROM student_advances) AS total FROM students WHERE is_active = 1");
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => ['counts' => ['all' => (int)$c['a'], 'student' => (int)$c['st'], 'corporate' => (int)$c['co'], 'regular' => (int)$c['re'], 'with_advance' => (int)$c['adv']], 'advance_total' => round((float)$c['total'], 2)]]);
    }

    // GET /students/lookup?q=&school_id=&kind=&limit=&page= — with advance balance; paged callers can browse without typing.
    public function lookup(Request $request): void
    {
        $q = trim((string)$request->query('q', ''));
        $limit = max(1, min(50, (int)$request->query('limit', 12)));
        $page = max(1, min(ListQuery::MAX_PAGE, (int)$request->query('page', 1)));
        $offset = ($page - 1) * $limit;
        // Preserve the legacy lookup's minimum term. Explicit paging opts into browsing.
        if (mb_strlen($q) < 2 && $request->query('page') === null) {
            Response::paginated([], ['total' => 0, 'page' => $page, 'per_page' => $limit, 'total_pages' => 1]);
        }
        $digits = preg_replace('/\D/', '', $q);
        $where = 's.is_active = 1';
        $whereParams = [];
        if ($q !== '') {
            $where .= ' AND (s.admission_no = ? OR s.dhobi_no = ? OR s.student_code = ? OR s.loyalty_card_no = ? OR s.name LIKE ?';
            $whereParams = [$q, $q, strtoupper($q), $q, "%$q%"];
            if (mb_strlen($q) >= 4) { $where .= ' OR s.loyalty_card_no LIKE ?'; $whereParams[] = "%$q%"; }
            if (strlen($digits) >= 4) { $where .= ' OR s.phone LIKE ?'; $whereParams[] = "%$digits%"; }
            $where .= ')';
        }
        if ($sch = (int)$request->query('school_id', 0)) {
            $where .= (string)$request->query('strict_school', '') === '1' ? ' AND s.school_id = ?' : " AND (s.school_id = ? OR s.kind <> 'student')";
            $whereParams[] = $sch;
        }
        if (($cls = trim((string)$request->query('class', ''))) !== '') { $where .= ' AND s.class_name = ?'; $whereParams[] = $cls; }
        $kind = (string)$request->query('kind', '');
        if (in_array($kind, self::KINDS, true)) { $where .= ' AND s.kind = ?'; $whereParams[] = $kind; }
        $total = (int)Database::value('SELECT COUNT(*) ' . self::FROM . " WHERE $where", $whereParams);
        $rows = Database::fetchAll(
            'SELECT s.id, s.kind, s.student_code, s.admission_no, s.dhobi_no, s.loyalty_card_no, s.name, s.gender, s.class_name, s.section, s.phone, s.parent_name, s.school_id, sc.name AS school_name,
                    s.party_id, cp.name AS client_name, s.department, s.designation, '
            . self::BALANCE_SQL . ' AS balance, ' . self::PENDING_REFUND_SQL . ' AS pending_refund_amount, ' . self::AVAILABLE_BALANCE_SQL . " AS available_balance, (s.admission_no <=> ? OR s.dhobi_no <=> ? OR s.student_code = ? OR s.loyalty_card_no <=> ?) AS exact
               " . self::FROM . " WHERE $where ORDER BY exact DESC, s.name, s.id LIMIT $limit OFFSET $offset",
            array_merge([$q, $q, strtoupper($q), $q], $whereParams));
        self::addFree($rows);
        Response::paginated(self::cast($rows), ['total' => $total, 'page' => $page, 'per_page' => $limit, 'total_pages' => max(1, (int)ceil($total / $limit))]);
    }

    /** `free_advance`: the part of the advance no other open order counts on. A new booking takes this much off by itself. */
    private static function addFree(array &$rows): void
    {
        foreach ($rows as &$r) $r['free_advance'] = (float)$r['available_balance'] > 0.004 ? OrderPayments::freeCredit((int)$r['id']) : 0.0;
        unset($r);
    }

    // GET /students/{id} — the customer, their advance ledger, their bills, what they have spent and their class next year.
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $s = Database::fetch('SELECT ' . self::COLS . ', ' . self::BALANCE_SQL . ' AS balance, ' . self::PENDING_REFUND_SQL . ' AS pending_refund_amount, ' . self::AVAILABLE_BALANCE_SQL . ' AS available_balance, ' . self::SPENT_SQL . ' AS spent, ' . self::LAST_SQL . ' AS last_bought ' . self::FROM . ' WHERE s.id = ?', [$id]);
        if (!$s) throw AppException::notFound('Customer');
        $one = [$s];
        self::addFree($one);
        $s = self::cast($one)[0];
        $s['ledger'] = AdvanceController::ledgerFor($id);
        $s['bills'] = Cast::rows(Database::fetchAll('SELECT b.id, b.bill_no, b.billed_at, b.net_amount, b.advance_amount, b.status, b.class_name, l.name AS location_name
              FROM pos_bills b JOIN locations l ON l.id = b.location_id WHERE b.student_id = ? ORDER BY b.billed_at DESC LIMIT 50', [$id]), ['net_amount', 'advance_amount']);
        $s['orders'] = Cast::rows(Database::fetchAll("SELECT id, so_no, order_date, required_date, status, total FROM sales_orders WHERE student_id = ? ORDER BY order_date DESC, id DESC LIMIT 20", [$id]), ['total']);
        $s['top_bills'] = Cast::rows(Database::fetchAll("SELECT b.id, b.bill_no, b.billed_at, b.net_amount FROM pos_bills b WHERE b.student_id = ? AND b.status <> 'void' ORDER BY b.net_amount DESC, b.billed_at DESC LIMIT 3", [$id]), ['net_amount']);
        $s['bill_count'] = (int)Database::value("SELECT COUNT(*) FROM pos_bills WHERE student_id = ? AND status <> 'void'", [$id]);
        $s['next_class'] = $s['kind'] === 'student' && $s['class_name'] ? ClassLabels::next($s['class_name']) : null;
        $s['passes_out'] = $s['kind'] === 'student' && ClassLabels::isLast($s['class_name']);
        $s['next_season'] = $s['school_id'] ? self::nextSeason((string)Database::value('SELECT season FROM schools WHERE id = ?', [$s['school_id']])) : null;
        $s['class_moves'] = Database::fetchAll('SELECT m.season, m.from_class, m.to_class, m.how, m.created_at, u.name AS by_name FROM customer_class_moves m LEFT JOIN users u ON u.user_id = m.created_by WHERE m.customer_id = ? ORDER BY m.id DESC LIMIT 20', [$id]);
        $s['measurements'] = Cast::rows(Database::fetchAll("SELECT m.id, m.record_no, m.status, m.fit_type, m.measured_on, m.class_name, i.name AS item_name, fv.size AS final_size
              FROM measurement_records m JOIN items i ON i.id = m.item_id LEFT JOIN item_variants fv ON fv.id = m.final_variant_id
             WHERE m.customer_id = ? AND m.status IN ('draft','approved') ORDER BY m.measured_on DESC, m.id DESC", [$id]), [], [], ['id']);
        $s['pending_refund'] = Database::fetch("SELECT id, request_no, amount, reason, created_at FROM approval_requests WHERE kind = 'advance_refund' AND ref_type = 'student' AND ref_id = ? AND status = 'pending_approval'", [$id]);
        Response::success($s);
    }

    /**
     * GET /students/{id}/history — every piece the customer bought: product, pattern, size, quantity and date, with the
     * school and class AT THE SALE (kept on the bill), counter bills and their own orders together, newest first.
     */
    public function history(Request $request): void
    {
        $id = (int)$request->param('id');
        if (!Database::value('SELECT 1 FROM students WHERE id = ?', [$id])) throw AppException::notFound('Customer');
        $rows = Database::fetchAll(
            "SELECT 'bill' AS source, b.id AS doc_id, b.bill_no AS doc_no, DATE(b.billed_at) AS on_date, IF(bl.student_id IS NULL, b.class_name, lst.class_name) AS class_name, IF(bl.student_id IS NULL, b.gender, lst.gender) AS gender, sc.name AS school_name,
                    i.name AS item_name, i.category, v.size, v.colour, p.name AS pattern_name, bl.qty, bl.line_total AS amount, b.status
               FROM pos_bill_lines bl JOIN pos_bills b ON b.id = bl.bill_id JOIN item_variants v ON v.id = bl.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN patterns p ON p.id = bl.pattern_id LEFT JOIN schools sc ON sc.id = b.school_id LEFT JOIN students lst ON lst.id = bl.student_id
              WHERE COALESCE(bl.student_id, b.student_id) = ? AND b.status <> 'void'
             UNION ALL
             SELECT 'order', so.id, so.so_no, so.order_date, stu.class_name, stu.gender, sc.name, i.name, i.category, v.size, v.colour, p.name, sl.qty, sl.amount, so.status
               FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN students stu ON stu.id = so.student_id JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN patterns p ON p.id = sl.pattern_id LEFT JOIN schools sc ON sc.id = so.school_id
              WHERE so.student_id = ? AND so.status NOT IN ('draft','cancelled')
             ORDER BY on_date DESC, doc_no DESC LIMIT " . (self::HISTORY_LIMIT + 1), [$id, $id]);
        // One row over the limit tells the screen the list was cut, so it can say so instead of silently stopping.
        $truncated = count($rows) > self::HISTORY_LIMIT;
        Response::success(Cast::rows(array_slice($rows, 0, self::HISTORY_LIMIT), ['qty', 'amount'], [], ['doc_id']), '', 200, ['truncated' => $truncated, 'limit' => self::HISTORY_LIMIT]);
    }

    // GET /students/{id}/orders — scoped order choices for a student refund.
    public function orders(Request $request): void
    {
        $params = [(int)$request->param('id')];
        $where = ' WHERE student_id = ?' . Scope::sql($request->user, 'fulfil_location_id', $params);
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND so_no LIKE ?';
            $params[] = "%$search%";
        }
        [$rows, $pg] = ListQuery::run($request, 'id, so_no, order_date', 'FROM sales_orders' . $where,
            $params, ['date' => 'order_date', 'number' => 'so_no'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, [], [], ['id']), $pg);
    }

    // POST /students
    public function store(Request $request): void
    {
        $data = self::read($request->body());
        $row = Database::transaction(function () use ($request, $data) {
            $id = self::create($request, $data);
            return Database::fetch('SELECT ' . self::COLS . ', 0 AS balance ' . self::FROM . ' WHERE s.id = ?', [$id]);
        });
        Response::success(self::cast([$row])[0], self::noun($data['kind']) . ' added', 201);
    }

    // PUT /students/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $data = self::read($request->body());
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $data, $loaded) {
            $row = Database::fetch('SELECT * FROM students WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Customer');
            EditVersion::assert($row, $loaded, self::noun($row['kind']) . ' ' . $row['name']);
            self::assertUnique($data, $id);
            if ((string)($row['class_name'] ?? '') !== (string)($data['class_name'] ?? '')) {
                $data['class_season'] = $data['school_id'] ? Database::value('SELECT season FROM schools WHERE id = ?', [$data['school_id']]) : null;
                self::logMove($request, $id, $data['class_season'], $row['class_name'], $data['class_name'], 'corrected');
            }
            [$old, $new] = Audit::diff($row, $data);
            if ($new) {
                EditVersion::update('students', $data, $id, (int)$row['version'], self::noun($row['kind']) . ' ' . $row['name']);
                StitchController::followNumber($id, $row['dhobi_no'], $data['dhobi_no'] ?? null);
                Audit::log($request, 'student_updated', 'students', $id, $old, $new);
            }
            return Database::fetch('SELECT ' . self::COLS . ', ' . self::BALANCE_SQL . ' AS balance ' . self::FROM . ' WHERE s.id = ?', [$id]);
        });
        Response::success(self::cast([$row])[0], self::noun($data['kind']) . ' saved');
    }

    /** Validated customer fields from a body (also used for a customer typed at the POS). */
    public static function read(array $body, string $prefix = ''): array
    {
        $in = new Input($body);
        $kind = $in->enum('kind', self::KINDS, false, 'student', 'Customer type');
        $data = [
            'kind'         => $kind,
            'school_id'    => $in->int('school_id', $kind === 'student', 1, PHP_INT_MAX, 'School'),
            'party_id'     => $in->int('party_id', $kind === 'corporate', 1, PHP_INT_MAX, 'Corporate client'),
            'admission_no' => $in->str('admission_no', false, 40, $kind === 'corporate' ? 'Employee ID' : 'Student ID / admission no.'),
            'dhobi_no'     => $in->str('dhobi_no', false, 20, 'Dhobi no.'),
            'name'         => $in->str('name', true, 120, $kind === 'student' ? 'Student name' : 'Name'),
            'gender'       => $in->enum('gender', ['male', 'female', 'other'], false, null, 'Gender'),
            'class_name'   => $in->str('class_name', false, 20, 'Class'),
            'section'      => $in->str('section', false, 10, 'Section'),
            'department'   => $in->str('department', false, 60, 'Department'),
            'designation'  => $in->str('designation', false, 60, 'Designation'),
            'parent_name'  => $in->str('parent_name', false, 120, 'Parent'),
            // A regular customer is found by the mobile: it is what they are known by.
            'phone'           => $in->phone('phone', $kind === 'regular', 'Phone'),
            'loyalty_card_no' => $in->str('loyalty_card_no', false, 40, 'Loyalty card no.'),
            'notes'           => $in->str('notes', false, 255),
            'is_active'    => $in->bool('is_active', true) ? 1 : 0,
        ];
        if ($prefix !== '') {
            $errs = $in->errors();
            if ($errs) throw AppException::validation(array_combine(array_map(fn($k) => "$prefix.$k", array_keys($errs)), array_values($errs)));
        } else {
            $in->done();
        }
        // What belongs to another kind is not kept: a regular customer has no school, a student no client.
        if ($kind !== 'student') { $data['school_id'] = null; $data['class_name'] = null; $data['section'] = null; $data['dhobi_no'] = null; }
        if ($kind !== 'corporate') { $data['party_id'] = null; $data['department'] = null; $data['designation'] = null; }
        if ($kind === 'regular') $data['admission_no'] = null;
        if ($data['class_name'] !== null) {
            // "Class III - B" is kept as "3 B": one spelling, so moving up a class and the reports read it.
            [$c, $sec] = ClassLabels::split($data['class_name']);
            $data['class_name'] = $sec ? "$c $sec" : $c;
        }
        $f = fn($k) => $prefix !== '' ? "$prefix.$k" : $k;
        if ($data['school_id'] && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$data['school_id']])) throw AppException::validation([$f('school_id') => 'School not found']);
        if ($data['party_id'] && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$data['party_id']])) throw AppException::validation([$f('party_id') => 'Corporate client not found']);
        return $data;
    }

    private static function noun(string $kind): string
    {
        return ['student' => 'Student', 'corporate' => 'Staff member', 'regular' => 'Customer'][$kind] ?? 'Customer';
    }

    /** Insert a student (inside the caller's transaction). */
    public static function create(Request $request, array $data): int
    {
        self::assertUnique($data, null);
        $data['student_code'] = Sequence::next('student');
        $data['created_by'] = (int)$request->user['user_id'];
        if (!empty($data['class_name']) && !empty($data['school_id'])) $data['class_season'] = Database::value('SELECT season FROM schools WHERE id = ?', [$data['school_id']]) ?: null;
        $id = Database::insert('students', $data);
        Audit::log($request, 'student_created', 'students', $id, null, ['kind' => $data['kind'] ?? 'student', 'name' => $data['name'], 'school_id' => $data['school_id'], 'party_id' => $data['party_id'] ?? null, 'admission_no' => $data['admission_no']]);
        return $id;
    }

    /**
     * A customer typed at the counter who is already known (for the POS): a student by the same school's student ID or
     * dhobi number, a staff member by the client's employee ID, or anyone by the same name on the same mobile — a
     * second bill for a person whose details were taken at the first sale, even offline.
     */
    public static function findExisting(array $data): ?int
    {
        if (!empty($data['loyalty_card_no'])) {
            $id = Database::value('SELECT id FROM students WHERE loyalty_card_no = ? LIMIT 1', [$data['loyalty_card_no']]);
            if ($id) return (int)$id;
        }
        $kind = $data['kind'] ?? 'student';
        $owner = $kind === 'student' ? ['school_id', $data['school_id']] : ($kind === 'corporate' ? ['party_id', $data['party_id']] : null);
        if ($owner && $data['admission_no']) {
            $id = Database::value("SELECT id FROM students WHERE kind = ? AND {$owner[0]} = ? AND admission_no = ?", [$kind, $owner[1], $data['admission_no']]);
            if ($id) return (int)$id;
        }
        if ($kind === 'student' && $data['dhobi_no']) {
            $id = Database::value('SELECT id FROM students WHERE school_id = ? AND dhobi_no = ?', [$data['school_id'], $data['dhobi_no']]);
            if ($id) return (int)$id;
        }
        if (!empty($data['phone'])) {
            $sql = 'SELECT id FROM students WHERE kind = ? AND phone = ? AND name = ?' . ($owner ? " AND {$owner[0]} = ?" : '') . ' ORDER BY is_active DESC, id LIMIT 1';
            $id = Database::value($sql, array_merge([$kind, $data['phone'], $data['name']], $owner ? [$owner[1]] : []));
            if ($id) return (int)$id;
        }
        return null;
    }

    /** The details a counter may correct on a known student when billing: class (moved up a year), boy / girl, parent, IDs (and a missing mobile). */
    private const COUNTER_FIELDS = ['class_name', 'section', 'gender', 'parent_name', 'admission_no', 'dhobi_no', 'department', 'designation', 'loyalty_card_no'];

    /**
     * Apply what the counter changed on a known student (inside the bill's transaction). Only filled-in, valid values
     * that differ are written; anything that does not fit is left as it was, so a bill is never refused for a detail.
     * Returns the fields changed.
     */
    public static function updateFromCounter(Request $request, int $id, array $raw): array
    {
        $cur = Database::fetch('SELECT * FROM students WHERE id = ? FOR UPDATE', [$id]);
        if (!$cur) return [];
        $in = new Input(array_intersect_key($raw, array_flip(self::COUNTER_FIELDS)));
        $typed = [
            'class_name'      => $in->str('class_name', false, 20),
            'section'         => $in->str('section', false, 10),
            'gender'          => $in->enum('gender', ['male', 'female', 'other'], false, null),
            'parent_name'     => $in->str('parent_name', false, 120),
            'admission_no'    => $in->str('admission_no', false, 40),
            'dhobi_no'        => $in->str('dhobi_no', false, 20),
            'department'      => $in->str('department', false, 60),
            'designation'     => $in->str('designation', false, 60),
            'loyalty_card_no' => $in->str('loyalty_card_no', false, 40),
        ];
        if ($cur['kind'] !== 'student') { $typed['class_name'] = null; $typed['dhobi_no'] = null; $typed['section'] = null; }
        if ($cur['kind'] !== 'corporate') { $typed['department'] = null; $typed['designation'] = null; }
        if ($typed['class_name'] !== null) { [$c, $sec] = ClassLabels::split($typed['class_name']); $typed['class_name'] = $sec ? "$c $sec" : $c; }
        $set = [];
        foreach ($typed as $k => $v) {
            if ($v !== null && $v !== '' && (string)($cur[$k] ?? '') !== (string)$v) $set[$k] = $v;
        }
        // The parent's mobile only fills a gap (a student found by ID with none on file); it is how the counter finds them next time.
        if (empty($cur['phone']) && isset($raw['phone']) && Phone::isValid((string)$raw['phone'])) $set['phone'] = Phone::normalise((string)$raw['phone']);
        // A student ID already used by another child of the school is not taken over.
        if (isset($set['admission_no']) && Database::value('SELECT 1 FROM students WHERE kind = ? AND school_id <=> ? AND party_id <=> ? AND admission_no = ? AND id <> ?', [$cur['kind'], $cur['school_id'], $cur['party_id'], $set['admission_no'], $id])) unset($set['admission_no']);
        if (isset($set['loyalty_card_no']) && Database::value('SELECT 1 FROM students WHERE loyalty_card_no = ? AND id <> ?', [$set['loyalty_card_no'], $id])) unset($set['loyalty_card_no']);
        if (!$set) return [];
        if (isset($set['class_name'])) {
            // A class corrected at the counter is the class for the school's current season.
            $set['class_season'] = $cur['school_id'] ? (Database::value('SELECT season FROM schools WHERE id = ?', [$cur['school_id']]) ?: null) : null;
            self::logMove($request, $id, $set['class_season'], $cur['class_name'], $set['class_name'], 'corrected');
        }
        Database::update('students', $set + ['version' => (int)$cur['version'] + 1], ['id' => $id]);
        if (isset($set['dhobi_no'])) StitchController::followNumber($id, $cur['dhobi_no'], $set['dhobi_no']);
        Audit::log($request, 'student_updated_at_counter', 'students', $id, array_intersect_key($cur, $set), $set);
        return array_keys($set);
    }

    private static function assertUnique(array $data, ?int $id): void
    {
        if (!empty($data['loyalty_card_no'])) {
            if (Database::value('SELECT 1 FROM students WHERE loyalty_card_no = ? AND id <> ?', [$data['loyalty_card_no'], $id ?? 0])) {
                throw AppException::conflict('Loyalty card ' . $data['loyalty_card_no'] . ' is already used by another customer.');
            }
        }
        $kind = $data['kind'] ?? 'student';
        // The hostel marking and the collection desk find a student by the Dhobi number, so it must be one student's at a school.
        if ($kind === 'student' && !empty($data['dhobi_no']) && !empty($data['school_id'])) {
            $other = Database::fetch("SELECT name FROM students WHERE kind = 'student' AND school_id = ? AND dhobi_no = ? AND id <> ?", [$data['school_id'], $data['dhobi_no'], $id ?? 0]);
            if ($other) throw AppException::conflict('Dhobi number ' . $data['dhobi_no'] . ' is already given to ' . $other['name'] . ' at this school.');
        }
        if (!$data['admission_no'] || $kind === 'regular') return;
        [$col, $val] = $kind === 'student' ? ['school_id', $data['school_id']] : ['party_id', $data['party_id']];
        if (Database::value("SELECT 1 FROM students WHERE kind = ? AND $col = ? AND admission_no = ? AND id <> ?", [$kind, $val, $data['admission_no'], $id ?? 0])) {
            throw AppException::conflict(($kind === 'student' ? 'Student ID ' : 'Employee ID ') . $data['admission_no'] . ($kind === 'student' ? ' is already used at this school.' : ' is already used for this client.'));
        }
    }

    // ── Moving up a class ────────────────────────────────────────────────────────────────────

    /** "2026-27" → "2027-28"; "2026" → "2027"; anything else is returned as it is. */
    public static function nextSeason(?string $season): ?string
    {
        $s = trim((string)$season);
        if (preg_match('/^(\d{4})\s*[-–\/]\s*(\d{2}|\d{4})$/', $s, $m)) {
            $a = (int)$m[1] + 1;
            $b = strlen($m[2]) === 2 ? sprintf('%02d', ((int)$m[2] + 1) % 100) : (string)((int)$m[2] + 1);
            return "$a-$b";
        }
        if (preg_match('/^\d{4}$/', $s)) return (string)((int)$s + 1);
        return $s !== '' ? $s : null;
    }

    /**
     * GET /students/promotion?school_id=&season= — the school's students and the class each is likely to be in for the
     * season (class + 1; class 12 passes out). Students already moved up for that season are listed as done.
     */
    public function promotion(Request $request): void
    {
        $school = (int)$request->query('school_id', 0);
        if (!$school) throw AppException::validation(['school_id' => 'Choose a school']);
        $cur = Database::value('SELECT season FROM schools WHERE id = ?', [$school]);
        if ($cur === null) throw AppException::notFound('School');
        $season = (string)ProductionPlans::normaliseSeason((string)$request->query('season', '')) ?: self::nextSeason((string)$cur);
        $rows = Database::fetchAll("SELECT id, student_code, name, gender, class_name, class_season, admission_no, phone FROM students WHERE kind = 'student' AND school_id = ? AND is_active = 1", [$school]);
        $schoolSeq = self::schoolClassSequence($school, $rows);
        $out = [];
        foreach ($rows as $r) {
            $done = (string)$r['class_season'] === (string)$season;
            $nextClass = ClassLabels::next($r['class_name'], $schoolSeq);
            $out[] = [
                'id' => (int)$r['id'], 'student_code' => $r['student_code'], 'name' => $r['name'], 'gender' => $r['gender'], 'admission_no' => $r['admission_no'], 'phone' => $r['phone'],
                'class_name' => $r['class_name'], 'class_season' => $r['class_season'], 'done' => $done,
                'proposed' => $done ? $r['class_name'] : $nextClass,
                'passes_out' => !$done && ClassLabels::isLast($r['class_name']),
                'unknown' => !$done && $r['class_name'] !== null && $r['class_name'] !== '' && $nextClass === null && !ClassLabels::isLast($r['class_name']),
            ];
        }
        usort($out, fn($a, $b) => [ClassLabels::rank(ClassLabels::split($a['class_name'])[0]), (string)$a['class_name'], $a['name']] <=> [ClassLabels::rank(ClassLabels::split($b['class_name'])[0]), (string)$b['class_name'], $b['name']]);
        Response::success(['school_id' => $school, 'current_season' => $cur, 'season' => $season, 'rows' => $out,
            'counts' => ['students' => count($out), 'done' => count(array_filter($out, fn($r) => $r['done'])), 'passing_out' => count(array_filter($out, fn($r) => $r['passes_out']))]]);
    }

    /**
     * POST /students/promotion { school_id, season, rows:[{id, class_name?, leaves?}] } — confirm the classes for the
     * season. A row's class is the one proposed unless changed; leaves = passed out or left the school (made inactive).
     * Each change is kept in customer_class_moves; old bills keep the class they were sold in.
     */
    public function promote(Request $request): void
    {
        $in = new Input($request->body());
        $school = $in->int('school_id', true, 1, PHP_INT_MAX, 'School');
        $season = $in->str('season', true, 20, 'Season');
        $rows = [];
        foreach ($in->rows('rows', true, 5000, 'student') as $i => $r) {
            $li = new Input($r);
            $rows[] = ['id' => $li->int('id', true, 1), 'class_name' => $li->str('class_name', false, 20, 'Class'), 'leaves' => $li->bool('leaves')];
            $in->absorb($li, "rows.$i");
        }
        $in->done();
        $season = (string)ProductionPlans::normaliseSeason((string)$season);
        $schoolSeq = self::schoolClassSequence($school, Database::fetchAll("SELECT class_name FROM students WHERE kind = 'student' AND school_id = ? AND is_active = 1", [$school]));
        $res = Database::transaction(function () use ($request, $school, $season, $rows, $schoolSeq) {
            $moved = 0; $left = 0; $same = 0;
            foreach ($rows as $r) {
                $s = Database::fetch("SELECT id, class_name, class_season, version FROM students WHERE id = ? AND kind = 'student' AND school_id = ? FOR UPDATE", [$r['id'], $school]);
                if (!$s) throw AppException::validation(['rows' => 'A student in the list is not at this school']);
                if ((string)$s['class_season'] === $season) { $same++; continue; }
                if ($r['leaves']) {
                    Database::execute('UPDATE students SET is_active = 0, class_season = ?, version = version + 1 WHERE id = ?', [$season, $s['id']]);
                    self::logMove($request, (int)$s['id'], $season, $s['class_name'], null, 'left');
                    $left++;
                    continue;
                }
                $to = $r['class_name'] !== null ? $r['class_name'] : ClassLabels::next($s['class_name'], $schoolSeq);
                if ($to === null) throw AppException::validation(['rows' => 'Give the new class of every student whose class is not a known one (or mark them as left)']);
                [$c, $sec] = ClassLabels::split($to);
                $to = $sec ? "$c $sec" : $c;
                Database::execute('UPDATE students SET class_name = ?, class_season = ?, version = version + 1 WHERE id = ?', [$to, $season, $s['id']]);
                self::logMove($request, (int)$s['id'], $season, $s['class_name'], $to, 'moved_up');
                $moved++;
            }
            Audit::log($request, 'students_moved_up', 'schools', $school, null, ['season' => $season, 'moved' => $moved, 'left' => $left]);
            return ['moved' => $moved, 'left' => $left, 'already' => $same];
        });
        Response::success($res, "Classes for $season saved: {$res['moved']} moved up" . ($res['left'] ? ", {$res['left']} left" : ''));
    }

    private static function schoolClassSequence(int $schoolId, array $studentRows): array
    {
        $seq = [];
        foreach ($studentRows as $r) {
            if (!empty($r['class_name'])) $seq[] = (string)$r['class_name'];
        }
        foreach (Database::fetchColumn('SELECT DISTINCT class_label FROM school_strength WHERE school_id = ?', [$schoolId]) as $c) {
            if ($c !== null && $c !== '') $seq[] = (string)$c;
        }
        return $seq;
    }

    private static function logMove(Request $request, int $id, ?string $season, ?string $from, ?string $to, string $how): void
    {
        Database::insert('customer_class_moves', ['customer_id' => $id, 'season' => $season, 'from_class' => $from, 'to_class' => $to, 'how' => $how, 'created_by' => (int)$request->user['user_id']]);
    }

    public static function cast(array $rows): array
    {
        return Cast::rows($rows, ['balance', 'pending_refund_amount', 'available_balance', 'spent'], ['is_active', 'exact'], ['school_id', 'party_id', 'bills', 'version']);
    }
}
