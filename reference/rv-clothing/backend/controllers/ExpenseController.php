<?php
declare(strict_types=1);

/**
 * AC-06 Expenses (AC-e): shop and office expenses by category, paid from a cash or bank account, with the
 * GST input on the bill, a bill photo (/files, entity "expense"), approval above `expense_approval_amount`
 * and recurring ones (rent) that carry full vendor/tax/location/attribution/evidence metadata into drafts (GA4A-13 / D-33).
 *
 *   • Someone with only expenses.record (a store manager, a field agent) sees and cancels their own;
 *     accounts sees all within their location scope.
 *   • Above the limit the expense waits as "pending_approval" with an Approvals request (kind 'expense');
 *     onApproved posts it, onRejected marks it rejected. The person who asked cannot approve.
 *   • Only posted expenses move money (backend/finance/accounts.php) and carry GST input (GST returns).
 */
class ExpenseController
{
    private const METHODS = ['cash', 'upi', 'bank', 'cheque', 'card'];
    public const REF_TYPES = ['school', 'lead', 'visit', 'task', 'job_card', 'order', 'campaign'];

    private static function refSpec(string $type): array
    {
        return match ($type) {
            'school'   => ['table' => 'schools',      'alias' => 'sc', 'join' => '',                                                'label' => "CONCAT(sc.name, ' (', sc.code, ')')",                                                        'search' => ['sc.name', 'sc.code'],       'order' => 'sc.is_active DESC, sc.name'],
            'lead'     => ['table' => 'leads',        'alias' => 'ld', 'join' => '',                                                'label' => "CONCAT(ld.lead_no, ' · ', ld.name)",                                                         'search' => ['ld.lead_no', 'ld.name'],    'order' => 'ld.id DESC'],
            'visit'    => ['table' => 'field_visits', 'alias' => 'fv', 'join' => 'LEFT JOIN staff fs ON fs.id = fv.staff_id',       'label' => "CONCAT(fv.place_name, ' · ', DATE(fv.visited_at), IF(fs.name IS NULL, '', CONCAT(' · ', fs.name)))", 'search' => ['fv.place_name', 'fs.name'], 'order' => 'fv.visited_at DESC, fv.id DESC'],
            'task'     => ['table' => 'tasks',        'alias' => 'tk', 'join' => '',                                                'label' => "CONCAT(tk.task_no, ' · ', tk.title)",                                                        'search' => ['tk.task_no', 'tk.title'],   'order' => 'tk.id DESC'],
            'job_card' => ['table' => 'work_orders',  'alias' => 'wo', 'join' => 'LEFT JOIN items wi ON wi.id = wo.output_item_id', 'label' => "CONCAT(wo.wo_no, IF(wi.name IS NULL, '', CONCAT(' · ', wi.name)))",                          'search' => ['wo.wo_no', 'wi.name'],      'order' => 'wo.id DESC'],
            'order'    => ['table' => 'sales_orders', 'alias' => 'so', 'join' => 'LEFT JOIN parties sp ON sp.id = so.party_id',     'label' => "CONCAT(so.so_no, IF(sp.name IS NULL, '', CONCAT(' · ', sp.name)))",                          'search' => ['so.so_no', 'sp.name'],      'order' => 'so.id DESC'],
            'campaign' => ['table' => 'campaigns',    'alias' => 'cm', 'join' => '',                                                'label' => "CONCAT(cm.campaign_no, ' · ', cm.name)",                                                     'search' => ['cm.campaign_no', 'cm.name'], 'order' => 'cm.id DESC'],
            default    => throw AppException::validation(['ref_type' => 'Choose a valid link type']),
        };
    }

    /** Batch-resolve human-readable labels and open links for expense.ref_type / ref_id. */
    public static function attachRefs(array $rows): array
    {
        if (!$rows) return $rows;
        $byType = [];
        foreach ($rows as $r) {
            $t = $r['ref_type'] ?? null;
            $id = (int)($r['ref_id'] ?? 0);
            if ($t && $id > 0 && in_array($t, self::REF_TYPES, true)) $byType[$t][$id] = true;
        }
        $labels = [];
        $codes = [];
        foreach ($byType as $t => $idMap) {
            $s = self::refSpec($t);
            $ids = array_keys($idMap);
            $a = $s['alias'];
            $extra = match ($t) {
                'order' => ', so.so_no AS code',
                'lead' => ', ld.lead_no AS code',
                default => ', NULL AS code',
            };
            foreach (Database::fetchAll("SELECT $a.id, {$s['label']} AS label$extra FROM {$s['table']} $a {$s['join']} WHERE $a.id IN (" . Database::placeholders($ids) . ')', $ids) as $hit) {
                $labels[$t][(int)$hit['id']] = (string)$hit['label'];
                if ($hit['code'] !== null) $codes[$t][(int)$hit['id']] = (string)$hit['code'];
            }
        }
        foreach ($rows as &$r) {
            $t = $r['ref_type'] ?? null;
            $id = (int)($r['ref_id'] ?? 0);
            $r['ref_label'] = ($t && $id > 0) ? ($labels[$t][$id] ?? null) : null;
            $r['ref_url'] = ($t && $id > 0) ? match ($t) {
                'school' => "/schools?school=$id",
                'lead' => '/teams/leads' . (isset($codes['lead'][$id]) ? '?q=' . urlencode($codes['lead'][$id]) : ''),
                'visit' => '/teams/field',
                'task' => "/teams/tasks?tab=tasks&open=$id",
                'job_card' => "/production/work-orders?open=$id",
                'order' => "/sales/orders?open=$id",
                'campaign' => "/teams/campaigns?open=$id",
                default => null,
            } : null;
        }
        unset($r);
        return $rows;
    }

    private static function validateLinks(?int $staffId, ?string $refType, ?int $refId): void
    {
        if ($staffId !== null && !Database::value('SELECT 1 FROM staff WHERE id = ?', [$staffId])) {
            throw AppException::validation(['staff_id' => 'Choose a valid staff member']);
        }
        if (($refType !== null) !== ($refId !== null)) {
            throw AppException::validation(['ref_id' => 'Choose both a reference type and a linked record']);
        }
        if ($refType !== null && $refId !== null) {
            $s = self::refSpec($refType);
            $a = $s['alias'];
            if (!Database::value("SELECT 1 FROM {$s['table']} $a WHERE $a.id = ?", [$refId])) {
                throw AppException::validation(['ref_id' => 'Linked record not found']);
            }
        }
    }

    private static function sees(Request $request): bool
    {
        return Permission::can($request->user, 'accounts.view');
    }

    private static function load(Request $request, int $id, bool $lock = false): array
    {
        $e = Database::fetch('SELECT * FROM expenses WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$e) throw AppException::notFound('Expense');
        if (!self::sees($request)) {
            if ((int)$e['created_by'] !== (int)$request->user['user_id']) throw AppException::notFound('Expense');
            if ($e['location_id'] !== null) Scope::assert($request, (int)$e['location_id']);
        } else {
            AccountsController::assertLocation($request, $e['location_id']);
        }
        return $e;
    }

    // GET /expenses?status=&category_id=&location_id=&account_id=&staff_id=&ref_type=&ref_id=&month=YYYY-MM&from=&to=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        if (!self::sees($request)) {
            $where .= ' AND e.created_by = ?';
            $params[] = (int)$request->user['user_id'];
        } else {
            $where .= Scope::sql($request->user, 'e.location_id', $params);
        }
        $base = $where;
        $baseParams = $params;
        if (in_array($st = (string)$request->query('status', ''), ['draft', 'pending_approval', 'posted', 'rejected', 'cancelled'], true)) { $where .= ' AND e.status = ?'; $params[] = $st; }
        if ($c = (int)$request->query('category_id', 0)) { $where .= ' AND e.category_id = ?'; $params[] = $c; }
        if ($l = (int)$request->query('location_id', 0)) { $where .= ' AND e.location_id = ?'; $params[] = $l; }
        if ($a = (int)$request->query('account_id', 0)) { $where .= ' AND e.account_id = ?'; $params[] = $a; }
        if ($sf = (int)$request->query('staff_id', 0)) { $where .= ' AND e.staff_id = ?'; $params[] = $sf; }
        if (in_array($rt = (string)$request->query('ref_type', ''), self::REF_TYPES, true)) { $where .= ' AND e.ref_type = ?'; $params[] = $rt; }
        if ($ri = (int)$request->query('ref_id', 0)) { $where .= ' AND e.ref_id = ?'; $params[] = $ri; }
        $month = (string)$request->query('month', '');
        if (preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $month)) { $where .= ' AND e.expense_date BETWEEN ? AND ?'; array_push($params, $month . '-01', date('Y-m-t', strtotime($month . '-01'))); }
        $from = (string)$request->query('from', '');
        $to = (string)$request->query('to', '');
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $from) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) { $where .= ' AND e.expense_date BETWEEN ? AND ?'; array_push($params, $from, $to); }
        elseif (preg_match('/^\d{4}-\d{2}-\d{2}$/', $from)) { $where .= ' AND e.expense_date >= ?'; $params[] = $from; }
        elseif (preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) { $where .= ' AND e.expense_date <= ?'; $params[] = $to; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (e.exp_no LIKE ? OR e.description LIKE ? OR e.vendor_name LIKE ? OR e.bill_no LIKE ? OR st.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            'e.*, c.name AS category_name, l.name AS location_name, st.name AS staff_name, a.name AS account_name, u.name AS created_by_name,
             (SELECT COUNT(*) FROM files f WHERE f.entity_type = \'expense\' AND f.entity_id = e.id) AS files',
            'FROM expenses e JOIN expense_categories c ON c.id = e.category_id LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN staff st ON st.id = e.staff_id LEFT JOIN money_accounts a ON a.id = e.account_id LEFT JOIN users u ON u.user_id = e.created_by' . $where,
            $params, ['date' => 'e.expense_date', 'no' => 'e.exp_no', 'total' => 'e.total', 'category' => 'c.name'], 'date', 'desc');
        $counts = Cast::counts('SELECT e.status AS k, COUNT(*) AS c FROM expenses e' . $base . ' GROUP BY e.status', $baseParams);
        // Totals of posted expenses by category, for the same filters (the status tab aside).
        $tw = preg_replace('/ AND e\.status = \?/', '', $where, 1);
        $tp = $params;
        if ($st !== '') { $i = array_search($st, $tp, true); if ($i !== false) array_splice($tp, (int)$i, 1); }
        $byCat = Cast::rows(Database::fetchAll(
            "SELECT c.id AS category_id, c.name, COUNT(*) AS n, SUM(e.total) AS total, SUM(e.tax_amount) AS tax FROM expenses e JOIN expense_categories c ON c.id = e.category_id LEFT JOIN staff st ON st.id = e.staff_id
              $tw AND e.status = 'posted' GROUP BY c.id, c.name ORDER BY total DESC", $tp), ['total', 'tax'], [], ['category_id', 'n']);
        $rows = Cast::rows($rows, ['taxable', 'tax_amount', 'total'], ['require_evidence'], ['category_id', 'location_id', 'staff_id', 'ref_id', 'account_id', 'files', 'approval_id']);
        Response::paginated(self::attachRefs($rows), $pg, 200, [
            'summary' => ['counts' => $counts, 'by_category' => $byCat, 'total_posted' => round(array_sum(array_column($byCat, 'total')), 2), 'approval_limit' => (float)Settings::get('expense_approval_amount', '0')],
        ]);
    }

    // GET /expense-refs?type=&q=&limit=&page=
    public function refs(Request $request): void
    {
        $type = (string)$request->query('type', '');
        $s = self::refSpec($type);
        $q = trim((string)$request->query('q', ''));
        $a = $s['alias'];
        $where = '';
        $params = [];
        if ($q !== '') {
            $likes = array_map(fn($c) => "$c LIKE ?", $s['search']);
            $where = ' WHERE (' . implode(' OR ', $likes) . ')';
            foreach ($s['search'] as $_) $params[] = "%$q%";
        }
        $limit = max(1, min(50, (int)$request->query('limit', 40)));
        $page = max(1, min(ListQuery::MAX_PAGE, (int)$request->query('page', 1)));
        $offset = ($page - 1) * $limit;
        $from = "FROM {$s['table']} $a {$s['join']}$where";
        $total = (int)Database::value("SELECT COUNT(*) $from", $params);
        $rows = Database::fetchAll("SELECT $a.id, {$s['label']} AS label $from ORDER BY {$s['order']}, $a.id LIMIT $limit OFFSET $offset", $params);
        Response::paginated(Cast::rows($rows, [], [], ['id']),
            ['total' => $total, 'page' => $page, 'per_page' => $limit, 'total_pages' => max(1, (int)ceil($total / $limit))]);
    }

    // GET /expenses/{id}
    public function show(Request $request): void
    {
        Response::success(self::detail($request, (int)$request->param('id')));
    }

    private static function detail(Request $request, int $id): array
    {
        $e = self::load($request, $id);
        $row = Database::fetch(
            'SELECT e.*, c.name AS category_name, l.name AS location_name, st.name AS staff_name, a.name AS account_name, u.name AS created_by_name,
                    (SELECT COUNT(*) FROM files f WHERE f.entity_type = \'expense\' AND f.entity_id = e.id) AS files
               FROM expenses e JOIN expense_categories c ON c.id = e.category_id
               LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN staff st ON st.id = e.staff_id LEFT JOIN money_accounts a ON a.id = e.account_id LEFT JOIN users u ON u.user_id = e.created_by WHERE e.id = ?', [$e['id']]);
        $row = self::attachRefs([Cast::row($row, ['taxable', 'tax_amount', 'total'], ['require_evidence'], ['category_id', 'location_id', 'staff_id', 'ref_id', 'account_id', 'approval_id', 'files'])])[0];
        $row['approval'] = $row['approval_id'] ? Database::fetch('SELECT a.request_no, a.status, a.decision_note, a.decided_at, u.name AS decided_by_name FROM approval_requests a LEFT JOIN users u ON u.user_id = a.decided_by WHERE a.id = ?', [$row['approval_id']]) : null;
        return $row;
    }

    /**
     * POST /expenses (Idempotency-Key required)
     * { expense_date, category_id, location_id?, staff_id?, ref_type?, ref_id?, description, taxable, tax_amount?, vendor_name?, vendor_gstin?, vendor_party_id?, bill_no?,
     *   itc_eligible?, method, account_id?, draft? }
     */
    public function create(Request $request): void
    {
        [$d, $draft] = self::readExpense($request);
        Idempotency::run($request, 'expenses.create', function () use ($request, $d, $draft) {
            $id = self::insert($request, $d, $draft ? 'draft' : null);
            $e = Database::fetch('SELECT e.*, st.name AS staff_name FROM expenses e LEFT JOIN staff st ON st.id = e.staff_id WHERE e.id = ?', [$id]);
            $e = self::attachRefs([Cast::row($e, ['taxable', 'tax_amount', 'total'], ['require_evidence'], ['category_id', 'location_id', 'staff_id', 'ref_id', 'account_id', 'approval_id'])])[0];
            return [$e, "{$e['exp_no']} " . ($e['status'] === 'pending_approval' ? 'sent for approval' : ($e['status'] === 'draft' ? 'saved as a draft' : 'recorded')), 201];
        }, true);
    }

    private static function readExpense(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'expense_date' => $in->date('expense_date', true, 'Expense date'),
            'category_id' => $in->int('category_id', true, 1, PHP_INT_MAX, 'Category'),
            'location_id' => $in->int('location_id', false, 1),
            'staff_id' => $in->int('staff_id', false, 1),
            'ref_type' => $in->enum('ref_type', self::REF_TYPES, false, null, 'Reference type'),
            'ref_id' => $in->int('ref_id', false, 1),
            'description' => $in->str('description', true, 255, 'Description'),
            'taxable' => $in->money('taxable', true, false, 99999999.99, 'Amount'),
            'tax_amount' => $in->money('tax_amount', false, true) ?? 0.0,
            'vendor_party_id' => $in->int('vendor_party_id', false, 1),
            'vendor_name' => $in->str('vendor_name', false, 160, 'Supplier'),
            'vendor_gstin' => ($g = $in->str('vendor_gstin', false, 15, 'Supplier GSTIN')) !== null ? strtoupper($g) : null,
            'bill_no' => $in->str('bill_no', false, 60, 'Bill number'),
            'itc_eligible' => $in->bool('itc_eligible', true) ? 1 : 0,
            'method' => $in->enum('method', self::METHODS, false, 'cash', 'Paid by'),
            'account_id' => $in->int('account_id', false, 1),
        ];
        $draft = $in->bool('draft');
        $in->done();
        if ($d['expense_date'] > date('Y-m-d')) throw AppException::validation(['expense_date' => 'An expense cannot be dated in the future']);
        if ($d['vendor_gstin'] !== null && !Gst::validGstin($d['vendor_gstin'])) throw AppException::validation(['vendor_gstin' => 'This GSTIN is not valid — check the 15 characters']);
        if ($d['location_id']) Scope::assert($request, $d['location_id']);
        self::validateLinks($d['staff_id'], $d['ref_type'], $d['ref_id']);
        return [$d, $draft];
    }

    private static function prepareExpense(array $d): array
    {
        if (!Database::value('SELECT 1 FROM expense_categories WHERE id = ? AND is_active = 1', [$d['category_id']])) throw AppException::validation(['category_id' => 'Choose a category']);
        $accountId = $d['account_id'] ?? null;
        $method = $d['method'] ?? 'cash';
        if ($accountId !== null) {
            $acc = MoneyBook::account((int)$accountId);
            if (!$acc || !$acc['is_active']) throw AppException::validation(['account_id' => 'Choose a cash or bank account']);
            if (($method === 'cash') !== ($acc['type'] === 'cash')) throw AppException::validation(['account_id' => $method === 'cash' ? 'Cash is paid from a cash account' : 'This method is paid from a bank or UPI account']);
        } else {
            $accountId = MoneyBook::defaultAccountId($method, $d['location_id'] ?? null);
        }
        $total = round($d['taxable'] + ($d['tax_amount'] ?? 0), 2);
        return array_merge($d, ['account_id' => $accountId, 'total' => $total]);
    }

    /** Insert an expense: posted, or pending approval above the limit, or a draft. Inside a transaction. */
    private static function insert(?Request $request, array $d, ?string $forceStatus = null, ?int $recurringId = null, ?int $createdBy = null): int
    {
        $d = self::prepareExpense($d);
        $accountId = $d['account_id'];
        $method = $d['method'] ?? 'cash';
        $total = $d['total'];
        $limit = (float)Settings::get('expense_approval_amount', '0');
        $status = $forceStatus ?? ($limit > 0 && $total > $limit ? 'pending_approval' : 'posted');
        $uid = $createdBy ?? ($request ? (int)$request->user['user_id'] : null);
        $id = Database::insert('expenses', [
            'exp_no' => Sequence::next('expense'), 'expense_date' => $d['expense_date'], 'category_id' => $d['category_id'], 'location_id' => $d['location_id'] ?? null,
            'staff_id' => $d['staff_id'] ?? null, 'ref_type' => $d['ref_type'] ?? null, 'ref_id' => $d['ref_id'] ?? null,
            'description' => $d['description'], 'taxable' => $d['taxable'], 'tax_amount' => $d['tax_amount'] ?? 0, 'total' => $total,
            'vendor_party_id' => $d['vendor_party_id'] ?? null, 'vendor_name' => $d['vendor_name'] ?? null, 'vendor_gstin' => $d['vendor_gstin'] ?? null, 'bill_no' => $d['bill_no'] ?? null,
            'itc_eligible' => $d['itc_eligible'] ?? 1, 'require_evidence' => !empty($d['require_evidence']) ? 1 : 0,
            'account_id' => $accountId, 'method' => $method, 'status' => $status, 'recurring_id' => $recurringId, 'created_by' => $uid,
        ]);
        if ($status === 'pending_approval' && $request) self::askApproval($request, $id, $total, $d['description'], $d['location_id'] ?? null);
        if ($request) Audit::log($request, 'expense_recorded', 'expenses', $id, null, ['total' => $total, 'status' => $status, 'category_id' => $d['category_id'], 'recurring_id' => $recurringId]);
        return $id;
    }

    public function update(Request $request): void
    {
        [$d] = self::readExpense($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'expenses.update', function () use ($request, $id, $d) {
            $old = self::load($request, $id, true);
            if (!in_array($old['status'], ['draft', 'rejected', 'pending_approval'], true)) throw AppException::invalidState('Posted expenses cannot be edited. Cancel and re-enter the expense.');
            if ((int)$old['created_by'] !== (int)$request->user['user_id'] && !Permission::can($request->user, 'accounts.manage')) throw AppException::forbidden('Only the person who recorded this expense or accounts can edit it.');
            $data = self::prepareExpense($d);
            // Preserve draft/rejected until explicitly posted; pending edits must be approved again.
            RecordEdit::save($request, 'expenses', $old, $data + ['status' => 'draft', 'approval_id' => null], 'expense_updated');
            if ($old['approval_id']) Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = 'Expense edited; approval renewed' WHERE id = ? AND status = 'pending_approval'", [$old['approval_id']]);
            if ($old['status'] === 'pending_approval') {
                Database::update('expenses', ['status' => 'pending_approval'], ['id' => $id]);
                self::askApproval($request, $id, (float)$data['total'], $data['description'], $data['location_id']);
                RecordEdit::bumpTimestamp('expenses', $id, $old);
            }
            return [self::detail($request, $id), 'Expense saved'];
        }, true);
    }

    private static function askApproval(Request $request, int $id, float $total, string $what, ?int $loc): void
    {
        $no = Database::value('SELECT exp_no FROM expenses WHERE id = ?', [$id]);
        $aid = Approvals::request($request, 'expense', 'expense', $id, $total, "Expense $no: $what", ['expense_id' => $id], $loc);
        Database::execute('UPDATE expenses SET approval_id = ? WHERE id = ?', [$aid, $id]);
    }

    // POST /expenses/{id}/post — a draft (made from a recurring expense) is confirmed
    public function post(Request $request): void
    {
        $id = (int)$request->param('id');
        Idempotency::run($request, 'expenses.post', function () use ($request, $id) {
            $e = self::load($request, $id, true);
            if ($e['status'] !== 'draft') throw AppException::invalidState('Only a draft can be posted.');
            if ((int)($e['require_evidence'] ?? 0) === 1) {
                $files = (int)Database::value("SELECT COUNT(*) FROM files WHERE entity_type = 'expense' AND entity_id = ? AND deleted_at IS NULL", [$id]);
                if ($files < 1) {
                    throw AppException::businessRule('Attach the bill photo or PDF before posting this draft expense.');
                }
            }
            $limit = (float)Settings::get('expense_approval_amount', '0');
            if ($limit > 0 && (float)$e['total'] > $limit) {
                Database::execute("UPDATE expenses SET status = 'pending_approval' WHERE id = ?", [$id]);
                self::askApproval($request, $id, (float)$e['total'], $e['description'], $e['location_id'] !== null ? (int)$e['location_id'] : null);
                $msg = "{$e['exp_no']} sent for approval";
            } else {
                Database::execute("UPDATE expenses SET status = 'posted' WHERE id = ?", [$id]);
                $msg = "{$e['exp_no']} posted";
            }
            Audit::log($request, 'expense_posted', 'expenses', $id, null, null);
            return [['id' => $id], $msg, 200];
        }, true);
    }

    // POST /expenses/{id}/cancel { reason } — accounts any; the person who made it, while it is a draft or waiting
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason) {
            $e = self::load($request, $id, true);
            $manager = Permission::can($request->user, 'accounts.manage');
            $own = (int)$e['created_by'] === (int)$request->user['user_id'];
            if (!in_array($e['status'], ['draft', 'pending_approval', 'posted'], true)) throw AppException::invalidState('This expense is already ' . $e['status'] . '.');
            if (!$manager && !($own && in_array($e['status'], ['draft', 'pending_approval'], true))) throw AppException::forbidden('A posted expense is cancelled by accounts.');
            if ($e['approval_id']) Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = ? WHERE id = ? AND status = 'pending_approval'", ['Expense cancelled: ' . $reason, $e['approval_id']]);
            if ($e['status'] === 'posted' && Database::value("SELECT 1 FROM bank_clearances WHERE doc_type = 'expense' AND doc_id = ?", [$id])) Database::execute("DELETE FROM bank_clearances WHERE doc_type = 'expense' AND doc_id = ?", [$id]);
            Database::execute("UPDATE expenses SET status = 'cancelled', cancel_reason = ? WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'expense_cancelled', 'expenses', $id, ['status' => $e['status']], ['reason' => $reason]);
        });
        Response::success(null, 'Expense cancelled');
    }

    /** Approvals handler: the approver said yes, the expense is posted. */
    public static function onApproved(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $e = Database::fetch('SELECT status FROM expenses WHERE id = ? FOR UPDATE', [$id]);
        if (!$e || $e['status'] !== 'pending_approval') throw AppException::invalidState('This expense is no longer waiting for approval.');
        Database::execute("UPDATE expenses SET status = 'posted' WHERE id = ?", [$id]);
        Audit::log($request, 'expense_approved', 'expenses', $id, null, ['approval' => $row['request_no'] ?? null]);
    }

    /** Approvals handler: rejected — it never posts. */
    public static function onRejected(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        Database::execute("UPDATE expenses SET status = 'rejected' WHERE id = ? AND status = 'pending_approval'", [$id]);
        Audit::log($request, 'expense_rejected', 'expenses', $id, null, ['note' => $row['decision_note'] ?? null]);
    }

    // ── Categories ──────────────────────────────────────────────────────────

    // GET /expense-categories
    public function categories(Request $request): void
    {
        Response::success(Cast::rows(Database::fetchAll(
            'SELECT c.*, (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS uses FROM expense_categories c ORDER BY c.is_active DESC, c.name'), [], ['is_active'], ['id', 'uses']));
    }

    // POST /expense-categories { name, tally_ledger? }  |  PUT /expense-categories/{id} { name?, tally_ledger?, is_active? }
    public function saveCategory(Request $request): void
    {
        $id = (int)$request->param('id', 0);
        $in = new Input($request->body());
        $name = $in->str('name', !$id, 80, 'Name');
        $ledger = $in->has('tally_ledger') ? $in->str('tally_ledger', false, 120) : false;
        $active = $in->has('is_active') ? $in->bool('is_active') : null;
        $in->done();
        Database::transaction(function () use ($request, $id, $name, $ledger, $active) {
            if ($name !== null && Database::value('SELECT 1 FROM expense_categories WHERE name = ? AND id <> ?', [$name, $id])) throw AppException::validation(['name' => 'There is already a category with this name']);
            if (!$id) {
                $new = Database::insert('expense_categories', ['name' => $name, 'tally_ledger' => $ledger ?: null]);
                Audit::log($request, 'expense_category_added', 'expense_categories', $new, null, ['name' => $name]);
                return;
            }
            if (!Database::value('SELECT 1 FROM expense_categories WHERE id = ?', [$id])) throw AppException::notFound('Category');
            $set = [];
            if ($name !== null) $set['name'] = $name;
            if ($ledger !== false) $set['tally_ledger'] = $ledger ?: null;
            if ($active !== null) $set['is_active'] = $active ? 1 : 0;
            EditVersion::claim('expense_categories', $id, EditVersion::from($request->body()), 'This expense category');
            if ($set) { Database::update('expense_categories', $set, ['id' => $id]); Audit::log($request, 'expense_category_changed', 'expense_categories', $id, null, $set); }
        });
        Response::success(null, 'Saved', $id ? 200 : 201);
    }

    // ── Recurring ───────────────────────────────────────────────────────────

    // GET /recurring-expenses
    public function recurring(Request $request): void
    {
        Response::success($this->recurringRows($request, null));
    }

    // GET /recurring-expenses/{id} — one recurring expense, as the list shows it (its edit page loads it).
    public function recurringOne(Request $request): void
    {
        $rows = $this->recurringRows($request, (int)$request->param('id'));
        if (!$rows) throw AppException::notFound('Recurring expense');
        Response::success($rows[0]);
    }

    private function recurringRows(Request $request, ?int $id): array
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        if ($id !== null) {
            $where .= ' AND r.id = ?';
            $params[] = $id;
        }
        $where .= Scope::sql($request->user, 'r.location_id', $params);
        $rows = Cast::rows(Database::fetchAll(
            'SELECT r.*, c.name AS category_name, l.name AS location_name, a.name AS account_name,
                    st.name AS staff_name, vp.name AS vendor_party_name,
                    (r.next_date <= CURDATE() AND r.active = 1) AS due
               FROM recurring_expenses r
               JOIN expense_categories c ON c.id = r.category_id
               LEFT JOIN locations l ON l.id = r.location_id
               LEFT JOIN money_accounts a ON a.id = r.account_id
               LEFT JOIN staff st ON st.id = r.staff_id
               LEFT JOIN parties vp ON vp.id = r.vendor_party_id'
            . $where . ' ORDER BY r.active DESC, r.next_date',
            $params
        ), ['amount', 'tax_rate'], ['active', 'due', 'itc_eligible', 'require_evidence', 'auto_generate'], ['id', 'category_id', 'location_id', 'account_id', 'vendor_party_id', 'staff_id', 'ref_id', 'day_of_month']);
        return self::attachRefs($rows);
    }

    // POST /recurring-expenses | PUT /recurring-expenses/{id}
    public function saveRecurring(Request $request): void
    {
        $id = (int)$request->param('id', 0);
        $in = new Input($request->body());
        $d = [
            'category_id' => $in->int('category_id', !$id, 1),
            'description' => $in->str('description', !$id, 255, 'Description'),
            'amount' => $in->money('amount', !$id, false, 99999999.99, 'Amount'),
            'tax_rate' => $in->num('tax_rate', false, 0, 40, 'GST rate'),
            'day_of_month' => $in->int('day_of_month', !$id, 1, 28, 'Day of month'),
            'location_id' => $in->int('location_id', false, 1),
            'account_id' => $in->int('account_id', false, 1),
            'method' => $in->enum('method', self::METHODS, false, null, 'Paid by'),
            'vendor_party_id' => $in->int('vendor_party_id', false, 1),
            'vendor_name' => $in->str('vendor_name', false, 160),
            'vendor_gstin' => ($g = $in->str('vendor_gstin', false, 15, 'Supplier GSTIN')) !== null ? strtoupper($g) : null,
            'staff_id' => $in->int('staff_id', false, 1),
            'ref_type' => $in->enum('ref_type', self::REF_TYPES, false, null, 'Reference type'),
            'ref_id' => $in->int('ref_id', false, 1),
            'next_date' => $in->date('next_date', !$id, 'Next date'),
            'end_date' => $in->date('end_date', false, 'End date'),
        ];
        $itcEligible = $in->has('itc_eligible') ? $in->bool('itc_eligible', true) : null;
        $requireEvidence = $in->has('require_evidence') ? $in->bool('require_evidence') : null;
        $autoGenerate = $in->has('auto_generate') ? $in->bool('auto_generate') : null;
        $active = $in->has('active') ? $in->bool('active') : null;
        $in->done();

        if ($d['vendor_gstin'] !== null && !Gst::validGstin($d['vendor_gstin'])) {
            throw AppException::validation(['vendor_gstin' => 'This GSTIN is not valid — check the 15 characters']);
        }
        if ($d['location_id'] !== null) Scope::assert($request, $d['location_id']);
        elseif (!$id) AccountsController::assertLocation($request, null);

        $nullableKeys = ['location_id', 'account_id', 'vendor_party_id', 'vendor_name', 'vendor_gstin', 'staff_id', 'ref_type', 'ref_id', 'end_date'];

        Database::transaction(function () use ($request, $id, $d, $itcEligible, $requireEvidence, $autoGenerate, $active, $in, $nullableKeys) {
            if ($d['category_id'] && !Database::value('SELECT 1 FROM expense_categories WHERE id = ?', [$d['category_id']])) {
                throw AppException::validation(['category_id' => 'Choose a category']);
            }
            if ($d['vendor_party_id'] !== null) {
                $vp = Database::fetch('SELECT id, name, gstin FROM parties WHERE id = ?', [$d['vendor_party_id']]);
                if (!$vp) throw AppException::validation(['vendor_party_id' => 'Choose a valid supplier contact']);
                if ($d['vendor_name'] === null && !$in->has('vendor_name')) $d['vendor_name'] = $vp['name'];
                if ($d['vendor_gstin'] === null && !$in->has('vendor_gstin') && !empty($vp['gstin'])) $d['vendor_gstin'] = strtoupper((string)$vp['gstin']);
            }

            if (!$id) {
                self::validateLinks($d['staff_id'], $d['ref_type'], $d['ref_id']);
                if ($d['end_date'] !== null && $d['next_date'] !== null && $d['end_date'] < $d['next_date']) {
                    throw AppException::validation(['end_date' => 'End date cannot be earlier than the next due date']);
                }
                $method = $d['method'] ?? 'bank';
                if ($d['account_id'] !== null) {
                    $acc = MoneyBook::account($d['account_id']);
                    if (!$acc || !$acc['is_active']) throw AppException::validation(['account_id' => 'Choose an active cash or bank account']);
                    if (($method === 'cash') !== ($acc['type'] === 'cash')) throw AppException::validation(['account_id' => $method === 'cash' ? 'Cash is paid from a cash account' : 'This method is paid from a bank or UPI account']);
                }
                $row = array_filter($d, fn($v) => $v !== null);
                $row += [
                    'method' => 'bank',
                    'tax_rate' => 0,
                    'itc_eligible' => $itcEligible === null ? 1 : ($itcEligible ? 1 : 0),
                    'require_evidence' => $requireEvidence ? 1 : 0,
                    'auto_generate' => $autoGenerate ? 1 : 0,
                    'created_by' => (int)$request->user['user_id'],
                ];
                $new = Database::insert('recurring_expenses', $row);
                Audit::log($request, 'recurring_expense_added', 'recurring_expenses', $new, null, $row);
                return;
            }

            $old = Database::fetch('SELECT * FROM recurring_expenses WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Recurring expense');
            AccountsController::assertLocation($request, $old['location_id']);

            $set = [];
            foreach ($d as $k => $v) {
                if ($v !== null) $set[$k] = $v;
                elseif (in_array($k, $nullableKeys, true) && $in->has($k)) $set[$k] = null;
            }
            if ($itcEligible !== null) $set['itc_eligible'] = $itcEligible ? 1 : 0;
            if ($requireEvidence !== null) $set['require_evidence'] = $requireEvidence ? 1 : 0;
            if ($autoGenerate !== null) $set['auto_generate'] = $autoGenerate ? 1 : 0;
            if ($active !== null) $set['active'] = $active ? 1 : 0;

            $effStaff = array_key_exists('staff_id', $set) ? $set['staff_id'] : ($old['staff_id'] !== null ? (int)$old['staff_id'] : null);
            $effRefType = array_key_exists('ref_type', $set) ? $set['ref_type'] : $old['ref_type'];
            $effRefId = array_key_exists('ref_id', $set) ? $set['ref_id'] : ($old['ref_id'] !== null ? (int)$old['ref_id'] : null);
            self::validateLinks($effStaff, $effRefType, $effRefId);

            $effNext = $set['next_date'] ?? $old['next_date'];
            $effEnd = array_key_exists('end_date', $set) ? $set['end_date'] : $old['end_date'];
            if ($effEnd !== null && $effNext !== null && $effEnd < $effNext) {
                throw AppException::validation(['end_date' => 'End date cannot be earlier than the next due date']);
            }
            $effMethod = $set['method'] ?? $old['method'];
            $effAcc = array_key_exists('account_id', $set) ? $set['account_id'] : ($old['account_id'] !== null ? (int)$old['account_id'] : null);
            if ($effAcc !== null) {
                $acc = MoneyBook::account((int)$effAcc);
                if (!$acc || !$acc['is_active']) throw AppException::validation(['account_id' => 'Choose an active cash or bank account']);
                if (($effMethod === 'cash') !== ($acc['type'] === 'cash')) throw AppException::validation(['account_id' => $effMethod === 'cash' ? 'Cash is paid from a cash account' : 'This method is paid from a bank or UPI account']);
            }

            EditVersion::claim('recurring_expenses', $id, EditVersion::from($request->body()), 'This recurring expense');
            if ($set) { Database::update('recurring_expenses', $set, ['id' => $id]); Audit::log($request, 'recurring_expense_changed', 'recurring_expenses', $id, $old, $set); }
        });
        Response::success(null, 'Saved', $id ? 200 : 201);
    }

    /** Generate draft expenses for due recurring templates (always drafts, never auto-posted; D-33). Call inside a transaction. */
    public static function generateDueDrafts(?Request $request, string $asOf, bool $scheduledOnly = false): array
    {
        $params = [$asOf];
        $where = 'WHERE active = 1 AND next_date <= ?';
        if ($scheduledOnly) $where .= ' AND auto_generate = 1';
        if ($request) $where .= Scope::sql($request->user, 'location_id', $params);
        $made = [];
        foreach (Database::fetchAll("SELECT * FROM recurring_expenses $where ORDER BY next_date, id FOR UPDATE", $params) as $r) {
            $next = $r['next_date'];
            $guard = 0;
            while ($next <= $asOf && ($r['end_date'] === null || $next <= $r['end_date']) && $guard++ < 12) {
                $tax = round((float)$r['amount'] * (float)$r['tax_rate'] / 100, 2);
                $id = self::insert($request, [
                    'expense_date' => $next,
                    'category_id' => (int)$r['category_id'],
                    'location_id' => $r['location_id'] !== null ? (int)$r['location_id'] : null,
                    'staff_id' => $r['staff_id'] !== null ? (int)$r['staff_id'] : null,
                    'ref_type' => $r['ref_type'] ?: null,
                    'ref_id' => $r['ref_id'] !== null ? (int)$r['ref_id'] : null,
                    'description' => $r['description'],
                    'taxable' => (float)$r['amount'],
                    'tax_amount' => $tax,
                    'vendor_party_id' => $r['vendor_party_id'] !== null ? (int)$r['vendor_party_id'] : null,
                    'vendor_name' => $r['vendor_name'],
                    'vendor_gstin' => $r['vendor_gstin'],
                    'itc_eligible' => isset($r['itc_eligible']) ? (int)$r['itc_eligible'] : 1,
                    'require_evidence' => !empty($r['require_evidence']) ? 1 : 0,
                    'method' => $r['method'],
                    'account_id' => $r['account_id'] !== null ? (int)$r['account_id'] : null,
                ], 'draft', (int)$r['id'], $request ? (int)$request->user['user_id'] : ($r['created_by'] !== null ? (int)$r['created_by'] : null));
                $made[] = $id;
                $next = date('Y-m-d', strtotime(date('Y-m-01', strtotime($next)) . ' +1 month +' . ((int)$r['day_of_month'] - 1) . ' days'));
            }
            $done = $r['end_date'] !== null && $next > $r['end_date'];
            Database::execute('UPDATE recurring_expenses SET next_date = ?, last_generated_on = ?, active = ? WHERE id = ?', [$next, $asOf, $done ? 0 : 1, $r['id']]);
        }
        return $made;
    }

    /** Optional scheduled draft generator for nightly cron (D-33: only auto_generate=1 templates, creates drafts only). */
    public static function generateScheduledDrafts(?string $asOf = null): array
    {
        return self::generateDueDrafts(null, $asOf ?? date('Y-m-d'), true);
    }

    // POST /recurring-expenses/generate { as_of?, scheduled_only? } (Idempotency-Key required) — a draft for every recurrence that has come due
    public function generate(Request $request): void
    {
        $in = new Input($request->body());
        $asOf = $in->date('as_of', false) ?? date('Y-m-d');
        $scheduledOnly = $in->bool('scheduled_only');
        $in->done();
        Idempotency::run($request, 'recurring_expenses.generate', function () use ($request, $asOf, $scheduledOnly) {
            $made = self::generateDueDrafts($request, $asOf, $scheduledOnly);
            return [['generated' => count($made), 'ids' => $made], count($made) ? Stock::many(count($made), 'draft expense') . ' created. Review and post ' . (count($made) === 1 ? 'it' : 'them') : 'Nothing is due', 200];
        }, true);
    }
}
