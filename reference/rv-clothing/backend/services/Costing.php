<?php
declare(strict_types=1);

/**
 * PR-c Costing — what a uniform costs to make, and what a job card actually cost.
 *
 * A cost sheet is the standard cost of one garment size (for one school or for every school):
 *
 *   fabric      metres per piece (the cutting standard, the slab for the batch size) × average cost of the fabric
 *   trim        each trim of the BOM × its average cost
 *   job work    the job rate per piece (given, else the last job card's rate)
 *   wastage     wastage % of fabric + trims
 *   overhead    overhead % of everything above
 *   other       a flat amount per piece
 *
 * total ÷ price before GST gives the margin. Activating a sheet writes item_variants.standard_cost (which
 * Inventory's valuation reads for pieces made here) and supersedes the previous version.
 */
final class Costing
{
    // ── unit costs ──────────────────────────────────────────────────────────

    /**
     * Average cost of one unit of a variant: the moving average from Inventory's valuation when it is
     * available, else the standard cost, else the last goods-receipt rate, else the last PO rate, else
     * (a cut kit) its fabric, else the item's list rate.
     */
    public static function unitCost(int $variantId): float
    {
        static $cache = [];
        if (isset($cache[$variantId])) return $cache[$variantId];
        $cost = null;
        if (class_exists('Valuation') && method_exists('Valuation', 'avgCost')) {
            try {
                $c = Valuation::avgCost($variantId);
                if (is_numeric($c) && (float)$c > 0) $cost = (float)$c;
            } catch (Throwable) {
                $cost = null;
            }
        }
        $cost ??= self::fallbackCost($variantId);
        return $cache[$variantId] = round($cost, 4);
    }

    /** Forget cached costs (a request that changes a cost and then reads it). */
    public static function forget(): void
    {
        // unitCost() caches per request; tests start a new request each time. A long-lived caller can ignore this.
    }

    private static function fallbackCost(int $variantId): float
    {
        $v = Database::fetch(
            'SELECT v.standard_cost, i.item_type, i.base_rate, i.kit_fabric_variant_id, i.kit_metres FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?',
            [$variantId]
        );
        if (!$v) return 0.0;
        if ($v['standard_cost'] !== null && (float)$v['standard_cost'] > 0) return (float)$v['standard_cost'];
        $grn = Database::value('SELECT rate FROM goods_receipt_lines WHERE variant_id = ? AND qty_accepted > 0 AND rate > 0 ORDER BY id DESC LIMIT 1', [$variantId]);
        if ($grn !== null && $grn !== false) return (float)$grn;
        $po = Database::value("SELECT l.rate FROM purchase_order_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE l.variant_id = ? AND l.rate > 0 AND p.status NOT IN ('draft','cancelled') ORDER BY l.id DESC LIMIT 1", [$variantId]);
        if ($po !== null && $po !== false) return (float)$po;
        if ($v['item_type'] === 'cut_kit' && $v['kit_fabric_variant_id'] !== null && $v['kit_metres'] !== null) {
            return round(self::unitCost((int)$v['kit_fabric_variant_id']) * (float)$v['kit_metres'], 4);
        }
        return $v['base_rate'] !== null ? (float)$v['base_rate'] : 0.0;
    }

    /** The last job rate per piece agreed on a job card for this style (pattern and school first). */
    public static function lastJobRate(int $itemId, ?int $schoolId, ?int $patternId = null, ?int $unitId = null): ?float
    {
        $r = Database::value(
            "SELECT job_rate FROM work_orders WHERE output_item_id = ? AND work_type = 'job_work' AND job_rate IS NOT NULL AND job_rate > 0 AND status <> 'cancelled'
              AND (? IS NULL OR unit_location_id = ?)
              ORDER BY (pattern_id <=> ?) DESC, (school_id <=> ?) DESC, id DESC LIMIT 1",
            [$itemId, $unitId, $unitId, $patternId, $schoolId]
        );
        return $r !== null && $r !== false ? (float)$r : null;
    }

    /** D-07: suggest labour basis from recent work orders, else garment-specific active stage wages, else job work. */
    public static function defaultLabourMode(int $itemId, ?int $schoolId, ?int $patternId = null): string
    {
        $woType = Database::value(
            "SELECT work_type FROM work_orders WHERE output_item_id = ? AND status <> 'cancelled'
              ORDER BY (pattern_id <=> ?) DESC, (school_id <=> ?) DESC, id DESC LIMIT 1",
            [$itemId, $patternId, $schoolId]
        );
        if ($woType === 'in_house' || $woType === 'job_work') return (string)$woType;
        if (Database::value('SELECT 1 FROM stage_wage_rates WHERE item_id = ? AND active = 1 LIMIT 1', [$itemId])) {
            return 'in_house';
        }
        return 'job_work';
    }

    // ── calculating a sheet ─────────────────────────────────────────────────

    /**
     * Work out the standard cost of one size. Writes nothing.
     * $opts: batch_qty, overhead_pct, wastage_pct (default: the cutting standard's allowance), other_cost, job_rate, selling_price, pattern_id, labour_mode.
     */
    public static function calculate(int $itemId, ?int $schoolId, ?string $size, array $opts = []): array
    {
        $item = Database::fetch('SELECT id, sku, name, item_type, tax_rate, base_rate, kit_fabric_variant_id, kit_metres FROM items WHERE id = ?', [$itemId]);
        if (!$item) throw AppException::notFound('Item');
        if (!in_array($item['item_type'], ['garment', 'cut_kit'], true)) throw AppException::validation(['output_item_id' => 'Choose a uniform or a cut-piece item']);
        $patternId = !empty($opts['pattern_id']) ? (int)$opts['pattern_id'] : null;
        if ($patternId !== null) {
            $pat = Database::fetch('SELECT id, item_id, school_id FROM patterns WHERE id = ?', [$patternId]);
            if (!$pat) throw AppException::validation(['pattern_id' => 'Pattern not found']);
            if ((int)$pat['item_id'] !== $itemId) throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
            if ($schoolId === null && $pat['school_id'] !== null) $schoolId = (int)$pat['school_id'];
        }
        $size = $size !== null && $size !== '' ? $size : null;
        $variant = Database::fetch('SELECT id, size FROM item_variants WHERE item_id = ? AND (size <=> ?) AND is_active = 1 ORDER BY sort_order, id LIMIT 1', [$itemId, $size]);
        if (!$variant) throw AppException::validation(['size' => $size === null ? 'This item has sizes — choose one' : "Size $size is not a size of {$item['name']}"]);
        $batch = max(0, (int)($opts['batch_qty'] ?? 0));
        $warnings = [];
        $lines = [];

        $bom = BomController::activeFor($itemId, $size, $schoolId, $patternId, 1);
        $bomIds = [];
        if ($bom) {
            $metres = $batch > 0 ? BomController::metresFor($bom, $batch) : round((float)$bom['metres_per_pc'], 3);
            $fid = (int)$bom['input_variant_id'];
            $rate = self::unitCost($fid);
            if ($rate <= 0) $warnings[] = Stock::variant($fid)['label'] . ' has no cost yet — receive it on a PO or set its rate.';
            $desc = ($bom['component'] ? $bom['component'] . ' — ' : '') . Stock::variant($fid)['label'];
            $lines[] = ['component' => 'fabric', 'variant_id' => $fid, 'description' => $desc, 'qty' => $metres, 'uom' => 'm', 'rate' => $rate, 'amount' => round($metres * $rate, 2)];
            $lines[array_key_last($lines)]['fabric_wastage_pct'] = BomController::effectiveWastage($bom);
            $bomIds[] = (int)$bom['id'];
        } elseif ($item['item_type'] === 'cut_kit' && $item['kit_fabric_variant_id'] !== null && $item['kit_metres'] !== null) {
            $fid = (int)$item['kit_fabric_variant_id'];
            $metres = round((float)$item['kit_metres'], 3);
            $rate = self::unitCost($fid);
            if ($rate <= 0) $warnings[] = Stock::variant($fid)['label'] . ' has no cost yet — receive it on a PO or set its rate.';
            $lines[] = ['component' => 'fabric', 'variant_id' => $fid, 'description' => Stock::variant($fid)['label'], 'qty' => $metres, 'uom' => 'm', 'rate' => $rate, 'amount' => round($metres * $rate, 2)];
        } else {
            $warnings[] = 'No cutting standard for ' . ($size ?? 'this item') . ' — the fabric cost is missing. Set it in Cutting Standards.';
        }

        // GA1-29: Include additional fabric components (components 2 and 3, e.g. suiting alongside shirting on cut kits).
        foreach ([2, 3] as $compNo) {
            $extraBom = BomController::activeFor($itemId, $size, $schoolId, $patternId, $compNo);
            if (!$extraBom) continue;
            $em = $batch > 0 ? BomController::metresFor($extraBom, $batch) : round((float)$extraBom['metres_per_pc'], 3);
            $efid = (int)$extraBom['input_variant_id'];
            $erate = self::unitCost($efid);
            if ($erate <= 0) $warnings[] = Stock::variant($efid)['label'] . ' has no cost yet — receive it on a PO or set its rate.';
            $edesc = ($extraBom['component'] ? $extraBom['component'] : 'Fabric ' . $compNo) . ' — ' . Stock::variant($efid)['label'];
            $lines[] = ['component' => 'fabric', 'variant_id' => $efid, 'description' => $edesc, 'qty' => $em, 'uom' => 'm', 'rate' => $erate, 'amount' => round($em * $erate, 2)];
            $lines[array_key_last($lines)]['fabric_wastage_pct'] = BomController::effectiveWastage($extraBom);
            $bomIds[] = (int)$extraBom['id'];
        }

        foreach (BomController::trimsFor($itemId, $size, $schoolId, $patternId) as $t) {
            $rate = self::unitCost((int)$t['trim_variant_id']);
            if ($rate <= 0) $warnings[] = $t['label'] . ' has no cost yet.';
            $lines[] = ['component' => 'trim', 'variant_id' => (int)$t['trim_variant_id'], 'description' => $t['label'], 'qty' => (float)$t['qty_per_piece'], 'uom' => $t['uom'], 'rate' => $rate, 'amount' => round((float)$t['qty_per_piece'] * $rate, 2)];
        }

        $hasExplicitJobRate = isset($opts['job_rate']) && $opts['job_rate'] !== '' && $opts['job_rate'] !== null;
        $labourMode = isset($opts['labour_mode']) && in_array($opts['labour_mode'], ['job_work', 'in_house'], true)
            ? $opts['labour_mode']
            : ($hasExplicitJobRate ? 'job_work' : self::defaultLabourMode($itemId, $schoolId, $patternId));

        $liveJobRate = null;
        if ($labourMode === 'in_house') {
            $foundWage = false;
            foreach (StageWageController::STAGES as $stage) {
                $wr = StageWageController::rateFor($itemId, $stage);
                if ($wr === null) continue;
                $foundWage = true;
                $lines[] = ['component' => 'wages', 'variant_id' => null, 'description' => 'In-house ' . ucfirst($stage) . ' wage', 'qty' => 1.0, 'uom' => 'pc', 'rate' => $wr, 'amount' => round($wr, 2)];
            }
            if (!$foundWage) {
                $warnings[] = 'No active in-house stage wage rates found — set them in Stage Wages.';
            }
        } else {
            $liveJobRate = self::lastJobRate($itemId, $schoolId, $patternId);
            $jobRate = $hasExplicitJobRate ? (float)$opts['job_rate'] : $liveJobRate;
            if ($jobRate === null) {
                $warnings[] = 'No job rate found — enter what the unit charges per piece.';
                $jobRate = 0.0;
            }
            $lines[] = ['component' => 'job_work', 'variant_id' => null, 'description' => 'Stitching / job work', 'qty' => 1.0, 'uom' => 'pc', 'rate' => $jobRate, 'amount' => round($jobRate, 2)];
        }

        [$livePrice, $priceSource] = self::sellingPrice((int)$variant['id'], $schoolId);
        $price = $livePrice;
        if (isset($opts['selling_price']) && $opts['selling_price'] !== '' && $opts['selling_price'] !== null) {
            $price = round((float)$opts['selling_price'], 2);
            $priceSource = 'entered';
        } else {
            if ($price === null) $warnings[] = 'No selling price found (price rule or list rate) — the margin cannot be worked out.';
        }

        $wa = isset($opts['wastage_pct']) && $opts['wastage_pct'] !== '' ? (float)$opts['wastage_pct'] : null;
        $out = self::finish($lines, (float)($opts['overhead_pct'] ?? 0), $wa, (float)($opts['other_cost'] ?? 0), $price);
        return $out + [
            'output_item_id' => $itemId, 'item_name' => $item['name'], 'item_sku' => $item['sku'], 'school_id' => $schoolId, 'pattern_id' => $patternId, 'size' => $size, 'variant_id' => (int)$variant['id'],
            'labour_mode' => $labourMode, 'batch_qty' => $batch ?: null, 'bom_id' => $bom ? (int)$bom['id'] : null, 'bom_version' => $bom ? (int)$bom['version_no'] : null,
            'price_source' => $priceSource, 'warnings' => $warnings,
            'input_signature' => hash('sha256', json_encode([$bomIds, self::materialAndWageInputs($lines, true), $liveJobRate, $livePrice])),
        ];
    }

    private static function materialAndWageInputs(array $lines, bool $includeWaste): array
    {
        $inputs = [];
        foreach ($lines as $line) {
            if (!in_array($line['component'], ['fabric', 'trim', 'wages'], true)) continue;
            $inputs[] = [$line['component'], (int)($line['variant_id'] ?? 0), round((float)$line['qty'], 3),
                round((float)$line['rate'], 4), $includeWaste ? (float)($line['fabric_wastage_pct'] ?? 0) : 0,
                $line['component'] === 'wages' ? $line['description'] : null];
        }
        sort($inputs);
        return $inputs;
    }

    public static function inputsChanged(array $sheet): bool
    {
        try {
            $live = self::calculate((int)$sheet['output_item_id'], $sheet['school_id'], $sheet['size'], [
                'batch_qty' => $sheet['batch_qty'], 'pattern_id' => $sheet['pattern_id'], 'labour_mode' => $sheet['labour_mode'],
            ]);
        } catch (AppException $e) {
            if (in_array($e->getCode(), [404, 422], true)) return true;
            throw $e;
        }
        if ($sheet['input_signature']) return $sheet['input_signature'] !== $live['input_signature'];
        // Older sheets only have the original BOM and their saved lines.
        return $sheet['bom_id'] !== $live['bom_id']
            || self::materialAndWageInputs($sheet['lines'], false) !== self::materialAndWageInputs($live['lines'], false);
    }

    /**
     * Add the derived lines (wastage, overhead, other) to the base lines (fabric, trim, job work, wages) and total them.
     * @return array{lines: array, fabric_cost: float, trim_cost: float, job_cost: float, wage_cost: float, labour_cost: float, wastage_cost: float, overhead_cost: float, other_cost: float, total_cost: float, overhead_pct: float, wastage_pct: float, selling_price: ?float, margin_pct: ?float, margin_amount: ?float}
     */
    public static function finish(array $base, float $overheadPct, ?float $wastagePct, float $other, ?float $price): array
    {
        $by = ['fabric' => 0.0, 'trim' => 0.0, 'job_work' => 0.0, 'wages' => 0.0];
        $lines = [];
        $fabricWaste = 0.0;
        foreach ($base as $l) {
            if (!isset($by[$l['component']])) continue;
            $l['amount'] = round((float)$l['qty'] * (float)$l['rate'], 2);
            $by[$l['component']] += $l['amount'];
            if ($l['component'] === 'fabric') $fabricWaste += $l['amount'] * (float)($l['fabric_wastage_pct'] ?? 0) / 100;
            $lines[] = $l;
        }
        $materials = $by['fabric'] + $by['trim'];
        $labour = $by['job_work'] + $by['wages'];
        $wastage = round($wastagePct === null ? $fabricWaste : $materials * $wastagePct / 100, 2);
        if ($wastage > 0) $lines[] = ['component' => 'wastage', 'variant_id' => null,
            'description' => $wastagePct === null ? 'Waste by fabric standard' : 'Waste ' . self::pct($wastagePct) . '% of fabric and trims',
            'qty' => 1.0, 'uom' => 'pc', 'rate' => $wastage, 'amount' => $wastage];
        $overhead = round(($materials + $labour + $wastage) * $overheadPct / 100, 2);
        if ($overhead > 0) $lines[] = ['component' => 'overhead', 'variant_id' => null, 'description' => 'Overhead ' . self::pct($overheadPct) . '%', 'qty' => 1.0, 'uom' => 'pc', 'rate' => $overhead, 'amount' => $overhead];
        $other = round($other, 2);
        if ($other > 0) $lines[] = ['component' => 'other', 'variant_id' => null, 'description' => 'Other cost', 'qty' => 1.0, 'uom' => 'pc', 'rate' => $other, 'amount' => $other];
        $total = round($materials + $labour + $wastage + $overhead + $other, 2);
        return [
            'lines' => $lines, 'fabric_cost' => round($by['fabric'], 2), 'trim_cost' => round($by['trim'], 2), 'job_cost' => round($labour, 2),
            'wage_cost' => round($by['wages'], 2), 'labour_cost' => round($labour, 2),
            'wastage_cost' => $wastage, 'overhead_cost' => $overhead, 'other_cost' => $other, 'total_cost' => $total,
            'overhead_pct' => $overheadPct, 'wastage_pct' => $wastagePct ?? 0.0, 'component_wastage' => $wastagePct === null, 'selling_price' => $price,
            'margin_pct' => $price !== null && $price > 0 ? round(($price - $total) / $price * 100, 2) : null,
            'margin_amount' => $price !== null ? round($price - $total, 2) : null,
        ];
    }

    private static function pct(float $p): string
    {
        return rtrim(rtrim(number_format($p, 2, '.', ''), '0'), '.');
    }

    /** @return array{0: ?float, 1: ?string} price before GST and where it came from */
    public static function sellingPrice(int $variantId, ?int $schoolId): array
    {
        $channels = $schoolId ? ['school', 'retail'] : ['retail'];
        foreach ($channels as $ch) {
            $p = Pricing::resolve($variantId, $ch, $schoolId);
            if (!$p) continue;
            $net = Pricing::line(1, $p['rate'], 0, $p['tax_rate'], $p['tax_included'])['taxable'];
            return [round($net, 2), $p['source'] === 'rule' ? 'price rule' : 'list rate'];
        }
        return [null, null];
    }

    // ── sheets in the database ──────────────────────────────────────────────

    /** Save a calculated sheet as a draft (next version for the item / school / pattern / size). */
    public static function saveDraft(Request $request, array $calc, string $effectiveFrom, ?string $notes): int
    {
        $patternId = $calc['pattern_id'] ?? null;
        $labourMode = $calc['labour_mode'] ?? 'job_work';
        Database::value('SELECT id FROM items WHERE id = ? FOR UPDATE', [$calc['output_item_id']]);
        $version = 1 + (int)Database::value(
            'SELECT version FROM cost_sheets WHERE output_item_id = ? AND school_id <=> ? AND pattern_id <=> ? AND size <=> ? ORDER BY version DESC LIMIT 1 FOR UPDATE',
            [$calc['output_item_id'], $calc['school_id'], $patternId, $calc['size']]
        );
        $id = Database::insert('cost_sheets', [
            'sheet_no' => Sequence::next('cost_sheet'), 'output_item_id' => $calc['output_item_id'], 'school_id' => $calc['school_id'], 'pattern_id' => $patternId, 'size' => $calc['size'],
            'version' => $version, 'status' => 'draft', 'batch_qty' => $calc['batch_qty'], 'bom_id' => $calc['bom_id'], 'bom_version' => $calc['bom_version'], 'labour_mode' => $labourMode,
            'overhead_pct' => $calc['overhead_pct'], 'wastage_pct' => $calc['wastage_pct'], 'other_cost' => $calc['other_cost'],
            'fabric_cost' => $calc['fabric_cost'], 'trim_cost' => $calc['trim_cost'], 'job_cost' => $calc['job_cost'], 'wastage_cost' => $calc['wastage_cost'],
            'overhead_cost' => $calc['overhead_cost'], 'total_cost' => $calc['total_cost'], 'selling_price' => $calc['selling_price'], 'margin_pct' => $calc['margin_pct'],
            'effective_from' => $effectiveFrom, 'notes' => $notes, 'created_by' => (int)$request->user['user_id'],
            'component_wastage' => (int)($calc['component_wastage'] ?? false), 'input_signature' => $calc['input_signature'] ?? null,
        ]);
        self::writeLines($id, $calc['lines']);
        Audit::log($request, 'cost_sheet_created', 'cost_sheets', $id, null, ['version' => $version, 'size' => $calc['size'], 'pattern_id' => $patternId, 'labour_mode' => $labourMode, 'total_cost' => $calc['total_cost']]);
        return $id;
    }

    public static function writeLines(int $sheetId, array $lines): void
    {
        Database::execute('DELETE FROM cost_sheet_lines WHERE sheet_id = ?', [$sheetId]);
        foreach ($lines as $l) {
            Database::insert('cost_sheet_lines', [
                'sheet_id' => $sheetId, 'component' => $l['component'], 'variant_id' => $l['variant_id'] ?? null, 'description' => mb_substr((string)$l['description'], 0, 160),
                'qty' => $l['qty'], 'uom' => $l['uom'] ?? null, 'rate' => $l['rate'], 'amount' => $l['amount'],
                'fabric_wastage_pct' => $l['fabric_wastage_pct'] ?? null,
            ]);
        }
    }

    /** The active sheet for a garment size: pattern-specific (when named), then school-specific, then generic. */
    public static function activeSheet(int $itemId, ?int $schoolId, ?string $size, ?int $patternId = null, ?string $at = null): ?array
    {
        $params = [$itemId, $size, $schoolId, $patternId];
        $when = "status = 'active' AND effective_from <= CURDATE()";
        if ($at !== null) {
            $when = "status IN ('active','superseded') AND activated_at <= ? AND effective_from <= DATE(?)";
            array_push($params, $at, $at);
        }
        return Database::fetch("SELECT * FROM cost_sheets WHERE output_item_id = ? AND (size <=> ? OR size IS NULL)
            AND (school_id IS NULL OR school_id <=> ?) AND (pattern_id IS NULL OR pattern_id <=> ?) AND $when
            ORDER BY (pattern_id IS NOT NULL) DESC, (school_id IS NOT NULL) DESC, (size IS NOT NULL) DESC, version DESC, id DESC LIMIT 1", $params);
    }

    /** Make a draft the live standard: supersede the old one and write the standard cost of the variants it covers. */
    public static function activate(Request $request, int $id, ?string $effectiveFrom): array
    {
        $itemId = Database::value('SELECT output_item_id FROM cost_sheets WHERE id = ?', [$id]);
        if (!$itemId) throw AppException::notFound('Cost sheet');
        Database::value('SELECT id FROM items WHERE id = ? FOR UPDATE', [$itemId]);
        $s = Database::fetch('SELECT * FROM cost_sheets WHERE id = ? FOR UPDATE', [$id]);
        if (!$s) throw AppException::notFound('Cost sheet');
        if ($s['status'] !== 'draft') throw AppException::invalidState('Only a draft can be activated (this one is ' . $s['status'] . ').');
        if ((float)$s['total_cost'] <= 0) {
            throw AppException::validation(['total_cost' => 'Total cost must be greater than zero before activating as a standard cost']);
        }
        $uid = (int)$request->user['user_id'];
        $patternId = $s['pattern_id'] !== null ? (int)$s['pattern_id'] : null;
        $old = Database::fetchAll(
            "SELECT id, sheet_no FROM cost_sheets WHERE output_item_id = ? AND school_id <=> ? AND pattern_id <=> ? AND size <=> ? AND status = 'active' AND id <> ? FOR UPDATE",
            [$s['output_item_id'], $s['school_id'], $patternId, $s['size'], $id]
        );
        foreach ($old as $o) Database::execute("UPDATE cost_sheets SET status = 'superseded' WHERE id = ?", [$o['id']]);
        Database::execute("UPDATE cost_sheets SET status = 'active', effective_from = COALESCE(?, effective_from), activated_by = ?, activated_at = NOW() WHERE id = ?", [$effectiveFrom, $uid, $id]);

        $item = Database::fetch('SELECT school_id FROM items WHERE id = ?', [$s['output_item_id']]);
        $generic = $s['school_id'] === null;
        $ownItem = $item && $item['school_id'] !== null && (int)$item['school_id'] === (int)$s['school_id'];
        $writes = $patternId === null && ($generic || $ownItem);
        $updated = 0;
        if ($writes) {
            $updated = Database::execute('UPDATE item_variants SET standard_cost = ? WHERE item_id = ? AND size <=> ?', [$s['total_cost'], $s['output_item_id'], $s['size']]);
        }
        Audit::log($request, 'cost_sheet_activated', 'cost_sheets', $id, ['superseded' => array_column($old, 'sheet_no')], ['total_cost' => $s['total_cost'], 'variants_updated' => $updated]);
        return ['superseded' => array_column($old, 'sheet_no'), 'variants_updated' => $updated, 'standard_cost_written' => $writes];
    }

    // ── actual against standard ─────────────────────────────────────────────

    /** The signed for-pay quantities and charges, before GST, across receipts and rework. */
    public static function jobLabour(int $woId, ?string $from = null, ?string $to = null): array
    {
        $receipts = Database::fetch("SELECT COALESCE(SUM(r.good_pcs), 0) AS pcs,
                COALESCE(SUM(IF(b.id IS NULL, ROUND(r.good_pcs * COALESCE(r.job_rate_snapshot, w.job_rate, 0), 2), j.amount)), 0) AS amount,
                COALESCE(SUM(IF(b.id IS NULL, 0, j.amount)), 0) AS billed
            FROM wo_receipts r JOIN work_orders w ON w.id = r.wo_id
            LEFT JOIN job_work_bill_items j ON j.receipt_id = r.id
            LEFT JOIN supplier_bills b ON b.id = j.bill_id AND b.status <> 'cancelled'
            WHERE r.wo_id = ? AND (? IS NULL OR r.received_date BETWEEN ? AND ?)", [$woId, $from, $from, $to]);
        $adjustments = Database::fetch("SELECT COALESCE(SUM(a.pcs), 0) AS pcs,
                COALESCE(SUM(COALESCE(a.amount, ROUND(a.pcs * COALESCE(a.rate, w.job_rate, 0), 2))), 0) AS amount,
                COALESCE(SUM(IF(b.id IS NULL AND d.id IS NULL, 0, a.amount)), 0) AS billed
            FROM job_work_adjustments a JOIN work_orders w ON w.id = a.wo_id
            LEFT JOIN supplier_bills b ON b.id = a.bill_id AND b.status <> 'cancelled'
            LEFT JOIN debit_notes d ON d.id = a.debit_note_id AND d.status <> 'cancelled'
            WHERE a.wo_id = ? AND (? IS NULL OR DATE(a.created_at) BETWEEN ? AND ?)", [$woId, $from, $from, $to]);
        return [
            'receipt_pcs' => (float)$receipts['pcs'], 'receipt_charge' => (float)$receipts['amount'],
            'adj_pcs' => (float)$adjustments['pcs'], 'adj_amount' => (float)$adjustments['amount'],
            'charge' => round((float)$receipts['amount'] + (float)$adjustments['amount'], 2),
            'billed' => round((float)$receipts['billed'] + (float)$adjustments['billed'], 2),
        ];
    }

    /**
     * What a job card actually cost, per good piece, against the standard:
     * fabric used (actual metres at receipts) + cut sets used + trims issued − returned + the job charge for the good pieces.
     */
    public static function workOrderCost(int $woId): array
    {
        $wo = Database::fetch('SELECT w.*, i.name AS style_name, COALESCE(w.school_id, p.school_id, i.school_id) AS costing_school_id
            FROM work_orders w JOIN items i ON i.id = w.output_item_id LEFT JOIN patterns p ON p.id = w.pattern_id WHERE w.id = ?', [$woId]);
        if (!$wo) throw AppException::notFound('Work card');
        $rows = [];
        $fabric = 0.0;
        $rec = WorkOrderController::reconciliation($woId);
        $used = $rec['used_metres'];
        $scrap = $rec['scrap_metres'];
        if ($wo['fabric_variant_id'] !== null && ($used > 0 || $scrap > 0)) {
            $rate = WoReservations::materialCost($wo, (int)$wo['fabric_variant_id']);
            $fabric = round((float)Database::value("SELECT COALESCE(SUM(-m.qty * COALESCE(m.unit_cost, ?)), 0) FROM stock_movements m
                WHERE m.variant_id = ? AND m.qty < 0 AND m.bucket = 'on_hand' AND ((m.source_type = 'wo_receipt' AND m.source_line_id = ? AND m.movement_type IN ('wo_consume','wo_scrap'))
                  OR (m.source_type = 'work_order' AND m.source_id = ? AND m.source_line_id IS NULL AND m.movement_type = 'wo_scrap'))", [$rate, (int)$wo['fabric_variant_id'], $woId, $woId]), 2);
            $rate = $used + $scrap > 0 ? round($fabric / ($used + $scrap), 4) : $rate;
            $rows[] = ['component' => 'fabric', 'label' => Stock::variant((int)$wo['fabric_variant_id'])['label'] . ($scrap > 0 ? ' (used + scrap)' : ''), 'qty' => round($used + $scrap, 3), 'uom' => 'm', 'rate' => $rate, 'amount' => $fabric];
        }
        $ownGoods = 0.0;
        $sets = (float)Database::value("SELECT COALESCE(-SUM(m.qty), 0) FROM stock_movements m WHERE m.qty < 0 AND m.bucket = 'on_hand'
            AND ((m.source_type = 'wo_receipt' AND m.source_line_id = ? AND m.movement_type IN ('wo_consume','wo_scrap'))
              OR (m.source_type = 'work_order' AND m.source_id = ? AND m.source_line_id IS NULL AND m.movement_type = 'wo_scrap'))
            AND m.variant_id IN (SELECT variant_id FROM wo_issues WHERE wo_id = ? AND kind IN ('cut_pieces','goods'))", [$woId, $woId, $woId]);
        if ($sets > 0) {
            $kit = Database::fetch("SELECT COALESCE(SUM(sets), 0) AS s, MAX(kind = 'goods') AS goods FROM wo_issues WHERE wo_id = ? AND kind IN ('cut_pieces','goods')", [$woId]);
            $amt = 0.0;
            foreach (Database::fetchAll("SELECT m.variant_id, -SUM(m.qty) AS qty, -SUM(m.qty * m.unit_cost) AS cost,
                -SUM(IF(m.unit_cost IS NULL, m.qty, 0)) AS unpriced FROM stock_movements m WHERE m.qty < 0 AND m.bucket = 'on_hand'
                AND ((m.source_type = 'wo_receipt' AND m.source_line_id = ? AND m.movement_type IN ('wo_consume','wo_scrap'))
                  OR (m.source_type = 'work_order' AND m.source_id = ? AND m.source_line_id IS NULL AND m.movement_type = 'wo_scrap'))
                AND m.variant_id IN (SELECT variant_id FROM wo_issues WHERE wo_id = ? AND kind IN ('cut_pieces','goods')) GROUP BY m.variant_id", [$woId, $woId, $woId]) as $k) {
                $one = (float)$k['cost'] + (float)$k['unpriced'] * WoReservations::materialCost($wo, (int)$k['variant_id']);
                $amt += $one;
                // Made on another work card of ours: its cost is already counted there.
                if ((int)$kit['goods'] && Database::value("SELECT 1 FROM work_order_lines l JOIN work_orders w ON w.id = l.wo_id WHERE l.variant_id = ? AND l.wo_id <> ? AND l.good_qty > 0 AND w.status <> 'cancelled' LIMIT 1", [(int)$k['variant_id'], $woId])) $ownGoods += $one;
            }
            $amt = round($amt, 2);
            $avg = $sets > 0 ? $amt / $sets : 0.0;
            $fabric += $amt;
            $rows[] = (int)$kit['goods'] ? ['component' => 'fabric', 'label' => 'Bought goods worked on', 'qty' => round($sets, 3), 'uom' => 'pc', 'rate' => round($avg, 4), 'amount' => $amt]
                : ['component' => 'fabric', 'label' => 'Cut pieces used', 'qty' => round($sets, 3), 'uom' => 'set', 'rate' => round($avg, 4), 'amount' => $amt];
        }
        $trims = 0.0;
        $consumedTrims = 0.0;
        $materialWip = 0.0;
        foreach (Database::fetchColumn('SELECT DISTINCT variant_id FROM wo_issues WHERE wo_id = ?', [$woId]) as $vid) {
            foreach (WoReservations::materialLots($woId, (int)$vid, (int)$wo['unit_location_id']) as $lot) {
                $materialWip += (float)$lot['qty'] * WoReservations::materialCost($wo, (int)$vid, false, (string)$lot['lot_no']);
            }
        }
        foreach (Database::fetchAll('SELECT variant_id, issued_qty, returned_qty, consumed_qty FROM wo_trim_lines WHERE wo_id = ? AND issued_qty > 0', [$woId]) as $t) {
            $net = round((float)$t['issued_qty'] - (float)$t['returned_qty'], 3);
            if ($net <= 0) continue;
            $rate = WoReservations::materialCost($wo, (int)$t['variant_id'], true);
            $consumedTrims += (float)Database::value("SELECT COALESCE(SUM(-qty * COALESCE(unit_cost, ?)), 0) FROM stock_movements
                WHERE variant_id = ? AND location_id = ? AND source_type = 'wo_trim' AND source_id = ? AND bucket = 'on_hand' AND qty < 0 AND movement_type = 'wo_consume'",
                [$rate, (int)$t['variant_id'], (int)$wo['unit_location_id'], $woId]);
            $materialWip += max(0.0, $net - (float)$t['consumed_qty']) * $rate;
            $amt = round($net * $rate, 2);
            $trims += $amt;
            $rows[] = ['component' => 'trim', 'label' => Stock::variant((int)$t['variant_id'])['label'], 'qty' => $net, 'uom' => Stock::variant((int)$t['variant_id'])['uom'], 'rate' => $rate, 'amount' => $amt];
        }
        $good = (float)Database::value('SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = ?', [$woId]);
        $job = 0.0;
        if ($wo['work_type'] === 'job_work') {
            $labour = self::jobLabour($woId);
            $job = $labour['charge'];
            foreach ([['receipt_pcs', 'receipt_charge', 'Job charge for received pieces'], ['adj_pcs', 'adj_amount', 'Rework billing adjustments']] as [$pcsKey, $amountKey, $label]) {
                $pcs = $labour[$pcsKey];
                $amount = $labour[$amountKey];
                if ($pcs == 0.0 && $amount == 0.0) continue;
                $rows[] = ['component' => 'job_work', 'label' => $label, 'qty' => $pcs, 'uom' => 'pc',
                    'rate' => $pcs == 0.0 ? null : round($amount / $pcs, 2), 'amount' => $amount];
            }
        }
        $wages = $wo['work_type'] === 'in_house' ? round((float)Database::value('SELECT COALESCE(SUM(amount), 0) FROM wo_stage_lines WHERE wo_id = ?', [$woId]), 2) : 0.0;
        if ($wages > 0) $rows[] = ['component' => 'wages', 'label' => 'Recorded in-house stage wages', 'qty' => 1.0, 'uom' => 'job', 'rate' => $wages, 'amount' => $wages];
        $actualExtras = Database::fetch('SELECT c.*, u.name AS updated_by_name FROM wo_actual_costs c LEFT JOIN users u ON u.user_id = c.updated_by WHERE c.wo_id = ?', [$woId]);
        $overhead = (float)($actualExtras['overhead_cost'] ?? 0);
        $other = (float)($actualExtras['other_cost'] ?? 0);
        if ($overhead > 0) $rows[] = ['component' => 'overhead', 'label' => 'Recorded actual overhead', 'qty' => 1.0, 'uom' => 'job', 'rate' => $overhead, 'amount' => $overhead];
        if ($other > 0) $rows[] = ['component' => 'other', 'label' => 'Recorded other cost', 'qty' => 1.0, 'uom' => 'job', 'rate' => $other, 'amount' => $other];
        $total = round($fabric + $trims + $job + $wages + $overhead + $other, 2);
        $actualTotal = round($fabric + $consumedTrims + $job + $wages + $overhead + $other, 2);
        $perPiece = $good > 0 ? round($total / $good, 2) : null;

        // Standard: each size's active sheet (else the variant's standard cost) × the good pieces of that size.
        $std = 0.0;
        $stdPieces = 0.0;
        $bySize = [];
        $source = null;
        $patternId = $wo['pattern_id'] !== null ? (int)$wo['pattern_id'] : null;
        foreach (Database::fetchAll('SELECT l.variant_id, l.good_qty, v.size, v.standard_cost FROM work_order_lines l JOIN item_variants v ON v.id = l.variant_id WHERE l.wo_id = ? AND l.good_qty > 0', [$woId]) as $l) {
            $sheet = self::activeSheet((int)$wo['output_item_id'], $wo['costing_school_id'] !== null ? (int)$wo['costing_school_id'] : null, $l['size'], $patternId);
            $cost = $sheet ? (float)$sheet['total_cost'] : ($l['standard_cost'] !== null ? (float)$l['standard_cost'] : null);
            if ($cost === null) continue;
            $source = $sheet ? 'cost_sheet' : ($source ?? 'standard_cost');
            $std += $cost * (float)$l['good_qty'];
            $stdPieces += (float)$l['good_qty'];
            $bySize[] = ['size' => $l['size'], 'good_pcs' => (float)$l['good_qty'], 'standard_cost' => $cost];
        }
        $stdPer = $stdPieces > 0 ? round($std / $stdPieces, 2) : null;
        // Keep the original committed-cost fields for existing clients; actuals exclude unused trims.
        $variance = $stdPer !== null && $perPiece !== null && abs($stdPieces - $good) < 0.0005 ? round(($perPiece - $stdPer) * $good, 2) : null;
        $actualVariance = $stdPer !== null && $good > 0 && abs($stdPieces - $good) < 0.0005 ? round($actualTotal - $std, 2) : null;
        return [
            'work_order_id' => $woId, 'wo_no' => $wo['wo_no'], 'style_name' => $wo['style_name'], 'good_pcs' => $good,
            'lines' => $rows, 'fabric_cost' => round($fabric, 2), 'trim_cost' => round($trims, 2), 'job_cost' => $job, 'wage_cost' => $wages, 'total_cost' => $total, 'cost_per_piece' => $perPiece,
            'actual_total_cost' => $actualTotal, 'own_goods_cost' => round($ownGoods, 2), 'actual_cost_per_piece' => $good > 0 ? round($actualTotal / $good, 2) : null,
            'actual_variance_amount' => $actualVariance, 'actual_variance_pct' => $actualVariance !== null && $std > 0 ? round($actualVariance / $std * 100, 2) : null,
            'consumed_trim_cost' => round($consumedTrims, 2), 'material_wip_cost' => round($materialWip, 2),
            'overhead_cost' => $overhead, 'other_cost' => $other, 'actual_cost_note' => $actualExtras['note'] ?? null,
            'actual_cost_updated_by' => $actualExtras['updated_by_name'] ?? null, 'actual_cost_updated_at' => $actualExtras['updated_at'] ?? null,
            'provisional_trim_cost' => round($trims - $consumedTrims, 2),
            'standard_per_piece' => $stdPer, 'standard_total' => $stdPieces > 0 ? round($std, 2) : null, 'standard_source' => $source, 'standard_by_size' => $bySize,
            'variance_amount' => $variance,
            'variance_pct' => $variance !== null && $std > 0 ? round($variance / $std * 100, 2) : null,
        ];
    }
}
