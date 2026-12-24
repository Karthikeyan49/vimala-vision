<?php
declare(strict_types=1);

/**
 * PR-06 Job-work challans — the GST delivery challan for every issue to an outside job worker (CGST rules 45 / 55),
 * what came back against it, and the ITC-04 tables. Challans are made by the job card's issue (JobworkChallan::create)
 * and settled by its receipts; this controller lists, shows and completes the transport details.
 */
class ChallanController
{
    private const SORT = [
        'challan_no' => 'c.challan_no', 'date' => 'c.issue_date', 'party' => 'p.name', 'value' => 'c.value', 'status' => 'c.status',
        'age' => '(c.issue_date IS NULL) ASC, DATEDIFF(CURDATE(), c.issue_date)', 'pending' => 'pending_qty',
    ];

    // GET /challans?tab=open|flagged|returned&party_id=&unit_id=&work_order_id=&from=&to=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $tab = (string)$request->query('tab', '');
        $active = "c.status IN ('issued','part_returned')";
        $tabFilter = match ($tab) {
            'open' => " AND $active",
            'returned' => " AND c.status = 'returned'",
            'cancelled' => " AND c.status = 'cancelled'",
            'flagged' => " AND $active AND DATEDIFF(CURDATE(), c.issue_date) >= " . JobworkChallan::WARN_DAYS,
            default => '',
        };
        foreach (['party_id' => 'c.party_id', 'unit_id' => 'c.unit_location_id', 'work_order_id' => 'c.work_order_id'] as $q => $col) {
            if ($v = (int)$request->query($q, 0)) { $where .= " AND $col = ?"; $params[] = $v; }
        }
        $source = (string)$request->query('source', '');
        if (in_array($source, ['own_stock', 'supplier_direct'], true)) {
            $where .= ' AND c.source = ?';
            $params[] = $source;
        }
        $from = (string)$request->query('from', '');
        $to = (string)$request->query('to', '');
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $from)) { $where .= ' AND c.issue_date >= ?'; $params[] = $from; }
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) { $where .= ' AND c.issue_date <= ?'; $params[] = $to; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (c.challan_no LIKE ? OR p.name LIKE ? OR w.wo_no LIKE ? OR c.ewb_no LIKE ? OR c.vehicle_no LIKE ? OR grn.grn_no LIKE ? OR sup.name LIKE ? OR c.supplier_doc_no LIKE ?)';
            array_push($params, ...array_fill(0, 8, "%$search%"));
        }
        $where .= Scope::sql($request->user, 'c.unit_location_id', $params);
        $base = 'FROM jobwork_challans c JOIN parties p ON p.id = c.party_id JOIN work_orders w ON w.id = c.work_order_id JOIN locations l ON l.id = c.unit_location_id LEFT JOIN goods_receipts grn ON grn.id = c.grn_id LEFT JOIN parties sup ON sup.id = c.supplier_id' . $where;
        [$rows, $pg] = ListQuery::run($request,
            "c.id, c.challan_no, c.work_order_id, c.unit_location_id, c.party_id, c.purpose, c.source, c.supplier_id, c.grn_id, c.supplier_doc_no, c.supplier_doc_date,
             c.issue_date, c.value, c.status, c.ewb_no, c.vehicle_no, c.transporter,
             p.name AS party_name, p.gstin AS party_gstin, w.wo_no, l.name AS unit_name, grn.grn_no, sup.name AS supplier_name,
             IF(c.status = 'cancelled', 0, (SELECT COALESCE(SUM(x.qty - x.consumed_qty - x.returned_qty - x.scrap_qty), 0) FROM jobwork_challan_lines x WHERE x.challan_id = c.id)) AS pending_qty,
             (SELECT GROUP_CONCAT(CONCAT(TRIM(TRAILING '.000' FROM x.qty), ' ', x.uom) ORDER BY x.id SEPARATOR ' + ') FROM jobwork_challan_lines x WHERE x.challan_id = c.id) AS sent_text",
            $base . $tabFilter,
            $params, self::SORT, 'date', 'desc');
        $rows = array_map([JobworkChallan::class, 'decorate'], Cast::rows($rows, ['value', 'pending_qty'], [], ['work_order_id', 'unit_location_id', 'party_id', 'supplier_id', 'grn_id']));
        $pending = JobworkChallan::pendingByUnit(array_column($rows, 'id'));
        foreach ($rows as &$row) $row['pending_by_uom'] = $pending[(int)$row['id']] ?? [];
        unset($row);
        $c = Database::fetch(
            "SELECT COUNT(*) AS n, SUM($active) AS open_n, SUM(c.status = 'returned') AS back_n, SUM(c.status = 'cancelled') AS void_n,
                    SUM($active AND DATEDIFF(CURDATE(), c.issue_date) >= " . JobworkChallan::WARN_DAYS . ") AS flagged,
                    COALESCE(SUM(IF($active, c.value, 0)), 0) AS open_value $base", $params
        );
        Response::paginated($rows, $pg, 200, ['summary' => [
            'counts' => ['all' => (int)$c['n'], 'open' => (int)$c['open_n'], 'flagged' => (int)$c['flagged'], 'returned' => (int)$c['back_n'], 'cancelled' => (int)$c['void_n']],
            'open_value' => (float)$c['open_value'], 'warn_days' => JobworkChallan::WARN_DAYS, 'limit_days' => JobworkChallan::LIMIT_DAYS,
        ]]);
    }

    // GET /challans/{id}
    public function show(Request $request): void
    {
        Response::success(self::loadScoped($request, (int)$request->param('id')));
    }

    private static function loadScoped(Request $request, int $id): array
    {
        $c = JobworkChallan::load($id);
        if (!Scope::allows($request->user, (int)$c['unit_location_id'])) throw AppException::forbidden('You do not have access to this challan.');
        return $c;
    }

    // PUT /challans/{id} { transporter?, vehicle_no?, ewb_no?, notes? } — the details that are known only when the goods leave.
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $vehicle = $in->str('vehicle_no', false, 20, 'Vehicle number');
        $ewb = $in->str('ewb_no', false, 20, 'E-way bill number');
        $d = ['transporter' => $in->str('transporter', false, 120, 'Transporter'), 'notes' => $in->str('notes', false, 500, 'Notes')];
        $in->done();
        if ($vehicle !== null) {
            $vehicle = strtoupper(preg_replace('/[\s-]+/', '', $vehicle));
            if (!preg_match('/^[A-Z0-9]{4,15}$/', $vehicle)) throw AppException::validation(['vehicle_no' => 'Vehicle number is letters and digits, like TN28AB1234']);
        }
        if ($ewb !== null) {
            $ewb = preg_replace('/\s+/', '', $ewb);
            if (!preg_match('/^\d{12}$/', $ewb)) throw AppException::validation(['ewb_no' => 'An e-way bill number is 12 digits']);
        }
        $d += ['vehicle_no' => $vehicle, 'ewb_no' => $ewb];
        Idempotency::run($request, 'challans.update', function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM jobwork_challans WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Challan');
            Scope::assert($request, (int)$old['unit_location_id'], 'this challan');
            if ($old['status'] === 'cancelled') throw AppException::invalidState('This challan is void.');
            [$o, $n] = Audit::diff($old, array_merge($old, $d));
            EditVersion::claim('jobwork_challans', $id, EditVersion::from($request->body()), 'This challan');
            Database::update('jobwork_challans', $d, ['id' => $id]);
            Audit::log($request, 'jw_challan_updated', 'jobwork_challans', $id, $o, $n);
            return [JobworkChallan::load($id), 'Challan saved'];
        });
    }

    // POST /challans/{id}/void { reason, version? } — correct a same-day paper challan, preserving the movement.
    public function void(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $version = EditVersion::from($request->body());
        Idempotency::run($request, 'challans.void', function () use ($request, $id, $reason, $version) {
            $parent = Database::fetch('SELECT work_order_id, unit_location_id FROM jobwork_challans WHERE id = ?', [$id]);
            if (!$parent) throw AppException::notFound('Challan');
            Scope::assert($request, (int)$parent['unit_location_id'], 'this challan');
            Database::value('SELECT id FROM work_orders WHERE id = ? FOR UPDATE', [$parent['work_order_id']]);
            $old = Database::fetch('SELECT * FROM jobwork_challans WHERE id = ? FOR UPDATE', [$id]);
            if ($old['issue_date'] !== date('Y-m-d')) throw AppException::businessRule('Only a challan issued today can be voided and replaced.');
            EditVersion::claim('jobwork_challans', $id, $version, 'This challan');
            JobworkChallan::replace($request, $old, $reason);
            return [JobworkChallan::load($id), 'Challan voided and replacement issued'];
        }, true);
    }

    public function documents(Request $request): void
    {
        $c = self::loadScoped($request, (int)$request->param('id'));
        $rows = Cast::rows(Database::fetchAll('SELECT id, original_name, mime_type, size_bytes, created_at FROM jobwork_challan_documents WHERE challan_id = ? ORDER BY id DESC', [$c['id']]), [], [], ['size_bytes']);
        Response::success($rows);
    }

    public function attach(Request $request): void
    {
        $c = self::loadScoped($request, (int)$request->param('id'));
        $upload = $_FILES['file'] ?? null;
        if (!is_array($upload) || is_array($upload['name'] ?? null)) throw AppException::validation(['file' => 'Choose one file to upload']);
        $file = FileStore::store($upload, 'document');
        unset($file['thumb_path']);
        $id = Database::insert('jobwork_challan_documents', $file + ['challan_id' => $c['id'], 'uploaded_by' => (int)$request->user['user_id']]);
        Audit::log($request, 'jw_challan_document_attached', 'jobwork_challans', (int)$c['id'], null, ['document_id' => $id, 'file' => $file['original_name']]);
        unset($file['stored_path']);
        Response::success(['id' => $id] + $file, 'Uploaded', 201);
    }

    public function document(Request $request): void
    {
        $c = self::loadScoped($request, (int)$request->param('id'));
        $file = Database::fetch('SELECT * FROM jobwork_challan_documents WHERE challan_id = ? AND id = ?', [$c['id'], (int)$request->param('fileId')]);
        if (!$file) throw AppException::notFound('Document');
        FileStore::stream($file, false, true);
    }

    // GET /challans/itc04?from=&to=&party_id= — Table 4 (goods sent) and Table 5A (goods received back).
    public function itc04(Request $request): void
    {
        $valid = fn($d) => (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$d);
        $q = (int)ceil((int)date('n') / 3);
        $from = (string)$request->query('from', '');
        $to = (string)$request->query('to', '');
        if (!$valid($from)) $from = date('Y-m-d', mktime(0, 0, 0, ($q - 1) * 3 + 1, 1, (int)date('Y')));
        if (!$valid($to)) $to = date('Y-m-d');
        if ($to < $from) throw AppException::validation(['to' => 'To date is before the from date']);
        $units = Scope::locations($request->user);
        Response::success(JobworkChallan::itc04($from, $to, (int)$request->query('party_id', 0) ?: null, $units));
    }
}
