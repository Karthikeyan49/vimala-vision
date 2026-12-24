<?php
declare(strict_types=1);

/**
 * CRM C2 — Sample Kits, Sample Stock & Approval Workflow (brief v2 §7 C2; SMP-01–06; T12).
 *
 * - Sample stock lives at a location of type `samples` (`pos_enabled = 0`), never sellable at POS.
 * - Putting sale stock into sample stock happens via explicit Stock Transfer into the `samples` location.
 * - Each kit has a readiness checklist (`sample_kit_items.is_ready`, SMP-04) checked before issue.
 * - Kit moves (`sample_kit_moves`): issued (to marketer with field visit or lead), returned, kept_by_school,
 *   and written_off (with a mandatory reason and second-person approval: requested_by ≠ approved_by).
 * - Sample preparation creates tasks in `tasks` (`ref_type = 'sample_kit'`) for the designer and head.
 */
class SampleKitController
{
    public const STATUSES = ['ready', 'out', 'returned', 'closed'];
    private const SORTABLE = [
        'created' => 'sk.created_at',
        'kit_no' => 'sk.kit_no',
        'name' => 'sk.name',
        'status' => 'sk.status',
        'issued' => '(sk.issued_at IS NULL) ASC, sk.issued_at',
        'expected_return' => '(sk.expected_return_date IS NULL) ASC, sk.expected_return_date',
    ];

    // GET /sample-kits?status=&location_id=&custodian_staff_id=&lead_id=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = trim((string)$request->query('status', ''));
        if ($status === 'pending_approvals') {
            $where .= " AND EXISTS (SELECT 1 FROM sample_kit_moves m WHERE m.kit_id = sk.id AND m.approval_status = 'pending_approval')";
        } elseif (in_array($status, self::STATUSES, true)) {
            $where .= ' AND sk.status = ?';
            $params[] = $status;
        }
        if ($loc = (int)$request->query('location_id', 0)) {
            $where .= ' AND sk.location_id = ?';
            $params[] = $loc;
        }
        if ($cust = (int)$request->query('custodian_staff_id', 0)) {
            $where .= ' AND sk.custodian_staff_id = ?';
            $params[] = $cust;
        }
        if ($lead = (int)$request->query('lead_id', 0)) {
            $where .= ' AND sk.lead_id = ?';
            $params[] = $lead;
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (sk.kit_no LIKE ? OR sk.name LIKE ? OR st.name LIKE ? OR l.name LIKE ? OR sc.name LIKE ?)';
            array_push($params, ...array_fill(0, 5, "%$search%"));
        }

        [$rows, $pg] = ListQuery::run(
            $request,
            "sk.*, loc.name AS location_name, loc.code AS location_code,
             st.name AS custodian_name, l.lead_no, l.name AS lead_name, sc.name AS school_name, o.opp_no,
             sk.visit_id AS current_visit_id, sk.lead_id AS current_lead_id, l.name AS current_lead_name,
             sk.opportunity_id AS current_opportunity_id, o.opp_no AS current_opp_no,
             sk.school_id AS current_school_id, sc.name AS current_school_name,
             (SELECT COUNT(*) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS item_count,
             (SELECT COUNT(*) FROM sample_kit_items i WHERE i.kit_id = sk.id AND i.is_ready = 1) AS ready_count,
             (SELECT COALESCE(SUM(i.qty), 0) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS total_qty,
             (SELECT COALESCE(SUM(i.kept_qty), 0) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS kept_qty,
             (SELECT COALESCE(SUM(i.written_off_qty), 0) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS written_off_qty,
             (SELECT COUNT(*) FROM sample_kit_moves m WHERE m.kit_id = sk.id AND m.approval_status = 'pending_approval') AS pending_approvals,
             (sk.status = 'out' AND sk.expected_return_date IS NOT NULL AND sk.expected_return_date < CURDATE()) AS overdue_return",
            'FROM sample_kits sk
             JOIN locations loc ON loc.id = sk.location_id
             LEFT JOIN staff st ON st.id = sk.custodian_staff_id
             LEFT JOIN leads l ON l.id = sk.lead_id
             LEFT JOIN schools sc ON sc.id = sk.school_id
             LEFT JOIN lead_opportunities o ON o.id = sk.opportunity_id' . $where,
            $params,
            self::SORTABLE,
            'created',
            'desc'
        );

        $c = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM sample_kits GROUP BY status', []);
        $pendingMoves = (int)Database::value("SELECT COUNT(*) FROM sample_kit_moves WHERE approval_status = 'pending_approval'");
        Response::paginated(self::cast($rows), $pg, 200, [
            'summary' => [
                'counts' => ['all' => array_sum($c), 'pending_approvals' => $pendingMoves]
                    + array_map('intval', array_merge(array_fill_keys(self::STATUSES, 0), $c)),
            ],
        ]);
    }

    // GET /sample-kits/stock — sample-type locations & balances (never sellable on POS)
    public function stock(Request $request): void
    {
        $locs = Cast::rows(
            Database::fetchAll("SELECT id, code, name, type, tracks_stock, pos_enabled, is_active FROM locations WHERE type = 'samples' ORDER BY name"),
            [],
            ['tracks_stock', 'pos_enabled', 'is_active'],
            ['id']
        );
        $balances = Cast::rows(Database::fetchAll(
            "SELECT b.id, b.location_id, l.code AS location_code, l.name AS location_name, b.variant_id, b.lot_no,
                    b.on_hand, b.reserved, b.in_transit, (b.on_hand - b.reserved) AS available,
                    v.variant_sku, v.size, v.colour, i.sku, i.name AS item_name, i.uom,
                    " . Stock::LABEL_SQL . " AS label
               FROM stock_balances b
               JOIN locations l ON l.id = b.location_id
               JOIN item_variants v ON v.id = b.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE l.type = 'samples' AND (b.on_hand <> 0 OR b.in_transit <> 0 OR b.reserved <> 0)
              ORDER BY l.name, i.name, v.sort_order"
        ), ['on_hand', 'reserved', 'in_transit', 'available'], [], ['location_id', 'variant_id']);

        Response::success(['locations' => $locs, 'balances' => $balances]);
    }

    // GET /sample-kits/{id}
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    /**
     * POST /sample-kits  (Idempotency-Key required)
     * { name, location_id, custodian_staff_id?, notes?, expected_return_date?,
     *   items?: [{ variant_id?, dev_version_id?, description?, qty?, is_ready? }],
     *   designer_staff_id?, head_staff_id?, task_due_date? }
     */
    private static function readKit(Request $request): array
    {
        $in = new Input($request->body());
        $name = $in->str('name', true, 160, 'Kit name');
        $locId = $in->int('location_id', true, 1, PHP_INT_MAX, 'Sample room location');
        $custodianId = $in->int('custodian_staff_id', false, 1);
        $expectedRet = $in->date('expected_return_date', false, 'Expected return date');
        $notes = $in->str('notes', false, 500, 'Notes');
        $designerId = $in->int('designer_staff_id', false, 1);
        $headId = $in->int('head_staff_id', false, 1);
        $taskDue = $in->date('task_due_date', false, 'Task due date');
        $rawItems = $in->has('items') ? $in->rows('items', false, 100) : [];
        $items = [];
        foreach ($rawItems as $n => $raw) {
            $ri = new Input($raw);
            $vid = $ri->int('variant_id', false, 1);
            $pdvId = $ri->int('dev_version_id', false, 1);
            $desc = $ri->str('description', false, 255, 'Description');
            $qty = $ri->qty('qty', false, false, 'Qty') ?? 1.0;
            $ready = $ri->bool('is_ready', false);
            if ($vid === null && $pdvId === null && $desc === null) {
                $ri->fail('description', 'Pick a variant, product sample version, or enter a description');
            }
            $in->absorb($ri, "items.$n");
            $items[] = ['variant_id' => $vid, 'dev_version_id' => $pdvId, 'description' => $desc, 'qty' => $qty, 'is_ready' => $ready];
        }
        $in->done();

        $loc = Database::fetch('SELECT id, name, type, is_active FROM locations WHERE id = ?', [$locId]);
        if (!$loc || !(int)$loc['is_active']) throw AppException::validation(['location_id' => 'Active sample location not found']);
        if ($loc['type'] !== 'samples') throw AppException::validation(['location_id' => 'Sample kits must use a location of type samples']);
        Scope::assert($request, $locId, $loc['name']);

        if ($custodianId !== null && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$custodianId])) {
            throw AppException::validation(['custodian_staff_id' => 'Staff member not found']);
        }
        foreach ($items as $n => &$it) {
            if ($it['variant_id'] !== null) {
                $lbl = Database::value('SELECT ' . Stock::LABEL_SQL . ' FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [$it['variant_id']]);
                if ($lbl === null) throw AppException::validation(["items.$n.variant_id" => 'Variant not found']);
                $it['description'] ??= (string)$lbl;
            }
            if ($it['dev_version_id'] !== null) {
                $pdv = Database::fetch(
                    'SELECT pv.version_label, pd.title FROM product_dev_versions pv JOIN product_dev_items pd ON pd.id = pv.dev_item_id WHERE pv.id = ?',
                    [$it['dev_version_id']]
                );
                if (!$pdv) throw AppException::validation(["items.$n.dev_version_id" => 'Sample version not found']);
                $it['description'] ??= $pdv['title'] . ' (' . $pdv['version_label'] . ')';
            }
        }
        unset($it);

        return compact('name', 'locId', 'custodianId', 'expectedRet', 'notes', 'items', 'designerId', 'headId', 'taskDue');
    }

    public function store(Request $request): void
    {
        ['name' => $name, 'locId' => $locId, 'custodianId' => $custodianId, 'expectedRet' => $expectedRet, 'notes' => $notes, 'items' => $items, 'designerId' => $designerId, 'headId' => $headId, 'taskDue' => $taskDue] = self::readKit($request);
        Idempotency::run($request, 'sample_kits.create', function () use ($request, $name, $locId, $custodianId, $expectedRet, $notes, $items, $designerId, $headId, $taskDue) {
            $kitNo = Sequence::next('sample_kit');
            $allReady = $items && count(array_filter($items, fn($x) => !$x['is_ready'])) === 0 ? 1 : 0;
            $uid = (int)$request->user['user_id'];
            $now = date('Y-m-d H:i:s');

            $kitId = Database::insert('sample_kits', [
                'kit_no'               => $kitNo,
                'name'                 => $name,
                'custodian_staff_id'   => $custodianId,
                'location_id'          => $locId,
                'status'               => 'ready',
                'all_ready'            => $allReady,
                'expected_return_date' => $expectedRet,
                'notes'                => $notes,
                'created_by'           => $uid,
            ]);

            foreach ($items as $it) {
                Database::insert('sample_kit_items', [
                    'kit_id'         => $kitId,
                    'variant_id'     => $it['variant_id'],
                    'dev_version_id' => $it['dev_version_id'],
                    'description'    => $it['description'],
                    'qty'            => $it['qty'],
                    'is_ready'       => $it['is_ready'] ? 1 : 0,
                    'checked_by'     => $it['is_ready'] ? $uid : null,
                    'checked_at'     => $it['is_ready'] ? $now : null,
                ]);
            }

            if ($designerId !== null || $headId !== null) {
                self::createSampleTasks($request, $kitId, $kitNo, $name, $designerId, $headId, $taskDue);
            }

            Audit::log($request, 'sample_kit_created', 'sample_kits', $kitId, null, ['kit_no' => $kitNo, 'name' => $name]);
            return [self::load($kitId), "Sample kit $kitNo created", 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = self::readKit($request);
        Idempotency::run($request, 'sample_kits.update', function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Sample kit');
            Scope::assert($request, (int)$old['location_id']);
            if ($old['status'] !== 'ready' || Database::value('SELECT 1 FROM sample_kit_moves WHERE kit_id = ?', [$id])) throw AppException::invalidState('Only a ready kit that has never been issued is edited. Return or correct custody using the kit actions.');
            $before = Database::fetchAll('SELECT * FROM sample_kit_items WHERE kit_id = ?', [$id]);
            RecordEdit::save($request, 'sample_kits', $old, ['name' => $d['name'], 'location_id' => $d['locId'], 'custodian_staff_id' => $d['custodianId'], 'expected_return_date' => $d['expectedRet'], 'notes' => $d['notes'], 'all_ready' => $d['items'] && !array_filter($d['items'], fn($x) => !$x['is_ready']) ? 1 : 0], 'sample_kit_updated');
            Database::execute('DELETE FROM sample_kit_items WHERE kit_id = ?', [$id]);
            foreach ($d['items'] as $item) Database::insert('sample_kit_items', ['kit_id' => $id] + array_merge($item, ['is_ready' => $item['is_ready'] ? 1 : 0, 'checked_by' => $item['is_ready'] ? (int)$request->user['user_id'] : null, 'checked_at' => $item['is_ready'] ? date('Y-m-d H:i:s') : null]));
            Audit::log($request, 'sample_kit_items_updated', 'sample_kits', $id, ['items' => $before], ['items' => $d['items']]);
            return [self::load($id), 'Sample kit saved'];
        }, true);
    }

    // POST /sample-kits/{id}/tasks { designer_staff_id?, head_staff_id?, due_date?, title?, expected_result? }
    public function addTasks(Request $request): void
    {
        $kitId = (int)$request->param('id');
        $in = new Input($request->body());
        $designerId = $in->int('designer_staff_id', false, 1);
        $headId = $in->int('head_staff_id', false, 1);
        $due = $in->date('due_date', false, 'Due date');
        $title = $in->str('title', false, 160, 'Title');
        $expected = $in->str('expected_result', false, 1000, 'Expected result');
        $in->done();

        if ($designerId === null && $headId === null) {
            throw AppException::validation(['designer_staff_id' => 'Choose a designer or head staff member']);
        }

        Idempotency::run($request, 'sample_kits.tasks', function () use ($request, $kitId, $designerId, $headId, $due, $title, $expected) {
            $kit = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$kitId]);
            if (!$kit) throw AppException::notFound('Sample kit');
            $created = self::createSampleTasks($request, $kitId, $kit['kit_no'], $title ?? $kit['name'], $designerId, $headId, $due, $expected);
            return [['kit' => self::load($kitId), 'task_ids' => $created], 'Tasks created for ' . $kit['kit_no'], 201];
        }, true);
    }

    // POST /sample-kits/{id}/items { variant_id?, dev_version_id?, description?, qty?, is_ready? }
    public function addItem(Request $request): void
    {
        $kitId = (int)$request->param('id');
        $in = new Input($request->body());
        $vid = $in->int('variant_id', false, 1);
        $pdvId = $in->int('dev_version_id', false, 1);
        $desc = $in->str('description', false, 255, 'Description');
        $qty = $in->qty('qty', false, false, 'Qty') ?? 1.0;
        $ready = $in->bool('is_ready', false);
        $in->done();

        if ($vid === null && $pdvId === null && $desc === null) {
            throw AppException::validation(['description' => 'Pick a variant, sample version or enter a description']);
        }
        if ($vid !== null) {
            $lbl = Database::value('SELECT ' . Stock::LABEL_SQL . ' FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [$vid]);
            if ($lbl === null) throw AppException::validation(['variant_id' => 'Variant not found']);
            $desc ??= (string)$lbl;
        }
        if ($pdvId !== null) {
            $pdv = Database::fetch('SELECT pv.version_label, pd.title FROM product_dev_versions pv JOIN product_dev_items pd ON pd.id = pv.dev_item_id WHERE pv.id = ?', [$pdvId]);
            if (!$pdv) throw AppException::validation(['dev_version_id' => 'Sample version not found']);
            $desc ??= $pdv['title'] . ' (' . $pdv['version_label'] . ')';
        }

        $kit = Database::transaction(function () use ($request, $kitId, $vid, $pdvId, $desc, $qty, $ready) {
            $row = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$kitId]);
            if (!$row) throw AppException::notFound('Sample kit');
            if ($row['status'] === 'out') throw AppException::invalidState('Return the kit before changing its items.');
            $uid = (int)$request->user['user_id'];
            Database::insert('sample_kit_items', [
                'kit_id'         => $kitId,
                'variant_id'     => $vid,
                'dev_version_id' => $pdvId,
                'description'    => $desc,
                'qty'            => $qty,
                'is_ready'       => $ready ? 1 : 0,
                'checked_by'     => $ready ? $uid : null,
                'checked_at'     => $ready ? date('Y-m-d H:i:s') : null,
            ]);
            self::refreshAllReady($kitId);
            EditVersion::bump('sample_kits', $kitId);
            return self::load($kitId);
        });
        Response::success($kit, 'Sample added to kit', 201);
    }

    // POST /sample-kits/{id}/checklist { items: [{ id, is_ready, ready_note? }] }
    public function checklist(Request $request): void
    {
        $kitId = (int)$request->param('id');
        $in = new Input($request->body());
        $lines = [];
        foreach ($in->rows('items', true, 100) as $n => $raw) {
            $ri = new Input($raw);
            $itemId = $ri->int('id', true, 1, PHP_INT_MAX, 'Kit item');
            $ready = $ri->bool('is_ready', false);
            $note = $ri->str('ready_note', false, 255, 'Note');
            $in->absorb($ri, "items.$n");
            $lines[] = ['id' => $itemId, 'is_ready' => $ready, 'ready_note' => $note];
        }
        $in->done();

        $kit = Database::transaction(function () use ($request, $kitId, $lines) {
            $row = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$kitId]);
            if (!$row) throw AppException::notFound('Sample kit');
            $uid = (int)$request->user['user_id'];
            $now = date('Y-m-d H:i:s');
            foreach ($lines as $l) {
                $item = Database::fetch('SELECT id FROM sample_kit_items WHERE id = ? AND kit_id = ?', [$l['id'], $kitId]);
                if (!$item) throw AppException::validation(['items' => 'Kit item not found']);
                Database::update('sample_kit_items', [
                    'is_ready'   => $l['is_ready'] ? 1 : 0,
                    'ready_note' => $l['ready_note'],
                    'checked_by' => $l['is_ready'] ? $uid : null,
                    'checked_at' => $l['is_ready'] ? $now : null,
                ], ['id' => $l['id']]);
            }
            self::refreshAllReady($kitId);
            EditVersion::bump('sample_kits', $kitId);
            if ($row['status'] === 'returned') {
                Database::execute("UPDATE sample_kits SET status = 'ready', version = version + 1 WHERE id = ? AND status = 'returned' AND all_ready = 1", [$kitId]);
            }
            Audit::log($request, 'sample_kit_checklist', 'sample_kits', $kitId, null, ['count' => count($lines)]);
            return self::load($kitId);
        });

        Response::success($kit, 'Readiness checklist saved');
    }

    // POST /sample-kits/{id}/issue { staff_id, visit_id?, lead_id?, opportunity_id?, school_id?, expected_return_date?, note? }
    public function issue(Request $request): void
    {
        $kitId = (int)$request->param('id');
        $in = new Input($request->body());
        $staffId = $in->int('staff_id', true, 1, PHP_INT_MAX, 'Marketer');
        $visitId = $in->int('visit_id', false, 1);
        $leadId = $in->int('lead_id', false, 1);
        $oppId = $in->int('opportunity_id', false, 1);
        $schoolId = $in->int('school_id', false, 1);
        $expectedRet = $in->date('expected_return_date', false, 'Expected return date');
        $note = $in->str('note', false, 255, 'Note');
        $in->done();

        if (!Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$staffId])) {
            throw AppException::validation(['staff_id' => 'Marketer not found']);
        }
        if ($visitId !== null && !Database::value('SELECT 1 FROM field_visits WHERE id = ?', [$visitId])) {
            throw AppException::validation(['visit_id' => 'Visit not found']);
        }
        if ($leadId !== null && !Database::value('SELECT 1 FROM leads WHERE id = ?', [$leadId])) {
            throw AppException::validation(['lead_id' => 'Lead not found']);
        }
        if ($oppId !== null && !Database::value('SELECT 1 FROM lead_opportunities WHERE id = ?', [$oppId])) {
            throw AppException::validation(['opportunity_id' => 'Opportunity not found']);
        }
        if ($schoolId !== null && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$schoolId])) {
            throw AppException::validation(['school_id' => 'School not found']);
        }

        Idempotency::run($request, 'sample_kits.issue', function () use ($request, $kitId, $staffId, $visitId, $leadId, $oppId, $schoolId, $expectedRet, $note) {
            $row = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$kitId]);
            if (!$row) throw AppException::notFound('Sample kit');
            Scope::assert($request, (int)$row['location_id']);
            if ($row['status'] === 'out') throw AppException::invalidState('This sample kit is already out.');
            if ($row['status'] === 'closed') throw AppException::invalidState('This sample kit is closed.');

            $kitItems = Database::fetchAll('SELECT * FROM sample_kit_items WHERE kit_id = ? AND (qty - kept_qty - written_off_qty) > 0 FOR UPDATE', [$kitId]);
            if (!$kitItems) throw AppException::businessRule('Add at least one sample piece before issuing the kit.');
            if (!(int)$row['all_ready']) {
                throw AppException::businessRule('Complete the readiness checklist before issuing this sample kit.');
            }

            // Reserve catalogue variants in the sample room while the kit is out so the same pieces cannot be double-issued.
            $locId = (int)$row['location_id'];
            $needByVariant = [];
            foreach ($kitItems as $ki) {
                if ($ki['variant_id'] === null) continue;
                $vid = (int)$ki['variant_id'];
                $rem = self::remainingOf($ki);
                if ($rem > 0) $needByVariant[$vid] = round(($needByVariant[$vid] ?? 0.0) + $rem, 3);
            }
            foreach ($needByVariant as $vid => $needQty) {
                $avail = Stock::available($vid, $locId);
                if ($avail + 0.0001 < $needQty) {
                    throw AppException::businessRule('Not enough available sample stock in the room to issue this kit ('
                        . rtrim(rtrim(number_format(max(0, $avail), 3, '.', ''), '0'), '.') . ' available, '
                        . rtrim(rtrim(number_format($needQty, 3, '.', ''), '0'), '.') . ' needed).');
                }
                Stock::reserve($vid, $locId, $needQty);
            }

            if ($oppId === null && $leadId !== null) {
                $v = Database::value('SELECT current_opportunity_id FROM leads WHERE id = ?', [$leadId]);
                $oppId = $v !== null ? (int)$v : null;
            }

            $now = date('Y-m-d H:i:s');
            Database::execute(
                "UPDATE sample_kits
                    SET status = 'out', custodian_staff_id = ?, visit_id = ?, lead_id = ?, opportunity_id = ?, school_id = ?,
                        issued_at = ?, expected_return_date = COALESCE(?, expected_return_date), version = version + 1
                  WHERE id = ?",
                [$staffId, $visitId, $leadId, $oppId, $schoolId, $now, $expectedRet, $kitId]
            );

            $moveId = Database::insert('sample_kit_moves', [
                'kit_id'          => $kitId,
                'move_type'       => 'issued',
                'staff_id'        => $staffId,
                'visit_id'        => $visitId,
                'lead_id'         => $leadId,
                'opportunity_id'  => $oppId,
                'school_id'       => $schoolId,
                'reason'          => $note,
                'approval_status' => 'posted',
                'requested_by'    => (int)$request->user['user_id'],
                'moved_at'        => $now,
            ]);

            if ($oppId !== null) {
                OpportunityController::onSampleShown($oppId, 'Sample kit ' . $row['kit_no'] . ' issued for presentation', 'sample_kit', $kitId, (int)$request->user['user_id']);
            }
            // Record showings for any product_dev_versions inside the kit if a school/lead/opportunity was named
            if ($schoolId !== null || $leadId !== null || $oppId !== null) {
                $devItems = Database::fetchAll(
                    'SELECT DISTINCT pv.id AS version_id, pv.dev_item_id FROM sample_kit_items ki JOIN product_dev_versions pv ON pv.id = ki.dev_version_id WHERE ki.kit_id = ?',
                    [$kitId]
                );
                foreach ($devItems as $dv) {
                    Database::insert('product_dev_showings', [
                        'version_id'        => (int)$dv['version_id'],
                        'dev_item_id'       => (int)$dv['dev_item_id'],
                        'school_id'         => $schoolId,
                        'lead_id'           => $leadId,
                        'opportunity_id'    => $oppId,
                        'visit_id'          => $visitId,
                        'shown_on'          => date('Y-m-d'),
                        'shown_by_staff_id' => $staffId,
                        'feedback'          => $note ?? ('Issued in kit ' . $row['kit_no']),
                        'outcome'           => 'pending',
                        'created_by'        => (int)$request->user['user_id'],
                    ]);
                }
            }

            Audit::log($request, 'sample_kit_issued', 'sample_kits', $kitId, ['status' => $row['status']], ['move_id' => $moveId, 'staff_id' => $staffId]);
            return [self::load($kitId), $row['kit_no'] . ' issued'];
        }, true);
    }

    // POST /sample-kits/{id}/return { staff_id?, visit_id?, re_ready?, note?, items?: [{ kit_item_id, returned_qty?, kept_qty?, write_off_qty?, reason? }] }
    public function returnKit(Request $request): void
    {
        $kitId = (int)$request->param('id');
        $in = new Input($request->body());
        $staffId = $in->int('staff_id', false, 1);
        $visitId = $in->int('visit_id', false, 1);
        $reReady = $in->bool('re_ready', false);
        $note = $in->str('note', false, 255, 'Note');
        $rawItems = $in->has('items') ? $in->rows('items', false, 100) : [];
        $itemRecons = [];
        foreach ($rawItems as $n => $raw) {
            $ri = new Input($raw);
            $kiId = $ri->int('kit_item_id', true, 1, PHP_INT_MAX, 'Kit item');
            $retQ = $ri->num('returned_qty', false, 0, 999999, 'Returned qty');
            $keptQ = $ri->num('kept_qty', false, 0, 999999, 'Kept qty') ?? 0.0;
            $woQ = $ri->num('write_off_qty', false, 0, 999999, 'Write-off qty') ?? 0.0;
            $reason = $ri->str('reason', false, 255, 'Reason');
            $in->absorb($ri, "items.$n");
            $itemRecons[] = [
                'kit_item_id'   => $kiId,
                'returned_qty'  => $retQ !== null ? round($retQ, 3) : null,
                'kept_qty'      => round($keptQ, 3),
                'write_off_qty' => round($woQ, 3),
                'reason'        => $reason,
            ];
        }
        $in->done();

        Idempotency::run($request, 'sample_kits.return', function () use ($request, $kitId, $staffId, $visitId, $reReady, $note, $itemRecons) {
            $row = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$kitId]);
            if (!$row) throw AppException::notFound('Sample kit');
            Scope::assert($request, (int)$row['location_id']);
            if ($row['status'] !== 'out') throw AppException::invalidState('This sample kit is not currently out.');

            $kitItems = Database::fetchAll('SELECT * FROM sample_kit_items WHERE kit_id = ? FOR UPDATE', [$kitId]);
            $byId = [];
            $locId = (int)$row['location_id'];
            $openItemIds = [];
            foreach ($kitItems as $ki) {
                $idKey = (int)$ki['id'];
                $byId[$idKey] = $ki;
                if (self::remainingOf($ki) > 0) $openItemIds[$idKey] = $ki;
            }

            if ($itemRecons) {
                $seenRecon = [];
                foreach ($itemRecons as $n => &$rec) {
                    if (isset($seenRecon[$rec['kit_item_id']])) {
                        throw AppException::validation(["items.$n.kit_item_id" => 'Duplicate kit item in return list']);
                    }
                    $seenRecon[$rec['kit_item_id']] = true;
                    $item = $byId[$rec['kit_item_id']] ?? null;
                    if (!$item) throw AppException::validation(["items.$n.kit_item_id" => 'Kit item not found']);
                    $rem = self::remainingOf($item);
                    $keptQ = $rec['kept_qty'];
                    $woQ = $rec['write_off_qty'];
                    $retQ = $rec['returned_qty'] !== null ? $rec['returned_qty'] : round(max(0.0, $rem - $keptQ - $woQ), 3);
                    $accounted = round($retQ + $keptQ + $woQ, 3);
                    if ($accounted > $rem + 0.0001) {
                        throw AppException::businessRule('Reconciled quantities exceed remaining ' . $rem . ' on ' . $item['description'] . '.');
                    }
                    if ($rem > 0 && $accounted < $rem - 0.0001) {
                        throw AppException::validation([
                            "items.$n.returned_qty" => 'Account for all ' . Stock::fmt($rem) . ' remaining piece(s) of '
                                . $item['description'] . ' as Returned, Kept by school, or Write-off (entered '
                                . Stock::fmt($accounted) . ').',
                        ]);
                    }
                    $rec['resolved_returned_qty'] = $retQ;
                }
                unset($rec);
                foreach ($openItemIds as $openId => $openItem) {
                    if ($openItem['variant_id'] === null) continue;
                    if (!isset($seenRecon[$openId])) {
                        throw AppException::validation([
                            'items' => 'Include every remaining item in the return reconciliation (' . $openItem['description'] . ').',
                        ]);
                    }
                }
            }

            // Release all sample-room reservations held while this kit was out before posting kept deductions.
            $releaseByVariant = [];
            foreach ($kitItems as $ki) {
                if ($ki['variant_id'] === null) continue;
                $rem = self::remainingOf($ki);
                if ($rem > 0) {
                    $vid = (int)$ki['variant_id'];
                    $releaseByVariant[$vid] = round(($releaseByVariant[$vid] ?? 0.0) + $rem, 3);
                }
            }
            foreach ($releaseByVariant as $vid => $relQty) {
                Stock::reserve($vid, $locId, -$relQty);
            }

            $uid = (int)$request->user['user_id'];
            $now = date('Y-m-d H:i:s');
            $retStaffId = $staffId ?? ($row['custodian_staff_id'] !== null ? (int)$row['custodian_staff_id'] : null);
            $retVisitId = $visitId ?? ($row['visit_id'] !== null ? (int)$row['visit_id'] : null);
            $totalReturned = null;

            if ($itemRecons) {
                $totalReturned = 0.0;
                foreach ($itemRecons as $n => $rec) {
                    $item = $byId[$rec['kit_item_id']];
                    $rem = self::remainingOf($item);
                    $keptQ = $rec['kept_qty'];
                    $woQ = $rec['write_off_qty'];
                    $retQ = $rec['resolved_returned_qty'];
                    $totalReturned = round($totalReturned + $retQ, 3);

                    if ($keptQ > 0) {
                        $keptMoveId = Database::insert('sample_kit_moves', [
                            'kit_id'          => $kitId,
                            'kit_item_id'     => (int)$item['id'],
                            'move_type'       => 'kept_by_school',
                            'qty'             => $keptQ,
                            'staff_id'        => $retStaffId,
                            'visit_id'        => $retVisitId,
                            'lead_id'         => $row['lead_id'],
                            'opportunity_id'  => $row['opportunity_id'],
                            'school_id'       => $row['school_id'],
                            'reason'          => $rec['reason'] ?? $note ?? 'Kept by school on return',
                            'approval_status' => 'posted',
                            'requested_by'    => $uid,
                            'moved_at'        => $now,
                        ]);
                        Database::execute('UPDATE sample_kit_items SET kept_qty = kept_qty + ? WHERE id = ?', [$keptQ, (int)$item['id']]);
                        self::takeFromRoom($row, $item, $keptQ, 'sample_kept', $keptMoveId, $uid, $rec['reason'] ?? ('Sample kept by school (' . $row['kit_no'] . ')'));
                    }

                    if ($woQ > 0) {
                        $woReason = $rec['reason'] ?? $note;
                        if ($woReason === null || trim($woReason) === '') {
                            throw AppException::validation(["items.$n.reason" => 'Enter a reason for write-off on return']);
                        }
                        $pendingQty = (float)Database::value(
                            "SELECT COALESCE(SUM(qty), 0) FROM sample_kit_moves WHERE kit_item_id = ? AND move_type = 'written_off' AND approval_status = 'pending_approval'",
                            [(int)$item['id']]
                        );
                        $availForWo = $rem - $keptQ - $pendingQty;
                        if ($woQ > $availForWo + 0.0001) {
                            throw AppException::businessRule('Only ' . max(0, $availForWo) . ' left available to write off on ' . $item['description'] . '.');
                        }
                        Database::insert('sample_kit_moves', [
                            'kit_id'          => $kitId,
                            'kit_item_id'     => (int)$item['id'],
                            'move_type'       => 'written_off',
                            'qty'             => $woQ,
                            'staff_id'        => $retStaffId,
                            'visit_id'        => $retVisitId,
                            'lead_id'         => $row['lead_id'],
                            'opportunity_id'  => $row['opportunity_id'],
                            'school_id'       => $row['school_id'],
                            'reason'          => $woReason,
                            'approval_status' => 'pending_approval',
                            'requested_by'    => $uid,
                            'moved_at'        => $now,
                        ]);
                    }
                }
            }

            $nextStatus = $reReady ? 'ready' : 'returned';
            Database::execute(
                'UPDATE sample_kits SET status = ?, returned_at = ?, version = version + 1 WHERE id = ?',
                [$nextStatus, $now, $kitId]
            );
            Database::insert('sample_kit_moves', [
                'kit_id'          => $kitId,
                'move_type'       => 'returned',
                'qty'             => $totalReturned,
                'staff_id'        => $retStaffId,
                'visit_id'        => $retVisitId,
                'lead_id'         => $row['lead_id'],
                'opportunity_id'  => $row['opportunity_id'],
                'school_id'       => $row['school_id'],
                'reason'          => $note,
                'approval_status' => 'posted',
                'requested_by'    => $uid,
                'moved_at'        => $now,
            ]);
            if (!$reReady) {
                Database::execute('UPDATE sample_kit_items SET is_ready = 0 WHERE kit_id = ?', [$kitId]);
                Database::execute('UPDATE sample_kits SET all_ready = 0 WHERE id = ?', [$kitId]);
            } else {
                self::refreshAllReady($kitId);
            }
            Audit::log($request, 'sample_kit_returned', 'sample_kits', $kitId, ['status' => 'out'], ['status' => $nextStatus]);
            return [self::load($kitId), $row['kit_no'] . ' returned'];
        }, true);
    }

    // POST /sample-kits/{id}/kept { kit_item_id, qty, school_id?, lead_id?, opportunity_id?, visit_id?, reason? }
    public function keptBySchool(Request $request): void
    {
        $kitId = (int)$request->param('id');
        $in = new Input($request->body());
        $kitItemId = $in->int('kit_item_id', true, 1, PHP_INT_MAX, 'Kit item');
        $qty = $in->qty('qty', true, false, 'Qty');
        $schoolId = $in->int('school_id', false, 1);
        $leadId = $in->int('lead_id', false, 1);
        $oppId = $in->int('opportunity_id', false, 1);
        $visitId = $in->int('visit_id', false, 1);
        $reason = $in->str('reason', false, 255, 'Note');
        $in->done();

        Idempotency::run($request, 'sample_kits.kept', function () use ($request, $kitId, $kitItemId, $qty, $schoolId, $leadId, $oppId, $visitId, $reason) {
            $kit = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$kitId]);
            if (!$kit) throw AppException::notFound('Sample kit');
            Scope::assert($request, (int)$kit['location_id']);
            if ($kit['status'] === 'closed') throw AppException::invalidState('This sample kit is closed.');

            $item = Database::fetch('SELECT * FROM sample_kit_items WHERE id = ? AND kit_id = ? FOR UPDATE', [$kitItemId, $kitId]);
            if (!$item) throw AppException::validation(['kit_item_id' => 'Kit item not found']);
            $rem = self::remainingOf($item);
            if ($qty > $rem + 0.0001) {
                throw AppException::businessRule('Only ' . $rem . ' left on this sample line.');
            }

            $uid = (int)$request->user['user_id'];
            $now = date('Y-m-d H:i:s');
            $moveId = Database::insert('sample_kit_moves', [
                'kit_id'          => $kitId,
                'kit_item_id'     => $kitItemId,
                'move_type'       => 'kept_by_school',
                'qty'             => $qty,
                'staff_id'        => $kit['custodian_staff_id'],
                'visit_id'        => $visitId ?? ($kit['visit_id'] !== null ? (int)$kit['visit_id'] : null),
                'lead_id'         => $leadId ?? ($kit['lead_id'] !== null ? (int)$kit['lead_id'] : null),
                'opportunity_id'  => $oppId ?? ($kit['opportunity_id'] !== null ? (int)$kit['opportunity_id'] : null),
                'school_id'       => $schoolId ?? ($kit['school_id'] !== null ? (int)$kit['school_id'] : null),
                'reason'          => $reason ?? 'Kept by school',
                'approval_status' => 'posted',
                'requested_by'    => $uid,
                'moved_at'        => $now,
            ]);

            Database::execute('UPDATE sample_kit_items SET kept_qty = kept_qty + ? WHERE id = ?', [$qty, $kitItemId]);

            if ($kit['status'] === 'out' && $item['variant_id'] !== null) {
                Stock::reserve((int)$item['variant_id'], (int)$kit['location_id'], -$qty);
            }
            self::takeFromRoom($kit, $item, $qty, 'sample_kept', $moveId, $uid, $reason ?? ('Sample kept by school (' . $kit['kit_no'] . ')'));

            self::refreshAllReady($kitId);
            Audit::log($request, 'sample_kept_by_school', 'sample_kit_moves', $moveId, null, ['kit_id' => $kitId, 'qty' => $qty]);
            return [self::load($kitId), 'Recorded ' . $qty . ' kept by school'];
        }, true);
    }

    /**
     * POST /sample-kits/{id}/write-off { kit_item_id, qty, reason }
     * Creates a pending_approval write-off request; a distinct user with `samples.approve` must approve.
     */
    public function requestWriteOff(Request $request): void
    {
        $kitId = (int)$request->param('id');
        $in = new Input($request->body());
        $kitItemId = $in->int('kit_item_id', true, 1, PHP_INT_MAX, 'Kit item');
        $qty = $in->qty('qty', true, false, 'Qty');
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();

        Idempotency::run($request, 'sample_kits.write_off', function () use ($request, $kitId, $kitItemId, $qty, $reason) {
            $kit = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [$kitId]);
            if (!$kit) throw AppException::notFound('Sample kit');
            Scope::assert($request, (int)$kit['location_id']);
            if ($kit['status'] === 'closed') throw AppException::invalidState('This sample kit is closed.');

            $item = Database::fetch('SELECT * FROM sample_kit_items WHERE id = ? AND kit_id = ? FOR UPDATE', [$kitItemId, $kitId]);
            if (!$item) throw AppException::validation(['kit_item_id' => 'Kit item not found']);

            $pendingQty = (float)Database::value(
                "SELECT COALESCE(SUM(qty), 0) FROM sample_kit_moves WHERE kit_item_id = ? AND move_type = 'written_off' AND approval_status = 'pending_approval'",
                [$kitItemId]
            );
            $rem = self::remainingOf($item) - $pendingQty;
            if ($qty > $rem + 0.0001) {
                throw AppException::businessRule('Only ' . max(0, $rem) . ' left available to write off.');
            }

            $uid = (int)$request->user['user_id'];
            $moveId = Database::insert('sample_kit_moves', [
                'kit_id'          => $kitId,
                'kit_item_id'     => $kitItemId,
                'move_type'       => 'written_off',
                'qty'             => $qty,
                'staff_id'        => $kit['custodian_staff_id'],
                'lead_id'         => $kit['lead_id'],
                'opportunity_id'  => $kit['opportunity_id'],
                'school_id'       => $kit['school_id'],
                'reason'          => $reason,
                'approval_status' => 'pending_approval',
                'requested_by'    => $uid,
                'moved_at'        => date('Y-m-d H:i:s'),
            ]);

            Audit::log($request, 'sample_writeoff_requested', 'sample_kit_moves', $moveId, null, ['kit_id' => $kitId, 'qty' => $qty, 'reason' => $reason]);
            return [['move_id' => $moveId, 'kit' => self::load($kitId)], 'Write-off request submitted for approval', 201];
        }, true);
    }

    // POST /sample-kits/moves/{moveId}/approve | /reject { note? }
    public function decideWriteOff(Request $request): void
    {
        Permission::assert($request, 'samples.approve');
        $moveId = (int)$request->param('moveId');
        $approve = basename($request->path()) === 'approve';
        $in = new Input($request->body());
        $note = $in->str('note', false, 255, 'Decision note');
        $in->done();

        $out = Database::transaction(function () use ($request, $moveId, $approve, $note) {
            $move = Database::fetch('SELECT * FROM sample_kit_moves WHERE id = ? FOR UPDATE', [$moveId]);
            if (!$move) throw AppException::notFound('Sample kit move');
            if ($move['move_type'] !== 'written_off') throw AppException::invalidState('Only sample write-offs require approval.');
            if ($move['approval_status'] !== 'pending_approval') {
                throw AppException::invalidState('This write-off request is already ' . str_replace('_', ' ', $move['approval_status']) . '.');
            }
            $uid = (int)$request->user['user_id'];
            $isSelf = (int)$move['requested_by'] === $uid;
            if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                throw AppException::forbidden('You requested this write-off, so someone else has to approve it.');
            }

            $kit = Database::fetch('SELECT * FROM sample_kits WHERE id = ? FOR UPDATE', [(int)$move['kit_id']]);
            if (!$kit) throw AppException::notFound('Sample kit');
            Scope::assert($request, (int)$kit['location_id']);

            $now = date('Y-m-d H:i:s');
            Database::execute(
                'UPDATE sample_kit_moves SET approval_status = ?, approved_by = ?, approved_at = ?, decision_note = ? WHERE id = ?',
                [$approve ? 'approved' : 'rejected', $uid, $now, $note, $moveId]
            );

            if ($approve && $move['kit_item_id'] !== null) {
                $item = Database::fetch('SELECT * FROM sample_kit_items WHERE id = ? FOR UPDATE', [(int)$move['kit_item_id']]);
                if ($item) {
                    $qty = (float)$move['qty'];
                    if ($qty > self::remainingOf($item) + 0.0001) {
                        throw AppException::conflict('Insufficient remaining quantity on the sample kit line.');
                    }
                    Database::execute('UPDATE sample_kit_items SET written_off_qty = written_off_qty + ? WHERE id = ?', [$qty, (int)$item['id']]);
                    if ($kit['status'] === 'out' && $item['variant_id'] !== null) {
                        Stock::reserve((int)$item['variant_id'], (int)$kit['location_id'], -$qty);
                    }
                    self::takeFromRoom($kit, $item, $qty, 'sample_write_off', $moveId, $uid, 'Write-off approved: ' . ($move['reason'] ?? ''));
                    self::refreshAllReady((int)$kit['id']);
                }
            }

            $auditNew = ['note' => $note];
            if ($isSelf && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, $approve ? 'sample_writeoff_approved' : 'sample_writeoff_rejected', 'sample_kit_moves', $moveId, null, $auditNew);
            return self::load((int)$kit['id']);
        });

        Response::success($out, $approve ? 'Write-off approved' : 'Write-off rejected');
    }

    // ── Internals ─────────────────────────────────────────────────────────────

    /**
     * Takes a kit line's pieces out of the sample room's stock. A described sample or a product-development version is
     * not stock and moves nothing. When the room's stock shows fewer pieces than leave, it refuses — the kit and the
     * stock ledger must not drift apart silently.
     */
    private static function takeFromRoom(array $kit, array $item, float $qty, string $type, int $moveId, int $uid, string $reason): void
    {
        if ($item['variant_id'] === null) return;
        $vid = (int)$item['variant_id'];
        $loc = (int)$kit['location_id'];
        $avail = Stock::available($vid, $loc);
        if ($avail + 0.0001 < $qty) {
            throw AppException::businessRule('The sample room shows only ' . rtrim(rtrim(number_format(max(0, $avail), 3, '.', ''), '0'), '.')
                . ' of this item. Move it in with a stock transfer (or correct the stock) first.');
        }
        foreach (Stock::pickLots($vid, $loc, $qty) as [$lot, $take]) {
            Stock::move($vid, $loc, $lot, -$take, $type, 'sample_kit_move', $moveId, (int)$item['id'], $uid, 'on_hand', $reason);
        }
    }

    private static function createSampleTasks(
        Request $request,
        int $kitId,
        string $kitNo,
        string $name,
        ?int $designerId,
        ?int $headId,
        ?string $dueDate,
        ?string $expected = null
    ): array {
        $uid = (int)$request->user['user_id'];
        $ids = [];

        if ($designerId !== null) {
            $des = Database::fetch('SELECT id, name, department, supervisor_id FROM staff WHERE id = ? AND is_active = 1', [$designerId]);
            if (!$des) throw AppException::validation(['designer_staff_id' => 'Designer staff not found']);
            $resolvedHead = $headId ?? ($des['supervisor_id'] !== null ? (int)$des['supervisor_id'] : null);
            $revId = ($resolvedHead !== null && $resolvedHead !== $designerId) ? $resolvedHead : ($des['supervisor_id'] !== null && (int)$des['supervisor_id'] !== $designerId ? (int)$des['supervisor_id'] : null);

            $t1 = Database::insert('tasks', [
                'task_no'           => Sequence::next('task'),
                'title'             => "Prepare sample kit $kitNo: $name",
                'expected_result'   => $expected ?? 'Prepare, label and inspect all samples in the kit.',
                'department'        => $des['department'] ?: 'design',
                'head_staff_id'     => $resolvedHead,
                'worker_staff_id'   => $designerId,
                'reviewer_staff_id' => $revId,
                'priority'          => 'normal',
                'due_date'          => $dueDate,
                'status'            => 'pending',
                'ref_type'          => 'sample_kit',
                'ref_id'            => $kitId,
                'created_by'        => $uid,
            ]);
            Database::insert('task_updates', ['task_id' => $t1, 'kind' => 'status', 'note' => "Assigned for sample kit $kitNo", 'new_value' => 'pending', 'user_id' => $uid]);
            $ids[] = $t1;
        }

        if ($headId !== null && $headId !== $designerId) {
            $hd = Database::fetch('SELECT id, name, department, supervisor_id FROM staff WHERE id = ? AND is_active = 1', [$headId]);
            if (!$hd) throw AppException::validation(['head_staff_id' => 'Department head staff not found']);
            $hdRev = ($hd['supervisor_id'] !== null && (int)$hd['supervisor_id'] !== $headId) ? (int)$hd['supervisor_id'] : null;

            $t2 = Database::insert('tasks', [
                'task_no'           => Sequence::next('task'),
                'title'             => "Review & approve readiness for kit $kitNo: $name",
                'expected_result'   => 'Verify samples and readiness checklist before field issue.',
                'department'        => $hd['department'] ?: 'design',
                'head_staff_id'     => $hdRev ?? $headId,
                'worker_staff_id'   => $headId,
                'reviewer_staff_id' => $hdRev,
                'priority'          => 'normal',
                'due_date'          => $dueDate,
                'status'            => 'pending',
                'ref_type'          => 'sample_kit',
                'ref_id'            => $kitId,
                'created_by'        => $uid,
            ]);
            Database::insert('task_updates', ['task_id' => $t2, 'kind' => 'status', 'note' => "Head review task for sample kit $kitNo", 'new_value' => 'pending', 'user_id' => $uid]);
            $ids[] = $t2;
        }

        return $ids;
    }

    private static function remainingOf(array $item): float
    {
        return round(max(0.0, (float)$item['qty'] - (float)$item['kept_qty'] - (float)$item['written_off_qty']), 3);
    }

    private static function refreshAllReady(int $kitId): void
    {
        $items = Database::fetchAll('SELECT qty, kept_qty, written_off_qty, is_ready FROM sample_kit_items WHERE kit_id = ?', [$kitId]);
        $active = array_filter($items, fn($x) => self::remainingOf($x) > 0);
        $ready = $active && count(array_filter($active, fn($x) => !(int)$x['is_ready'])) === 0 ? 1 : 0;
        Database::execute('UPDATE sample_kits SET all_ready = ? WHERE id = ?', [$ready, $kitId]);
    }

    public static function load(int $id): array
    {
        $sk = Database::fetch(
            "SELECT sk.*, loc.name AS location_name, loc.code AS location_code, loc.pos_enabled,
                    st.name AS custodian_name, l.lead_no, l.name AS lead_name, sc.name AS school_name, o.opp_no, o.season,
                    sk.visit_id AS current_visit_id, sk.lead_id AS current_lead_id, l.name AS current_lead_name,
                    sk.opportunity_id AS current_opportunity_id, o.opp_no AS current_opp_no,
                    sk.school_id AS current_school_id, sc.name AS current_school_name,
                    (SELECT COUNT(*) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS item_count,
                    (SELECT COUNT(*) FROM sample_kit_items i WHERE i.kit_id = sk.id AND i.is_ready = 1) AS ready_count,
                    (SELECT COALESCE(SUM(i.qty), 0) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS total_qty,
                    (SELECT COALESCE(SUM(i.kept_qty), 0) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS kept_qty,
                    (SELECT COALESCE(SUM(i.written_off_qty), 0) FROM sample_kit_items i WHERE i.kit_id = sk.id) AS written_off_qty,
                    (SELECT COUNT(*) FROM sample_kit_moves m WHERE m.kit_id = sk.id AND m.approval_status = 'pending_approval') AS pending_approvals,
                    (sk.status = 'out' AND sk.expected_return_date IS NOT NULL AND sk.expected_return_date < CURDATE()) AS overdue_return,
                    cu.name AS created_by_name
               FROM sample_kits sk
               JOIN locations loc ON loc.id = sk.location_id
               LEFT JOIN staff st ON st.id = sk.custodian_staff_id
               LEFT JOIN leads l ON l.id = sk.lead_id
               LEFT JOIN schools sc ON sc.id = sk.school_id
               LEFT JOIN lead_opportunities o ON o.id = sk.opportunity_id
               LEFT JOIN users cu ON cu.user_id = sk.created_by
              WHERE sk.id = ?",
            [$id]
        );
        if (!$sk) throw AppException::notFound('Sample kit');
        $sk = self::cast([$sk])[0];

        $sk['items'] = Cast::rows(Database::fetchAll(
            "SELECT ki.*, v.variant_sku, v.size, v.colour, it.sku, it.name AS item_name,
                    pv.version_label, pd.dev_no, pd.title AS dev_title,
                    u.name AS checked_by_name,
                    GREATEST(0, ki.qty - ki.kept_qty - ki.written_off_qty) AS remaining_qty,
                    (SELECT COALESCE(SUM(m.qty), 0) FROM sample_kit_moves m WHERE m.kit_item_id = ki.id AND m.move_type = 'written_off' AND m.approval_status = 'pending_approval') AS pending_write_off_qty
               FROM sample_kit_items ki
               LEFT JOIN item_variants v ON v.id = ki.variant_id
               LEFT JOIN items it ON it.id = v.item_id
               LEFT JOIN product_dev_versions pv ON pv.id = ki.dev_version_id
               LEFT JOIN product_dev_items pd ON pd.id = pv.dev_item_id
               LEFT JOIN users u ON u.user_id = ki.checked_by
              WHERE ki.kit_id = ?
              ORDER BY ki.id",
            [$id]
        ), ['qty', 'kept_qty', 'written_off_qty', 'remaining_qty', 'pending_write_off_qty'], ['is_ready'], ['variant_id', 'dev_version_id', 'checked_by']);

        $sk['moves'] = Cast::rows(Database::fetchAll(
            "SELECT m.*, ki.description AS item_description, st.name AS staff_name, sc.name AS school_name, l.name AS lead_name,
                    ru.name AS requested_by_name, au.name AS approved_by_name
               FROM sample_kit_moves m
               LEFT JOIN sample_kit_items ki ON ki.id = m.kit_item_id
               LEFT JOIN staff st ON st.id = m.staff_id
               LEFT JOIN schools sc ON sc.id = m.school_id
               LEFT JOIN leads l ON l.id = m.lead_id
               LEFT JOIN users ru ON ru.user_id = m.requested_by
               LEFT JOIN users au ON au.user_id = m.approved_by
              WHERE m.kit_id = ?
              ORDER BY m.id DESC",
            [$id]
        ), ['qty'], [], ['kit_item_id', 'staff_id', 'visit_id', 'lead_id', 'opportunity_id', 'school_id', 'requested_by', 'approved_by']);

        $sk['tasks'] = Cast::rows(Database::fetchAll(
            "SELECT t.id, t.task_no, t.title, t.status, t.due_date, w.name AS worker_name, h.name AS head_name
               FROM tasks t LEFT JOIN staff w ON w.id = t.worker_staff_id LEFT JOIN staff h ON h.id = t.head_staff_id
              WHERE t.ref_type = 'sample_kit' AND t.ref_id = ?
              ORDER BY t.id DESC",
            [$id]
        ), [], [], ['id']);

        return $sk;
    }

    private static function cast(array $rows): array
    {
        return Cast::rows(
            $rows,
            ['total_qty', 'kept_qty', 'written_off_qty'],
            ['all_ready', 'pos_enabled', 'overdue_return'],
            ['custodian_staff_id', 'location_id', 'lead_id', 'opportunity_id', 'school_id', 'visit_id', 'current_visit_id', 'current_lead_id', 'current_opportunity_id', 'current_school_id', 'item_count', 'ready_count', 'pending_approvals', 'created_by', 'version']
        );
    }
}
