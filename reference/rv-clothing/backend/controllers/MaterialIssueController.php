<?php
declare(strict_types=1);

/**
 * IN-e Material issue — consumables a shop, an office or a unit uses up (bags, tags, thread, cartons, a sample
 * given away). One slip, one `material_issue` movement per lot taken; valued at the average cost of the day.
 * Cancelling a slip puts the stock back, as a new movement.
 */
class MaterialIssueController
{
    private const SORT = ['no' => 'm.issue_no', 'date' => 'm.issue_date', 'value' => 'm.total_value', 'location' => 'l.name'];

    // GET /stock/material-issues?status=&location_id=&from=&to=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', '');
        if (in_array($status, ['posted', 'cancelled'], true)) { $where .= ' AND m.status = ?'; $params[] = $status; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND m.location_id = ?'; $params[] = $loc; }
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$request->query('from', ''))) { $where .= ' AND m.issue_date >= ?'; $params[] = $request->query('from'); }
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$request->query('to', ''))) { $where .= ' AND m.issue_date <= ?'; $params[] = $request->query('to'); }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (m.issue_no LIKE ? OR m.purpose LIKE ? OR m.issued_to LIKE ? OR EXISTS (SELECT 1 FROM material_issue_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.issue_id = m.id AND (i.name LIKE ? OR v.variant_sku LIKE ?)))';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'm.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "m.id, m.issue_no, m.issue_date, m.location_id, l.name AS location_name, m.purpose, m.reason_code, rc.label AS reason_label, m.issued_to, m.total_value, m.status, m.created_at, u.name AS created_by_name,
             (SELECT GROUP_CONCAT(DISTINCT i.name SEPARATOR ', ') FROM material_issue_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.issue_id = m.id) AS items,
             (SELECT COUNT(*) FROM material_issue_lines x WHERE x.issue_id = m.id) AS line_count",
            'FROM material_issues m JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.user_id = m.created_by LEFT JOIN stock_reason_codes rc ON rc.code = m.reason_code' . $where,
            $params, self::SORT, 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['total_value'], [], ['location_id', 'line_count']), $pg);
    }

    // GET /stock/material-issues/{id}
    public function show(Request $request): void
    {
        Response::success(self::load($request, (int)$request->param('id')));
    }

    /** POST /stock/material-issues { location_id, issue_date?, purpose, reason_code?, issued_to?, lines:[{variant_id, lot_no?, qty}] } (Idempotency-Key required) */
    public function store(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $date = $in->date('issue_date', false, 'Issue date') ?? date('Y-m-d');
        $purpose = $in->str('purpose', true, 160, 'Purpose');
        $code = $in->str('reason_code', false, 30);
        $to = $in->str('issued_to', false, 80);
        $notes = $in->str('notes', false, 2000);
        $allocation = $in->str('allocation', false, 160);
        $rows = $in->rows('lines', true, 100, 'item');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item / SKU'), 'lot_no' => (string)($li->str('lot_no', false, 40) ?? ''), 'qty' => $li->qty('qty', true, false, 'Quantity')];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        if ($date > date('Y-m-d')) throw AppException::validation(['issue_date' => 'The issue date cannot be in the future']);
        Scope::assert($request, $loc);
        $location = Stock::location($loc);
        if (!(int)$location['tracks_stock']) throw AppException::validation(['location_id' => $location['name'] . ' does not hold stock']);
        if ($code !== null) StockController::assertReasonCode($code, 'out');

        Idempotency::run($request, 'stock.material_issue', function () use ($request, $loc, $date, $purpose, $code, $to, $notes, $allocation, $lines) {
            $uid = (int)$request->user['user_id'];
            $no = Sequence::next('material_issue');
            $id = Database::insert('material_issues', ['issue_no' => $no, 'location_id' => $loc, 'issue_date' => $date, 'purpose' => $purpose, 'reason_code' => $code, 'issued_to' => $to, 'notes' => $notes, 'allocation' => $allocation, 'created_by' => $uid]);
            $seen = [];
            $total = 0.0;
            $unpriced = false;
            $qtyByUnit = [];
            $isLoss = $purpose === 'wastage' || in_array($code, ['damage', 'theft_loss', 'obsolete', 'quality_reject'], true);
            foreach ($lines as $l) {
                $v = Stock::variant($l['variant_id']);
                if (!(int)$v['stock_tracked']) throw AppException::validation(['lines' => $v['label'] . ' is not kept in stock']);
                Stock::assertWholeUnits($v, $l['qty']);
                $key = $l['variant_id'] . '|' . $l['lot_no'];
                if (isset($seen[$key])) throw AppException::validation(['lines' => $v['label'] . ' is listed twice']);
                $seen[$key] = true;
                $cost = Valuation::bookUnitCost($l['variant_id'], $date < date('Y-m-d') ? $date : null);
                $unpriced = $unpriced || $cost === null;
                $qtyByUnit[$v['uom']] = ($qtyByUnit[$v['uom']] ?? 0) + $l['qty'];
                $value = round($l['qty'] * ($cost ?? 0.0), 2);
                $lineId = Database::insert('material_issue_lines', ['issue_id' => $id, 'variant_id' => $l['variant_id'], 'lot_no' => $l['lot_no'], 'qty' => $l['qty'], 'unit_cost' => $cost, 'value' => $value]);
                $picks = $l['lot_no'] !== '' ? [[$l['lot_no'], $l['qty']]] : Stock::pickLots($l['variant_id'], $loc, $l['qty']);
                foreach ($picks as [$lot, $q]) {
                    Stock::move($l['variant_id'], $loc, $lot, -$q, 'material_issue', 'material_issue', $id, $lineId, $uid, 'on_hand', $purpose, $cost);
                }
                $total += $value;
            }
            Stock::assertLossAuthorized($request, $isLoss && $unpriced ? null : $total,
                $isLoss && max($qtyByUnit) > Settings::num('adjustment_approval_qty', 50));
            Database::execute('UPDATE material_issues SET total_value = ? WHERE id = ?', [round($total, 2), $id]);
            Audit::log($request, 'material_issue', 'material_issues', $id, null, ['issue_no' => $no, 'lines' => count($lines), 'value' => round($total, 2),
                'cost_incomplete' => $unpriced, 'purpose' => $purpose, 'reason_code' => $code, 'allocation' => $allocation, 'notes' => $notes]);
            return [self::load($request, $id), "Material issue $no posted", 201];
        }, true);
    }

    // POST /stock/material-issues/{id}/cancel { reason }
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Idempotency::run($request, 'stock.material_issue.cancel', function () use ($request, $id, $reason) {
            $m = Database::fetch('SELECT * FROM material_issues WHERE id = ? FOR UPDATE', [$id]);
            if (!$m) throw AppException::notFound('Material issue');
            Scope::assert($request, (int)$m['location_id']);
            if ($m['status'] !== 'posted') throw AppException::invalidState('This slip is already cancelled.');
            $uid = (int)$request->user['user_id'];
            foreach (Database::fetchAll("SELECT * FROM stock_movements WHERE source_type = 'material_issue' AND source_id = ? AND bucket = 'on_hand' AND qty < 0", [$id]) as $mv) {
                Stock::move((int)$mv['variant_id'], (int)$mv['location_id'], $mv['lot_no'], -(float)$mv['qty'], 'material_issue', 'material_issue', $id, $mv['source_line_id'] === null ? null : (int)$mv['source_line_id'], $uid, 'on_hand', 'Cancelled: ' . $reason,
                    $mv['unit_cost'] === null ? null : (float)$mv['unit_cost']);
            }
            Database::execute("UPDATE material_issues SET status = 'cancelled', cancel_reason = ? WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'material_issue_cancelled', 'material_issues', $id, null, ['reason' => $reason]);
            return [self::load($request, $id), 'Slip cancelled — the stock is back'];
        }, true);
    }

    public static function load(Request $request, int $id): array
    {
        $m = Database::fetch(
            'SELECT m.*, l.name AS location_name, l.address AS location_address, l.phone AS location_phone, u.name AS created_by_name, rc.label AS reason_label
               FROM material_issues m JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.user_id = m.created_by LEFT JOIN stock_reason_codes rc ON rc.code = m.reason_code
              WHERE m.id = ?', [$id]);
        if (!$m) throw AppException::notFound('Material issue');
        Scope::assert($request, (int)$m['location_id']);
        $m = Cast::row($m, ['total_value'], [], ['location_id', 'created_by']);
        $m['lines'] = Cast::rows(Database::fetchAll(
            'SELECT x.*, v.variant_sku, v.size, i.name AS item_name, i.uom, i.hsn_code FROM material_issue_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
              WHERE x.issue_id = ? ORDER BY x.id', [$id]), ['qty', 'unit_cost', 'value'], [], ['variant_id']);
        return $m;
    }
}
