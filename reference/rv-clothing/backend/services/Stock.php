<?php
declare(strict_types=1);

/**
 * The one stock ledger (BR-01, FR-019, FR-026, blueprint "ONE STOCK LEDGER").
 *
 * Every posted stock change in the system — goods receipt, supplier return,
 * adjustment, transfer dispatch/receipt, fabric issue, finished-goods receipt,
 * POS sale/return, dispatch, sales return — calls move(). move() writes one
 * immutable stock_movements row AND updates the matching stock_balances row in
 * the caller's transaction, under a row lock, so two counters selling the last
 * piece at the same moment are serialised and the balance can never drift from
 * the ledger.
 *
 * Quantities are in the item's own unit (BR-03): a fabric variant moves in
 * metres, a garment in pieces, a cut kit in sets. Pieces and sets must be whole
 * numbers. Nothing here ever converts between units — a kit sale moves the kit,
 * and a kit is cut from fabric by its own document.
 *
 * Buckets:
 *   on_hand     physically at the location (available = on_hand − reserved)
 *   in_transit  dispatched to this location, not yet received (IN-02)
 *   quarantine  returned / rejected, not saleable until checked (SL-03)
 *   preparation received, being labelled or packed, not yet for sale (brief v2 I5)
 */
final class Stock
{
    public const MOVEMENT_TYPES = [
        'opening'         => 'Opening balance',
        'grn_receipt'     => 'Goods receipt',
        'grn_rejected'    => 'Rejected at receipt (held)',
        'supplier_return' => 'Returned to supplier',
        'adjustment'      => 'Stock adjustment',
        'transfer_out'    => 'Transfer dispatched',
        'transfer_in'     => 'Transfer received',
        'transfer_loss'   => 'Transit loss / damage',
        'wo_issue'        => 'Fabric issued to unit',
        'wo_consume'      => 'Fabric consumed',
        'wo_return'       => 'Fabric returned from unit',
        'wo_scrap'        => 'Process scrap',
        'wo_output'       => 'Finished goods received',
        'pos_sale'        => 'Counter sale',
        'dispatch'        => 'Order dispatched',
        'sales_return'    => 'Sales return (quarantine)',
        'restock'         => 'Return checked and restocked',
        'write_off'       => 'Written off',
        // Meeting 2: cutting fabric into cut pieces (CutOrderController)
        'cut_consume'     => 'Fabric cut into pieces',
        'cut_output'      => 'Cut pieces made',
        'cut_waste'       => 'Cutting waste',
        'remnant_scrap'   => 'Remnant scrapped',
        // ERP standard (docs/ERP-GAP-ANALYSIS.md)
        'stock_count'     => 'Stock count difference',
        'material_issue'  => 'Used internally (material issue)',
        'grn_cancel'      => 'Goods receipt cancelled',
        'pos_void'        => 'Counter bill voided',
        'rework_out'      => 'Sent back to the unit for rework',
        // Developer brief v2.0 (docs/BRIEF-V2-PLAN.md)
        'fabric_waste'    => 'Fabric waste recorded on a roll',
        'prep_ready'      => 'Prepared (labelled) — ready to sell',
        'pkg_assemble'    => 'Package assembled',
        'pkg_unpack'      => 'Package unpacked',
        'sample_kept'     => 'Sample kept by school',
        'sample_write_off' => 'Sample written off (approved)',
    ];

    public const BUCKETS = ['on_hand', 'in_transit', 'quarantine', 'preparation'];
    public const HOLDING_LOCATION_TYPES = ['warehouse', 'shop', 'stall', 'unit', 'school', 'samples'];
    public const ITEM_TYPES = ['fabric', 'garment', 'cut_kit', 'accessory', 'essential'];

    public static function lossApprovalValue(): float
    {
        return Settings::num('stock_loss_approval_value', 2500);
    }

    /** Compare the loss's full value across lines. Pass null when any loss cost is unknown. */
    public static function lossNeedsApproval(?float $value): bool
    {
        return $value === null || round(abs($value), 2) > self::lossApprovalValue();
    }

    /** Use in transactional posting paths that do not have their own pending-approval state. */
    public static function assertLossAuthorized(Request $request, ?float $value, bool $quantityExceedsLimit = false): void
    {
        if ((self::lossNeedsApproval($value) || $quantityExceedsLimit) && !Permission::can($request->user, 'stock.approve')) {
            throw AppException::forbidden('This stock loss requires stock approval.');
        }
    }

    /** Available excludes reservations. Owned includes stock being prepared or in transit. */
    public static function bucketTotals(array $row): array
    {
        $totals = [];
        foreach (['on_hand', 'reserved', 'in_transit', 'preparation', 'quarantine'] as $bucket) {
            $totals[$bucket] = round((float)($row[$bucket] ?? 0), 3);
        }
        $totals['available'] = round($totals['on_hand'] - $totals['reserved'], 3);
        $totals['owned'] = round($totals['on_hand'] + $totals['in_transit'] + $totals['preparation'], 3);
        return $totals;
    }

    /**
     * Post one movement. $qty is signed (+ in, − out) in the variant's unit.
     *
     * @param bool $allowNegative only the reconciliation of an offline POS bill
     *        may take a location below zero (FR-028); it is then flagged by the caller.
     * @return float the bucket's balance after the movement
     */
    public static function move(
        int $variantId,
        int $locationId,
        string $lotNo,
        float $qty,
        string $movementType,
        string $sourceType,
        int $sourceId,
        ?int $sourceLineId,
        ?int $userId,
        string $bucket = 'on_hand',
        ?string $reason = null,
        ?float $unitCost = null,
        bool $allowNegative = false,
        ?string $movedAt = null
    ): float {
        self::assertInTransaction();
        if (!isset(self::MOVEMENT_TYPES[$movementType])) {
            throw new AppException("Unknown movement type $movementType", 500, 'server_error');
        }
        if (!in_array($bucket, self::BUCKETS, true)) {
            throw new AppException("Unknown stock bucket $bucket", 500, 'server_error');
        }
        $qty = round($qty, 3);
        if ($qty == 0.0) return self::bucket($variantId, $locationId, $lotNo, $bucket);

        $variant = self::variant($variantId);
        self::assertWholeUnits($variant, $qty);
        $location = self::location($locationId);
        if (!(int)$location['tracks_stock']) {
            throw AppException::businessRule($location['name'] . ' does not hold stock.');
        }
        if ($location['type'] === 'stall' && $qty > 0 && $bucket === 'preparation') {
            StallController::lockPreparationDestination($locationId);
        }

        $row = self::lockBalance($variantId, $locationId, $lotNo);
        $current = (float)$row[$bucket];
        $after = round($current + $qty, 3);

        if ($qty < 0 && !$allowNegative) {
            if ($bucket === 'on_hand') {
                // Available = on hand − reserved, across every lot of the variant here.
                $totals = self::totals($variantId, $locationId);
                $freeHere = $after;                                    // this lot after the move
                $freeAll  = round($totals['on_hand'] + $qty - $totals['reserved'], 3);
                // A dispatch releases its reservation first (DispatchService), so this rule holds for it too.
                if ($freeHere < 0 || $freeAll < 0) {
                    throw AppException::businessRule(sprintf(
                        'Not enough stock of %s at %s%s: %s %s available.',
                        $variant['label'], $location['name'], $lotNo !== '' ? " (lot $lotNo)" : '',
                        self::fmt(max(0, min($current, $totals['on_hand'] - $totals['reserved']))), $variant['uom']
                    ));
                }
            } elseif ($after < 0) {
                throw AppException::businessRule(sprintf('Only %s %s of %s is %s at %s.',
                    self::fmt($current), $variant['uom'], $variant['label'], str_replace('_', ' ', $bucket), $location['name']));
            }
        }

        // Pieces that arrive ready to sell go first to the orders already waiting for them here (3 of 10 on order: 7 are
        // left for the counter). At the end of the save, so work made for one order reaches that order first. Fabric is
        // not included: its rolls are held by the School Job Cards and work cards.
        if ($qty > 0 && $bucket === 'on_hand' && $variant['uom'] !== 'm') {
            Database::beforeCommit("waiting-orders:$variantId:$locationId", fn() => OrderFlow::allocate($variantId, $locationId, null, [], $userId));
        }

        Database::execute(
            "UPDATE stock_balances SET `$bucket` = ?, last_moved_at = NOW() WHERE variant_id = ? AND location_id = ? AND lot_no = ?",
            [$after, $variantId, $locationId, $lotNo]
        );
        Database::insert('stock_movements', [
            'moved_at'       => $movedAt ?? date('Y-m-d H:i:s'),
            'variant_id'     => $variantId,
            'location_id'    => $locationId,
            'lot_no'         => $lotNo,
            'bucket'         => $bucket,
            'qty'            => $qty,
            'movement_type'  => $movementType,
            'source_type'    => $sourceType,
            'source_id'      => $sourceId,
            'source_line_id' => $sourceLineId,
            'unit_cost'      => $unitCost,
            'reason'         => $reason !== null ? mb_substr($reason, 0, 255) : null,
            'created_by'     => $userId,
        ]);
        return $after;
    }

    /**
     * Change the reserved quantity (FR-025): physical on-hand is untouched.
     * Reservations live on the lot-less row of the variant at the location.
     * A positive change may never reserve more than is free.
     */
    public static function reserve(int $variantId, int $locationId, float $qty): void
    {
        self::assertInTransaction();
        $qty = round($qty, 3);
        if ($qty == 0.0) return;
        self::lockBalance($variantId, $locationId, '');
        // Lock every lot row too, so a concurrent sale cannot slip between the check and the write.
        Database::fetchAll('SELECT on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? FOR UPDATE', [$variantId, $locationId]);
        $t = self::totals($variantId, $locationId);
        if ($qty > 0 && round($t['on_hand'] - $t['reserved'] - $qty, 3) < 0) {
            $v = self::variant($variantId);
            throw AppException::businessRule(sprintf('Only %s %s of %s is free to reserve.', self::fmt(max(0, $t['on_hand'] - $t['reserved'])), $v['uom'], $v['label']));
        }
        if ($qty < 0 && round($t['reserved'] + $qty, 3) < 0) {
            $qty = -$t['reserved'];
        }
        Database::execute(
            "UPDATE stock_balances SET reserved = reserved + ? WHERE variant_id = ? AND location_id = ? AND lot_no = ''",
            [$qty, $variantId, $locationId]
        );
    }

    /** on_hand / reserved / available / in_transit / quarantine for a variant at a location (all lots). */
    public static function totals(int $variantId, int $locationId): array
    {
        $r = Database::fetch(
            'SELECT COALESCE(SUM(on_hand),0) AS on_hand, COALESCE(SUM(reserved),0) AS reserved,
                    COALESCE(SUM(in_transit),0) AS in_transit, COALESCE(SUM(quarantine),0) AS quarantine, COALESCE(SUM(preparation),0) AS preparation
               FROM stock_balances WHERE variant_id = ? AND location_id = ?',
            [$variantId, $locationId]
        );
        return self::bucketTotals($r);
    }

    public static function available(int $variantId, int $locationId): float
    {
        return self::totals($variantId, $locationId)['available'];
    }

    public static function bucket(int $variantId, int $locationId, string $lotNo, string $bucket): float
    {
        return (float)(Database::value(
            "SELECT `$bucket` FROM stock_balances WHERE variant_id = ? AND location_id = ? AND lot_no = ?",
            [$variantId, $locationId, $lotNo]
        ) ?? 0);
    }

    /**
     * Take $qty out of on-hand at a location across lots, oldest-moved first
     * (a sale or dispatch does not name a lot). Returns [[lot, qty], …].
     */
    public static function pickLots(int $variantId, int $locationId, float $qty, float $minLength = 0): array
    {
        $rows = Database::fetchAll(
            'SELECT lot_no, on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? AND on_hand > 0
              ORDER BY (lot_no = \'\') DESC, last_moved_at, lot_no FOR UPDATE',
            [$variantId, $locationId]
        );
        $out = [];
        $left = round($qty, 3);
        foreach ($rows as $r) {
            if ($left <= 0) break;
            // A roll or remnant shorter than one garment cannot make it, however many of them there are.
            if ($minLength > 0 && $r['lot_no'] !== '' && (float)$r['on_hand'] + 0.0005 < $minLength) continue;
            $take = min($left, (float)$r['on_hand']);
            if ($take > 0) {
                $out[] = [(string)$r['lot_no'], $take];
                $left = round($left - $take, 3);
            }
        }
        if ($left > 0) $out[] = ['', $left]; // the remainder fails (or goes negative) on move()
        return $out;
    }

    /**
     * Rolls for pieces that need $each metres in one length: a 2.8 m roll gives one 1.5 m shirt, not two halves.
     * @return array{0: list<array{0:string,1:float}>, 1: float} [lots, metres that could not be found in long enough rolls]
     */
    public static function pickWhole(int $variantId, int $locationId, float $qty, float $each): array
    {
        if ($each <= 0) return [self::pickLots($variantId, $locationId, $qty), 0.0];
        $out = [];
        $left = round($qty, 3);
        foreach (Database::fetchAll("SELECT lot_no, on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? AND on_hand > 0 ORDER BY (lot_no = '') DESC, last_moved_at, lot_no FOR UPDATE", [$variantId, $locationId]) as $r) {
            if ($left <= 0.0004) break;
            $has = (float)$r['on_hand'];
            $use = $r['lot_no'] === '' ? $has : round(floor(($has + 0.0005) / $each) * $each, 3);
            $take = min($left, $use);
            if ($take <= 0.0004) continue;
            $out[] = [(string)$r['lot_no'], round($take, 3)];
            $left = round($left - $take, 3);
        }
        return [$out, max(0.0, $left)];
    }

    /** The day goods that are at a place on $day came to the business: moving them between shops does not make them new. */
    public static function cameOn(int $variantId, string $day): string
    {
        static $seen = [];
        $k = "$variantId|$day";
        return $seen[$k] ??= (string)(Database::value("SELECT MAX(DATE(moved_at)) FROM stock_movements WHERE variant_id = ? AND qty > 0 AND bucket IN ('on_hand','preparation')
            AND movement_type IN ('opening','grn_receipt','adjustment','wo_output','cut_output','stock_count') AND moved_at <= ?", [$variantId, substr($day, 0, 10) . ' 23:59:59']) ?: substr($day, 0, 10));
    }

    /**
     * The one way a variant is named on screens and receipts: "Name · size · colour · Tier".
     * Use it in SQL as `Stock::LABEL_SQL . ' AS label'` with the item aliased `i` and the variant `v`.
     */
    public const LABEL_SQL = "CONCAT(i.name, IF(v.size IS NULL OR v.size = '', '', CONCAT(' · ', v.size)), IF(v.colour IS NULL OR v.colour = '', '', CONCAT(' · ', v.colour)), IF(v.model IS NULL OR v.model = '', '', CONCAT(' · ', v.model)), IF(v.capacity IS NULL OR v.capacity = '', '', CONCAT(' · ', v.capacity)), IF(v.tier IS NULL, '', CONCAT(' · ', CONCAT(UPPER(LEFT(v.tier, 1)), SUBSTRING(v.tier, 2)))))";

    /** id, label (SKU · name · size), uom, item_type — 404 when missing. */
    public static function variant(int $variantId): array
    {
        static $cache = [];
        if (!isset($cache[$variantId])) {
            $v = Database::fetch(
                "SELECT v.id, v.item_id, v.variant_sku, v.size, v.colour, v.tier, i.name, i.uom, i.item_type, i.stock_tracked, i.is_active, v.is_active AS variant_active,
                        " . self::LABEL_SQL . " AS label
                   FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?",
                [$variantId]
            );
            if (!$v) throw AppException::notFound('Item variant');
            $cache[$variantId] = $v;
        }
        return $cache[$variantId];
    }

    public static function location(int $locationId): array
    {
        static $cache = [];
        if (!isset($cache[$locationId])) {
            $l = Database::fetch('SELECT id, code, name, type, tracks_stock, pos_enabled, is_active, party_id FROM locations WHERE id = ?', [$locationId]);
            if (!$l) throw AppException::notFound('Location');
            $cache[$locationId] = $l;
        }
        return $cache[$locationId];
    }

    /** BR-03: pieces and sets move in whole numbers. */
    public static function assertWholeUnits(array $variant, float $qty): void
    {
        if ($variant['uom'] !== 'm' && abs($qty - round($qty)) > 0.0001) {
            throw AppException::businessRule($variant['label'] . ' is counted in ' . ($variant['uom'] === 'pc' ? 'pieces' : 'sets') . ' — use a whole number.');
        }
    }

    public static function fmt(float $n): string
    {
        return rtrim(rtrim(number_format($n, 3, '.', ''), '0'), '.');
    }

    /** "1 set", "3 sets": a number with its word, for messages. */
    public static function many(float $n, string $one, ?string $more = null): string
    {
        return self::fmt($n) . ' ' . (abs($n - 1) < 0.0005 ? $one : ($more ?? $one . 's'));
    }

    private static function lockBalance(int $variantId, int $locationId, string $lotNo): array
    {
        Database::execute(
            'INSERT INTO stock_balances (variant_id, location_id, lot_no) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE variant_id = variant_id',
            [$variantId, $locationId, $lotNo]
        );
        return Database::fetch(
            'SELECT on_hand, reserved, in_transit, quarantine, preparation FROM stock_balances
              WHERE variant_id = ? AND location_id = ? AND lot_no = ? FOR UPDATE',
            [$variantId, $locationId, $lotNo]
        );
    }

    private static function assertInTransaction(): void
    {
        if (!Database::getInstance()->inTransaction()) {
            throw new AppException('Stock changes must run inside a transaction', 500, 'server_error');
        }
    }
}
