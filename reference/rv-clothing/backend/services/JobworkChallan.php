<?php
declare(strict_types=1);

/**
 * PR-b Job-work challans (CGST rules 45 and 55, ITC-04).
 *
 * Material sent to a job worker is not a sale; the principal sends it under a delivery challan and must
 * get it back — as finished goods, as unused material or as accounted waste — within one year (three for
 * capital goods), or it is treated as a supply. So every issue to a unit that belongs to an OUTSIDE job
 * worker gets a numbered challan (JWC-…), valued at average cost, and everything that comes back through
 * the job card (WorkOrderController::receive, trim returns, rework, the close) is set against it, oldest
 * challan first. An in-house unit gets no challan.
 */
final class JobworkChallan
{
    /** Pending for this many days: warn (the one-year limit is close). */
    public const WARN_DAYS = 300;
    /** The one-year limit of rule 45. */
    public const LIMIT_DAYS = 365;
    public const UQC = ['m' => 'MTR', 'pc' => 'PCS', 'set' => 'SET'];

    /** The job-worker party of a unit, or null for an in-house unit. */
    public static function party(int $unitLocationId): ?array
    {
        $p = Database::fetch(
            'SELECT p.id, p.name, p.gstin, p.state_code, p.address, p.city, p.pin, p.mobile
               FROM locations l JOIN parties p ON p.id = l.party_id WHERE l.id = ? AND p.is_job_worker = 1',
            [$unitLocationId]
        );
        return $p ?: null;
    }

    /**
     * Make the challan for one issue.
     * @param array<int, array{variant_id:int, qty:float, wo_issue_id:?int, grn_line_id?:?int, rate?:?float, tax_rate?:?float, from_location_id?:?int}> $lines
     * @param array $wo the work order row (id, wo_no, unit_location_id)
     * @param ?array{supplier_id:int, grn_id:int, grn_no:string, supplier_doc_no:?string, supplier_doc_date:?string} $direct
     * @return ?int the challan id; null when the unit is in-house or nothing was issued
     */
    public static function create(Request $request, array $wo, array $lines, string $date, string $purpose = 'job_work', ?string $typedRef = null, ?array $direct = null): ?int
    {
        $party = self::party((int)$wo['unit_location_id']);
        $lines = array_values(array_filter($lines, fn($l) => (float)$l['qty'] > 0));
        if (!$party || !$lines) return null;
        $uid = (int)$request->user['user_id'];
        $no = Sequence::next('jw_challan');
        $source = $direct !== null ? 'supplier_direct' : 'own_stock';
        $rows = [];
        $total = 0.0;
        foreach ($lines as $l) {
            $v = Stock::variant((int)$l['variant_id']);
            $rate = array_key_exists('rate', $l) && $l['rate'] !== null ? (float)$l['rate'] : Costing::unitCost((int)$l['variant_id']);
            $qty = round((float)$l['qty'], 3);
            $value = round($qty * $rate, 2);
            $total += $value;
            $item = Database::fetch('SELECT hsn_code, tax_rate FROM items WHERE id = ?', [$v['item_id']]);
            $taxRate = array_key_exists('tax_rate', $l) && $l['tax_rate'] !== null ? (float)$l['tax_rate'] : $item['tax_rate'];
            $rows[] = [
                'wo_issue_id' => $l['wo_issue_id'] ?? null,
                'grn_line_id' => $l['grn_line_id'] ?? null,
                'variant_id' => (int)$l['variant_id'],
                'description' => mb_substr($v['label'] . ($purpose === 'rework' ? ' — sent back for rework' : ''), 0, 200),
                'hsn_code' => $item['hsn_code'], 'tax_rate' => $taxRate, 'qty' => $qty, 'uom' => $v['uom'], 'rate' => round($rate, 2), 'value' => $value,
                'dispatch_location_id' => $direct !== null ? null : ($l['from_location_id'] ?? match (true) {
                    !empty($l['wo_issue_id']) => Database::value('SELECT from_location_id FROM wo_issues WHERE id = ?', [$l['wo_issue_id']]),
                    $purpose === 'rework' => Database::value("SELECT location_id FROM wo_rework_events WHERE wo_id = ? AND variant_id = ? AND event = 'sent_back' AND event_date = ? AND challan_id IS NULL ORDER BY id DESC LIMIT 1", [$wo['id'], $l['variant_id'], $date]),
                    default => Database::value("SELECT location_id FROM wo_trim_events WHERE wo_id = ? AND variant_id = ? AND event = 'issue' AND event_date = ? ORDER BY id DESC LIMIT 1", [$wo['id'], $l['variant_id'], $date]),
                }),
            ];
        }
        $id = Database::insert('jobwork_challans', [
            'challan_no' => $no, 'work_order_id' => (int)$wo['id'], 'wo_issue_id' => $rows[0]['wo_issue_id'], 'unit_location_id' => (int)$wo['unit_location_id'],
            'party_id' => (int)$party['id'], 'purpose' => $purpose, 'issue_date' => $date, 'value' => round($total, 2),
            'source' => $source,
            'supplier_id' => $direct !== null ? (int)$direct['supplier_id'] : null,
            'grn_id' => $direct !== null ? (int)$direct['grn_id'] : null,
            'supplier_doc_no' => $direct['supplier_doc_no'] ?? null,
            'supplier_doc_date' => $direct['supplier_doc_date'] ?? null,
            'notes' => $typedRef !== null && $typedRef !== '' ? mb_substr('Issue reference: ' . $typedRef, 0, 500) : null, 'created_by' => $uid,
        ]);
        foreach ($rows as $r) {
            Database::insert('jobwork_challan_lines', ['challan_id' => $id] + $r);
            if ($r['wo_issue_id']) {
                // The issue shows its challan; a reference typed by hand is kept, else the challan number stands in.
                Database::execute("UPDATE wo_issues SET challan_id = ?, challan = IF(challan IS NULL OR challan = '', ?, challan) WHERE id = ?", [$id, $no, $r['wo_issue_id']]);
            }
        }
        $audit = ['challan_no' => $no, 'wo_no' => $wo['wo_no'], 'party' => $party['name'], 'value' => round($total, 2), 'purpose' => $purpose, 'source' => $source];
        if ($direct !== null) {
            $audit['grn_id'] = (int)$direct['grn_id'];
            $audit['grn_no'] = (string)$direct['grn_no'];
        }
        Audit::log($request, 'jw_challan_created', 'jobwork_challans', $id, null, $audit);
        return $id;
    }

    /**
     * Set a quantity that came back against the work order's open challan lines for this variant, oldest first.
     * @param string $kind consumed | returned | scrap
     * @return array<int, float> challan id => quantity set against it (empty when no challan holds the variant)
     */
    public static function settle(int $woId, int $variantId, string $kind, float $qty, string $date, ?int $receiptId, ?int $userId, ?string $note = null, ?string $purpose = null): array
    {
        $col = ['consumed' => 'consumed_qty', 'returned' => 'returned_qty', 'scrap' => 'scrap_qty'][$kind] ?? null;
        if ($col === null) throw new InvalidArgumentException("Unknown settlement $kind");
        $left = round($qty, 3);
        $done = [];
        if ($left <= 0) return $done;
        $lines = Database::fetchAll(
            'SELECT l.*, c.issue_date FROM jobwork_challan_lines l JOIN jobwork_challans c ON c.id = l.challan_id
              WHERE c.work_order_id = ? AND c.status <> \'cancelled\' AND l.variant_id = ? AND l.qty - l.consumed_qty - l.returned_qty - l.scrap_qty > 0.0004
                AND (? IS NULL OR c.purpose = ?)
              ORDER BY c.issue_date, c.id, l.id FOR UPDATE', [$woId, $variantId, $purpose, $purpose]
        );
        foreach ($lines as $l) {
            if ($left <= 0) break;
            $pending = round((float)$l['qty'] - (float)$l['consumed_qty'] - (float)$l['returned_qty'] - (float)$l['scrap_qty'], 3);
            $take = min($left, $pending);
            if ($take <= 0) continue;
            Database::execute("UPDATE jobwork_challan_lines SET $col = $col + ? WHERE id = ?", [$take, $l['id']]);
            Database::insert('jobwork_challan_returns', [
                'challan_id' => (int)$l['challan_id'], 'line_id' => (int)$l['id'], 'receipt_id' => $receiptId, 'kind' => $kind, 'variant_id' => $variantId, 'qty' => $take,
                'uom' => $l['uom'], 'hsn_code' => $l['hsn_code'], 'value' => round($take * (float)$l['rate'], 2), 'return_date' => $date, 'note' => $note, 'created_by' => $userId,
            ]);
            $done[(int)$l['challan_id']] = round(($done[(int)$l['challan_id']] ?? 0) + $take, 3);
            $left = round($left - $take, 3);
        }
        foreach (array_keys($done) as $cid) self::refresh($cid);
        return $done;
    }

    /**
     * Spare material left with a job worker stays open on the challan of the finished card it came on. When it is used
     * for a new card there (new challan) or comes back, the old challans are set off, oldest first.
     */
    public static function settleSpare(int $unitId, int $variantId, float $qty, string $date, ?int $userId, string $note): void
    {
        $left = round($qty, 3);
        foreach (Database::fetchColumn("SELECT DISTINCT c.work_order_id FROM jobwork_challans c JOIN jobwork_challan_lines l ON l.challan_id = c.id JOIN work_orders w ON w.id = c.work_order_id
            WHERE c.unit_location_id = ? AND c.status <> 'cancelled' AND w.status IN ('closed','cancelled') AND l.variant_id = ? AND l.qty - l.consumed_qty - l.returned_qty - l.scrap_qty > 0.0004
            ORDER BY c.work_order_id", [$unitId, $variantId]) as $wo) {
            if ($left <= 0) return;
            $left = round($left - array_sum(self::settle((int)$wo, $variantId, 'returned', $left, $date, null, $userId, $note)), 3);
        }
    }

    /** Material goes from one outside job worker to another only through us, with its challans (decision D-05). */
    public static function assertRoute(int $source, int $unit): void
    {
        if ($source !== $unit && self::party($source)) {
            throw AppException::businessRule('The material is with an outside job worker (' . Stock::location($source)['name'] . '). Bring it back to the warehouse first: each job worker needs their own challan.');
        }
    }

    /**
     * Record the finished pieces that came back (ITC-04 table 5A, "manufactured goods received back"), against the
     * challans the material was set against in this receipt (shared in proportion), else the work order's oldest open one.
     * @param array<int, float> $touched challan id => material set against it by this receipt
     * @param array<int, array{variant_id:int, qty:float}> $pieces
     */
    public static function finished(int $woId, ?int $receiptId, array $pieces, string $date, array $touched, ?int $userId, ?string $note = null): void
    {
        $pieces = array_values(array_filter($pieces, fn($p) => (float)$p['qty'] > 0));
        if (!$pieces) return;
        if (!$touched) {
            $open = Database::value("SELECT id FROM jobwork_challans WHERE work_order_id = ? AND purpose = 'job_work'
                AND status <> 'cancelled' ORDER BY status IN ('issued','part_returned') DESC, issue_date, COALESCE(replaces_id,id), id LIMIT 1 FOR UPDATE", [$woId]);
            if (!$open) return;
            $touched = [(int)$open => 1.0];
        }
        foreach ($pieces as $p) {
            $v = Stock::variant((int)$p['variant_id']);
            $hsn = Database::value('SELECT hsn_code FROM items WHERE id = ?', [$v['item_id']]);
            $rate = Costing::unitCost((int)$p['variant_id']);
            $split = SchoolHubController::apportion((float)$p['qty'], $touched, true);
            foreach ($split as $cid => $q) {
                if ($q <= 0) continue;
                Database::insert('jobwork_challan_returns', [
                    'challan_id' => (int)$cid, 'line_id' => null, 'receipt_id' => $receiptId, 'kind' => 'finished', 'variant_id' => (int)$p['variant_id'], 'qty' => $q,
                    'uom' => $v['uom'], 'hsn_code' => $hsn, 'value' => round($q * $rate, 2), 'return_date' => $date, 'created_by' => $userId, 'note' => $note,
                ]);
            }
        }
    }

    /** Use the original receipt's finished-goods allocation, or its consumed material if none passed QC then. */
    public static function finishedRework(int $woId, int $receiptId, int $vid, float $qty, string $date, int $uid): void
    {
        $weights = [];
        foreach (['finished', 'consumed'] as $kind) {
            $weights = array_column(Database::fetchAll("SELECT r.challan_id, SUM(r.qty) AS qty
                FROM jobwork_challan_returns r JOIN jobwork_challans c ON c.id = r.challan_id
                WHERE r.receipt_id = ? AND r.kind = ? AND (? = 'consumed' OR (r.variant_id = ? AND r.note IS NULL))
                  AND c.purpose = 'job_work' AND c.status <> 'cancelled' GROUP BY r.challan_id ORDER BY r.challan_id",
                [$receiptId, $kind, $kind, $vid]), 'qty', 'challan_id');
            if ($weights) break;
        }
        if (!$weights) {
            $original = Database::value("SELECT c.id FROM jobwork_challans c JOIN wo_receipts r ON r.id = ?
                WHERE c.work_order_id = ? AND c.purpose = 'job_work' AND c.status <> 'cancelled' AND c.issue_date <= r.received_date
                ORDER BY c.issue_date, COALESCE(c.replaces_id,c.id), c.id LIMIT 1", [$receiptId, $woId]);
            if (!$original) return;
            $weights = [(int)$original => 1.0];
        }
        self::finished($woId, $receiptId, [['variant_id' => $vid, 'qty' => $qty]], $date, $weights, $uid, 'Initial rejects recovered after rework');
    }

    /** issued / part_returned / returned from what is still pending on the lines. */
    public static function refresh(int $challanId): void
    {
        $r = Database::fetch(
            'SELECT COALESCE(SUM(qty - consumed_qty - returned_qty - scrap_qty), 0) AS pending, COALESCE(SUM(consumed_qty + returned_qty + scrap_qty), 0) AS settled
               FROM jobwork_challan_lines WHERE challan_id = ?', [$challanId]
        );
        $status = (float)$r['pending'] <= 0.0004 ? 'returned' : ((float)$r['settled'] > 0 ? 'part_returned' : 'issued');
        Database::execute("UPDATE jobwork_challans SET status = ? WHERE id = ? AND status <> ? AND status <> 'cancelled'", [$status, $challanId, $status]);
    }

    // ── reading ─────────────────────────────────────────────────────────────

    /** How old a challan is and whether the one-year clock needs attention. Adds age_days, days_left, flag. */
    public static function decorate(array $c): array
    {
        $open = in_array($c['status'] ?? '', ['issued', 'part_returned'], true) && (float)($c['pending_qty'] ?? 1) > 0.0004;
        $age = max(0, (int)(new DateTimeImmutable($c['issue_date']))->diff(new DateTimeImmutable('today'))->format('%r%a'));
        $c['age_days'] = $open ? $age : null;
        $c['days_left'] = $open ? self::LIMIT_DAYS - $age : null;
        $c['flag'] = !$open ? null : ($age > self::LIMIT_DAYS ? 'late' : ($age >= self::WARN_DAYS ? 'warn' : 'ok'));
        $value = (float)($c['value'] ?? 0);
        $c['needs_ewb'] = $open && $value >= Gst::EWAY_BILL_THRESHOLD && empty($c['ewb_no']);
        return $c;
    }

    public static function pendingByUnit(array $ids): array
    {
        if (!$ids) return [];
        $byChallan = [];
        foreach (Database::fetchAll("SELECT l.challan_id, l.uom, SUM(GREATEST(0,l.qty - l.consumed_qty - l.returned_qty - l.scrap_qty)) AS qty
            FROM jobwork_challan_lines l JOIN jobwork_challans c ON c.id = l.challan_id AND c.status <> 'cancelled'
            WHERE l.challan_id IN (" . Database::placeholders($ids) . ') GROUP BY l.challan_id, l.uom HAVING qty > 0.0004 ORDER BY l.uom', $ids) as $row) {
            $byChallan[(int)$row['challan_id']][] = ['qty' => (float)$row['qty'], 'uom' => $row['uom']];
        }
        return $byChallan;
    }

    /** Replace an unreceipted paper challan while retaining the original issue and its stock history. */
    public static function replace(Request $request, array $original, string $reason): int
    {
        $id = (int)$original['id'];
        if ($original['status'] !== 'issued' || Database::value('SELECT 1 FROM jobwork_challan_returns WHERE challan_id = ? LIMIT 1', [$id])) {
            throw AppException::businessRule('Only an issued challan with no returns or settlements can be voided and replaced.');
        }
        $uid = (int)$request->user['user_id'];
        $no = Sequence::next('jw_challan');
        $fields = array_intersect_key($original, array_flip([
            'work_order_id', 'wo_issue_id', 'unit_location_id', 'party_id', 'purpose', 'value',
            'source', 'supplier_id', 'grn_id', 'supplier_doc_no', 'supplier_doc_date',
            'notes', 'transporter', 'vehicle_no',
        ]));
        $replacement = Database::insert('jobwork_challans', $fields + ['challan_no' => $no, 'issue_date' => date('Y-m-d'), 'replaces_id' => $id, 'created_by' => $uid]);
        $oldLines = Database::fetchAll('SELECT wo_issue_id, grn_line_id, variant_id, description, hsn_code, qty, uom, rate, value, tax_rate, dispatch_location_id FROM jobwork_challan_lines WHERE challan_id = ? ORDER BY id', [$id]);
        Database::execute('UPDATE jobwork_challan_lines SET grn_line_id = NULL WHERE challan_id = ?', [$id]);
        foreach ($oldLines as $ol) {
            Database::insert('jobwork_challan_lines', ['challan_id' => $replacement] + $ol);
        }
        Database::execute('UPDATE wo_issues SET challan_id = ?, challan = IF(challan = ?, ?, challan) WHERE challan_id = ?', [$replacement, $original['challan_no'], $no, $id]);
        Database::execute('UPDATE wo_rework_events SET challan_id = ? WHERE challan_id = ?', [$replacement, $id]);
        Database::update('jobwork_challans', ['status' => 'cancelled', 'voided_at' => date('Y-m-d H:i:s'), 'voided_by' => $uid,
            'void_reason' => $reason, 'replacement_id' => $replacement], ['id' => $id]);
        Audit::log($request, 'jw_challan_voided', 'jobwork_challans', $id, ['status' => 'issued'],
            ['status' => 'cancelled', 'reason' => $reason, 'replacement_id' => $replacement, 'replacement_no' => $no]);
        return $replacement;
    }

    /** One challan in full: header, lines with pending, what came back, the job worker, the consignor. */
    public static function load(int $id): array
    {
        $c = Database::fetch(
            "SELECT c.*, p.name AS party_name, p.gstin AS party_gstin, w.wo_no, w.school_id, sc.name AS school_name, w.planned_pcs, w.metres_per_pc, it.name AS style_name, it.sku AS style_sku,
                    l.name AS unit_name, l.code AS unit_code, u.name AS created_by_name, vu.name AS voided_by_name,
                    src.name AS work_order_source, src.address AS work_order_source_address,
                    grn.grn_no, sup.name AS supplier_name,
                    replacement.challan_no AS replacement_no, prior.challan_no AS replaces_no,
                    (SELECT COALESCE(SUM(x.qty - x.consumed_qty - x.returned_qty - x.scrap_qty), 0) FROM jobwork_challan_lines x WHERE x.challan_id = c.id) AS pending_qty
               FROM jobwork_challans c JOIN parties p ON p.id = c.party_id JOIN work_orders w ON w.id = c.work_order_id JOIN items it ON it.id = w.output_item_id JOIN locations l ON l.id = c.unit_location_id
               LEFT JOIN schools sc ON sc.id = w.school_id LEFT JOIN users u ON u.user_id = c.created_by
               LEFT JOIN users vu ON vu.user_id = c.voided_by LEFT JOIN locations src ON src.id = w.fabric_source_location_id
               LEFT JOIN goods_receipts grn ON grn.id = c.grn_id LEFT JOIN parties sup ON sup.id = c.supplier_id
               LEFT JOIN jobwork_challans replacement ON replacement.id = c.replacement_id LEFT JOIN jobwork_challans prior ON prior.id = c.replaces_id
               WHERE c.id = ?", [$id]
        );
        if (!$c) throw AppException::notFound('Challan');
        $c = Cast::row($c, ['value', 'pending_qty', 'planned_pcs', 'metres_per_pc'], [], ['work_order_id', 'wo_issue_id', 'unit_location_id', 'party_id', 'school_id', 'supplier_id', 'grn_id', 'replacement_id', 'replaces_id', 'voided_by']);
        $c['source'] = ($c['source'] ?? '') !== '' ? $c['source'] : 'own_stock';
        if ($c['status'] === 'cancelled') $c['pending_qty'] = 0.0;
        $c['pending_by_uom'] = self::pendingByUnit([$id])[$id] ?? [];
        $c['lines'] = Cast::rows(Database::fetchAll(
            'SELECT l.*, src.name AS dispatch_name, src.address AS dispatch_address, (l.qty - l.consumed_qty - l.returned_qty - l.scrap_qty) AS pending
               FROM jobwork_challan_lines l LEFT JOIN wo_issues wi ON wi.id = l.wo_issue_id
               LEFT JOIN locations src ON src.id = COALESCE(l.dispatch_location_id, wi.from_location_id) WHERE l.challan_id = ? ORDER BY l.id', [$id]
        ), ['qty', 'rate', 'value', 'tax_rate', 'consumed_qty', 'returned_qty', 'scrap_qty', 'pending'], [], ['variant_id', 'grn_line_id']);
        foreach ($c['lines'] as &$l) {
            $l['pending'] = $c['status'] === 'cancelled' ? 0.0 : max(0.0, round($l['pending'], 3));
            $l['uqc'] = self::UQC[$l['uom']] ?? 'OTH';
            $l['reference_tax'] = $l['tax_rate'] === null ? null : round($l['value'] * $l['tax_rate'] / 100, 2);
        }
        unset($l);
        $c['returns'] = Cast::rows(Database::fetchAll(
            "SELECT r.*, rc.receipt_no, rc.return_challan_no, rc.return_challan_date, " . Stock::LABEL_SQL . " AS variant_label
               FROM jobwork_challan_returns r JOIN item_variants v ON v.id = r.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN wo_receipts rc ON rc.id = r.receipt_id
              WHERE r.challan_id = ? ORDER BY r.return_date, r.id", [$id]
        ), ['qty', 'value'], [], ['variant_id', 'line_id', 'receipt_id']);
        $c['finished_pcs'] = round(array_sum(array_map(fn($r) => $r['kind'] === 'finished' ? $r['qty'] : 0, $c['returns'])), 3);
        $c['standard_metres'] = $c['purpose'] === 'job_work' ? round($c['finished_pcs'] * $c['metres_per_pc'], 3) : null;
        $c['job_worker'] = self::partyBlock((int)$c['party_id']);
        $c['supplier'] = ($c['source'] === 'supplier_direct' && !empty($c['supplier_id'])) ? self::partyBlock((int)$c['supplier_id']) : null;
        $c['consignor'] = self::consignor();
        $c['dispatch_locations'] = $c['source'] === 'supplier_direct' ? [] : array_values(array_unique(array_map(
            fn($l) => implode(' · ', array_filter([$l['dispatch_name'], $l['dispatch_address']])),
            array_filter($c['lines'], fn($l) => $l['dispatch_name'] !== null))));
        if (!$c['dispatch_locations'] && $c['purpose'] === 'rework') {
            $c['dispatch_locations'] = Database::fetchColumn("SELECT DISTINCT CONCAT_WS(' · ', l.name, l.address)
                FROM wo_rework_events e JOIN locations l ON l.id = e.location_id WHERE e.challan_id = ? AND e.event = 'sent_back'", [$id]);
        }
        $c['can_void'] = $c['status'] === 'issued' && !$c['returns'] && $c['issue_date'] === date('Y-m-d');
        return self::decorate($c);
    }

    public static function partyBlock(int $partyId): array
    {
        $p = Database::fetch('SELECT id, name, gstin, pan, state_code, address, city, pin, mobile FROM parties WHERE id = ?', [$partyId]) ?: [];
        $state = Gst::stateOf($p['state_code'] ?? null, $p['gstin'] ?? null);
        return $p + ['state' => $state, 'state_label' => $state ? Gst::stateLabel($state) : null];
    }

    /** The principal: the business, as on its GST registration. */
    public static function consignor(): array
    {
        $legal = trim((string)Settings::get('business_legal_name', ''));
        $state = Gst::businessState();
        return [
            'name' => $legal !== '' ? $legal : (string)Settings::get('business_name', ''),
            'gstin' => (string)Settings::get('business_gstin', ''), 'address' => (string)Settings::get('business_address', ''),
            'phone' => (string)Settings::get('business_phone', ''), 'state' => $state, 'state_label' => Gst::stateLabel($state),
            'signatory' => (string)Settings::get('authorised_signatory', ''),
        ];
    }

    /**
     * ITC-04 for a period: table 4 (goods sent to job workers) and table 5A (goods received back against those challans).
     * @return array{from:string, to:string, table4: array, table5a: array, totals: array}
     */
    public static function itc04(string $from, string $to, ?int $partyId = null, ?array $units = null): array
    {
        $scope = '';
        $p4 = [$from, $to];
        if ($partyId) { $scope .= ' AND c.party_id = ?'; $p4[] = $partyId; }
        if ($units !== null) { $scope .= $units ? ' AND c.unit_location_id IN (' . Database::placeholders($units) . ')' : ' AND 1 = 0'; array_push($p4, ...$units); }
        $t4 = Database::fetchAll(
            "SELECT c.id AS challan_id, c.challan_no, c.issue_date, c.purpose, c.source, c.supplier_id, sup.name AS supplier_name,
                    c.grn_id, grn.grn_no, c.supplier_doc_no, c.supplier_doc_date,
                    p.name AS job_worker, p.gstin AS job_worker_gstin, p.state_code AS job_worker_state_code,
                    l.description, l.hsn_code, l.qty, l.uom, l.value AS taxable_value, l.id AS line_id, l.tax_rate, w.wo_no, c.ewb_no
               FROM jobwork_challan_lines l JOIN jobwork_challans c ON c.id = l.challan_id JOIN parties p ON p.id = c.party_id
               JOIN work_orders w ON w.id = c.work_order_id
               LEFT JOIN parties sup ON sup.id = c.supplier_id LEFT JOIN goods_receipts grn ON grn.id = c.grn_id
              WHERE c.issue_date BETWEEN ? AND ? AND c.status <> 'cancelled'$scope ORDER BY c.issue_date, c.id, l.id", $p4
        );
        foreach ($t4 as &$r) {
            $r['source'] = ($r['source'] ?? '') !== '' ? $r['source'] : 'own_stock';
            $r['sent_from'] = $r['source'] === 'supplier_direct'
                ? ('Supplier direct' . (!empty($r['supplier_name']) ? ': ' . $r['supplier_name'] : ''))
                : 'Our stock';
            $r['supplier_doc'] = !empty($r['supplier_doc_no'])
                ? trim($r['supplier_doc_no'] . (!empty($r['supplier_doc_date']) ? ' dated ' . $r['supplier_doc_date'] : ''))
                : null;
            $r['job_worker_state'] = Gst::stateOf($r['job_worker_state_code'], $r['job_worker_gstin']);
            $r['job_worker_state_label'] = $r['job_worker_state'] ? Gst::stateLabel($r['job_worker_state']) : null;
            $r['uqc'] = self::UQC[$r['uom']] ?? 'OTH';
            $r['goods_type'] = 'Inputs';
            unset($r['job_worker_state_code']);
        }
        unset($r);
        $p5 = [$from, $to];
        $scope5 = '';
        if ($partyId) { $scope5 .= ' AND c.party_id = ?'; $p5[] = $partyId; }
        if ($units !== null) { $scope5 .= $units ? ' AND c.unit_location_id IN (' . Database::placeholders($units) . ')' : ' AND 1 = 0'; array_push($p5, ...$units); }
        $t5 = Database::fetchAll(
            "SELECT r.id AS return_id, c.id AS challan_id, c.challan_no, c.issue_date AS challan_date, r.return_date, r.kind, p.name AS job_worker, p.gstin AS job_worker_gstin,
                    p.state_code AS job_worker_state_code, rc.receipt_no, rc.return_challan_no, rc.return_challan_date,
                    COALESCE(l.description, " . Stock::LABEL_SQL . ") AS description, r.hsn_code, r.qty, r.uom, r.value
               FROM jobwork_challan_returns r JOIN jobwork_challans c ON c.id = r.challan_id JOIN parties p ON p.id = c.party_id
               JOIN item_variants v ON v.id = r.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN jobwork_challan_lines l ON l.id = r.line_id LEFT JOIN wo_receipts rc ON rc.id = r.receipt_id
              WHERE r.return_date BETWEEN ? AND ? AND r.kind <> 'consumed' AND c.status <> 'cancelled'$scope5 ORDER BY r.return_date, c.id, r.id", $p5
        );
        $nature = ['finished' => 'Manufactured goods received back', 'returned' => 'Inputs returned unused', 'scrap' => 'Losses and wastage'];
        foreach ($t5 as &$r) {
            $r['nature'] = $nature[$r['kind']] ?? $r['kind'];
            $r['uqc'] = self::UQC[$r['uom']] ?? 'OTH';
            $r['job_worker_state'] = Gst::stateOf($r['job_worker_state_code'], $r['job_worker_gstin']);
            $r['loss_qty'] = $r['kind'] === 'scrap' ? (float)$r['qty'] : 0.0;
            $r['loss_uqc'] = $r['kind'] === 'scrap' ? $r['uqc'] : null;
            unset($r['job_worker_state_code']);
        }
        unset($r);
        $q = fn(array $rows, callable $f) => round(array_sum(array_map($f, $rows)), 2);
        return [
            'from' => $from, 'to' => $to,
            'table4' => Cast::rows($t4, ['qty', 'taxable_value', 'tax_rate'], [], ['challan_id', 'line_id', 'supplier_id', 'grn_id']),
            'table5a' => Cast::rows($t5, ['qty', 'value'], [], ['return_id', 'challan_id']),
            'totals' => [
                'table4_rows' => count($t4), 'table4_value' => $q($t4, fn($r) => (float)$r['taxable_value']),
                'table5a_rows' => count($t5), 'table5a_value' => $q($t5, fn($r) => (float)$r['value']),
                'challans' => count(array_unique(array_column($t4, 'challan_id'))), 'sent_value' => $q($t4, fn($r) => (float)$r['taxable_value']),
                'finished_value' => $q($t5, fn($r) => $r['kind'] === 'finished' ? (float)$r['value'] : 0),
                'returned_value' => $q($t5, fn($r) => $r['kind'] === 'returned' ? (float)$r['value'] : 0),
                'loss_value' => $q($t5, fn($r) => $r['kind'] === 'scrap' ? (float)$r['value'] : 0),
            ],
        ];
    }
}
