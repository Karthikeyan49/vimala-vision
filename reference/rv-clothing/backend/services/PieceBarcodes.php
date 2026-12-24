<?php
declare(strict_types=1);

/**
 * Piece barcode domain & lifecycle service (BC-10 — extracted from PieceBarcodeController).
 *
 * Owns unique-piece generation (GRN, Work Card, manual stock), SQL projection/casting,
 * event history, access checks, and every cross-module lifecycle transition:
 * transfers, sales dispatches, POS sales/returns/voids, purchase returns, preparation,
 * work-card rework/seconds, and stock counts.
 */
final class PieceBarcodes
{
    private static ?bool $hasPartyShortName = null;

    public static function supplierShortExpr(): string
    {
        if (self::$hasPartyShortName === null) {
            self::$hasPartyShortName = (bool)Database::fetch("SHOW COLUMNS FROM parties LIKE 'short_name'");
        }
        $word = "NULLIF(SUBSTRING_INDEX(TRIM(sup.name), ' ', 1), '')";
        return self::$hasPartyShortName
            ? "COALESCE(NULLIF(TRIM(sup.short_name), ''), $word)"
            : $word;
    }

    public static function fromSql(): string
    {
        return 'FROM piece_barcodes pb
                JOIN item_variants v ON v.id = pb.variant_id
                JOIN items i ON i.id = pb.item_id
                JOIN locations l ON l.id = pb.location_id
                LEFT JOIN locations orig ON orig.id = pb.origin_location_id
                LEFT JOIN goods_receipts gr ON gr.id = pb.grn_id
                LEFT JOIN goods_receipt_lines grl ON grl.id = pb.grn_line_id
                LEFT JOIN parties sup ON sup.id = gr.supplier_id
                LEFT JOIN work_orders wo ON wo.id = pb.wo_id
                LEFT JOIN pos_bills b ON b.id = pb.bill_id
                LEFT JOIN stock_transfers st ON st.id = pb.transfer_id
                LEFT JOIN dispatches dsp ON dsp.id = pb.dispatch_id
                LEFT JOIN sales_returns sr ON sr.id = pb.sales_return_id
                LEFT JOIN purchase_returns pr ON pr.id = pb.purchase_return_id';
    }

    public static function selectSql(): string
    {
        return 'SELECT pb.id, pb.code, pb.variant_id, pb.item_id, pb.grn_id, pb.grn_line_id, pb.wo_id, pb.wo_receipt_id,
                       pb.location_id, pb.origin_location_id, pb.cost, pb.sale_rate, pb.status,
                       pb.bill_id, pb.bill_line_id, pb.transfer_id, pb.transfer_line_id,
                       pb.dispatch_id, pb.dispatch_line_id, pb.sales_return_id, pb.sales_return_line_id,
                       pb.purchase_return_id, pb.purchase_return_line_id, pb.void_reason,
                       pb.created_at, pb.printed_at, pb.printed_count,
                       COALESCE(pb.cost, grl.rate,
                           (SELECT gl2.rate FROM goods_receipt_lines gl2 JOIN goods_receipts g2 ON g2.id = gl2.grn_id
                             WHERE gl2.variant_id = pb.variant_id AND g2.status <> \'cancelled\'
                             ORDER BY g2.receipt_date DESC, gl2.id DESC LIMIT 1)
                       ) AS effective_cost,
                       CASE WHEN pb.grn_id IS NOT NULL THEN \'grn\' WHEN pb.wo_id IS NOT NULL THEN \'work_order\' ELSE \'manual\' END AS origin,
                       v.variant_sku, v.size, v.tier, v.colour,
                       i.sku, i.name AS item_name, i.print_name, i.short_name, i.uom, i.brand,
                       l.name AS location_name, orig.name AS origin_location_name,
                       gr.grn_no, grl.design_no, wo.wo_no,
                       sup.name AS supplier_name, ' . self::supplierShortExpr() . ' AS supplier_code,
                       b.bill_no, st.transfer_no, st.to_location_id AS transfer_to_location_id,
                       dsp.dispatch_no, sr.return_no AS sales_return_no, pr.return_no AS purchase_return_no';
    }

    public static function castRows(array $rows, ?array $user = null): array
    {
        $cast = Cast::rows(
            $rows,
            ['cost', 'effective_cost', 'sale_rate'],
            [],
            [
                'id', 'variant_id', 'item_id', 'grn_id', 'grn_line_id', 'wo_id', 'wo_receipt_id',
                'location_id', 'origin_location_id', 'bill_id', 'bill_line_id',
                'transfer_id', 'transfer_line_id', 'dispatch_id', 'dispatch_line_id',
                'sales_return_id', 'sales_return_line_id', 'purchase_return_id', 'purchase_return_line_id',
                'printed_count', 'transfer_to_location_id',
            ]
        );
        $canCost = Barcodes::canViewCost($user);
        $letters = Barcodes::costCodeLetters();
        foreach ($cast as &$r) {
            $effCost = $r['effective_cost'] ?? $r['cost'] ?? null;
            $r['cost_code'] = Barcodes::encodeCostCode($effCost !== null ? (float)$effCost : null, $letters);
            if (!$canCost) {
                unset($r['cost'], $r['effective_cost']);
            }
        }
        unset($r);
        return $cast;
    }

    public static function assertAccessibleRow(Request $request, array $row): void
    {
        $loc = (int)$row['location_id'];
        if (Scope::allows($request->user, $loc)) return;
        if (($row['status'] ?? '') === 'in_transit' && !empty($row['transfer_to_location_id']) && Scope::allows($request->user, (int)$row['transfer_to_location_id'])) {
            return;
        }
        Scope::assert($request, $loc);
    }

    public static function recordEvent(
        int $pbId,
        string $eventType,
        ?string $fromStatus,
        ?string $toStatus,
        ?int $fromLoc,
        ?int $toLoc,
        ?string $refType,
        ?int $refId,
        ?string $note,
        ?int $actorId
    ): void {
        Database::insert('piece_barcode_events', [
            'piece_barcode_id' => $pbId,
            'event_type' => $eventType,
            'from_status' => $fromStatus,
            'to_status' => $toStatus,
            'from_location_id' => $fromLoc,
            'to_location_id' => $toLoc,
            'ref_type' => $refType,
            'ref_id' => $refId,
            'note' => $note !== null ? mb_substr($note, 0, 255) : null,
            'actor_id' => $actorId,
        ]);
    }

    /** Parse either string[] or comma/newline delimited codes into deduplicated uppercase strings. */
    public static function parseCodes(mixed $raw): array
    {
        if ($raw === null || $raw === '') return [];
        $items = is_array($raw) ? $raw : (preg_split('/[\s,;]+/', (string)$raw) ?: []);
        $seen = [];
        $out = [];
        foreach ($items as $item) {
            $c = strtoupper(trim((string)$item));
            if ($c === '' || isset($seen[$c])) continue;
            $seen[$c] = true;
            $out[] = $c;
        }
        return $out;
    }

    public static function isPieceTracked(int $variantId): bool
    {
        return (bool)Database::value(
            "SELECT 1 FROM item_variants v JOIN items i ON i.id = v.item_id
              WHERE v.id = ? AND i.barcode_per_piece = 1 AND i.item_type <> 'fabric' LIMIT 1",
            [$variantId]
        );
    }

    /** Void an in-stock or in-preparation piece code (spoiled/damaged sticker). */
    public static function voidById(Request $request, int $id, ?string $reason): array
    {
        return Database::transaction(function () use ($request, $id, $reason) {
            $row = Database::fetch('SELECT * FROM piece_barcodes WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Piece barcode');
            Scope::assert($request, (int)$row['location_id']);
            if (!in_array($row['status'], ['in_stock', 'preparation'], true)) {
                throw AppException::invalidState('Only an in-stock or in-preparation piece code can be voided.');
            }
            Database::execute("UPDATE piece_barcodes SET status = 'void', void_reason = ? WHERE id = ?", [$reason, $id]);
            self::recordEvent($id, 'voided', $row['status'], 'void', (int)$row['location_id'], (int)$row['location_id'], 'piece_barcode', $id, $reason, (int)$request->user['user_id']);
            Audit::log($request, 'piece_barcode_voided', 'piece_barcodes', $id, ['status' => $row['status']], ['code' => $row['code'], 'reason' => $reason]);
            return ['id' => $id, 'status' => 'void', 'void_reason' => $reason];
        });
    }

    /**
     * One code per accepted piece of the receipt's "barcode for every piece" items that has none yet.
     */
    public static function generateFromGrn(Request $request, int $grnId): array
    {
        $grn = Database::fetch('SELECT * FROM goods_receipts WHERE id = ? FOR UPDATE', [$grnId]);
        if (!$grn) throw AppException::notFound('Goods receipt');
        $loc = (int)$grn['location_id'];
        Scope::assert($request, $loc);
        if (in_array($grn['status'], ['returned', 'cancelled'], true)) {
            throw AppException::businessRule('Goods receipt ' . $grn['grn_no'] . ' was returned/cancelled.');
        }
        $lines = Database::fetchAll(
            'SELECT grl.id, grl.variant_id, grl.qty_accepted, grl.rate, v.item_id, i.school_id, i.base_rate, i.barcode_per_piece, i.item_type
               FROM goods_receipt_lines grl
               JOIN item_variants v ON v.id = grl.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE grl.grn_id = ?
              ORDER BY grl.id',
            [$grnId]
        );
        if ($grn['status'] === 'pending_qc' && !array_filter($lines, fn($l) => (float)$l['qty_accepted'] > 0)) {
            throw AppException::businessRule('Pass QC on ' . $grn['grn_no'] . ' first so accepted piece quantities are known.');
        }

        $uid = (int)$request->user['user_id'];
        $created = 0;
        $existing = 0;
        foreach ($lines as $l) {
            if (!(int)$l['barcode_per_piece'] || $l['item_type'] === 'fabric') continue;
            $want = (int)floor((float)$l['qty_accepted'] + 0.0005);
            if ($want <= 0) continue;
            $have = (int)Database::value("SELECT COUNT(*) FROM piece_barcodes WHERE grn_line_id = ? AND status <> 'void'", [(int)$l['id']]);
            $existing += min($want, $have);
            $need = max(0, $want - $have);
            if ($need === 0) continue;

            $p = Pricing::resolve((int)$l['variant_id'], 'retail', $l['school_id'] ? (int)$l['school_id'] : null);
            $rate = $p['rate'] ?? ($l['base_rate'] !== null ? (float)$l['base_rate'] : null);
            $cost = $l['rate'] !== null ? (float)$l['rate'] : null;
            $preparation = self::unlabelledCodeCapacity((int)$l['variant_id'], $loc);
            for ($k = 0; $k < $need; $k++) {
                $status = $k < $preparation ? 'preparation' : 'in_stock';
                $pbId = Database::insert('piece_barcodes', [
                    'code' => self::nextUniqueCode(),
                    'variant_id' => (int)$l['variant_id'],
                    'item_id' => (int)$l['item_id'],
                    'grn_id' => $grnId,
                    'grn_line_id' => (int)$l['id'],
                    'location_id' => $loc,
                    'origin_location_id' => $loc,
                    'cost' => $cost,
                    'sale_rate' => $rate,
                    'status' => $status,
                    'created_by' => $uid,
                ]);
                self::recordEvent($pbId, 'generated', null, $status, null, $loc, 'goods_receipt', $grnId, 'Generated from ' . $grn['grn_no'], $uid);
                $created++;
            }
        }

        if ($created > 0) {
            Audit::log($request, 'piece_barcodes_generated', 'goods_receipts', $grnId, null, ['grn_no' => $grn['grn_no'], 'created' => $created]);
        }
        $rows = Database::fetchAll(
            self::selectSql() . ' ' . self::fromSql() . "
             WHERE pb.grn_id = ? AND pb.status <> 'void'
             ORDER BY pb.id",
            [$grnId]
        );
        return [
            'grn_id' => $grnId,
            'grn_no' => $grn['grn_no'],
            'created' => $created,
            'existing' => $existing,
            'total' => count($rows),
            'codes' => self::castRows($rows, $request->user),
        ];
    }

    /** Idempotently make missing codes for good pieces already received on a Work Card (or a specific receipt). */
    public static function generateFromWorkOrder(Request $request, int $woId, ?int $woReceiptId = null): array
    {
        $wo = Database::fetch('SELECT * FROM work_orders WHERE id = ? FOR UPDATE', [$woId]);
        if (!$wo) throw AppException::notFound('Work card');
        $loc = (int)$wo['receipt_location_id'];
        if ($wo['status'] === 'cancelled') {
            throw AppException::businessRule('Work card ' . $wo['wo_no'] . ' was cancelled.');
        }

        $outputSql = 'SELECT variant_id, good_qty FROM work_order_lines WHERE wo_id = ?';
        if ($woReceiptId !== null) {
            $rec = Database::fetch('SELECT * FROM wo_receipts WHERE id = ? AND wo_id = ?', [$woReceiptId, $woId]);
            if (!$rec) throw AppException::notFound('Work card receipt');
            $loc = (int)$rec['location_id'];
            $outputSql = 'SELECT variant_id, good_qty FROM wo_receipt_lines WHERE receipt_id = ?';
        }
        Scope::assert($request, $loc);

        $lines = Database::fetchAll(
            "SELECT wl.variant_id, SUM(wl.good_qty) AS good_qty, v.item_id, v.standard_cost, i.school_id, i.base_rate, i.barcode_per_piece, i.item_type
               FROM ($outputSql) wl
               JOIN item_variants v ON v.id = wl.variant_id
               JOIN items i ON i.id = v.item_id
              GROUP BY wl.variant_id, v.item_id, v.standard_cost, i.school_id, i.base_rate, i.barcode_per_piece, i.item_type
              ORDER BY wl.variant_id",
            [$woReceiptId ?? $woId]
        );
        $where = $woReceiptId !== null ? 'pb.wo_receipt_id = ?' : 'pb.wo_id = ?';
        $uid = (int)$request->user['user_id'];
        $created = 0;
        $existing = 0;
        foreach ($lines as $l) {
            if (!(int)$l['barcode_per_piece'] || $l['item_type'] === 'fabric') continue;
            $vid = (int)$l['variant_id'];
            $want = (int)floor((float)$l['good_qty'] + 0.0005);
            if ($want <= 0) continue;
            $have = (int)Database::value("SELECT COUNT(*) FROM piece_barcodes pb WHERE $where AND pb.variant_id = ?", [$woReceiptId ?? $woId, $vid]);
            $existing += min($want, $have);
            $need = max(0, $want - $have);
            if ($need === 0) continue;

            $p = Pricing::resolve($vid, 'retail', $l['school_id'] ? (int)$l['school_id'] : null);
            $rate = $p['rate'] ?? ($l['base_rate'] !== null ? (float)$l['base_rate'] : null);
            $cost = Valuation::outputUnitCost($vid, $woId);
            $preparation = self::unlabelledCodeCapacity($vid, $loc);
            for ($k = 0; $k < $need; $k++) {
                $status = $k < $preparation ? 'preparation' : 'in_stock';
                $pbId = Database::insert('piece_barcodes', [
                    'code' => self::nextUniqueCode(),
                    'variant_id' => $vid,
                    'item_id' => (int)$l['item_id'],
                    'wo_id' => $woId,
                    'wo_receipt_id' => $woReceiptId,
                    'location_id' => $loc,
                    'origin_location_id' => $loc,
                    'cost' => $cost,
                    'sale_rate' => $rate,
                    'status' => $status,
                    'created_by' => $uid,
                ]);
                self::recordEvent($pbId, 'generated', null, $status, null, $loc, 'work_order', $woId, 'Generated from ' . $wo['wo_no'], $uid);
                $created++;
            }
        }
        if ($created > 0) {
            Audit::log($request, 'piece_barcodes_generated', 'work_orders', $woId, null, ['wo_no' => $wo['wo_no'], 'wo_receipt_id' => $woReceiptId, 'created' => $created]);
        }
        $params = [$woReceiptId ?? $woId];
        $where .= Scope::sql($request->user, 'pb.location_id', $params);
        $rows = Database::fetchAll(
            self::selectSql() . ' ' . self::fromSql() . "
             WHERE $where AND pb.status <> 'void'
             ORDER BY pb.id",
            $params
        );
        return [
            'wo_id' => $woId,
            'wo_no' => $wo['wo_no'],
            'wo_receipt_id' => $woReceiptId,
            'created' => $created,
            'existing' => $existing,
            'total' => count($rows),
            'codes' => self::castRows($rows, $request->user),
        ];
    }

    /** Manual piece generation for un-barcoded stock at a location. */
    public static function generateManual(Request $request, int $variantId, int $locationId, int $qty, ?float $cost, ?float $saleRate): array
    {
        $v = Stock::variant($variantId);
        $item = Database::fetch('SELECT id, item_type, school_id, base_rate, barcode_per_piece FROM items WHERE id = ?', [(int)$v['item_id']]);
        if (!$item || $item['item_type'] === 'fabric' || !(int)$item['barcode_per_piece']) {
            throw AppException::validation(['variant_id' => 'Enable "A barcode for every piece" on this item first']);
        }
        $loc = Database::fetch('SELECT id, name FROM locations WHERE id = ? AND is_active = 1', [$locationId]);
        if (!$loc) throw AppException::validation(['location_id' => 'Location not found']);
        Scope::assert($request, $locationId);

        WoReservations::lockStock($variantId, $locationId);
        $stockQty = (float)Database::value(
            'SELECT COALESCE(SUM(on_hand + preparation), 0) FROM stock_balances WHERE variant_id = ? AND location_id = ?',
            [$variantId, $locationId]
        );
        $livePieces = (int)Database::value(
            "SELECT COUNT(*) FROM piece_barcodes WHERE variant_id = ? AND location_id = ? AND status IN ('in_stock', 'preparation')",
            [$variantId, $locationId]
        );
        $cap = max(0, (int)floor($stockQty + 0.0005) - $livePieces);
        if ($qty > $cap) {
            throw AppException::businessRule("Only $cap un-barcoded piece(s) are in stock at {$loc['name']} (stock " . Stock::fmt($stockQty) . ", live piece codes $livePieces). Receive or adjust stock first.");
        }

        $uid = (int)$request->user['user_id'];
        $preparation = self::unlabelledCodeCapacity($variantId, $locationId);
        $ids = self::registerLoosePieces($variantId, $item, $locationId, $qty, $preparation, $cost, $saleRate, $uid, 'manual', $variantId, 'Manual piece generation');
        Audit::log($request, 'piece_barcodes_generated', 'item_variants', $variantId, null, ['location_id' => $locationId, 'created' => $qty]);
        $rows = Database::fetchAll(
            self::selectSql() . ' ' . self::fromSql() . '
             WHERE pb.id IN (' . Database::placeholders($ids) . ')
             ORDER BY pb.id',
            $ids
        );
        return [
            'grn_id' => null,
            'location_id' => $locationId,
            'created' => $qty,
            'existing' => 0,
            'total' => count($rows),
            'codes' => self::castRows($rows, $request->user),
        ];
    }

    /** Register the uncoded part of a posted surplus. Preparation and quarantined pieces are outside the count. */
    public static function registerStockCountSurplus(int $countId, string $countNo, int $vid, int $loc, float $surplus, ?float $cost, int $uid): int
    {
        $item = Database::fetch(
            "SELECT i.id, i.school_id, i.base_rate FROM item_variants v JOIN items i ON i.id = v.item_id
              WHERE v.id = ? AND i.barcode_per_piece = 1 AND i.item_type <> 'fabric'", [$vid]
        );
        if (!$item) return 0;
        $balances = WoReservations::lockStock($vid, $loc);
        $onHand = (int)floor(array_sum(array_column($balances, 'on_hand')) + 0.0005);
        $coded = (int)Database::value(
            "SELECT COUNT(*) FROM piece_barcodes WHERE variant_id = ? AND location_id = ? AND status IN ('in_stock','reserved') FOR UPDATE",
            [$vid, $loc]
        );
        $qty = min((int)floor($surplus + 0.0005), $onHand - $coded);
        if ($qty <= 0) return 0;
        return count(self::registerLoosePieces($vid, $item, $loc, $qty, 0, $cost, null, $uid, 'stock_count', $countId, 'Stock count surplus ' . $countNo));
    }

    private static function registerLoosePieces(
        int $vid, array $item, int $loc, int $qty, int $preparation, ?float $cost, ?float $saleRate,
        int $uid, string $source, int $refId, string $note
    ): array {
        if ($saleRate === null) {
            $p = Pricing::resolve($vid, 'retail', $item['school_id'] ? (int)$item['school_id'] : null);
            $saleRate = $p['rate'] ?? ($item['base_rate'] !== null ? (float)$item['base_rate'] : null);
        }
        $cost ??= Valuation::bookUnitCost($vid);
        $ids = [];
        for ($k = 0; $k < $qty; $k++) {
            $status = $k < $preparation ? 'preparation' : 'in_stock';
            $id = Database::insert('piece_barcodes', [
                'code' => self::nextUniqueCode(), 'variant_id' => $vid, 'item_id' => (int)$item['id'],
                'location_id' => $loc, 'origin_location_id' => $loc, 'cost' => $cost, 'sale_rate' => $saleRate,
                'status' => $status, 'created_by' => $uid,
            ]);
            self::recordEvent($id, 'generated', null, $status, null, $loc, $source, $refId, $note, $uid);
            $ids[] = $id;
        }
        return $ids;
    }

    /**
     * Codes for the good pieces of "barcode for every piece" items coming back from a job worker.
     */
    public static function generateForJobWork(Request $request, int $woId, ?int $woReceiptId, int $locationId, array $goods): int
    {
        $uid = (int)$request->user['user_id'];
        $created = 0;
        foreach ($goods as $vid => $qty) {
            $n = (int)floor((float)$qty + 0.0005);
            if ($n <= 0) continue;
            $v = Database::fetch(
                'SELECT v.id, v.item_id, v.standard_cost, i.school_id, i.base_rate, i.barcode_per_piece, i.item_type
                   FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [(int)$vid]);
            if (!$v || !(int)$v['barcode_per_piece'] || $v['item_type'] === 'fabric') continue;
            $p = Pricing::resolve((int)$vid, 'retail', $v['school_id'] ? (int)$v['school_id'] : null);
            $rate = $p['rate'] ?? ($v['base_rate'] !== null ? (float)$v['base_rate'] : null);
            $unitCost = Valuation::outputUnitCost((int)$vid, $woId);
            $preparation = self::unlabelledCodeCapacity((int)$vid, $locationId);
            for ($k = 0; $k < $n; $k++) {
                $status = $k < $preparation ? 'preparation' : 'in_stock';
                $pbId = Database::insert('piece_barcodes', [
                    'code' => self::nextUniqueCode(), 'variant_id' => (int)$vid, 'item_id' => (int)$v['item_id'],
                    'wo_id' => $woId, 'wo_receipt_id' => $woReceiptId, 'location_id' => $locationId, 'origin_location_id' => $locationId,
                    'cost' => $unitCost, 'sale_rate' => $rate,
                    'status' => $status, 'created_by' => $uid,
                ]);
                self::recordEvent($pbId, 'generated', null, $status, null, $locationId, 'work_order', $woId, $woReceiptId ? 'Work card receipt' : 'Work card rework receipt', $uid);
                $created++;
            }
        }
        if ($created > 0) Audit::log($request, 'piece_barcodes_generated', 'work_orders', $woId, null, ['created' => $created, 'wo_receipt_id' => $woReceiptId]);
        return $created;
    }

    private static function unlabelledCodeCapacity(int $variantId, int $locationId): int
    {
        $balance = (float)Database::value('SELECT COALESCE(SUM(preparation), 0) FROM stock_balances WHERE variant_id = ? AND location_id = ?', [$variantId, $locationId]);
        $coded = (int)Database::value("SELECT COUNT(*) FROM piece_barcodes WHERE variant_id = ? AND location_id = ? AND status = 'preparation'", [$variantId, $locationId]);
        return max(0, (int)floor($balance + 0.0005) - $coded);
    }

    /** Release only the locked piece IDs selected from the checked job's print log. */
    public static function markPrepared(array $ids, int $locationId, int $preparationId, int $userId): void
    {
        foreach ($ids as $id) {
            Database::execute("UPDATE piece_barcodes SET status = 'in_stock' WHERE id = ?", [$id]);
            self::recordEvent($id, 'preparation_ready', 'preparation', 'in_stock', $locationId, $locationId, 'stock_prep', $preparationId, null, $userId);
        }
    }

    private static function nextUniqueCode(): string
    {
        for ($i = 0; $i < 20; $i++) {
            $code = Sequence::next('piece_barcode');
            if (!Barcodes::taken($code)) return $code;
        }
        throw new AppException('Could not allocate a unique piece barcode', 500, 'server_error');
    }

    /** Lock explicit piece codes in order and reject missing codes cleanly. @return array<int, array<string, mixed>> */
    private static function lockExplicitCodes(array $codes, int $expectedQty, string $context): array
    {
        $codes = self::parseCodes($codes);
        if (count($codes) !== $expectedQty) {
            throw AppException::validation([
                'piece_codes' => "$context requires $expectedQty unique piece barcode(s), got " . count($codes) . '.',
            ]);
        }
        $rows = Database::fetchAll(
            'SELECT * FROM piece_barcodes WHERE code IN (' . Database::placeholders($codes) . ') FOR UPDATE',
            $codes
        );
        $byCode = [];
        foreach ($rows as $r) $byCode[strtoupper($r['code'])] = $r;
        $ordered = [];
        foreach ($codes as $c) {
            if (!isset($byCode[$c])) {
                throw AppException::validation(['piece_codes' => "Piece barcode $c does not exist."]);
            }
            $ordered[] = $byCode[$c];
        }
        return $ordered;
    }

    /** Move piece barcodes in_stock -> in_transit on transfer dispatch. */
    public static function dispatchForTransfer(
        Request $request,
        int $transferId,
        int $transferLineId,
        int $variantId,
        int $fromLoc,
        float $qty,
        array $pieceCodes = [],
        bool $bulkAssign = false
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $uid = (int)$request->user['user_id'];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Transfer dispatch');
            foreach ($rows as $r) {
                if ((int)$r['variant_id'] !== $variantId) {
                    throw AppException::validation(['piece_codes' => "Piece {$r['code']} is for a different item variant."]);
                }
                if ((int)$r['location_id'] !== $fromLoc || $r['status'] !== 'in_stock') {
                    throw AppException::businessRule("Piece {$r['code']} is not in stock at the dispatch location (status: {$r['status']}).");
                }
            }
        } else {
            if (!self::isPieceTracked($variantId)) return [];
            if (!$bulkAssign || Database::value('SELECT type FROM locations WHERE id = ?', [$fromLoc]) !== 'warehouse') {
                throw AppException::validation(['piece_codes' => 'Scan the piece barcodes for dispatch.']);
            }
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes
                  WHERE variant_id = ? AND location_id = ? AND status = 'in_stock'
                  ORDER BY created_at ASC, id ASC LIMIT $need FOR UPDATE",
                [$variantId, $fromLoc]
            );
            if (count($rows) !== $need) {
                throw AppException::businessRule('There are not enough eligible piece barcodes at the dispatch location.');
            }
        }
        $moved = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute(
                "UPDATE piece_barcodes SET status = 'in_transit', transfer_id = ?, transfer_line_id = ? WHERE id = ?",
                [$transferId, $transferLineId, $id]
            );
            self::recordEvent($id, 'transfer_dispatched', $r['status'], 'in_transit', $fromLoc, $fromLoc, 'stock_transfer', $transferId, $codes === [] ? 'Warehouse bulk assignment: oldest eligible piece' : 'Dispatched on transfer', $uid);
            $moved[] = $r['code'];
        }
        return $moved;
    }

    /** Receive piece barcodes from in_transit -> in_stock (destination) and/or quarantine (damaged). */
    public static function receiveForTransfer(
        Request $request,
        int $transferId,
        int $transferLineId,
        int $variantId,
        int $fromLoc,
        int $toLoc,
        float $goodQty,
        float $damagedQty,
        array $goodCodes = [],
        array $damagedCodes = []
    ): array {
        $needGood = (int)floor($goodQty + 0.0005);
        $needDmg = (int)floor($damagedQty + 0.0005);
        $uid = (int)$request->user['user_id'];
        $gCodes = self::parseCodes($goodCodes);
        $dCodes = self::parseCodes($damagedCodes);
        if (array_intersect($gCodes, $dCodes) !== []) {
            throw AppException::validation(['piece_codes' => 'A piece barcode cannot be both received and damaged.']);
        }
        $hasIdentities = ($needGood > 0 || $needDmg > 0) && Database::value(
            "SELECT 1 FROM piece_barcodes WHERE transfer_id = ? AND transfer_line_id = ? AND status = 'in_transit' LIMIT 1",
            [$transferId, $transferLineId]
        );
        if ($hasIdentities && (($needGood > 0 && $gCodes === []) || ($needDmg > 0 && $dCodes === []))) {
            throw AppException::validation(['piece_codes' => 'Scan the exact received and damaged piece barcodes.']);
        }

        $usedIds = [];
        $out = ['received' => [], 'damaged' => []];
        if ($needGood > 0) {
            if ($gCodes !== []) {
                $rows = self::lockExplicitCodes($gCodes, $needGood, 'Transfer receive');
                foreach ($rows as $r) {
                    if ((int)$r['transfer_line_id'] !== $transferLineId || (int)$r['variant_id'] !== $variantId || $r['status'] !== 'in_transit') {
                        throw AppException::businessRule("Piece {$r['code']} is not in transit on this transfer line.");
                    }
                }
            } else {
                $rows = Database::fetchAll(
                    "SELECT * FROM piece_barcodes
                      WHERE transfer_line_id = ? AND variant_id = ? AND status = 'in_transit'
                      ORDER BY id ASC LIMIT $needGood FOR UPDATE",
                    [$transferLineId, $variantId]
                );
            }
            foreach ($rows as $r) {
                $id = (int)$r['id'];
                $usedIds[] = $id;
                Database::execute(
                    "UPDATE piece_barcodes SET status = 'in_stock', location_id = ? WHERE id = ?",
                    [$toLoc, $id]
                );
                self::recordEvent($id, 'transfer_received', 'in_transit', 'in_stock', $fromLoc, $toLoc, 'stock_transfer', $transferId, 'Received at destination', $uid);
                $out['received'][] = $r['code'];
            }
        }
        if ($needDmg > 0) {
            if ($dCodes !== []) {
                $rows = self::lockExplicitCodes($dCodes, $needDmg, 'Transfer damaged receive');
                foreach ($rows as $r) {
                    if ((int)$r['transfer_line_id'] !== $transferLineId || (int)$r['variant_id'] !== $variantId || $r['status'] !== 'in_transit') {
                        throw AppException::businessRule("Piece {$r['code']} is not in transit on this transfer line.");
                    }
                }
            } else {
                $excl = $usedIds ? ' AND id NOT IN (' . Database::placeholders($usedIds) . ')' : '';
                $params = [$transferLineId, $variantId, ...$usedIds];
                $rows = Database::fetchAll(
                    "SELECT * FROM piece_barcodes
                      WHERE transfer_line_id = ? AND variant_id = ? AND status = 'in_transit' $excl
                      ORDER BY id ASC LIMIT $needDmg FOR UPDATE",
                    $params
                );
            }
            foreach ($rows as $r) {
                $id = (int)$r['id'];
                Database::execute(
                    "UPDATE piece_barcodes SET status = 'quarantine', location_id = ? WHERE id = ?",
                    [$toLoc, $id]
                );
                self::recordEvent($id, 'transfer_damaged', 'in_transit', 'quarantine', $fromLoc, $toLoc, 'stock_transfer', $transferId, 'Damaged in transit (quarantined)', $uid);
                $out['damaged'][] = $r['code'];
            }
        }
        return $out;
    }

    /** Mark remaining in-transit piece barcodes lost when transit shortage is resolved. */
    public static function resolveLostForTransfer(
        int $transferId,
        int $transferLineId,
        int $fromLoc,
        float $lostQty,
        array $pieceCodes = [],
        ?string $note = null,
        ?int $actorId = null
    ): array {
        $need = (int)floor($lostQty + 0.0005);
        if ($need <= 0) return [];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Transit loss resolution');
            foreach ($rows as $r) {
                if ((int)$r['transfer_line_id'] !== $transferLineId || $r['status'] !== 'in_transit') {
                    throw AppException::businessRule("Piece {$r['code']} is not in transit on this transfer line.");
                }
            }
        } else {
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes WHERE transfer_line_id = ? AND status = 'in_transit' ORDER BY id ASC LIMIT $need FOR UPDATE",
                [$transferLineId]
            );
        }
        $lost = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute("UPDATE piece_barcodes SET status = 'lost' WHERE id = ?", [$id]);
            self::recordEvent($id, 'transfer_lost', 'in_transit', 'lost', $fromLoc, $fromLoc, 'stock_transfer', $transferId, $note ?? 'Lost in transit', $actorId);
            $lost[] = $r['code'];
        }
        return $lost;
    }

    /** Return in-transit piece barcodes back to source location stock. */
    public static function returnToSourceForTransfer(
        int $transferId,
        int $transferLineId,
        int $fromLoc,
        float $qty,
        array $pieceCodes = [],
        ?string $note = null,
        ?int $actorId = null
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Return to source');
            foreach ($rows as $r) {
                if ((int)$r['transfer_line_id'] !== $transferLineId || $r['status'] !== 'in_transit') {
                    throw AppException::businessRule("Piece {$r['code']} cannot be returned to source from status {$r['status']}.");
                }
            }
        } else {
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes WHERE transfer_line_id = ? AND status = 'in_transit' ORDER BY id ASC LIMIT $need FOR UPDATE",
                [$transferLineId]
            );
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            $prevLoc = (int)$r['location_id'];
            Database::execute(
                "UPDATE piece_barcodes SET status = 'in_stock', location_id = ?, transfer_id = NULL, transfer_line_id = NULL WHERE id = ?",
                [$fromLoc, $id]
            );
            self::recordEvent($id, 'transfer_returned', $r['status'], 'in_stock', $prevLoc, $fromLoc, 'stock_transfer', $transferId, $note ?? 'Returned to source', $actorId);
            $out[] = $r['code'];
        }
        return $out;
    }

    /** Dispose quarantined damaged-in-transit pieces (restock | write_off | return_to_source). */
    public static function disposeQuarantinedForTransfer(
        int $transferId,
        int $transferLineId,
        int $quarantineLoc,
        int $sourceLoc,
        string $action,
        float $qty,
        array $pieceCodes = [],
        ?string $reason = null,
        ?int $actorId = null,
        ?int $returnTransferId = null,
        ?int $returnLineId = null
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Damaged stock disposition');
            foreach ($rows as $r) {
                if ((int)$r['transfer_line_id'] !== $transferLineId || (int)$r['location_id'] !== $quarantineLoc || $r['status'] !== 'quarantine') {
                    throw AppException::businessRule("Piece {$r['code']} is not in transit damage quarantine for this line.");
                }
            }
        } else {
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes WHERE transfer_line_id = ? AND location_id = ? AND status = 'quarantine' ORDER BY id ASC LIMIT $need FOR UPDATE",
                [$transferLineId, $quarantineLoc]
            );
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            if ($action === 'restock') {
                Database::execute("UPDATE piece_barcodes SET status = 'in_stock', location_id = ? WHERE id = ?", [$quarantineLoc, $id]);
                self::recordEvent($id, 'transfer_damage_restocked', 'quarantine', 'in_stock', $quarantineLoc, $quarantineLoc, 'stock_transfer', $transferId, $reason ?? 'Restocked after quarantine', $actorId);
            } elseif ($action === 'return_to_source') {
                Database::execute('UPDATE piece_barcodes SET location_id = ?, transfer_id = ?, transfer_line_id = ? WHERE id = ?', [$sourceLoc, $returnTransferId, $returnLineId, $id]);
                self::recordEvent($id, 'transfer_damage_returned', 'quarantine', 'quarantine', $quarantineLoc, $sourceLoc, 'stock_transfer', $transferId, $reason, $actorId);
            } else {
                Database::execute("UPDATE piece_barcodes SET status = 'void', void_reason = ? WHERE id = ?", [$reason ?? 'Damaged in transit write-off', $id]);
                self::recordEvent($id, 'transfer_damage_written_off', 'quarantine', 'void', $quarantineLoc, $quarantineLoc, 'stock_transfer', $transferId, $reason ?? 'Damaged in transit write-off', $actorId);
            }
            $out[] = $r['code'];
        }
        return $out;
    }

    /** Check and void piece barcodes created by a GRN when that GRN is cancelled. */
    public static function voidForGrnCancel(Request $request, int $grnId, int $grnLocationId, ?string $reason = null): int
    {
        $rows = Database::fetchAll("SELECT * FROM piece_barcodes WHERE grn_id = ? AND status <> 'void' FOR UPDATE", [$grnId]);
        if (!$rows) return 0;
        foreach ($rows as $r) {
            if (!in_array($r['status'], ['in_stock', 'preparation'], true) || (int)$r['location_id'] !== $grnLocationId) {
                throw AppException::businessRule("Cannot cancel GRN: piece {$r['code']} is {$r['status']} (or moved away from receiving store).");
            }
        }
        $uid = (int)$request->user['user_id'];
        $note = $reason ?? 'GRN cancelled';
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute("UPDATE piece_barcodes SET status = 'void', void_reason = ? WHERE id = ?", [$note, $id]);
            self::recordEvent($id, 'grn_cancelled', $r['status'], 'void', (int)$r['location_id'], (int)$r['location_id'], 'goods_receipt', $grnId, $note, $uid);
        }
        return count($rows);
    }

    /** Mark piece barcodes returned_to_supplier when a purchase return is dispatched. */
    public static function returnToSupplier(
        Request $request,
        int $purchaseReturnId,
        int $purchaseReturnLineId,
        int $variantId,
        int $locationId,
        ?int $grnLineId,
        float $qty,
        array $pieceCodes = [],
        ?string $reason = null,
        ?array $vendorStock = null
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $uid = (int)$request->user['user_id'];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Purchase return');
            foreach ($rows as $r) {
                if ((int)$r['variant_id'] !== $variantId) {
                    throw AppException::validation(['piece_codes' => "Piece {$r['code']} is for a different variant."]);
                }
                $allowedStatuses = $vendorStock ? [$vendorStock['status']] : ['in_stock', 'quarantine'];
                if ((int)$r['location_id'] !== $locationId || !in_array($r['status'], $allowedStatuses, true)) {
                    throw AppException::businessRule("Piece {$r['code']} is not eligible for supplier return at this location (status: {$r['status']}).");
                }
                if ($vendorStock && !Database::value(
                    "SELECT 1 FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
                      WHERE gl.id = ? AND g.supplier_id = ? AND gl.lot_no = ? AND g.status <> 'cancelled'",
                    [$r['grn_line_id'], $vendorStock['supplier_id'], $vendorStock['lot_no']]
                )) {
                    throw AppException::businessRule("Piece {$r['code']} does not come from this supplier and lot.");
                }
            }
        } elseif ($vendorStock) {
            if (!self::isPieceTracked($variantId)) return [];
            $rows = Database::fetchAll(
                "SELECT p.* FROM piece_barcodes p
                  JOIN goods_receipt_lines gl ON gl.id = p.grn_line_id
                  JOIN goods_receipts g ON g.id = gl.grn_id
                 WHERE p.variant_id = ? AND p.location_id = ? AND p.status = ?
                   AND g.supplier_id = ? AND gl.lot_no = ? AND g.status <> 'cancelled'
                 ORDER BY p.id LIMIT $need FOR UPDATE",
                [$variantId, $locationId, $vendorStock['status'], $vendorStock['supplier_id'], $vendorStock['lot_no']]
            );
        } else {
            if (!self::isPieceTracked($variantId)) return [];
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes
                  WHERE variant_id = ? AND location_id = ? AND status IN ('in_stock', 'quarantine')
                  ORDER BY (grn_line_id = ?) DESC, id ASC LIMIT $need FOR UPDATE",
                [$variantId, $locationId, $grnLineId ?? 0]
            );
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute(
                "UPDATE piece_barcodes SET status = 'returned_to_supplier', purchase_return_id = ?, purchase_return_line_id = ? WHERE id = ?",
                [$purchaseReturnId, $purchaseReturnLineId, $id]
            );
            self::recordEvent($id, 'returned_to_supplier', $r['status'], 'returned_to_supplier', $locationId, $locationId, 'purchase_return', $purchaseReturnId, $reason ?? 'Dispatched to supplier', $uid);
            $out[] = $r['code'];
        }
        return $out;
    }

    /** Void piece barcodes when stock sitting in preparation is written off before labelling. */
    public static function voidForPreparationWriteOff(
        Request $request,
        int $variantId,
        int $locationId,
        float $qty,
        array $pieceCodes = [],
        ?string $reason = null
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $uid = (int)$request->user['user_id'];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Preparation write-off');
            foreach ($rows as $r) {
                if ((int)$r['variant_id'] !== $variantId || (int)$r['location_id'] !== $locationId || $r['status'] !== 'preparation') {
                    throw AppException::businessRule("Piece {$r['code']} is not available at this location to write off.");
                }
            }
        } else {
            if (!self::isPieceTracked($variantId)) return [];
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes
                  WHERE variant_id = ? AND location_id = ? AND status = 'preparation'
                  ORDER BY id ASC LIMIT $need FOR UPDATE",
                [$variantId, $locationId]
            );
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute("UPDATE piece_barcodes SET status = 'void', void_reason = ? WHERE id = ?", [$reason ?? 'Preparation write-off', $id]);
            self::recordEvent($id, 'prep_write_off', $r['status'], 'void', $locationId, $locationId, 'stock_preparation', $variantId, $reason ?? 'Preparation write-off', $uid);
            $out[] = $r['code'];
        }
        return $out;
    }

    /** Assign piece barcodes on Sales Order dispatch packing (explicit scanned codes or FIFO oldest D-02). */
    public static function dispatchForSalesOrder(
        Request $request,
        int $dispatchId,
        int $dispatchLineId,
        int $variantId,
        int $locationId,
        float $qty,
        array $pieceCodes = [],
        bool $assignOldest = true
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $uid = (int)$request->user['user_id'];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Sales dispatch');
            foreach ($rows as $r) {
                if ((int)$r['variant_id'] !== $variantId || (int)$r['location_id'] !== $locationId || !in_array($r['status'], ['in_stock', 'reserved'], true)) {
                    throw AppException::businessRule("Piece {$r['code']} is not available for dispatch at this location (status: {$r['status']}).");
                }
            }
        } else {
            if (!self::isPieceTracked($variantId)) return [];
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes
                  WHERE variant_id = ? AND location_id = ? AND status IN ('in_stock', 'reserved')
                  ORDER BY created_at ASC, id ASC LIMIT $need FOR UPDATE",
                [$variantId, $locationId]
            );
            if ($rows && !$assignOldest) {
                throw AppException::validation(['piece_codes' => 'Scan piece barcode(s) or confirm oldest-piece assignment (assign_oldest_pieces).']);
            }
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute(
                "UPDATE piece_barcodes SET status = 'sold', dispatch_id = ?, dispatch_line_id = ? WHERE id = ?",
                [$dispatchId, $dispatchLineId, $id]
            );
            self::recordEvent($id, 'so_dispatched', $r['status'], 'sold', $locationId, $locationId, 'dispatch', $dispatchId, 'Packed for sales order dispatch', $uid);
            $out[] = $r['code'];
        }
        return $out;
    }

    /** Restore sold piece barcodes back to in_stock when an SO dispatch is reversed/cancelled before delivery. */
    public static function reverseForDispatchCancel(Request $request, int $dispatchId, ?string $reason = null): int
    {
        $rows = Database::fetchAll("SELECT * FROM piece_barcodes WHERE dispatch_id = ? AND status = 'sold' FOR UPDATE", [$dispatchId]);
        if (!$rows) return 0;
        $uid = (int)$request->user['user_id'];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute(
                "UPDATE piece_barcodes SET status = 'in_stock', dispatch_id = NULL, dispatch_line_id = NULL WHERE id = ?",
                [$id]
            );
            self::recordEvent($id, 'dispatch_cancelled', 'sold', 'in_stock', (int)$r['location_id'], (int)$r['location_id'], 'dispatch', $dispatchId, $reason ?? 'Dispatch cancelled', $uid);
        }
        return count($rows);
    }

    /** Require exact returned piece barcode(s) on POS or Dispatch sales return/exchange and place ONLY those in quarantine. */
    public static function quarantineForSalesReturn(
        Request $request,
        string $sourceType,
        int $sourceId,
        int $sourceLineId,
        int $returnId,
        int $returnLineId,
        int $variantId,
        int $returnLocationId,
        float $qty,
        array $pieceCodes = [],
        ?string $note = null
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $uid = (int)$request->user['user_id'];
        $codes = self::parseCodes($pieceCodes);

        $soldOnLine = $sourceType === 'pos'
            ? (int)Database::value("SELECT COUNT(*) FROM piece_barcodes WHERE bill_id = ? AND bill_line_id = ? AND status = 'sold' FOR UPDATE", [$sourceId, $sourceLineId])
            : (int)Database::value("SELECT COUNT(*) FROM piece_barcodes WHERE dispatch_id = ? AND dispatch_line_id = ? AND status = 'sold' FOR UPDATE", [$sourceId, $sourceLineId]);

        if ($soldOnLine === 0 && $codes === []) {
            return [];
        }
        if ($codes === []) {
            throw AppException::validation([
                'piece_codes' => 'Scan the exact returned piece barcode(s) for this item (' . $need . ' expected).',
            ]);
        }
        $rows = self::lockExplicitCodes($codes, $need, 'Sales return');
        foreach ($rows as $r) {
            if ((int)$r['variant_id'] !== $variantId) {
                throw AppException::validation(['piece_codes' => "Piece {$r['code']} does not match the returned item."]);
            }
            if ($r['status'] !== 'sold') {
                throw AppException::businessRule("Piece {$r['code']} is not currently sold (status: {$r['status']}).");
            }
            if ($sourceType === 'pos' && ((int)$r['bill_id'] !== $sourceId || (int)$r['bill_line_id'] !== $sourceLineId)) {
                throw AppException::businessRule("Piece {$r['code']} was not sold on that bill line.");
            }
            if ($sourceType === 'dispatch' && ((int)$r['dispatch_id'] !== $sourceId || (int)$r['dispatch_line_id'] !== $sourceLineId)) {
                throw AppException::businessRule("Piece {$r['code']} was not dispatched on that dispatch line.");
            }
        }
        $moved = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            $prevLoc = (int)$r['location_id'];
            Database::execute(
                "UPDATE piece_barcodes SET status = 'quarantine', location_id = ?, sales_return_id = ?, sales_return_line_id = ? WHERE id = ?",
                [$returnLocationId, $returnId, $returnLineId, $id]
            );
            self::recordEvent($id, 'sales_returned', 'sold', 'quarantine', $prevLoc, $returnLocationId, 'sales_return', $returnId, $note ?? 'Returned to quarantine', $uid);
            $moved[] = $r['code'];
        }
        if (count($rows) === 1) {
            Database::execute('UPDATE sales_return_lines SET piece_barcode_id = ? WHERE id = ?', [(int)$rows[0]['id'], $returnLineId]);
        }
        return $moved;
    }

    /** Move quarantined returned pieces into in_stock (restock) or void (scrap) during return settlement. */
    public static function settleSalesReturn(
        Request $request,
        int $returnId,
        int $returnLineId,
        int $variantId,
        int $locationId,
        string $action,
        float $qty,
        array $pieceCodes = [],
        ?string $reason = null
    ): array {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0 || !in_array($action, ['restock', 'scrap'], true)) return [];
        $uid = (int)$request->user['user_id'];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Return settlement');
            foreach ($rows as $r) {
                if ((int)$r['sales_return_line_id'] !== $returnLineId || $r['status'] !== 'quarantine') {
                    throw AppException::businessRule("Piece {$r['code']} is not in quarantine for this sales return line.");
                }
            }
        } else {
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes WHERE sales_return_id = ? AND sales_return_line_id = ? AND variant_id = ? AND status = 'quarantine' ORDER BY id ASC LIMIT $need FOR UPDATE",
                [$returnId, $returnLineId, $variantId]
            );
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            if ($action === 'restock') {
                Database::execute("UPDATE piece_barcodes SET status = 'in_stock', location_id = ?, bill_id = NULL, bill_line_id = NULL, dispatch_id = NULL, dispatch_line_id = NULL WHERE id = ?", [$locationId, $id]);
                self::recordEvent($id, 'return_restocked', 'quarantine', 'in_stock', (int)$r['location_id'], $locationId, 'sales_return', $returnId, $reason ?? 'Restocked from sales return', $uid);
            } else {
                Database::execute("UPDATE piece_barcodes SET status = 'void', void_reason = ? WHERE id = ?", [$reason ?? 'Sales return scrapped', $id]);
                self::recordEvent($id, 'return_written_off', 'quarantine', 'void', (int)$r['location_id'], (int)$r['location_id'], 'sales_return', $returnId, $reason ?? 'Sales return scrapped', $uid);
            }
            $out[] = $r['code'];
        }
        return $out;
    }

    /** Restore unsold (status = sold) pieces on a voided POS bill — never touches already-returned quarantined pieces. */
    public static function restoreForVoidedBill(Request $request, int $billId, ?string $reason = null): int
    {
        $rows = Database::fetchAll("SELECT * FROM piece_barcodes WHERE bill_id = ? AND status = 'sold' FOR UPDATE", [$billId]);
        if (!$rows) return 0;
        $uid = (int)$request->user['user_id'];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute("UPDATE piece_barcodes SET status = 'in_stock', bill_id = NULL, bill_line_id = NULL WHERE id = ?", [$id]);
            self::recordEvent($id, 'bill_voided', 'sold', 'in_stock', (int)$r['location_id'], (int)$r['location_id'], 'pos_bill', $billId, $reason ?? 'POS bill voided', $uid);
        }
        return count($rows);
    }

    /** A voided exchange puts its exact returned pieces back on the original sale. */
    public static function undoPosExchangeReturn(Request $request, int $returnId, int $originalLocation, string $reason): void
    {
        $rows = Database::fetchAll("SELECT id, location_id FROM piece_barcodes WHERE sales_return_id = ? AND status = 'quarantine' AND bill_id IS NOT NULL ORDER BY id FOR UPDATE", [$returnId]);
        foreach ($rows as $row) {
            $id = (int)$row['id'];
            Database::execute("UPDATE piece_barcodes SET status = 'sold', location_id = ?, sales_return_id = NULL, sales_return_line_id = NULL WHERE id = ?", [$originalLocation, $id]);
            self::recordEvent($id, 'exchange_voided', 'quarantine', 'sold', (int)$row['location_id'], $originalLocation, 'sales_return', $returnId, $reason, (int)$request->user['user_id']);
        }
    }

    /** Hook helper for Work Card rework send: pull bad pieces into quarantine for rework. */
    public static function sendBackForRework(Request $request, int $woId, int $variantId, int $locationId, float $qty, array $pieceCodes = []): array
    {
        $need = (int)floor($qty + 0.0005);
        if ($need <= 0) return [];
        $uid = (int)$request->user['user_id'];
        $codes = self::parseCodes($pieceCodes);
        if ($codes !== []) {
            $rows = self::lockExplicitCodes($codes, $need, 'Work card rework');
            foreach ($rows as $r) {
                if ((int)$r['variant_id'] !== $variantId || (int)$r['location_id'] !== $locationId || (int)$r['wo_id'] !== $woId || $r['status'] !== 'in_stock') {
                    throw AppException::businessRule("Piece {$r['code']} cannot be sent for rework from status {$r['status']}.");
                }
            }
        } else {
            if (!self::isPieceTracked($variantId)) return [];
            $rows = Database::fetchAll(
                "SELECT * FROM piece_barcodes WHERE variant_id = ? AND location_id = ? AND wo_id = ? AND status = 'in_stock' ORDER BY id ASC LIMIT $need FOR UPDATE",
                [$variantId, $locationId, $woId]
            );
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute("UPDATE piece_barcodes SET status = 'quarantine' WHERE id = ?", [$id]);
            self::recordEvent($id, 'rework_sent', 'in_stock', 'quarantine', $locationId, $locationId, 'work_order', $woId, 'Sent back for rework', $uid);
            $out[] = $r['code'];
        }
        return $out;
    }

    /** Hook helper for Work Card rework receive: restore reworked pieces or scrap/void rejected ones. */
    public static function receiveFromRework(Request $request, int $woId, int $variantId, int $locationId, float $goodQty, float $scrapQty, array $goodCodes = [], array $scrapCodes = []): array
    {
        $uid = (int)$request->user['user_id'];
        $out = ['restored' => [], 'voided' => []];
        $lastTransition = 'SELECT e.id FROM piece_barcode_events e WHERE e.piece_barcode_id = p.id
            AND (e.from_status IS NULL OR e.from_status <> e.to_status) ORDER BY e.id DESC LIMIT 1';
        foreach ([['restored', $goodQty, $goodCodes, 'in_stock', 'rework_received', 'Rework passed QC'],
                  ['voided', $scrapQty, $scrapCodes, 'void', 'rework_scrapped', 'Scrapped after rework']] as [$key, $qty, $codes, $status, $event, $note]) {
            $need = (int)floor($qty + 0.0005);
            if ($need <= 0) continue;
            $codes = self::parseCodes($codes);
            if ($codes !== []) self::lockExplicitCodes($codes, $need, 'Rework receive');
            $params = [$variantId, $locationId, $woId, $woId];
            $condition = '';
            if ($codes !== []) {
                $condition = ' AND p.code IN (' . Database::placeholders($codes) . ')';
                array_push($params, ...$codes);
            }
            $rows = Database::fetchAll(
                "SELECT p.* FROM piece_barcodes p JOIN piece_barcode_events e ON e.id = ($lastTransition)
                  WHERE p.variant_id = ? AND p.location_id = ? AND p.wo_id = ? AND p.status = 'quarantine'
                    AND e.event_type = 'rework_sent' AND e.ref_id = ? $condition ORDER BY p.id LIMIT $need FOR UPDATE",
                $params
            );
            if ($codes !== [] && count($rows) !== $need) {
                throw AppException::validation(['piece_codes' => 'Scan the exact pieces held for rework on this Work Card.']);
            }
            foreach ($rows as $r) {
                $id = (int)$r['id'];
                Database::execute('UPDATE piece_barcodes SET status = ?, void_reason = ? WHERE id = ?', [$status, $status === 'void' ? $note : null, $id]);
                self::recordEvent($id, $event, 'quarantine', $status, $locationId, $locationId, 'work_order', $woId, $note, $uid);
                $out[$key][] = $r['code'];
            }
        }
        return $out;
    }

    /** Hook helper for Work Card seconds cleared into stock. */
    public static function resolveWorkCardSeconds(Request $request, int $woId, int $locationId, array $secondsGoods): int
    {
        return self::generateForJobWork($request, $woId, null, $locationId, $secondsGoods);
    }

    /** Validate a scanned piece barcode for StockCountService (single location, live status). */
    public static function assertStockCountPiece(int $countId, int $countLocationId, string $code): array
    {
        $row = Database::fetch('SELECT * FROM piece_barcodes WHERE code = ?', [strtoupper(trim($code))]);
        if (!$row) throw AppException::notFound('Piece barcode ' . $code);
        if ((int)$row['location_id'] !== $countLocationId) {
            throw AppException::businessRule("Piece {$row['code']} is at another location, not in this count's store.");
        }
        if ($row['status'] !== 'in_stock') {
            throw AppException::businessRule("Piece {$row['code']} cannot be counted as in-stock (status: {$row['status']}).");
        }
        $dup = Database::value('SELECT id FROM stock_count_entries WHERE count_id = ? AND code = ? AND voided = 0 LIMIT 1', [$countId, $row['code']]);
        if ($dup) {
            throw AppException::conflict("Piece {$row['code']} has already been scanned on this stock count.");
        }
        return $row;
    }

    /** Void unscanned missing piece barcodes when a stock count posts a negative variance on a tracked variant. */
    public static function voidMissingStockCountPieces(
        int $countId,
        int $lineId,
        int $variantId,
        int $locationId,
        float $shortQty,
        string $countNo,
        ?int $actorId = null
    ): int {
        $need = (int)floor($shortQty + 0.0005);
        if ($need <= 0 || !self::isPieceTracked($variantId)) return 0;
        $scanned = Database::fetchAll(
            'SELECT DISTINCT code FROM stock_count_entries WHERE count_id = ? AND line_id = ? AND voided = 0 AND code IS NOT NULL',
            [$countId, $lineId]
        );
        $scannedCodes = array_values(array_filter(array_map(fn($r) => strtoupper(trim((string)$r['code'])), $scanned), fn($c) => $c !== ''));
        $excl = '';
        $params = [$variantId, $locationId];
        if ($scannedCodes !== []) {
            $excl = ' AND code NOT IN (' . Database::placeholders($scannedCodes) . ')';
            array_push($params, ...$scannedCodes);
        }
        $rows = Database::fetchAll(
            "SELECT * FROM piece_barcodes WHERE variant_id = ? AND location_id = ? AND status = 'in_stock' $excl ORDER BY id ASC LIMIT $need FOR UPDATE",
            $params
        );
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            Database::execute("UPDATE piece_barcodes SET status = 'void', void_reason = ? WHERE id = ?", ['Stock count shortage ' . $countNo, $id]);
            self::recordEvent($id, 'stock_count_shortage', 'in_stock', 'void', $locationId, $locationId, 'stock_count', $countId, 'Voided on stock count ' . $countNo, $actorId);
        }
        return count($rows);
    }
}
