<?php
declare(strict_types=1);

/** Read-only provenance of the current quarantine balance. Never posts or changes stock. */
class StockOnHoldController
{
    private const KINDS = ['awaiting_qc' => 'Awaiting QC', 'failed_qc' => 'Failed QC', 'returns' => 'Customer returns', 'seconds' => 'Seconds', 'transfer_damage' => 'Damaged in transit', 'other' => 'Other'];
    private const SORT = ['since' => 'h.since', 'since_date' => 'h.since', 'item' => 'h.label', 'location' => 'h.location_name', 'qty' => 'h.qty', 'kind' => 'h.kind_label', 'source' => 'h.source_no'];

    // GET /stock/on-hold?kind=&location_id=&variant_id=&search=&page=&per_page=&sort=&dir=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE b.quarantine > 0';
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND b.location_id = ?'; $params[] = $loc; }
        if ($vid = (int)$request->query('variant_id', 0)) { $where .= ' AND b.variant_id = ?'; $params[] = $vid; }
        $where .= Scope::sql($request->user, 'b.location_id', $params);
        $from = 'FROM (' . self::heldSql($where) . ') h WHERE 1 = 1';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $from .= ' AND (h.label LIKE ? OR h.variant_sku LIKE ? OR h.barcode LIKE ? OR h.lot_no LIKE ? OR h.location_name LIKE ? OR h.source_no LIKE ? OR h.supplier_name LIKE ?)';
            array_push($params, ...array_fill(0, 7, "%$search%"));
        }
        // Badges follow search, item and location, but not the selected kind or page.
        $counts = array_fill_keys(array_keys(self::KINDS), 0);
        foreach (Database::fetchAll('SELECT h.kind, COUNT(*) AS c ' . $from . ' GROUP BY h.kind', $params) as $c) $counts[$c['kind']] = (int)$c['c'];
        $counts['all'] = array_sum($counts);
        $kind = (string)$request->query('kind', 'all');
        if (isset(self::KINDS[$kind])) { $from .= ' AND h.kind = ?'; $params[] = $kind; }
        [$rows, $pg] = ListQuery::run($request, 'h.*', $from, $params, self::SORT, 'since', 'desc', '', null, 'h.id');
        Response::paginated(Cast::rows($rows, ['qty'], [], ['variant_id', 'location_id', 'source_id', 'receipt_id']), $pg, 200,
            ['summary' => ['counts' => $counts, 'total' => $counts['all']]]);
    }

    /**
     * Like PreparationController::originOf, consume the newest arrivals up to the balance. First cap each
     * document's arrivals by its CURRENT unresolved quantity: QC acceptance and a targeted supplier return
     * can remove an older receipt while a newer receipt of the same lot is still awaiting QC. Without that
     * cap the old rejected stock could be attributed to the newer pending line (or vice versa).
     * Windows keep allocation and pagination on the server, with one row per balance and kind. When several
     * documents share that row, its source is the newest contributing document; since is the oldest arrival.
     */
    private static function heldSql(string $where): string
    {
        return "WITH balances AS (
            SELECT b.variant_id, b.location_id, b.lot_no, b.quarantine, l.name AS location_name,
                   i.item_type, i.uom, v.variant_sku, v.barcode, " . Stock::LABEL_SQL . " AS label
              FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id
              JOIN locations l ON l.id = b.location_id $where
        ), arrivals AS (
            SELECT b.*, m.id AS movement_id, m.qty AS arrived, m.moved_at,
                   CASE WHEN gl.id IS NOT NULL AND g.status <> 'cancelled' AND gl.qc_status = 'pending' THEN 'awaiting_qc'
                        WHEN gl.id IS NOT NULL AND g.status <> 'cancelled' AND gl.qty_rejected > 0 THEN 'failed_qc'
                        WHEN sr.id IS NOT NULL AND sr.status = 'quarantined' THEN 'returns'
                        WHEN stl.id IS NOT NULL AND st.status <> 'cancelled' AND m.movement_type = 'transfer_loss' THEN 'transfer_damage'
                        WHEN w.id IS NOT NULL AND m.movement_type = 'wo_output' THEN 'seconds' ELSE 'other' END AS kind,
                   CASE WHEN gl.id IS NOT NULL THEN CONCAT('grn:', gl.id)
                        WHEN sr.id IS NOT NULL THEN CONCAT('return:', sr.id)
                        WHEN stl.id IS NOT NULL THEN CONCAT('transfer_line:', stl.id)
                        WHEN w.id IS NOT NULL AND m.movement_type = 'wo_output' THEN CONCAT('wo:', w.id)
                        ELSE CONCAT('move:', m.id) END AS origin_key,
                   CASE WHEN gl.id IS NOT NULL THEN IF(g.status = 'cancelled', 0,
                            GREATEST(0, IF(gl.qc_status = 'pending', gl.qty_received, gl.qty_rejected)
                              - COALESCE((SELECT SUM(rt.qty) FROM supplier_returns rt WHERE rt.grn_line_id = gl.id AND rt.from_bucket = 'rejected'), 0)))
                        WHEN sr.id IS NOT NULL THEN IF(sr.status = 'quarantined',
                            (SELECT COALESCE(SUM(rl.qty), 0) FROM sales_return_lines rl WHERE rl.return_id = sr.id AND rl.variant_id = m.variant_id), 0)
                        WHEN stl.id IS NOT NULL THEN GREATEST(0, stl.damaged_qty - stl.damaged_cleared_qty)
                        WHEN w.id IS NOT NULL AND m.movement_type = 'wo_output' THEN GREATEST(0, COALESCE(wl.seconds_qty - wl.seconds_cleared, 0))
                        ELSE m.qty END AS origin_left,
                   CASE WHEN gl.id IS NOT NULL THEN 'goods_receipt' WHEN sr.id IS NOT NULL THEN 'sales_return'
                        WHEN stl.id IS NOT NULL THEN 'stock_transfer'
                        WHEN w.id IS NOT NULL THEN 'work_order' ELSE m.source_type END AS source_type,
                   COALESCE(g.id, sr.id, st.id, w.id, m.source_id) AS source_id,
                   COALESCE(g.grn_no, sr.return_no, st.transfer_no, w.wo_no) AS source_no, p.name AS supplier_name, g.id AS receipt_id
              FROM balances b JOIN stock_movements m ON m.variant_id = b.variant_id AND m.location_id = b.location_id AND m.lot_no = b.lot_no
              LEFT JOIN goods_receipt_lines gl ON m.source_type = 'goods_receipt' AND gl.id = m.source_line_id AND gl.grn_id = m.source_id
              LEFT JOIN goods_receipts g ON g.id = gl.grn_id LEFT JOIN parties p ON p.id = g.supplier_id
              LEFT JOIN sales_returns sr ON m.source_type = 'sales_return' AND sr.id = m.source_id
              LEFT JOIN stock_transfers st ON m.source_type = 'stock_transfer' AND st.id = m.source_id
              LEFT JOIN stock_transfer_lines stl ON stl.transfer_id = st.id AND stl.id = m.source_line_id
              LEFT JOIN wo_receipts wr ON m.source_type = 'wo_receipt' AND wr.id = m.source_id
              LEFT JOIN work_orders w ON w.id = CASE WHEN m.source_type = 'work_order' THEN m.source_id ELSE wr.wo_id END
              LEFT JOIN work_order_lines wl ON wl.wo_id = w.id AND wl.variant_id = m.variant_id
             WHERE m.bucket = 'quarantine' AND m.qty > 0
        ), origin_windows AS (
            SELECT a.*, COALESCE(SUM(arrived) OVER (PARTITION BY variant_id, location_id, lot_no, origin_key ORDER BY movement_id DESC
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer_origin FROM arrivals a
        ), current_arrivals AS (
            SELECT a.*, LEAST(arrived, GREATEST(0, origin_left - newer_origin)) AS unresolved FROM origin_windows a
        ), balance_windows AS (
            SELECT a.*, COALESCE(SUM(unresolved) OVER (PARTITION BY variant_id, location_id, lot_no ORDER BY movement_id DESC
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer_balance FROM current_arrivals a
        ), allocated AS (
            SELECT a.*, LEAST(unresolved, GREATEST(0, quarantine - newer_balance)) AS held FROM balance_windows a
        ), contributions AS (
            SELECT variant_id, location_id, lot_no, location_name, item_type, uom, variant_sku, barcode, label,
                   movement_id, moved_at, kind, source_type, source_id, source_no, supplier_name, receipt_id, held
              FROM allocated WHERE held > 0
            UNION ALL
            SELECT b.variant_id, b.location_id, b.lot_no, b.location_name, b.item_type, b.uom, b.variant_sku, b.barcode, b.label,
                   0, NULL, 'other', NULL, NULL, NULL, NULL, NULL, b.quarantine - COALESCE(SUM(a.held), 0)
              FROM balances b LEFT JOIN allocated a ON a.variant_id = b.variant_id AND a.location_id = b.location_id AND a.lot_no = b.lot_no
             GROUP BY b.variant_id, b.location_id, b.lot_no, b.quarantine, b.location_name, b.item_type, b.uom, b.variant_sku, b.barcode, b.label
            HAVING b.quarantine - COALESCE(SUM(a.held), 0) > 0
        ), ranked AS (
            SELECT c.*, SUM(held) OVER (PARTITION BY variant_id, location_id, lot_no, kind) AS qty,
                   MIN(moved_at) OVER (PARTITION BY variant_id, location_id, lot_no, kind) AS since,
                   ROW_NUMBER() OVER (PARTITION BY variant_id, location_id, lot_no, kind ORDER BY movement_id DESC) AS arrival_rank
              FROM contributions c
        ) SELECT CONCAT(variant_id, ':', location_id, ':', lot_no, ':', kind) AS id,
                 variant_id, location_id, lot_no, location_name, item_type, uom, variant_sku, barcode, label, qty, kind,
                 CASE kind WHEN 'awaiting_qc' THEN 'Awaiting QC' WHEN 'failed_qc' THEN 'Failed QC' WHEN 'returns' THEN 'Customer returns'
                      WHEN 'seconds' THEN 'Seconds' WHEN 'transfer_damage' THEN 'Damaged in transit' ELSE 'Other' END AS kind_label,
                 since, source_type, source_id, source_no, supplier_name, receipt_id FROM ranked WHERE arrival_rank = 1";
    }
}
