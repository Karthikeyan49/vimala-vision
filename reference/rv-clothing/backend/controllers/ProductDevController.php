<?php
declare(strict_types=1);

/**
 * TM-04 Product development — the design / e-commerce team's pipeline: an idea becomes a sample,
 * the sample is approved, catalogued (and put on the website), and bulk inquiries turn into production.
 *
 *   idea → sampling → sample_approved → catalogued → bulk_inquiry → in_production   (or dropped)
 *
 * Every move is written to product_dev_events with who and why, so the drawer can show the history.
 * Checks: dropping an idea says why; the catalogue item it became (item_id) must exist.
 */
class ProductDevController
{
    public const STAGES = ['idea', 'sampling', 'sample_approved', 'catalogued', 'bulk_inquiry', 'in_production', 'dropped'];
    private const CATEGORIES = ['uniform', 'medical', 'hostel', 'other'];
    private const SORTABLE = ['created' => 'd.created_at', 'title' => 'd.title', 'stage' => 'd.stage', 'target' => '(d.target_date IS NULL) ASC, d.target_date', 'dev_no' => 'd.dev_no', 'updated' => 'd.updated_at'];

    // GET /product-dev?stage=&category=&school_id=&owner_id=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $stage = (string)$request->query('stage', '');
        if ($stage === 'open') $where .= " AND d.stage NOT IN ('in_production','dropped')";
        elseif (in_array($stage, self::STAGES, true)) { $where .= ' AND d.stage = ?'; $params[] = $stage; }
        $cat = (string)$request->query('category', '');
        if (in_array($cat, self::CATEGORIES, true)) { $where .= ' AND d.category = ?'; $params[] = $cat; }
        if ($school = (int)$request->query('school_id', 0)) { $where .= ' AND d.school_id = ?'; $params[] = $school; }
        if ($owner = (int)$request->query('owner_id', 0)) { $where .= ' AND d.owner_user_id = ?'; $params[] = $owner; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (d.title LIKE ? OR d.dev_no LIKE ? OR s.name LIKE ? OR p.name LIKE ?)'; array_push($params, ...array_fill(0, 4, "%$search%")); }
        [$rows, $pg] = ListQuery::run($request,
            "d.*, s.name AS school_name, p.name AS party_name, u.name AS owner_name, i.sku AS item_sku, i.name AS item_name,
             (SELECT COUNT(*) FROM product_dev_versions pv WHERE pv.dev_item_id = d.id) AS version_count,
             (SELECT COUNT(*) FROM product_dev_showings ps WHERE ps.dev_item_id = d.id) AS showing_count,
             (d.target_date IS NOT NULL AND d.target_date < CURDATE() AND d.stage NOT IN ('in_production','dropped')) AS overdue",
            'FROM product_dev_items d LEFT JOIN schools s ON s.id = d.school_id LEFT JOIN parties p ON p.id = d.party_id LEFT JOIN users u ON u.user_id = d.owner_user_id LEFT JOIN items i ON i.id = d.item_id' . $where,
            $params, self::SORTABLE, 'created', 'desc');
        $c = Cast::counts('SELECT stage AS k, COUNT(*) AS c FROM product_dev_items GROUP BY stage', []);
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => ['counts' => [
            'all' => array_sum($c), 'open' => array_sum($c) - ($c['in_production'] ?? 0) - ($c['dropped'] ?? 0),
        ] + array_map('intval', array_merge(array_fill_keys(self::STAGES, 0), $c))]]);
    }

    // GET /product-dev/owners — people who can own an item.
    public function owners(Request $request): void
    {
        Response::success(LeadController::usersWith('productdev.manage'));
    }

    // GET /product-dev/versions?search= — searchable product-dev sample versions for Sample Kit pickers.
    public function versions(Request $request): void
    {
        $search = trim((string)$request->query('search', ''));
        $where = " WHERE pd.stage <> 'dropped' AND pv.status NOT IN ('superseded','rejected')";
        $params = [];
        if ($search !== '') {
            $where .= ' AND (pd.dev_no LIKE ? OR pd.title LIKE ? OR pv.version_label LIKE ? OR v.variant_sku LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $rows = Database::fetchAll(
            'SELECT pv.id, pv.dev_item_id, pv.version_no, pv.version_label, pv.status, pv.variant_id,
                    pd.dev_no, pd.title AS dev_title, v.variant_sku, v.size, it.name AS item_name
               FROM product_dev_versions pv
               JOIN product_dev_items pd ON pd.id = pv.dev_item_id
               LEFT JOIN item_variants v ON v.id = pv.variant_id
               LEFT JOIN items it ON it.id = v.item_id' . $where . '
              ORDER BY pv.id DESC LIMIT 50',
            $params
        );
        Response::success(Cast::rows($rows, [], [], ['id', 'dev_item_id', 'version_no', 'variant_id']));
    }

    // GET /product-dev/{id} — the item with its stage history.
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    /**
     * POST /product-dev  (Idempotency-Key required)
     * { title, category?, school_id?, party_id?, owner_user_id?, target_date?, sample_cost?, website_url?, notes?, stage? }
     */
    public function store(Request $request): void
    {
        $d = $this->read($request);
        $stage = (new Input($request->body()))->enum('stage', self::STAGES, false, 'idea', 'Stage');
        Idempotency::run($request, 'product_dev.create', function () use ($request, $d, $stage) {
            $d['dev_no'] = Sequence::next('product_dev');
            $d['stage'] = $stage;
            $d['owner_user_id'] ??= (int)$request->user['user_id'];
            $d['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('product_dev_items', $d);
            Database::insert('product_dev_events', ['item_id' => $id, 'from_stage' => null, 'to_stage' => $stage, 'note' => 'Started', 'by_user_id' => (int)$request->user['user_id'], 'at' => date('Y-m-d H:i:s')]);
            Audit::log($request, 'product_dev_created', 'product_dev_items', $id, null, ['dev_no' => $d['dev_no'], 'title' => $d['title']]);
            return [self::load($id), $d['dev_no'] . ' started', 201];
        }, true);
    }

    // PUT /product-dev/{id} — details (not the stage: that is a move, with its own history line).
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        $loaded = EditVersion::from($request->body());
        $out = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = Database::fetch('SELECT * FROM product_dev_items WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Item');
            if ($loaded !== null && (int)$row['version'] !== $loaded) throw AppException::conflict($row['dev_no'] . ' was changed by someone else. Reload it and try again.');
            $d['owner_user_id'] ??= $row['owner_user_id'] !== null ? (int)$row['owner_user_id'] : null;
            [$old, $new] = Audit::diff($row, $d);
            if ($new) {
                Database::update('product_dev_items', $d + ['version' => (int)$row['version'] + 1], ['id' => $id]);
                Audit::log($request, 'product_dev_updated', 'product_dev_items', $id, $old, $new);
            }
            return self::load($id);
        });
        Response::success($out, 'Saved');
    }

    /** POST /product-dev/{id}/stage { stage, note?, item_id? } — "Move to …"; item_id links the catalogue item when it is catalogued. */
    public function stage(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $stage = $in->enum('stage', self::STAGES, true, null, 'Stage');
        $note = $in->str('note', false, 255, 'Note');
        $itemId = $in->int('item_id', false, 1);
        $in->done();
        if ($stage === 'dropped' && $note === null) throw AppException::validation(['note' => 'Say why it was dropped']);
        // "Once we get approval, we start": bulk work without an approved sample needs a word why.
        if ($stage === 'in_production' && $note === null && !Database::value("SELECT 1 FROM product_dev_versions WHERE dev_item_id = ? AND status = 'approved' LIMIT 1", [$id])
            && !Database::value("SELECT 1 FROM product_dev_events WHERE item_id = ? AND to_stage = 'sample_approved' LIMIT 1", [$id])) {
            throw AppException::validation(['note' => 'No sample of this design is approved yet. Approve one first, or say why production starts without it.']);
        }
        if ($itemId !== null && !Database::value('SELECT 1 FROM items WHERE id = ?', [$itemId])) throw AppException::validation(['item_id' => 'Item not found']);
        $out = Database::transaction(function () use ($request, $id, $stage, $note, $itemId) {
            $row = Database::fetch('SELECT * FROM product_dev_items WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Item');
            if ($row['stage'] === $stage && $itemId === null) return self::load($id);
            $set = $row['stage'] === $stage ? '' : 'stage = ?, ';
            $params = $row['stage'] === $stage ? [] : [$stage];
            if ($itemId !== null) { $set .= 'item_id = ?, '; $params[] = $itemId; }
            Database::execute("UPDATE product_dev_items SET {$set}version = version + 1 WHERE id = ?", [...$params, $id]);
            if ($row['stage'] !== $stage) {
                Database::insert('product_dev_events', ['item_id' => $id, 'from_stage' => $row['stage'], 'to_stage' => $stage, 'note' => $note, 'by_user_id' => (int)$request->user['user_id'], 'at' => date('Y-m-d H:i:s')]);
                Audit::log($request, 'product_dev_stage', 'product_dev_items', $id, ['stage' => $row['stage']], ['stage' => $stage, 'note' => $note]);
            }
            return self::load($id);
        });
        Response::success($out, 'Moved to ' . ucfirst(str_replace('_', ' ', $stage)));
    }

    /** POST /product-dev/{id}/versions { version_label?, variant_id?, spec_notes?, sample_cost?, status?, made_by_staff_id? } */
    public function addVersion(Request $request): void
    {
        $devId = (int)$request->param('id');
        $in = new Input($request->body());
        $label = $in->str('version_label', false, 60, 'Version label');
        $vid = $in->int('variant_id', false, 1);
        $notes = $in->str('spec_notes', false, 500, 'Spec notes');
        $cost = $in->money('sample_cost', false, true);
        $status = $in->enum('status', ['draft', 'ready', 'approved', 'superseded', 'rejected'], false, 'draft', 'Status');
        $staffId = $in->int('made_by_staff_id', false, 1);
        $in->done();

        if ($vid !== null && !Database::value('SELECT 1 FROM item_variants WHERE id = ?', [$vid])) {
            throw AppException::validation(['variant_id' => 'Variant not found']);
        }
        if ($staffId !== null && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$staffId])) {
            throw AppException::validation(['made_by_staff_id' => 'Staff not found']);
        }

        $out = Database::transaction(function () use ($request, $devId, $label, $vid, $notes, $cost, $status, $staffId) {
            if (!Database::value('SELECT 1 FROM product_dev_items WHERE id = ? FOR UPDATE', [$devId])) {
                throw AppException::notFound('Product dev item');
            }
            $nextNo = (int)Database::value('SELECT COALESCE(MAX(version_no), 0) + 1 FROM product_dev_versions WHERE dev_item_id = ?', [$devId]);
            $verId = Database::insert('product_dev_versions', [
                'dev_item_id'       => $devId,
                'version_no'        => $nextNo,
                'version_label'     => $label ?? ('v' . $nextNo),
                'variant_id'        => $vid,
                'spec_notes'        => $notes,
                'sample_cost'       => $cost,
                'status'            => $status,
                'made_by_staff_id'  => $staffId,
                'created_by'        => (int)$request->user['user_id'],
            ]);
            Database::execute('UPDATE product_dev_items SET version = version + 1 WHERE id = ?', [$devId]);
            Audit::log($request, 'product_dev_version_added', 'product_dev_versions', $verId, null, ['dev_item_id' => $devId, 'version_no' => $nextNo]);
            return self::load($devId);
        });
        Response::success($out, 'Sample version added', 201);
    }

    /** PUT /product-dev/versions/{vid} */
    public function updateVersion(Request $request): void
    {
        $vid = (int)$request->param('vid');
        $in = new Input($request->body());
        $label = $in->str('version_label', false, 60, 'Version label');
        $varId = $in->int('variant_id', false, 1);
        $notes = $in->str('spec_notes', false, 500, 'Spec notes');
        $cost = $in->money('sample_cost', false, true);
        $status = $in->enum('status', ['draft', 'ready', 'approved', 'superseded', 'rejected'], false, null, 'Status');
        $staffId = $in->int('made_by_staff_id', false, 1);
        $in->done();

        if ($varId !== null && !Database::value('SELECT 1 FROM item_variants WHERE id = ?', [$varId])) {
            throw AppException::validation(['variant_id' => 'Variant not found']);
        }
        if ($staffId !== null && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$staffId])) {
            throw AppException::validation(['made_by_staff_id' => 'Staff not found']);
        }

        $out = Database::transaction(function () use ($request, $vid, $label, $varId, $notes, $cost, $status, $staffId) {
            $row = Database::fetch('SELECT * FROM product_dev_versions WHERE id = ? FOR UPDATE', [$vid]);
            if (!$row) throw AppException::notFound('Sample version');
            Database::update('product_dev_versions', [
                'version_label'    => $label ?? $row['version_label'],
                'variant_id'       => $varId ?? ($row['variant_id'] !== null ? (int)$row['variant_id'] : null),
                'spec_notes'       => $notes ?? $row['spec_notes'],
                'sample_cost'      => $cost ?? $row['sample_cost'],
                'status'           => $status ?? $row['status'],
                'made_by_staff_id' => $staffId ?? ($row['made_by_staff_id'] !== null ? (int)$row['made_by_staff_id'] : null),
            ], ['id' => $vid]);
            Audit::log($request, 'product_dev_version_updated', 'product_dev_versions', $vid, ['status' => $row['status']], ['status' => $status ?? $row['status']]);
            return self::load((int)$row['dev_item_id']);
        });
        Response::success($out, 'Sample version updated');
    }

    /** POST /product-dev/versions/{vid}/showings { school_id?, lead_id?, opportunity_id?, visit_id?, shown_on?, shown_by_staff_id?, feedback?, outcome? } */
    public function addShowing(Request $request): void
    {
        $verId = (int)$request->param('vid');
        $in = new Input($request->body());
        $schoolId = $in->int('school_id', false, 1);
        $leadId = $in->int('lead_id', false, 1);
        $oppId = $in->int('opportunity_id', false, 1);
        $visitId = $in->int('visit_id', false, 1);
        $shownOn = $in->date('shown_on', false, 'Shown date') ?? date('Y-m-d');
        $staffId = $in->int('shown_by_staff_id', false, 1);
        $feedback = $in->str('feedback', false, 500, 'Feedback');
        $outcome = $in->enum('outcome', ['liked', 'changes_requested', 'rejected', 'pending'], false, 'pending', 'Outcome');
        $in->done();

        if ($schoolId === null && $leadId === null && $oppId === null) {
            throw AppException::validation(['school_id' => 'Pick the school, lead or opportunity this sample was shown to']);
        }
        if ($schoolId !== null && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$schoolId])) {
            throw AppException::validation(['school_id' => 'School not found']);
        }
        if ($leadId !== null && !Database::value('SELECT 1 FROM leads WHERE id = ?', [$leadId])) {
            throw AppException::validation(['lead_id' => 'Lead not found']);
        }
        if ($visitId !== null && !Database::value('SELECT 1 FROM field_visits WHERE id = ?', [$visitId])) {
            throw AppException::validation(['visit_id' => 'Visit not found']);
        }
        if ($staffId !== null && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$staffId])) {
            throw AppException::validation(['shown_by_staff_id' => 'Staff not found']);
        }

        $out = Database::transaction(function () use ($request, $verId, $schoolId, $leadId, $oppId, $visitId, $shownOn, $staffId, $feedback, $outcome) {
            $ver = Database::fetch('SELECT * FROM product_dev_versions WHERE id = ?', [$verId]);
            if (!$ver) throw AppException::notFound('Sample version');
            if ($oppId !== null) {
                $opp = Database::fetch('SELECT id, lead_id FROM lead_opportunities WHERE id = ?', [$oppId]);
                if (!$opp) throw AppException::validation(['opportunity_id' => 'Opportunity not found']);
                $leadId ??= (int)$opp['lead_id'];
            } elseif ($leadId !== null) {
                $v = Database::value('SELECT current_opportunity_id FROM leads WHERE id = ?', [$leadId]);
                $oppId = $v !== null ? (int)$v : null;
            }

            $showId = Database::insert('product_dev_showings', [
                'version_id'        => $verId,
                'dev_item_id'       => (int)$ver['dev_item_id'],
                'school_id'         => $schoolId,
                'lead_id'           => $leadId,
                'opportunity_id'    => $oppId,
                'visit_id'          => $visitId,
                'shown_on'          => $shownOn,
                'shown_by_staff_id' => $staffId,
                'feedback'          => $feedback,
                'outcome'           => $outcome,
                'created_by'        => (int)$request->user['user_id'],
            ]);
            if ($oppId !== null) {
                $note = $ver['version_label'] . ' shown (' . str_replace('_', ' ', $outcome) . ')' . ($feedback ? ' — ' . $feedback : '');
                OpportunityController::onSampleShown($oppId, $note, 'product_dev_version', $verId, (int)$request->user['user_id']);
            }
            Audit::log($request, 'product_dev_showing_added', 'product_dev_showings', $showId, null, ['version_id' => $verId, 'school_id' => $schoolId, 'lead_id' => $leadId, 'outcome' => $outcome]);
            return self::load((int)$ver['dev_item_id']);
        });
        Response::success($out, 'Sample showing logged', 201);
    }

    /** PUT /product-dev/showings/{sid} { feedback?, outcome? } */
    public function updateShowing(Request $request): void
    {
        $sid = (int)$request->param('sid');
        $in = new Input($request->body());
        $feedback = $in->str('feedback', false, 500, 'Feedback');
        $outcome = $in->enum('outcome', ['liked', 'changes_requested', 'rejected', 'pending'], false, null, 'Outcome');
        $in->done();

        $out = Database::transaction(function () use ($request, $sid, $feedback, $outcome) {
            $row = Database::fetch('SELECT * FROM product_dev_showings WHERE id = ? FOR UPDATE', [$sid]);
            if (!$row) throw AppException::notFound('Sample showing');
            Database::update('product_dev_showings', [
                'feedback' => $feedback ?? $row['feedback'],
                'outcome'  => $outcome ?? $row['outcome'],
            ], ['id' => $sid]);
            Audit::log($request, 'product_dev_showing_updated', 'product_dev_showings', $sid, ['outcome' => $row['outcome']], ['outcome' => $outcome ?? $row['outcome']]);
            return self::load((int)$row['dev_item_id']);
        });
        Response::success($out, 'Sample showing updated');
    }

    public static function load(int $id): array
    {
        $d = Database::fetch(
            "SELECT d.*, s.name AS school_name, p.name AS party_name, u.name AS owner_name, i.sku AS item_sku, i.name AS item_name,
                    (SELECT COUNT(*) FROM product_dev_versions pv WHERE pv.dev_item_id = d.id) AS version_count,
                    (SELECT COUNT(*) FROM product_dev_showings ps WHERE ps.dev_item_id = d.id) AS showing_count,
                    (d.target_date IS NOT NULL AND d.target_date < CURDATE() AND d.stage NOT IN ('in_production','dropped')) AS overdue
               FROM product_dev_items d LEFT JOIN schools s ON s.id = d.school_id LEFT JOIN parties p ON p.id = d.party_id
               LEFT JOIN users u ON u.user_id = d.owner_user_id LEFT JOIN items i ON i.id = d.item_id WHERE d.id = ?", [$id]);
        if (!$d) throw AppException::notFound('Item');
        $d = self::cast([$d])[0];
        $d['events'] = Database::fetchAll(
            'SELECT e.id, e.from_stage, e.to_stage, e.note, e.at, u.name AS by_name FROM product_dev_events e LEFT JOIN users u ON u.user_id = e.by_user_id WHERE e.item_id = ? ORDER BY e.id DESC', [$id]);
        $d['versions'] = Cast::rows(Database::fetchAll(
            'SELECT pv.*, v.variant_sku, v.size, v.colour, it.sku AS item_sku, it.name AS item_name, it.name AS variant_item_name, st.name AS made_by_name, u.name AS created_by_name,
                    (SELECT COUNT(*) FROM product_dev_showings ps WHERE ps.version_id = pv.id) AS showing_count
               FROM product_dev_versions pv
               LEFT JOIN item_variants v ON v.id = pv.variant_id
               LEFT JOIN items it ON it.id = v.item_id
               LEFT JOIN staff st ON st.id = pv.made_by_staff_id
               LEFT JOIN users u ON u.user_id = pv.created_by
              WHERE pv.dev_item_id = ? ORDER BY pv.version_no DESC',
            [$id]
        ), ['sample_cost'], [], ['id', 'dev_item_id', 'version_no', 'variant_id', 'made_by_staff_id', 'created_by', 'showing_count']);
        $d['showings'] = Cast::rows(Database::fetchAll(
            'SELECT ps.*, pv.version_no, pv.version_label, sc.name AS school_name, ld.lead_no, ld.name AS lead_name,
                    op.opp_no, op.season, st.name AS shown_by_name
               FROM product_dev_showings ps
               JOIN product_dev_versions pv ON pv.id = ps.version_id
               LEFT JOIN schools sc ON sc.id = ps.school_id
               LEFT JOIN leads ld ON ld.id = ps.lead_id
               LEFT JOIN lead_opportunities op ON op.id = ps.opportunity_id
               LEFT JOIN staff st ON st.id = ps.shown_by_staff_id
              WHERE ps.dev_item_id = ? ORDER BY ps.shown_on DESC, ps.id DESC',
            [$id]
        ), [], [], ['id', 'version_id', 'dev_item_id', 'school_id', 'lead_id', 'opportunity_id', 'visit_id', 'shown_by_staff_id', 'created_by', 'version_no']);
        $d['work_orders'] = $d['item_id'] ? Cast::rows(Database::fetchAll(
            'SELECT w.id, w.wo_no, w.status, w.planned_pcs, w.due_date, l.name AS unit_name
               FROM work_orders w
               LEFT JOIN locations l ON l.id = w.unit_location_id
              WHERE w.output_item_id = ?
              ORDER BY w.id DESC LIMIT 20',
            [(int)$d['item_id']]
        ), ['planned_pcs'], [], ['id']) : [];
        return $d;
    }

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, ['sample_cost'], ['overdue'], ['school_id', 'party_id', 'owner_user_id', 'item_id', 'version_count', 'showing_count', 'version']);
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'title'         => $in->str('title', true, 160, 'Title'),
            'category'      => $in->enum('category', self::CATEGORIES, false, 'uniform', 'Category'),
            'school_id'     => $in->int('school_id', false, 1),
            'party_id'      => $in->int('party_id', false, 1),
            'owner_user_id' => $in->int('owner_user_id', false, 1),
            'target_date'   => $in->date('target_date', false, 'Target date'),
            'sample_cost'   => $in->money('sample_cost', false, true),
            'item_id'       => $in->int('item_id', false, 1),
            'website_url'   => $in->str('website_url', false, 255, 'Website link'),
            'notes'         => $in->str('notes', false, 1000, 'Notes'),
        ];
        $in->done();
        if ($d['website_url'] !== null && !preg_match('#^https?://\S+$#i', $d['website_url'])) throw AppException::validation(['website_url' => 'The website link must start with http:// or https://']);
        foreach (['school_id' => 'schools', 'party_id' => 'parties', 'item_id' => 'items'] as $col => $table) {
            if ($d[$col] !== null && !Database::value("SELECT 1 FROM $table WHERE id = ?", [$d[$col]])) throw AppException::validation([$col => 'Not found']);
        }
        if ($d['owner_user_id'] !== null && !Database::value('SELECT 1 FROM users WHERE user_id = ? AND is_active = 1', [$d['owner_user_id']])) throw AppException::validation(['owner_user_id' => 'Owner not found']);
        return $d;
    }
}
