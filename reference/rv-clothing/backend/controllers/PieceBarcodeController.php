<?php
declare(strict_types=1);

/**
 * Thin HTTP controller for unique per-piece barcodes (`items.barcode_per_piece = 1`).
 * Domain & lifecycle logic lives in `backend/services/PieceBarcodes.php`;
 * print logging lives in `backend/services/LabelPrintLogger.php`.
 *
 *   GET  /piece-barcodes           list/filter codes
 *   GET  /piece-barcodes/lookup    inspect a single piece code + event history
 *   GET  /piece-barcodes/label-meta sticker metadata & server-encoded cost_code
 *   POST /piece-barcodes/generate  generate codes for a GRN, work card, or manual stock
 *   POST /piece-barcodes/printed   stamp printed_at & log print through LabelPrintLogger
 *   POST /piece-barcodes/{id}/void mark an in-stock or in-preparation piece code void
 */
final class PieceBarcodeController
{
    private const SORTABLE = ['id' => 'pb.id', 'code' => 'pb.code', 'status' => 'pb.status', 'created' => 'pb.created_at', 'created_at' => 'pb.created_at'];
    private const STATUSES = ['in_stock', 'preparation', 'in_transit', 'reserved', 'sold', 'quarantine', 'returned_to_supplier', 'lost', 'void'];

    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $locs = Scope::locations($request->user);
        if ($locs !== null) {
            if ($locs === []) {
                $where .= ' AND 1 = 0';
            } else {
                $ph = Database::placeholders($locs);
                $where .= " AND (pb.location_id IN ($ph) OR (pb.status = 'in_transit' AND st.to_location_id IN ($ph)))";
                array_push($params, ...$locs, ...$locs);
            }
        }
        if ($grnId = (int)$request->query('grn_id', 0)) { $where .= ' AND pb.grn_id = ?'; $params[] = $grnId; }
        if ($woId = (int)$request->query('wo_id', 0)) { $where .= ' AND pb.wo_id = ?'; $params[] = $woId; }
        if ($woReceiptId = (int)$request->query('wo_receipt_id', 0)) { $where .= ' AND pb.wo_receipt_id = ?'; $params[] = $woReceiptId; }
        if ($transferId = (int)$request->query('transfer_id', 0)) { $where .= ' AND pb.transfer_id = ?'; $params[] = $transferId; }
        if ($vid = (int)$request->query('variant_id', 0)) { $where .= ' AND pb.variant_id = ?'; $params[] = $vid; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND pb.location_id = ?'; $params[] = $loc; }
        if ($origLoc = (int)$request->query('origin_location_id', 0)) { $where .= ' AND pb.origin_location_id = ?'; $params[] = $origLoc; }
        $origin = trim((string)$request->query('origin', ''));
        if ($origin !== '') {
            if ($origin === 'grn') $where .= ' AND pb.grn_id IS NOT NULL';
            elseif ($origin === 'work_order' || $origin === 'job_work') $where .= ' AND pb.wo_id IS NOT NULL';
            elseif ($origin === 'manual') $where .= ' AND pb.grn_id IS NULL AND pb.wo_id IS NULL';
            elseif (ctype_digit($origin)) { $where .= ' AND pb.origin_location_id = ?'; $params[] = (int)$origin; }
        }
        $status = (string)$request->query('status', '');
        if (in_array($status, self::STATUSES, true)) { $where .= ' AND pb.status = ?'; $params[] = $status; }
        $unprinted = (string)$request->query('unprinted', '');
        if ($unprinted === '1' || $unprinted === 'true') $where .= ' AND pb.printed_at IS NULL';
        elseif ($unprinted === '0' || $unprinted === 'false') $where .= ' AND pb.printed_at IS NOT NULL';

        $fromCode = strtoupper(trim((string)$request->query('from_code', '')));
        $toCode = strtoupper(trim((string)$request->query('to_code', '')));
        $hasRange = $fromCode !== '' || $toCode !== '';
        if ($hasRange) {
            if ($fromCode === '' || $toCode === '') throw AppException::validation(['from_code' => 'Enter both From code and To code']);
            if (!preg_match('/^(.*?)(\d+)$/', $fromCode, $mf) || !preg_match('/^(.*?)(\d+)$/', $toCode, $mt)) {
                throw AppException::validation(['from_code' => 'Range codes must end in digits (e.g. 2G00001)']);
            }
            if ($mf[1] !== $mt[1]) throw AppException::validation(['to_code' => 'From code and To code must have the same prefix']);
            $startNum = (int)$mf[2];
            $endNum = (int)$mt[2];
            if ($startNum > $endNum) throw AppException::validation(['to_code' => 'To code must not be before From code']);
            $prefix = $mf[1];
            $charLen = mb_strlen($prefix, 'UTF-8');
            if ($charLen > 0) {
                $where .= " AND CHAR_LENGTH(pb.code) > ? AND UPPER(LEFT(pb.code, ?)) = ? AND SUBSTRING(pb.code, ?) REGEXP '^[0-9]+$' AND CAST(SUBSTRING(pb.code, ?) AS UNSIGNED) BETWEEN ? AND ?";
                array_push($params, $charLen, $charLen, $prefix, $charLen + 1, $charLen + 1, $startNum, $endNum);
            } else {
                $where .= " AND pb.code REGEXP '^[0-9]+$' AND CAST(pb.code AS UNSIGNED) BETWEEN ? AND ?";
                array_push($params, $startNum, $endNum);
            }
        }
        if (($search = trim((string)$request->query('search', ''))) !== '') {
            $where .= ' AND (pb.code LIKE ? OR v.variant_sku LIKE ? OR i.sku LIKE ? OR i.name LIKE ? OR i.short_name LIKE ? OR i.print_name LIKE ? OR wo.wo_no LIKE ? OR gr.grn_no LIKE ? OR st.transfer_no LIKE ? OR b.bill_no LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $from = PieceBarcodes::fromSql() . $where;
        [$rows, $pg] = ListQuery::run(
            $request,
            preg_replace('/^\s*SELECT\s+/i', '', PieceBarcodes::selectSql()),
            $from,
            $params,
            self::SORTABLE,
            $hasRange ? 'code' : 'created_at',
            $hasRange ? 'asc' : 'desc'
        );
        $summary = ['cost_code_enabled' => Barcodes::costCodeEnabled()];
        if (Barcodes::canViewCost($request->user)) {
            $summary['cost_code_letters'] = Barcodes::costCodeLetters();
        }
        Response::paginated(PieceBarcodes::castRows($rows, $request->user), $pg, 200, ['summary' => $summary]);
    }

    public function labelMeta(Request $request): void
    {
        $rawIds = trim((string)$request->query('variant_ids', ''));
        $ids = [];
        if ($rawIds !== '') {
            foreach (explode(',', $rawIds) as $part) {
                $vid = (int)trim($part);
                if ($vid > 0) $ids[$vid] = $vid;
            }
        }
        $ids = array_slice(array_values($ids), 0, 500);
        $grnId = (int)$request->query('grn_id', 0);

        $supplierCode = null;
        $designByVariant = [];
        if ($grnId > 0) {
            $grn = Database::fetch(
                'SELECT g.id, g.location_id, ' . PieceBarcodes::supplierShortExpr() . ' AS supplier_code
                   FROM goods_receipts g
                   JOIN parties sup ON sup.id = g.supplier_id
                  WHERE g.id = ?',
                [$grnId]
            );
            if ($grn) {
                Scope::assert($request, (int)$grn['location_id']);
                $supplierCode = $grn['supplier_code'] ?: null;
                foreach (Database::fetchAll(
                    "SELECT variant_id, MAX(design_no) AS design_no FROM goods_receipt_lines WHERE grn_id = ? AND design_no IS NOT NULL AND design_no <> '' GROUP BY variant_id",
                    [$grnId]
                ) as $gl) {
                    $designByVariant[(string)(int)$gl['variant_id']] = $gl['design_no'];
                }
            }
        }

        $canCost = Barcodes::canViewCost($request->user);
        $letters = Barcodes::costCodeLetters();
        $variants = [];
        if ($ids) {
            $rows = Database::fetchAll(
                "SELECT v.id AS variant_id, i.print_name, i.short_name, i.brand,
                        (SELECT gl.rate FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
                          WHERE gl.variant_id = v.id AND g.status <> 'cancelled'
                          ORDER BY g.receipt_date DESC, gl.id DESC LIMIT 1) AS last_cost
                   FROM item_variants v
                   JOIN items i ON i.id = v.item_id
                  WHERE v.id IN (" . Database::placeholders($ids) . ')',
                $ids
            );
            foreach ($rows as $r) {
                $vid = (string)(int)$r['variant_id'];
                $lastCost = $r['last_cost'] !== null ? (float)$r['last_cost'] : null;
                $entry = [
                    'print_name'    => $r['print_name'],
                    'short_name'    => $r['short_name'],
                    'brand'         => $r['brand'],
                    'cost_code'     => Barcodes::encodeCostCode($lastCost, $letters),
                    'design_no'     => $designByVariant[$vid] ?? null,
                    'supplier_code' => $supplierCode,
                ];
                if ($canCost) $entry['last_cost'] = $lastCost;
                $variants[$vid] = $entry;
            }
        }

        $payload = ['cost_code_enabled' => $letters !== '', 'variants' => (object)$variants];
        if ($canCost) $payload['cost_code_letters'] = $letters;
        Response::success($payload);
    }

    public function lookup(Request $request): void
    {
        $code = trim((string)$request->query('code', ''));
        if ($code === '') throw AppException::validation(['code' => 'Scan or enter a piece barcode']);
        $row = Database::fetch(PieceBarcodes::selectSql() . ' ' . PieceBarcodes::fromSql() . ' WHERE pb.code = ?', [$code]);
        if (!$row) throw AppException::notFound('Piece barcode');
        PieceBarcodes::assertAccessibleRow($request, $row);
        $out = PieceBarcodes::castRows([$row], $request->user)[0];
        $events = Database::fetchAll(
            'SELECT e.id, e.piece_barcode_id, e.event_type, e.from_status, e.to_status, e.from_location_id, e.to_location_id,
                    e.ref_type, e.ref_id, e.note, e.actor_id, e.created_at,
                    u.name AS actor_name, lf.name AS from_location_name, lt.name AS to_location_name
               FROM piece_barcode_events e
               LEFT JOIN users u ON u.user_id = e.actor_id
               LEFT JOIN locations lf ON lf.id = e.from_location_id
               LEFT JOIN locations lt ON lt.id = e.to_location_id
              WHERE e.piece_barcode_id = ?
              ORDER BY e.id DESC
              LIMIT 30',
            [(int)$row['id']]
        );
        $out['events'] = Cast::rows($events, [], [], ['id', 'piece_barcode_id', 'from_location_id', 'to_location_id', 'ref_id', 'actor_id']);
        Response::success($out);
    }

    public function generate(Request $request): void
    {
        $in = new Input($request->body());
        $grnId = $in->int('grn_id', false, 1);
        $woId = $in->int('wo_id', false, 1);
        $woReceiptId = $in->int('wo_receipt_id', false, 1);
        $variantId = $in->int('variant_id', false, 1);
        $locationId = $in->int('location_id', false, 1);
        $qty = $in->int('qty', false, 1, 500, 'Piece count');
        $cost = $in->money('cost', false, true);
        $saleRate = $in->money('sale_rate', false, true);
        $in->done();

        if ($grnId !== null) {
            $res = Database::transaction(fn() => PieceBarcodes::generateFromGrn($request, $grnId));
            $msg = $res['created'] > 0
                ? $res['created'] . ' piece code(s) generated for ' . $res['grn_no']
                : ($res['total'] > 0 ? 'All ' . $res['total'] . ' piece code(s) already generated for ' . $res['grn_no'] : 'No items on ' . $res['grn_no'] . ' have per-piece barcodes enabled');
            Response::success($res, $msg);
        }
        if ($woId !== null) {
            $res = Database::transaction(fn() => PieceBarcodes::generateFromWorkOrder($request, $woId, $woReceiptId));
            $msg = $res['created'] > 0
                ? $res['created'] . ' piece code(s) generated for ' . $res['wo_no']
                : ($res['total'] > 0 ? 'All ' . $res['total'] . ' piece code(s) already generated for ' . $res['wo_no'] : 'No items on ' . $res['wo_no'] . ' have per-piece barcodes enabled');
            Response::success($res, $msg);
        }
        if ($variantId === null || $locationId === null || $qty === null) {
            throw AppException::validation(['variant_id' => 'Give a goods receipt (grn_id), work card (wo_id) or variant_id, location_id and qty']);
        }
        $res = Database::transaction(fn() => PieceBarcodes::generateManual($request, $variantId, $locationId, $qty, $cost, $saleRate));
        Response::success($res, $res['created'] . ' piece code(s) generated', 201);
    }

    public function markPrinted(Request $request): void
    {
        $in = new Input($request->body());
        $codes = $in->raw('codes');
        $ids = $in->ids('ids');
        $reprint = $in->bool('reprint', false) ?? false;
        $reason = $in->str('reason', false, 255);
        $jobId = $in->int('job_id', false, 1);
        $printLocation = $in->int('location_id', false, 1);
        $copies = $in->int('copies_per_piece', false, 1, 5) ?? 1;
        $in->done();
        if ($printLocation !== null) Scope::assert($request, $printLocation);
        if ($jobId !== null) {
            $job = Database::fetch('SELECT print_location_id, goods_location_id FROM label_jobs WHERE id = ?', [$jobId]);
            if (!$job) throw AppException::notFound('Label job');
            Scope::assert($request, (int)$job['print_location_id']);
            Scope::assert($request, (int)$job['goods_location_id']);
        }

        $codeList = is_array($codes) ? array_values(array_unique(array_filter(array_map(fn($c) => trim((string)$c), $codes), fn($c) => $c !== ''))) : [];
        $idList = array_values(array_unique(array_filter(array_map('intval', $ids), fn($i) => $i > 0)));
        if (!$codeList && !$idList) Response::success(['updated' => 0, 'reprinted' => 0]);

        $cleanReason = $reason !== null ? trim($reason) : null;
        if ($reprint && ($cleanReason === null || $cleanReason === '')) {
            throw AppException::validation(['reason' => 'Give a reason when reprinting piece barcode labels']);
        }

        $out = Database::transaction(function () use ($request, $codeList, $idList, $reprint, $cleanReason, $jobId, $printLocation, $copies) {
            $conds = [];
            $params = [];
            if ($codeList) { $conds[] = 'pb.code IN (' . Database::placeholders($codeList) . ')'; array_push($params, ...$codeList); }
            if ($idList) { $conds[] = 'pb.id IN (' . Database::placeholders($idList) . ')'; array_push($params, ...$idList); }
            $rows = Database::fetchAll(
                'SELECT pb.*, st.to_location_id AS transfer_to_location_id
                   FROM piece_barcodes pb
                   LEFT JOIN stock_transfers st ON st.id = pb.transfer_id
                  WHERE ' . implode(' OR ', $conds) . '
                  FOR UPDATE',
                $params
            );
            if (!$rows) return ['updated' => 0, 'reprinted' => 0];
            $res = LabelPrintLogger::logPiecePrints($request, $rows, $printLocation, (bool)$reprint, $cleanReason, $jobId, $copies);
            return ['updated' => $res['updated'], 'reprinted' => $res['reprinted']];
        });
        Response::success($out);
    }

    public function voidPiece(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', false, 200);
        $in->done();
        $out = PieceBarcodes::voidById($request, $id, $reason);
        Response::success($out, 'Piece barcode voided');
    }
}
