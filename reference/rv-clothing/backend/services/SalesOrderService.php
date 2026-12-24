<?php
declare(strict_types=1);

/**
 * One order engine (blueprint "ONE ORDER ENGINE"): school, wholesale,
 * hospital/B2B, website and manual bulk orders share these rules.
 *
 *   reserve()     BR-07 / FR-043 — a 50-piece order with 20 free reserves 20 and
 *                 leaves 30 as shortfall for production; never pretends 50 shipped
 *   refresh()     the order status follows its lines (FR-053)
 *   promise()     FR-040 / BR-11 — the earliest honest delivery date from stock,
 *                 production and fabric lead time plus the buffer
 *   createFromWebsite()  FR-049..052 — idempotent import keyed by the external order id
 */
final class SalesOrderService
{
    // A card made for another fit or pattern cannot finish this line.
    public const MATCHED_WORK = "w.sales_order_id = sl.so_id AND wl.variant_id = sl.variant_id
        AND (sl.pattern_id IS NULL OR w.pattern_id = sl.pattern_id)
        AND wl.so_line_id = sl.id AND wl.fit_type = sl.fit_type";

    public const FIT_GOOD = "(SELECT COALESCE(SUM(wl.good_qty), 0)
        FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
        WHERE " . self::MATCHED_WORK . " AND w.status <> 'cancelled')";

    public const FIT_PENDING = "IF(sl.fit_type = 'standard', 0,
        GREATEST(sl.qty - GREATEST(sl.dispatched_qty, " . self::FIT_GOOD . "), 0))";

    public const SHORT_QTY = "GREATEST(sl.qty - sl.reserved_qty - sl.dispatched_qty, " . self::FIT_PENDING . ")";

    /** Null means there is no fit-work limit. */
    public static function fitPackable(array $line): ?float
    {
        if ($line['fit_type'] === 'standard') return null;
        $good = $line['fit_good'] ?? Database::value('SELECT ' . self::FIT_GOOD . ' FROM sales_order_lines sl WHERE sl.id = ?', [(int)$line['id']]);
        return max(0.0, round((float)$good - (float)$line['dispatched_qty'], 3));
    }

    /** An alteration can issue the base garments held for its order line. */
    public static function releaseFitBase(int $woId, int $soId, int $variantId, int $locationId, float $qty): void
    {
        $so = Database::fetch('SELECT fulfil_location_id FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if ((int)($so['fulfil_location_id'] ?? 0) !== $locationId) return;
        $line = Database::fetch("SELECT sl.*, " . self::FIT_GOOD . " AS fit_good
            FROM work_order_lines wl JOIN sales_order_lines sl ON sl.id = wl.so_line_id
            WHERE wl.wo_id = ? AND wl.variant_id = ? AND sl.so_id = ? AND sl.fit_type = 'alteration' AND wl.fit_type = sl.fit_type FOR UPDATE",
            [$woId, $variantId, $soId]);
        if (!$line) return;
        $release = min($qty, (float)$line['reserved_qty'] - self::fitPackable($line));
        if ($release <= 0) return;
        Stock::reserve($variantId, $locationId, -$release);
        Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty - ? WHERE id = ?', [$release, (int)$line['id']]);
    }

    /** Reserve whatever is free at the fulfilment location for each open line. Returns reserved now per line. */
    public static function reserve(int $soId, ?Request $request = null, ?int $releaseLocation = null, ?array $released = null): array
    {
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so) throw AppException::notFound('Sales order');
        if (in_array($so['status'], ['draft', 'pending_approval', 'cancelled', 'dispatched', 'delivered', 'credit_hold'], true)) return [];
        $loc = (int)$so['fulfil_location_id'];
        if ($releaseLocation !== null && $loc !== $releaseLocation) return [];
        $done = [];
        foreach (Database::fetchAll("SELECT sl.*, IF(sl.fit_type = 'standard', 0, " . self::FIT_GOOD . ") AS fit_good
            FROM sales_order_lines sl WHERE so_id = ? ORDER BY (fit_good > sl.dispatched_qty) DESC, sl.id FOR UPDATE", [$soId]) as $l) {
            $vid = (int)$l['variant_id'];
            $target = (float)$l['qty'] - (float)$l['dispatched_qty'];
            if ($l['fit_type'] === 'custom') $target = min($target, self::fitPackable($l));
            $need = round($target - (float)$l['reserved_qty'], 3);
            // Labelled output just released (PreparationStock) fills only what was released.
            if ($released !== null) $need = min($need, $released[$vid] ?? 0);
            if ($need <= 0) continue;
            $v = Stock::variant((int)$l['variant_id']);
            if (!(int)$v['stock_tracked']) continue;
            // Lock every lot row of the variant here, then take what is free.
            Database::fetchAll('SELECT on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? FOR UPDATE', [(int)$l['variant_id'], $loc]);
            $free = Stock::available((int)$l['variant_id'], $loc);
            $take = min($need, max(0, $free));
            if ($v['uom'] !== 'm') $take = floor($take);
            if ($take <= 0) continue;
            Stock::reserve((int)$l['variant_id'], $loc, $take);
            Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty + ?, reserved_at = NOW() WHERE id = ?', [$take, (int)$l['id']]);
            $done[(int)$l['id']] = $take;
            if ($released !== null) $released[$vid] = round($released[$vid] - $take, 3);
        }
        self::refresh($soId);
        if ($done && $request) Audit::log($request, 'so_reserved', 'sales_orders', $soId, null, $done);
        return $done;
    }

    /** reserve() for callers outside a transaction (a work-order receipt calls it inside its own). */
    public static function autoReserve(int $soId, ?Request $request = null): void
    {
        Database::transaction(fn() => self::reserve($soId, $request));
    }

    /** Reserve newly labelled pieces for the sales order that commissioned the output. */
    public static function reserveReleasedOutput(Request $request, int $woId, int $vid, int $loc, float $qty): void
    {
        $soId = (int)Database::value("SELECT sales_order_id FROM work_orders WHERE id = ? AND status <> 'cancelled'", [$woId]);
        if ($soId) self::reserve($soId, $request, $loc, [$vid => $qty]);
    }

    /** Give back every open reservation of the order (cancel). */
    public static function release(int $soId): void
    {
        $so = Database::fetch('SELECT fulfil_location_id FROM sales_orders WHERE id = ?', [$soId]);
        foreach (Database::fetchAll('SELECT * FROM sales_order_lines WHERE so_id = ? AND reserved_qty > 0 FOR UPDATE', [$soId]) as $l) {
            $vid = (int)$l['variant_id'];
            $loc = (int)$so['fulfil_location_id'];
            Stock::reserve($vid, $loc, -(float)$l['reserved_qty']);
            Database::execute('UPDATE sales_order_lines SET reserved_qty = 0 WHERE id = ?', [(int)$l['id']]);
            // What this order gave up goes to the next one waiting, once this save is complete.
            if (Stock::variant($vid)['uom'] !== 'm') Database::beforeCommit("waiting-orders:$vid:$loc", fn() => OrderFlow::allocate($vid, $loc));
        }
    }

    /** Recompute the order status from its lines and dispatches. */
    public static function refresh(int $soId): string
    {
        $so = Database::fetch('SELECT status FROM sales_orders WHERE id = ?', [$soId]);
        // A draft, pending approval, cancelled order and one waiting for a credit approval keep their status until a person moves them.
        if (!$so || in_array($so['status'], ['draft', 'pending_approval', 'cancelled', 'credit_hold'], true)) return (string)($so['status'] ?? '');
        $t = Database::fetch('SELECT SUM(qty) AS qty, SUM(reserved_qty) AS res, SUM(dispatched_qty) AS dis, SUM(' . self::FIT_PENDING . ') AS fit_pending FROM sales_order_lines sl WHERE so_id = ?', [$soId]);
        $qty = (float)$t['qty'];
        $dis = (float)$t['dis'];
        $res = (float)$t['res'];
        if ($dis + 0.0005 >= $qty && $qty > 0) {
            $open = (int)Database::value("SELECT COUNT(*) FROM dispatches WHERE so_id = ? AND status IN ('packed','in_transit')", [$soId]);
            $status = $open ? 'dispatched' : 'delivered';
        } elseif ($dis > 0) {
            $status = 'part_dispatched';
        } elseif ($res + 0.0005 >= $qty && (float)$t['fit_pending'] <= 0.0005) {
            $status = 'ready';
        } else {
            $hasJob = (bool)Database::value("SELECT 1 FROM work_orders WHERE sales_order_id = ? AND status NOT IN ('cancelled') LIMIT 1", [$soId]);
            $status = $hasJob ? 'to_produce' : 'confirmed';
        }
        Database::execute('UPDATE sales_orders SET status = ? WHERE id = ?', [$status, $soId]);
        return $status;
    }

    /**
     * The earliest date the business can honestly promise (FR-040): usable stock at the
     * fulfil location → today + buffer; otherwise unit capacity + queued workload (or a
     * 14-day fallback when no unit capacity is configured) with a minimum turnaround, and
     * when fabric or bought goods are short, open unallocated POs → supplier lead days →
     * default lead days.
     *
     * @param array<int,array{variant_id:int, qty:float}> $lines
     */
    public static function promise(array $lines, int $locationId, ?int $schoolId = null): array
    {
        $buffer = (int)Settings::num('default_buffer_days', 7);
        $defaultLead = (int)Settings::num('default_lead_days', 60);
        $minProdDays = (int)Settings::num('production_min_days', 7);
        $today = date('Y-m-d');

        $cap = self::unitCapacity();
        $capacityKnown = $cap['known'];
        $totalCapacity = $cap['total_capacity'];
        $unitsCount = $cap['units_count'];
        $queuedPcs = self::queuedProductionPcs();

        $availPool = [];
        $shortItems = [];
        $orderShortProdPcs = 0.0;

        foreach ($lines as $l) {
            $vid = (int)$l['variant_id'];
            $qty = (float)$l['qty'];
            if ($qty <= 0) continue;
            $v = Stock::variant($vid);
            $sourcing = (string)(Database::value('SELECT sourcing FROM items WHERE id = ?', [(int)$v['item_id']]) ?? 'manufactured');
            if (!isset($availPool[$vid])) $availPool[$vid] = max(0.0, Stock::available($vid, $locationId));
            $take = min($qty, $availPool[$vid]);
            $availPool[$vid] = round($availPool[$vid] - $take, 3);
            $short = round($qty - $take, 3);
            if ($short <= 0.0005) continue;

            $canMake = in_array($v['item_type'], ['garment', 'cut_kit'], true) && $sourcing !== 'purchased';
            $bom = $canMake ? BomController::activeFor((int)$v['item_id'], $v['size'] !== '' ? $v['size'] : null, $schoolId) : null;
            $isProduction = $canMake && !($sourcing === 'both' && !$bom);
            if ($isProduction) $orderShortProdPcs = round($orderShortProdPcs + $short, 3);

            $shortItems[] = [
                'variant' => $v,
                'short' => $short,
                'is_production' => $isProduction,
                'bom' => $bom,
            ];
        }

        $workingDays = null;
        $productionDays = 0;
        if ($orderShortProdPcs > 0) {
            if ($capacityKnown) {
                $workingDays = (int)ceil(($queuedPcs + $orderShortProdPcs) / $totalCapacity);
                $calendarDays = (int)ceil($workingDays * 7 / $cap['working_days_per_week']);
                $productionDays = max($minProdDays, $calendarDays);
            } else {
                $productionDays = 14;
            }
        }

        $days = 0;
        $reasons = [];
        $promiseLines = [];
        $fabricPool = [];
        $poPool = [];
        $hasProductionShort = false;

        foreach ($shortItems as $item) {
            $v = $item['variant'];
            $vid = (int)$v['id'];
            $short = $item['short'];
            $isProduction = $item['is_production'];
            $bom = $item['bom'];

            if ($isProduction) {
                $hasProductionShort = true;
                if ($bom) {
                    $perPc = BomController::metresFor($bom, (int)round($short));
                    $need = round($short * $perPc * (1 + BomController::effectiveWastage($bom) / 100), 3);
                    $fid = (int)$bom['input_variant_id'];
                    if (!isset($fabricPool[$fid])) $fabricPool[$fid] = self::freeFabricStock($fid, $locationId);
                    $takeFab = min($need, $fabricPool[$fid]);
                    $fabricPool[$fid] = round($fabricPool[$fid] - $takeFab, 3);
                    $fabricShort = round($need - $takeFab, 3);
                    $procRemaining = 0.0;
                    if ($fabricShort <= 0.0005) {
                        $fabricDays = 0;
                        $fabricDate = null;
                        $fabricSource = null;
                        $poNo = null;
                    } else {
                        $proc = self::resolveProcurement($fid, $fabricShort, $today, $defaultLead, $poPool);
                        $fabricDays = $proc['days'];
                        $fabricDate = $proc['date'];
                        $fabricSource = $proc['source'];
                        $poNo = $proc['po_no'];
                        $procRemaining = $proc['remaining_short'];
                    }
                } else {
                    $fabricDays = $defaultLead;
                    $fabricDate = date('Y-m-d', strtotime("+$defaultLead days"));
                    $fabricSource = 'default';
                    $poNo = null;
                    $procRemaining = 0.0;
                }
                $lineDays = $fabricDays + $productionDays;
                $days = max($days, $lineDays);

                if ($fabricDate === null) {
                    $reasons[] = $capacityKnown
                        ? $v['label'] . ': ' . Stock::fmt($short) . ' to produce (' . Stock::fmt($queuedPcs) . " queued at {$unitsCount} unit" . ($unitsCount === 1 ? '' : 's') . " · {$totalCapacity}/day → {$workingDays} working day" . ($workingDays === 1 ? '' : 's') . ", {$productionDays} cal days)"
                        : $v['label'] . ': ' . Stock::fmt($short) . " to produce (about {$productionDays} days)";
                } else {
                    $moreNote = $procRemaining > 0.0005 && $fabricSource === 'po' ? ' (+ ' . Stock::fmt($procRemaining) . ' m more to buy)' : '';
                    $fabText = !$bom
                        ? "no BOM yet ({$fabricDays} days default lead)"
                        : ($fabricSource === 'po'
                            ? "fabric on {$poNo} due " . date('d M', strtotime($fabricDate)) . $moreNote
                            : ($fabricSource === 'lead_days' ? "fabric supplier lead {$fabricDays} days" : "fabric to buy ({$fabricDays} days)"));
                    $reasons[] = $v['label'] . ': ' . Stock::fmt($short) . " to produce — {$fabText}, then {$productionDays} days production";
                }
            } else {
                $proc = self::resolveProcurement($vid, $short, $today, $defaultLead, $poPool);
                $fabricDays = $proc['days'];
                $fabricDate = $proc['date'];
                $fabricSource = $proc['source'];
                $poNo = $proc['po_no'];
                $procRemaining = $proc['remaining_short'];
                $lineDays = $fabricDays;
                $days = max($days, $lineDays);

                $moreNote = $procRemaining > 0.0005 && $fabricSource === 'po' ? ' (+ ' . Stock::fmt($procRemaining) . ' ' . $v['uom'] . ' more to buy)' : '';
                $reasons[] = match ($fabricSource) {
                    'po'        => $v['label'] . ': ' . Stock::fmt($short) . ' ' . $v['uom'] . " on {$poNo} due " . date('d M', strtotime($fabricDate)) . $moreNote,
                    'lead_days' => $v['label'] . ': ' . Stock::fmt($short) . ' ' . $v['uom'] . " to purchase (supplier lead {$fabricDays} days)",
                    default     => $v['label'] . ': ' . Stock::fmt($short) . ' ' . $v['uom'] . " to purchase (about {$fabricDays} days)",
                };
            }

            foreach (self::otherLocationFreeStock($vid, $locationId) as $ol) {
                $reasons[] = $v['label'] . ': ' . Stock::fmt($ol['free']) . ' free at ' . $ol['name'] . ' — a transfer is faster';
            }

            $promiseLines[] = [
                'variant_id'       => $vid,
                'label'            => $v['label'],
                'short'            => $short,
                'source'           => $isProduction ? 'production' : 'purchase',
                'fabric_date'      => $fabricDate,
                'fabric_source'    => $fabricSource,
                'po_no'            => $poNo,
                'remaining_short'  => $procRemaining,
                'remaining_uom'    => $isProduction ? 'm' : $v['uom'],
                'production_days'  => $isProduction ? $productionDays : 0,
                'working_days'     => $isProduction ? $workingDays : null,
                'queued_pcs'       => $isProduction ? $queuedPcs : 0.0,
                'capacity_per_day' => $isProduction && $capacityKnown ? $totalCapacity : null,
                'units_count'      => $isProduction && $capacityKnown ? $unitsCount : 0,
            ];
        }

        if ($hasProductionShort && !$capacityKnown) {
            $reasons[] = 'unit capacity not set — using a 14-day estimate; set it in Settings → Locations';
        }

        return [
            'earliest'       => date('Y-m-d', strtotime('+' . ($days + $buffer) . ' days')),
            'buffer_days'    => $buffer,
            'reasons'        => $reasons,
            'all_in_stock'   => empty($promiseLines),
            'capacity_known' => $capacityKnown,
            'lines'          => $promiseLines,
        ];
    }

    /** Total daily capacity and weighted working days/week across active unit locations with capacity set. */
    private static function unitCapacity(): array
    {
        $rows = Database::fetchAll(
            "SELECT daily_capacity_pcs, working_days_per_week
               FROM locations
              WHERE type = 'unit' AND is_active = 1 AND daily_capacity_pcs IS NOT NULL AND daily_capacity_pcs > 0"
        );
        $total = 0;
        $weekly = 0;
        foreach ($rows as $r) {
            $cap = (int)$r['daily_capacity_pcs'];
            $wd = max(1, min(7, (int)($r['working_days_per_week'] ?? 6)));
            $total += $cap;
            $weekly += $cap * $wd;
        }
        return [
            'known'                 => count($rows) > 0,
            'total_capacity'        => $total,
            'units_count'           => count($rows),
            'working_days_per_week' => $total > 0 ? ($weekly / $total) : 6.0,
        ];
    }

    /** Open work-card pending_pcs using the same formula as WorkOrderController (released / fabric_issued / in_progress / part_received). */
    private static function queuedProductionPcs(): float
    {
        return round((float)Database::value(
            "SELECT COALESCE(SUM(GREATEST(w.planned_pcs - COALESCE((SELECT SUM(wl.good_qty) FROM work_order_lines wl WHERE wl.wo_id = w.id), 0), 0)), 0)
               FROM work_orders w
              WHERE w.status IN ('released','fabric_issued','in_progress','part_received')"
        ), 3);
    }

    /** Usable unheld stock for a fabric across the order location and active warehouses (reusing ProductionPlans::freeForPlan). */
    private static function freeFabricStock(int $fabricVariantId, int $locationId): float
    {
        $total = 0.0;
        foreach (array_unique(array_merge([$locationId], ProductionPlans::warehouses())) as $loc) {
            $total = round($total + ProductionPlans::freeForPlan(0, $fabricVariantId, (int)$loc), 3);
        }
        return $total;
    }

    /** Free stock at other active sellable locations (excluding units and samples) using Stock::available. */
    private static function otherLocationFreeStock(int $variantId, int $excludeLocationId): array
    {
        $rows = Database::fetchAll(
            "SELECT id, name FROM locations
              WHERE id <> ? AND is_active = 1 AND tracks_stock = 1 AND type NOT IN ('unit','samples')
              ORDER BY FIELD(type,'warehouse','shop','stall','school'), id",
            [$excludeLocationId]
        );
        $out = [];
        foreach ($rows as $r) {
            $free = Stock::available($variantId, (int)$r['id']);
            if ($free > 0.0005) $out[] = ['name' => $r['name'], 'free' => $free];
        }
        return $out;
    }

    /**
     * Resolve arrival date and lead source for a short fabric or bought item:
     * consume open unallocated POs in chronological order; if any shortage remains,
     * fall back to supplier lead_days -> default_lead_days, and keep the latest date
     * so increasing demand never makes the delivery estimate earlier.
     */
    private static function resolveProcurement(int $variantId, float $needQty, string $today, int $defaultLead, array &$poPool): array
    {
        $remaining = $needQty;
        $maxPoDays = 0;
        $maxPoDate = null;
        $maxPoNo = null;
        foreach (Mrp::openPos([$variantId])[$variantId] ?? [] as $po) {
            if ($po['expected_date'] < $today) continue;
            $poId = (int)$po['po_id'];
            $avail = $poPool[$poId][$variantId] ?? (float)$po['open_qty'];
            if ($avail <= 0.0005) continue;
            $take = min($remaining, $avail);
            $poPool[$poId][$variantId] = max(0.0, round($avail - $take, 3));
            $remaining = round($remaining - $take, 3);
            $days = max(0, (int)(new DateTimeImmutable($today))->diff(new DateTimeImmutable($po['expected_date']))->format('%r%a'));
            if ($maxPoDate === null || $po['expected_date'] > $maxPoDate) {
                $maxPoDate = $po['expected_date'];
                $maxPoDays = $days;
                $maxPoNo = $po['po_no'];
            }
            if ($remaining <= 0.0005) break;
        }
        if ($remaining <= 0.0005 && $maxPoDate !== null) {
            return ['days' => $maxPoDays, 'date' => $maxPoDate, 'source' => 'po', 'po_no' => $maxPoNo, 'remaining_short' => 0.0];
        }
        $supplierLead = self::supplierLeadDays($variantId);
        $fallbackDays = $supplierLead !== null ? $supplierLead : $defaultLead;
        $fallbackDate = date('Y-m-d', strtotime("+$fallbackDays days"));
        $fallbackSource = $supplierLead !== null ? 'lead_days' : 'default';
        if ($maxPoDate !== null && $maxPoDate >= $fallbackDate) {
            return ['days' => $maxPoDays, 'date' => $maxPoDate, 'source' => 'po', 'po_no' => $maxPoNo, 'remaining_short' => round($remaining, 3)];
        }
        return ['days' => $fallbackDays, 'date' => $fallbackDate, 'source' => $fallbackSource, 'po_no' => null, 'remaining_short' => round($remaining, 3)];
    }

    /** Preferred supplier -> last PO/GRN supplier -> any vendor_items supplier lead days (vendor_items.lead_days or parties.lead_days). */
    private static function supplierLeadDays(int $variantId): ?int
    {
        $pref = Database::fetch(
            'SELECT COALESCE(vi.lead_days, p.lead_days) AS ld
               FROM vendor_items vi JOIN parties p ON p.id = vi.supplier_id
              WHERE vi.variant_id = ? AND vi.preferred = 1 AND p.is_active = 1 AND p.is_supplier = 1
              ORDER BY vi.id ASC LIMIT 1',
            [$variantId]
        );
        if ($pref && $pref['ld'] !== null) return (int)$pref['ld'];

        $lastPo = Database::fetch(
            "SELECT COALESCE(vi.lead_days, p.lead_days) AS ld
               FROM purchase_order_lines pl
               JOIN purchase_orders po ON po.id = pl.po_id
               JOIN parties p ON p.id = po.supplier_id
               LEFT JOIN vendor_items vi ON vi.supplier_id = po.supplier_id AND vi.variant_id = pl.variant_id
              WHERE pl.variant_id = ? AND po.status IN ('ordered','part_received','received','closed') AND p.is_active = 1
              ORDER BY po.po_date DESC, po.id DESC LIMIT 1",
            [$variantId]
        );
        if ($lastPo && $lastPo['ld'] !== null) return (int)$lastPo['ld'];

        $lastGrn = Database::fetch(
            "SELECT COALESCE(vi.lead_days, p.lead_days) AS ld
               FROM goods_receipt_lines gl
               JOIN goods_receipts g ON g.id = gl.grn_id
               JOIN parties p ON p.id = g.supplier_id
               LEFT JOIN vendor_items vi ON vi.supplier_id = g.supplier_id AND vi.variant_id = gl.variant_id
              WHERE gl.variant_id = ? AND g.status <> 'cancelled' AND p.is_active = 1
              ORDER BY g.receipt_date DESC, g.id DESC LIMIT 1",
            [$variantId]
        );
        if ($lastGrn && $lastGrn['ld'] !== null) return (int)$lastGrn['ld'];

        $any = Database::fetch(
            'SELECT COALESCE(vi.lead_days, p.lead_days) AS ld
               FROM vendor_items vi JOIN parties p ON p.id = vi.supplier_id
              WHERE vi.variant_id = ? AND p.is_active = 1 AND p.is_supplier = 1
                AND COALESCE(vi.lead_days, p.lead_days) IS NOT NULL
              ORDER BY vi.preferred DESC, vi.id ASC LIMIT 1',
            [$variantId]
        );
        return ($any && $any['ld'] !== null) ? (int)$any['ld'] : null;
    }

    /**
     * Price the lines of an order: the rate from the price rule (or the agreed rate with its reason), the
     * line discount, and the GST in or on top of the rate. Used when an order is created or edited and for
     * the lines an amendment adds. Order forms and hostel bookings can request fulfilment defaults.
     * The measurement workflow supplies its own approved fulfilment and fit after pricing.
     *
     * @param array{channel:string, school_id:?int, party_id:int, order_date:string} $h
     * @param array<int,array<string,mixed>> $raw variant_id, qty, rate?, discount_pct, override_reason?, printed_name … proof_approved
     * @return array{lines:array, subtotal:float, tax:float, overrides:array}
     */
    public static function priceLines(array $h, array $raw, string $key = 'lines', bool $withFulfilment = false): array
    {
        $priceChannel = Pricing::channelFor($h['channel']);
        $lines = [];
        $lineCaps = [];
        $overrides = [];
        $subtotal = 0.0;
        $tax = 0.0;
        $priceQty = Pricing::quantities($raw);
        foreach ($raw as $i => $r) {
            $v = Stock::variant($r['variant_id']);
            Stock::assertWholeUnits($v, $r['qty']);
            $p = Pricing::resolve($r['variant_id'], $priceChannel, $h['school_id'], $h['party_id'], $r['price_qty'] ?? $priceQty[$i], $h['order_date']);
            $rate = $r['rate'] ?? ($p['rate'] ?? null);
            if ($rate === null) throw AppException::validation(["$key.$i.rate" => $v['label'] . ' has no price for this channel — enter the agreed rate']);
            $ruleId = $p['rule_id'] ?? null;
            $ruleRate = $p ? (float)$p['rate'] : null;
            $overrideReason = isset($r['override_reason']) && trim((string)$r['override_reason']) !== '' ? trim((string)$r['override_reason']) : null;
            if ($p && abs($rate - $p['rate']) > 0.004) {
                // FR-044: the agreed rate is allowed, recorded, and needs a reason.
                if (!$overrideReason) throw AppException::validation(["$key.$i.override_reason" => 'Say why ' . $v['label'] . ' is billed at ' . $rate . ' instead of ' . $p['rate']]);
                $overrides[] = ['variant' => $v['label'], 'rule_rate' => $p['rate'], 'rate' => $rate, 'reason' => $overrideReason];
                $ruleId = null;
            }
            $taxRate = array_key_exists('tax_rate_override', $r) && $r['tax_rate_override'] !== null
                ? (float)$r['tax_rate_override']
                : ($p['tax_rate'] ?? (float)(Database::value('SELECT tax_rate FROM items WHERE id = ?', [$v['item_id']]) ?? 0));
            $taxIncluded = array_key_exists('tax_included_override', $r) && $r['tax_included_override'] !== null
                ? (bool)$r['tax_included_override']
                : (bool)($p['tax_included'] ?? true);
            $discPct = (float)($r['discount_pct'] ?? 0);
            $discount = round($r['qty'] * $rate * $discPct / 100, 2);
            if (($r['tax_rate_override'] ?? null) === null) $taxRate = Pricing::slab((float)($p['item_tax_rate'] ?? $taxRate), $v['item_type'], $r['qty'] * $rate - $discount, (float)$r['qty'], $taxIncluded);
            $m = Pricing::line($r['qty'], $rate, $discount, $taxRate, $taxIncluded);
            $subtotal += $m['taxable'];
            $tax += $m['tax'];

            $lineCaps[] = $p['discount_cap'] ?? null;
            $line = [
                'variant_id' => $r['variant_id'], 'qty' => $r['qty'], 'rate' => $rate, 'rule_rate' => $ruleRate,
                'override_reason' => $overrideReason, 'price_rule_id' => $ruleId, 'discount_pct' => $discPct,
                'tax_rate' => $taxRate, 'tax_included' => (int)$taxIncluded, 'amount' => $m['total'],
                'printed_name' => $r['printed_name'] ?? null, 'role_title' => $r['role_title'] ?? null,
                'logo_ref' => $r['logo_ref'] ?? null, 'placement' => $r['placement'] ?? null, 'proof_approved' => $r['proof_approved'] ?? 0,
                'preview_ref' => $r['preview_ref'] ?? null,
            ];
            if ($withFulfilment) {
                $sourcing = (string)Database::value('SELECT sourcing FROM items WHERE id = ?', [(int)$v['item_id']]);
                $fulfilment = $r['fulfilment'] ?? ($sourcing === 'purchased' ? 'buy' : ($sourcing === 'manufactured' ? 'make' : 'stock'));
                $patternId = $r['pattern_id'] ?? null;
                if ($patternId) {
                    if ((int)Database::value('SELECT p.item_id FROM patterns p WHERE p.id = ?', [$patternId]) !== (int)$v['item_id']) {
                        throw AppException::validation(["$key.$i.pattern_id" => 'The pattern makes another garment']);
                    }
                } elseif (!empty($h['school_id'])) {
                    $patternId = ClassLabels::patternFor((int)$h['school_id'], (int)$v['item_id'], null, null);
                }
                $notes = trim((string)($r['line_note'] ?? ''));
                $line += [
                    'fulfilment' => $fulfilment, 'fit_type' => $r['fit_type'] ?? 'standard',
                    'pattern_id' => $patternId, 'line_note' => $notes === '' ? null : $notes,
                    'cloth_metres' => ($r['fit_type'] ?? 'standard') !== 'standard' ? ($r['cloth_metres'] ?? null) : null,
                ];
            }
            $lines[] = $line;
        }
        return ['lines' => $lines, 'line_caps' => $lineCaps, 'subtotal' => round($subtotal, 2), 'tax' => round($tax, 2), 'overrides' => $overrides];
    }

    /** Whether the line's rate includes GST: its price rule says; an agreed or typed rate does. */
    private static function taxIncluded(?int $ruleId): bool
    {
        return $ruleId ? (bool)Database::value('SELECT tax_included FROM price_rules WHERE id = ?', [$ruleId]) : true;
    }

    /**
     * Allocate a GST-inclusive header discount in cents by cumulative line value, plus optional taxable freight.
     * A line with `fixed_rate` is taxed at that GST % once its share of the discount is off (see withSavedRates).
     */
    public static function totals(array $lines, float $discount, float $freight = 0.0, float $freightTaxRate = 0.0): array
    {
        $priced = [];
        foreach ($lines as $l) {
            $disc = round((float)$l['qty'] * (float)$l['rate'] * (float)$l['discount_pct'] / 100, 2);
            $included = isset($l['tax_included']) ? (bool)$l['tax_included'] : self::taxIncluded(isset($l['price_rule_id']) ? (int)$l['price_rule_id'] : null);
            $priced[] = Pricing::line((float)$l['qty'], (float)$l['rate'], $disc, (float)$l['tax_rate'], $included) + ['tax_rate' => (float)$l['tax_rate'], '_included' => $included];
        }
        $gross = (int)round(array_sum(array_column($priced, 'total')) * 100);
        $discountCents = min($gross, (int)round($discount * 100));
        $value = $used = 0;
        $lines = array_values($lines);
        foreach ($priced as $i => &$m) {
            $value += (int)round($m['total'] * 100);
            $upTo = $gross > 0 ? (int)round($discountCents * $value / $gross) : 0;
            $share = ($upTo - $used) / 100;
            $m['order_discount'] = $share;
            if ($share > 0) {
                // The order discount can bring a garment back under the GST limit, as at the counter. With GST in the price
                // the customer pays the same; with GST on top the value before GST stays and less GST is added to it.
                $left = round($m['total'] - $share, 2);
                $net = Pricing::line(1.0, $left, 0.0, $m['tax_rate'], true);
                $rate = isset($lines[$i]['fixed_rate']) ? (float)$lines[$i]['fixed_rate'] : self::rateAfterDiscount($lines[$i], $m['tax_rate'], $m['_included'] ? $left : $net['taxable'], $m['_included']);
                if (abs($rate - $m['tax_rate']) > 0.004) {
                    $net = Pricing::line(1.0, $m['_included'] ? $left : $net['taxable'], 0.0, $rate, $m['_included']);
                    $m['tax_rate'] = $rate;
                }
                foreach (['taxable', 'tax', 'total'] as $key) $m[$key] = $net[$key];
            }
            $used = $upTo;
            unset($m['_included']);
        }
        unset($m);
        $goodsSubtotal = round(array_sum(array_column($priced, 'taxable')), 2);
        $goodsTax = round(array_sum(array_column($priced, 'tax')), 2);
        $goodsTotal = round(array_sum(array_column($priced, 'total')), 2);
        $freight = round(max(0.0, $freight), 2);
        $freightTaxRate = $freight > 0 ? round(max(0.0, $freightTaxRate), 2) : 0.0;
        $freightTax = ($freight > 0 && $freightTaxRate > 0) ? round($freight * $freightTaxRate / 100, 2) : 0.0;
        $freightTotal = round($freight + $freightTax, 2);
        return [
            'subtotal' => round($goodsSubtotal + $freight, 2),
            'tax_amount' => round($goodsTax + $freightTax, 2),
            'total' => round($goodsTotal + $freightTotal, 2),
            'goods_subtotal' => $goodsSubtotal,
            'goods_tax' => $goodsTax,
            'goods_total' => $goodsTotal,
            'freight_charge' => $freight,
            'freight_tax_rate' => $freightTaxRate,
            'freight_tax_amount' => $freightTax,
            'freight_total' => $freightTotal,
            'lines' => $priced,
            'before_discount' => $gross / 100,
        ];
    }

    /** The GST % of a line taxed at the higher garment rate, once its share of the order discount is off. */
    private static function rateAfterDiscount(array $line, float $rate, float $net, bool $included): float
    {
        if (abs($rate - Pricing::garmentSlab()[1]) > 0.004) return $rate;
        $it = Database::fetch('SELECT i.item_type, i.tax_rate FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [(int)$line['variant_id']]);
        return $it ? Pricing::slab((float)$it['tax_rate'], $it['item_type'], $net, (float)$line['qty'], $included) : $rate;
    }

    /**
     * The saved lines of an order, with `fixed_rate` where the GST % is settled already. The rule or the limit in Settings
     * can change while an order is open, and the order must be billed as it was saved: a line with an invoice at its own
     * rate keeps it; otherwise the saved amount (GST on top) or the order's saved GST (GST in the price) tells the rate.
     * @param bool $asSaved false when the order's money is being worked out again (only the invoices count then)
     */
    public static function withSavedRates(int $soId, array $lines, float $discount, bool $asSaved = true): array
    {
        if ($discount < 0.005 || !$lines) return $lines;
        $at = fn(array $rows) => self::totals($rows, $discount);
        $now = $at($lines)['lines'];
        $own = $at(array_map(fn($l) => ['fixed_rate' => $l['tax_rate']] + $l, $lines))['lines'];
        $billed = array_column(Database::fetchAll("SELECT dl.so_line_id, MAX(CAST(JSON_VALUE(dl.money_snapshot, '$.tax_rate') AS DECIMAL(5,2))) AS rate
            FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id
           WHERE d.so_id = ? AND d.status <> 'cancelled' AND dl.money_snapshot IS NOT NULL GROUP BY dl.so_line_id", [$soId]), 'rate', 'so_line_id');
        $same = fn(float $a, float $b) => abs($a - $b) < 0.005;
        $other = [];   // the other rate a line without an invoice could have been saved at
        foreach ($lines as $i => &$l) {
            $line = (float)$l['tax_rate'];
            if (isset($billed[(int)$l['id']]) && $same((float)$billed[(int)$l['id']], $line)) { $l['fixed_rate'] = $line; continue; }
            if (!$asSaved || !$same($line, Pricing::garmentSlab()[1])) continue;
            $item = (float)Database::value('SELECT i.tax_rate FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [(int)$l['variant_id']]);
            $low = Pricing::line(1.0, $own[$i]['taxable'], 0.0, $item, false)['total'];
            if ($same($line, $item)) continue;
            // With GST on top the two rates give two amounts; with GST in the price the amount is the same.
            $included = isset($l['tax_included']) ? (bool)$l['tax_included'] : self::taxIncluded(isset($l['price_rule_id']) ? (int)$l['price_rule_id'] : null);
            if ($included) $other[$i] = $same($now[$i]['tax_rate'], $line) ? $item : $line;
            elseif ($same((float)$l['amount'], $own[$i]['total'])) $l['fixed_rate'] = $line;
            elseif ($same((float)$l['amount'], $low)) $l['fixed_rate'] = $item;
        }
        unset($l);
        if (!$other) return $lines;
        $saved = (float)Database::value('SELECT tax_amount - COALESCE(freight_tax_amount, 0) FROM sales_orders WHERE id = ?', [$soId]);
        if ($same($at($lines)['goods_tax'], $saved)) return $lines;
        $old = $lines;
        foreach ($other as $i => $rate) $old[$i]['fixed_rate'] = $rate;
        return $same($at($old)['goods_tax'], $saved) ? $old : $lines;
    }

    /** The order's money after an amendment or a short-close. */
    public static function recalcTotals(int $soId): array
    {
        $so = Database::fetch('SELECT discount_amount, freight_charge, freight_tax_rate FROM sales_orders WHERE id = ?', [$soId]);
        $lines = Database::fetchAll('SELECT * FROM sales_order_lines WHERE so_id = ? ORDER BY id', [$soId]);
        $lines = self::withSavedRates($soId, $lines, (float)($so['discount_amount'] ?? 0), false);
        $totals = self::totals($lines, (float)($so['discount_amount'] ?? 0), (float)($so['freight_charge'] ?? 0), (float)($so['freight_tax_rate'] ?? 0));
        Database::execute(
            'UPDATE sales_orders SET subtotal = ?, tax_amount = ?, freight_tax_amount = ?, total = ? WHERE id = ?',
            [$totals['subtotal'], $totals['tax_amount'], $totals['freight_tax_amount'], $totals['total'], $soId]
        );
        foreach ($lines as $i => $l) Database::execute('UPDATE sales_order_lines SET amount = ? WHERE id = ?', [$totals['lines'][$i]['total'], $l['id']]);
        return array_intersect_key($totals, array_flip(['subtotal', 'tax_amount', 'freight_tax_amount', 'total']));
    }

    /** Evaluate D-20 rule discount_cap and approval ceiling across line + order discounts. */
    public static function evaluateDiscounts(array $lines, float $orderDiscount, ?string $discountReason, array $lineCaps, float $beforeOrderDiscountTotal): array
    {
        $gross = 0.0;
        $lineDisc = 0.0;
        $violations = [];
        $orderDiscPct = $beforeOrderDiscountTotal > 0.004 && $orderDiscount > 0.004
            ? ($orderDiscount / $beforeOrderDiscountTotal) * 100.0
            : 0.0;
        foreach ($lines as $i => $l) {
            $lineGross = round((float)$l['qty'] * (float)$l['rate'], 2);
            $discPct = (float)($l['discount_pct'] ?? 0);
            $gross += $lineGross;
            $lineDisc += round($lineGross * $discPct / 100, 2);
            $cap = $lineCaps[$i] ?? null;
            if ($cap !== null) {
                $effLinePct = round($discPct + $orderDiscPct * (1 - $discPct / 100), 2);
                if ($discPct > (float)$cap + 0.004 || $effLinePct > (float)$cap + 0.004) {
                    $label = Stock::variant((int)$l['variant_id'])['label'];
                    $violations[] = sprintf('%s discount %s%% exceeds its price rule cap (%s%%)', $label, rtrim(rtrim(number_format(max($discPct, $effLinePct), 2, '.', ''), '0'), '.'), rtrim(rtrim(number_format((float)$cap, 2, '.', ''), '0'), '.'));
                }
            }
        }
        $totalDiscount = round($lineDisc + max(0.0, $orderDiscount), 2);
        $effectivePct = $gross > 0.004 ? round($totalDiscount / $gross * 100, 2) : 0.0;
        $ceilingRaw = Settings::get('sales_order_discount_approval_pct');
        if ($ceilingRaw === null || $ceilingRaw === '' || !is_numeric($ceilingRaw)) {
            if ($totalDiscount > 0.004) {
                $violations[] = sprintf('Discount of ₹%s requires supervisor approval (no automatic discount ceiling configured)', number_format($totalDiscount, 2, '.', ','));
            }
        } else {
            $ceiling = (float)$ceilingRaw;
            if ($effectivePct > $ceiling + 0.004) {
                $violations[] = sprintf('Order discount %s%% exceeds the %s%% approval ceiling', rtrim(rtrim(number_format($effectivePct, 2, '.', ''), '0'), '.'), rtrim(rtrim(number_format($ceiling, 2, '.', ''), '0'), '.'));
            }
        }
        if ($violations && trim((string)$discountReason) === '') {
            throw AppException::validation(['discount_reason' => 'Give a reason for this discount exception — ' . $violations[0]]);
        }
        return [
            'needs_approval' => !empty($violations),
            'violations' => $violations,
            'effective_pct' => $effectivePct,
            'total_discount' => $totalDiscount,
        ];
    }

    /** Gate order confirmation/amendment when D-20 discount caps or approval ceiling are exceeded. */
    public static function discountGate(Request $request, int $soId, string $context, array $eval, ?string $reason): array
    {
        if (empty($eval['needs_approval'])) {
            return ['hold' => false, 'approval_id' => null, 'violations' => []];
        }
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so) throw AppException::notFound('Sales order');
        if ((int)$so['discount_approved'] === 1 && $context !== 'amend') {
            return ['hold' => false, 'approval_id' => null, 'violations' => []];
        }
        $existingPending = Database::value(
            "SELECT id FROM approval_requests WHERE kind = 'sales_discount' AND ref_type = 'sales_order' AND ref_id = ? AND status = 'pending_approval'",
            [$soId]
        );
        $summaryReason = mb_substr(trim((string)$reason) !== '' ? trim((string)$reason) . ' — ' . implode('; ', $eval['violations']) : implode('; ', $eval['violations']), 0, 255);
        $apId = $existingPending ? (int)$existingPending : Approvals::request(
            $request,
            'sales_discount',
            'sales_order',
            $soId,
            round((float)$eval['total_discount'], 2),
            $summaryReason,
            ['context' => $context, 'so_no' => $so['so_no'], 'party_id' => (int)$so['party_id'], 'effective_pct' => $eval['effective_pct'], 'violations' => $eval['violations']],
            (int)$so['fulfil_location_id']
        );
        Database::execute(
            "UPDATE sales_orders SET status = 'pending_approval', discount_approved = 0, hold_note = ?, version = version + 1 WHERE id = ?",
            [mb_substr('Waiting for discount approval — ' . $summaryReason, 0, 255), $soId]
        );
        Audit::log($request, 'so_discount_hold', 'sales_orders', $soId, ['status' => $so['status']], ['context' => $context, 'violations' => $eval['violations'], 'reason' => $reason]);
        return ['hold' => true, 'approval_id' => $apId, 'violations' => $eval['violations']];
    }

    /** Second person approved the sales discount exception: advance to confirmed -> credit gate -> reserve -> notify. */
    public static function onDiscountApproved(Request $request, array $row): void
    {
        $soId = (int)$row['ref_id'];
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so || $so['status'] !== 'pending_approval') return;
        Database::execute("UPDATE sales_orders SET status = 'confirmed', discount_approved = 1, hold_note = NULL, version = version + 1 WHERE id = ?", [$soId]);
        Audit::log($request, 'so_discount_approved', 'sales_orders', $soId, ['status' => 'pending_approval'], ['approval' => $row['request_no'] ?? null]);
        $gate = CreditControl::gate($request, $soId, 'confirm');
        if (!$gate['hold']) {
            self::reserve($soId, $request);
            self::notifyConfirmed($soId);
        }
    }

    /** Second person rejected the discount exception: move back to draft (if confirm) or keep hold note on amend. */
    public static function onDiscountRejected(Request $request, array $row): void
    {
        $soId = (int)$row['ref_id'];
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so || $so['status'] !== 'pending_approval') return;
        $note = trim((string)(Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$row['id']]) ?? ''));
        $ctx = (string)($row['payload']['context'] ?? 'confirm');
        $nextStatus = $ctx === 'confirm' ? 'draft' : 'pending_approval';
        $holdMsg = 'Discount exception refused' . ($note !== '' ? ': ' . $note : '') . '. Reduce the discount or submit a revised request.';
        Database::execute(
            'UPDATE sales_orders SET status = ?, discount_approved = 0, hold_note = ?, version = version + 1 WHERE id = ?',
            [$nextStatus, mb_substr($holdMsg, 0, 255), $soId]
        );
        Audit::log($request, 'so_discount_rejected', 'sales_orders', $soId, ['status' => 'pending_approval'], ['approval' => $row['request_no'] ?? null, 'note' => $note]);
    }

    /** Queue P13 opt-in order confirmation notification inside the caller's transaction. */
    public static function notifyConfirmed(int $soId): array
    {
        $so = Database::fetch(
            'SELECT so.id, so.so_no, so.total, so.fulfil_location_id, p.name AS customer_name, p.mobile AS party_mobile, st.phone AS student_phone
               FROM sales_orders so
               JOIN parties p ON p.id = so.party_id
               LEFT JOIN students st ON st.id = so.student_id
              WHERE so.id = ?',
            [$soId]
        );
        if (!$so) return ['status' => 'error', 'id' => null];
        $phone = ($so['student_phone'] ?? '') !== '' ? $so['student_phone'] : ($so['party_mobile'] ?? null);
        return Notify::send(
            'order_confirmed',
            $phone,
            [
                'so_no' => (string)$so['so_no'],
                'customer_name' => (string)$so['customer_name'],
                'total' => number_format((float)$so['total'], 2),
            ],
            'sales_order',
            $soId,
            (int)$so['fulfil_location_id']
        );
    }

    /** The order as it stands, for the revision log. */
    public static function snapshot(int $soId): array
    {
        $h = Database::fetch('SELECT so_no, status, party_id, school_id, required_date, discount_amount, discount_reason, freight_charge, freight_tax_rate, freight_tax_amount, subtotal, tax_amount, total, notes, revision_no FROM sales_orders WHERE id = ?', [$soId]);
        $lines = Database::fetchAll(
            "SELECT sl.*, v.variant_sku, v.size, i.name AS item_name
               FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id WHERE sl.so_id = ? ORDER BY sl.id", [$soId]);
        return ['header' => $h, 'lines' => $lines];
    }

    private static function lineLabel(array $l): string
    {
        return trim(($l['item_name'] ?? 'Item') . (($l['size'] ?? '') !== '' && ($l['size'] ?? null) !== null ? ' · ' . $l['size'] : ''));
    }

    private static function addRevision(Request $request, int $soId, string $action, string $reason, array $before, array $changes, float $totalBefore, float $totalAfter): int
    {
        $no = 1 + (int)Database::value('SELECT revision_no FROM sales_orders WHERE id = ?', [$soId]);
        Database::insert('sales_order_revisions', [
            'so_id' => $soId, 'revision_no' => $no, 'action' => $action, 'reason' => $reason, 'snapshot' => json_encode($before + ['after' => self::snapshot($soId)], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR),
            'changes' => json_encode($changes, JSON_UNESCAPED_UNICODE), 'total_before' => $totalBefore, 'total_after' => $totalAfter, 'created_by' => (int)$request->user['user_id'],
        ]);
        Database::execute('UPDATE sales_orders SET revision_no = ?, revised_at = NOW(), version = version + 1 WHERE id = ?', [$no, $soId]);
        return $no;
    }

    /**
     * Amend a confirmed order (SL-f). $raw is the order's lines as they should now be: an entry with `so_line_id` changes that
     * line (quantity, and rate / discount while nothing of it has shipped); an entry without one adds a line; a line left out is
     * removed — unless something of it has already been dispatched. A quantity can never go below what was dispatched. The
     * reservations follow the change, a revision is logged with the reason, and an increase is checked against the credit limit.
     *
     * @param array<int,array<string,mixed>> $raw
     * @return array{revision_no:int, hold:bool, warning:?string, approval_id:?int, total_before:float, total_after:float}
     */
    public static function amend(Request $request, int $soId, string $reason, ?string $requiredDate, ?string $notes, array $raw, array $extraHeader = [], ?int $loaded = null): array
    {
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$so['fulfil_location_id']);
        EditVersion::assert($so, $loaded, 'Sales order ' . $so['so_no']);
        if ($so['status'] === 'draft') throw AppException::invalidState('A draft is edited directly — use Edit.');
        $discountRejected = $so['status'] === 'pending_approval' && Database::value(
            "SELECT status FROM approval_requests WHERE kind = 'sales_discount' AND ref_type = 'sales_order' AND ref_id = ? ORDER BY id DESC LIMIT 1", [$soId]
        ) === 'rejected';
        if ($so['status'] === 'pending_approval' && !$discountRejected) throw AppException::invalidState('This order is waiting for discount approval. Decide that request before amending.');
        if ($so['status'] === 'credit_hold') throw AppException::invalidState('This order is on credit hold. Get the override approved (or cancel it) before changing it.');
        if (!$discountRejected && !in_array($so['status'], ['confirmed', 'to_produce', 'ready', 'part_dispatched'], true)) throw AppException::invalidState('An order that is ' . str_replace('_', ' ', $so['status']) . ' cannot be amended.');
        if ($so['source'] === 'website') throw AppException::invalidState('A website order is changed on the website, not here.');
        if ($requiredDate !== null && $requiredDate < $so['order_date']) throw AppException::validation(['required_date' => 'Required date is before the order date']);

        $before = self::snapshot($soId);
        $existing = [];
        foreach (Database::fetchAll('SELECT * FROM sales_order_lines WHERE so_id = ? FOR UPDATE', [$soId]) as $l) $existing[(int)$l['id']] = $l;
        $labels = [];
        foreach ($before['lines'] as $bl) $labels[(int)$bl['id']] = self::lineLabel($bl);

        $changes = [];
        $keep = [];
        $new = [];
        $errors = [];
        foreach ($raw as $i => $r) {
            $lid = (int)($r['so_line_id'] ?? 0);
            if ($lid > 0) {
                $ex = $existing[$lid] ?? null;
                if (!$ex) { $errors["lines.$i.so_line_id"] = 'This line is not on the order'; continue; }
                if (isset($keep[$lid])) { $errors["lines.$i.so_line_id"] = 'The same line is listed twice'; continue; }
                $keep[$lid] = $r + ['_idx' => $i];
            } else {
                $new[$i] = $r;
            }
        }
        // Quantity prices look at all sizes of an item on the order, kept and added lines together.
        $forQty = [];
        foreach ($keep as $lid => $r) $forQty["k$lid"] = ['variant_id' => (int)$existing[$lid]['variant_id'], 'qty' => (float)$r['qty']];
        foreach ($new as $i => $r) $forQty["n$i"] = ['variant_id' => (int)$r['variant_id'], 'qty' => (float)$r['qty']];
        $priceQty = Pricing::quantities($forQty);
        foreach ($new as $i => $r) $new[$i]['price_qty'] = $priceQty["n$i"];
        $priceChannel = Pricing::channelFor($so['channel']);
        $schoolId = $so['school_id'] !== null ? (int)$so['school_id'] : null;
        $partyId = (int)$so['party_id'];
        $personalisation = ['printed_name', 'role_title', 'logo_ref', 'placement', 'preview_ref'];
        $sourceFields = array_merge($personalisation, ['proof_approved', 'pattern_id', 'line_note', 'cloth_metres']);
        foreach ($existing as $lid => $ex) {
            $label = $labels[$lid];
            $disp = (float)$ex['dispatched_qty'];
            if (!isset($keep[$lid])) {
                if ($disp > 0.0005) $errors['lines'] = "$label: " . Stock::fmt($disp) . ' already dispatched — the line cannot be removed. Keep it, or short-close what is left.';
                continue;
            }
            $r = $keep[$lid];
            $idx = $r['_idx'];
            $qty = (float)$r['qty'];
            if ($qty + 0.0005 < $disp) { $errors['lines'] = "$label: the quantity cannot go below the " . Stock::fmt($disp) . ' already dispatched.'; continue; }
            $rate = $r['rate'] ?? (float)$ex['rate'];
            $disc = $r['discount_pct'] ?? (float)$ex['discount_pct'];
            if ($disp > 0.0005 && (abs($rate - (float)$ex['rate']) > 0.004 || abs($disc - (float)$ex['discount_pct']) > 0.004)) {
                $errors['lines'] = "$label: " . Stock::fmt($disp) . ' is already invoiced at ' . $ex['rate'] . ' — only the quantity of this line can change.';
                continue;
            }
            if ($disp > 0.0005) {
                $postedFields = array_intersect_key($r, array_flip($sourceFields)) + [
                    'fulfilment' => $r['fulfilment'] ?? $ex['fulfilment'], 'fit_type' => $r['fit_type'] ?? $ex['fit_type'],
                ];
                foreach ($postedFields as $field => $value) {
                    if ((string)$value !== (string)$ex[$field]) $errors["lines.$idx.$field"] = "$label: only the quantity of a dispatched line can change.";
                }
            }
            if (abs($rate - (float)$ex['rate']) > 0.004) {
                $p = Pricing::resolve((int)$ex['variant_id'], $priceChannel, $schoolId, $partyId, $priceQty["k$lid"], $so['order_date']);
                $overrideReason = isset($r['override_reason']) ? trim((string)$r['override_reason']) : '';
                if ($p && abs($rate - $p['rate']) > 0.004 && $overrideReason === '') {
                    $errors["lines.$idx.override_reason"] = 'Say why ' . $label . ' is billed at ' . $rate . ' instead of ' . $p['rate'];
                }
            }
            if (!empty($r['pattern_id'])) {
                $itemId = (int)Stock::variant((int)$ex['variant_id'])['item_id'];
                if ((int)Database::value('SELECT p.item_id FROM patterns p WHERE p.id = ?', [(int)$r['pattern_id']]) !== $itemId) {
                    $errors["lines.$idx.pattern_id"] = 'The pattern makes another garment';
                }
            }
        }
        if (!$keep && !$new) $errors['lines'] = 'An order needs at least one line. To drop the whole order, cancel it.';
        if ($errors) throw AppException::validation($errors);

        $header = ['channel' => $so['channel'], 'school_id' => $schoolId, 'party_id' => $partyId, 'order_date' => $so['order_date']];
        $loc = (int)$so['fulfil_location_id'];
        // 1. Lines that stay: new quantity (and rate / discount / fulfilment / fit while open); reservation tracks pending quantity.
        foreach ($keep as $lid => $r) {
            $ex = $existing[$lid];
            $qty = (float)$r['qty'];
            $v = Stock::variant((int)$ex['variant_id']);
            Stock::assertWholeUnits($v, $qty);
            $rate = $r['rate'] ?? (float)$ex['rate'];
            $disc = $r['discount_pct'] ?? (float)$ex['discount_pct'];
            $p = Pricing::resolve((int)$ex['variant_id'], $priceChannel, $schoolId, $partyId, $priceQty["k$lid"], $so['order_date']);
            $rateChanged = abs($rate - (float)$ex['rate']) > 0.004;
            $ruleRate = !$rateChanged && $ex['rule_rate'] !== null ? (float)$ex['rule_rate'] : ($p ? (float)$p['rate'] : null);
            $ruleId = $rateChanged
                ? ($p && abs($rate - $p['rate']) <= 0.004 ? ($p['rule_id'] ?? null) : null)
                : ($ex['price_rule_id'] !== null ? (int)$ex['price_rule_id'] : null);
            $overrideReason = $rateChanged && $p && abs($rate - $p['rate']) <= 0.004 ? null : ($r['override_reason'] ?? $ex['override_reason']);
            $taxIncluded = $ex['tax_included'] !== null ? (bool)$ex['tax_included'] : self::taxIncluded($ruleId);
            // A changed price can move a garment over (or back under) the GST limit.
            $exTax = (float)$ex['tax_rate'];
            $itemTax = (float)(Database::value('SELECT tax_rate FROM items WHERE id = ?', [$v['item_id']]) ?? 0);
            if (($rateChanged || abs($disc - (float)$ex['discount_pct']) > 0.004) && ($exTax === $itemTax || $exTax === Pricing::garmentSlab()[1])) {
                $exTax = Pricing::slab($itemTax, $v['item_type'], $qty * $rate * (1 - $disc / 100), $qty, $taxIncluded);
            }
            $m = Pricing::line($qty, $rate, round($qty * $rate * $disc / 100, 2), $exTax, $taxIncluded);
            $stillToShip = round($qty - (float)$ex['dispatched_qty'], 3);
            $excess = round((float)$ex['reserved_qty'] - $stillToShip, 3);
            $reserved = (float)$ex['reserved_qty'];
            if ($excess > 0) { Stock::reserve((int)$ex['variant_id'], $loc, -$excess); $reserved -= $excess; }

            $fulfilment = ($r['fulfilment'] ?? null) ?: $ex['fulfilment'];
            $fitType = ($r['fit_type'] ?? null) ?: $ex['fit_type'];
            $source = array_intersect_key($r, array_flip($sourceFields));
            foreach ($personalisation as $field) {
                if (array_key_exists($field, $source) && $source[$field] !== $ex[$field]) $source['proof_approved'] ??= 0;
            }

            if (abs($qty - (float)$ex['qty']) > 0.0005) $changes[] = ['line' => $labels[$lid], 'field' => 'qty', 'from' => (float)$ex['qty'], 'to' => $qty];
            if (abs($rate - (float)$ex['rate']) > 0.004) $changes[] = ['line' => $labels[$lid], 'field' => 'rate', 'from' => (float)$ex['rate'], 'to' => $rate];
            if (abs($disc - (float)$ex['discount_pct']) > 0.004) $changes[] = ['line' => $labels[$lid], 'field' => 'discount_pct', 'from' => (float)$ex['discount_pct'], 'to' => $disc];
            if ($fulfilment !== $ex['fulfilment']) $changes[] = ['line' => $labels[$lid], 'field' => 'fulfilment', 'from' => $ex['fulfilment'], 'to' => $fulfilment];
            if ($fitType !== $ex['fit_type']) $changes[] = ['line' => $labels[$lid], 'field' => 'fit_type', 'from' => $ex['fit_type'], 'to' => $fitType];
            foreach ($source + ['override_reason' => $overrideReason] as $field => $value) {
                if ((string)$value !== (string)$ex[$field]) $changes[] = ['line' => $label, 'field' => $field, 'from' => $ex[$field], 'to' => $value];
            }

            Database::update('sales_order_lines', [
                'qty' => $qty, 'rate' => $rate, 'rule_rate' => $ruleRate, 'override_reason' => $overrideReason,
                'discount_pct' => $disc, 'price_rule_id' => $ruleId, 'tax_rate' => $exTax, 'amount' => $m['total'], 'reserved_qty' => $reserved,
                'fulfilment' => $fulfilment, 'fit_type' => $fitType,
            ] + $source, ['id' => $lid]);
        }
        // 2. Lines left out: nothing of them shipped (checked above), so the reservation is given back.
        foreach ($existing as $lid => $ex) {
            if (isset($keep[$lid])) continue;
            if ((float)$ex['reserved_qty'] > 0) Stock::reserve((int)$ex['variant_id'], $loc, -(float)$ex['reserved_qty']);
            Database::execute('DELETE FROM sales_order_lines WHERE id = ?', [$lid]);
            $changes[] = ['line' => $labels[$lid], 'field' => 'removed', 'from' => (float)$ex['qty'], 'to' => 0];
        }
        // 3. Lines added: priced like a new order's with full fulfilment & fit metadata preserved.
        if ($new) {
            $priced = self::priceLines($header, $new, withFulfilment: true);
            foreach ($priced['lines'] as $pl) {
                Database::insert('sales_order_lines', ['so_id' => $soId] + $pl);
                $v = Stock::variant($pl['variant_id']);
                $changes[] = ['line' => $v['label'], 'field' => 'added', 'from' => 0, 'to' => $pl['qty']];
            }
        }
        $upd = [];
        if ($requiredDate !== null && $requiredDate !== $so['required_date']) {
            $changes[] = ['line' => null, 'field' => 'required_date', 'from' => $so['required_date'], 'to' => $requiredDate];
            $upd['required_date'] = $requiredDate;
        }
        if ($notes !== null && $notes !== (string)$so['notes']) {
            $changes[] = ['line' => null, 'field' => 'notes', 'from' => $so['notes'], 'to' => $notes];
            $upd['notes'] = $notes;
        }
        if (array_key_exists('discount_amount', $extraHeader) && $extraHeader['discount_amount'] !== null) {
            $newDiscAmt = round((float)$extraHeader['discount_amount'], 2);
            if (abs($newDiscAmt - (float)$so['discount_amount']) > 0.004) {
                $changes[] = ['line' => null, 'field' => 'discount_amount', 'from' => (float)$so['discount_amount'], 'to' => $newDiscAmt];
                $upd['discount_amount'] = $newDiscAmt;
            }
        }
        if (array_key_exists('discount_reason', $extraHeader)) {
            $upd['discount_reason'] = $extraHeader['discount_reason'];
        }
        if (array_key_exists('freight_charge', $extraHeader) && $extraHeader['freight_charge'] !== null) {
            $newFreight = round(max(0.0, (float)$extraHeader['freight_charge']), 2);
            $newFreightRate = $newFreight > 0
                ? round((float)($extraHeader['freight_tax_rate'] ?? ((float)$so['freight_charge'] > 0 ? $so['freight_tax_rate'] : Settings::num('sales_freight_tax_rate', 18))), 2)
                : 0.0;
            if (abs($newFreight - (float)$so['freight_charge']) > 0.004) {
                $changes[] = ['line' => null, 'field' => 'freight_charge', 'from' => (float)$so['freight_charge'], 'to' => $newFreight];
                $upd['freight_charge'] = $newFreight;
            }
            if (abs($newFreightRate - (float)$so['freight_tax_rate']) > 0.004) {
                $changes[] = ['line' => null, 'field' => 'freight_tax_rate', 'from' => (float)$so['freight_tax_rate'], 'to' => $newFreightRate];
                $upd['freight_tax_rate'] = $newFreightRate;
            }
        }
        if ($upd) Database::update('sales_orders', $upd, ['id' => $soId]);

        $finalLines = Database::fetchAll('SELECT * FROM sales_order_lines WHERE so_id = ? ORDER BY id', [$soId]);
        $finalHeader = Database::fetch('SELECT discount_amount, discount_reason, freight_charge, freight_tax_rate, discount_approved FROM sales_orders WHERE id = ?', [$soId]);
        $totalsCheck = self::totals($finalLines, (float)$finalHeader['discount_amount'], (float)$finalHeader['freight_charge'], (float)$finalHeader['freight_tax_rate']);
        if ((float)$finalHeader['discount_amount'] > $totalsCheck['before_discount'] + 0.004) {
            throw AppException::validation(['discount_amount' => 'Discount is more than the order value']);
        }
        $lineCaps = [];
        $finalQty = Pricing::quantities($finalLines);
        foreach ($finalLines as $fk => $fl) {
            $pr = Pricing::resolve((int)$fl['variant_id'], $priceChannel, $schoolId, $partyId, $finalQty[$fk], $so['order_date']);
            $lineCaps[] = $pr['discount_cap'] ?? null;
        }
        $discEval = self::evaluateDiscounts($finalLines, (float)$finalHeader['discount_amount'], $finalHeader['discount_reason'], $lineCaps, $totalsCheck['before_discount']);

        $totals = self::recalcTotals($soId);
        if ($totals['total'] <= 0 && (float)$so['total'] > 0) throw AppException::validation(['discount_amount' => 'The order discount is more than the new order value']);
        $revNo = self::addRevision($request, $soId, 'amend', $reason, $before, $changes, (float)$so['total'], $totals['total']);
        Audit::log($request, 'so_amended', 'sales_orders', $soId, ['total' => (float)$so['total']], ['total' => $totals['total'], 'revision' => $revNo, 'reason' => $reason, 'changes' => $changes]);

        $discGate = ['hold' => false, 'approval_id' => null, 'violations' => []];
        $pricingChanged = $new || (bool)array_filter($changes, fn($c) => in_array($c['field'], ['qty', 'rate', 'removed', 'discount_pct', 'discount_amount'], true));
        if ($pricingChanged || !$discEval['needs_approval']) Database::update('sales_orders', ['discount_approved' => 0], ['id' => $soId]);
        if ($discEval['needs_approval'] && (!(int)$finalHeader['discount_approved'] || $pricingChanged)) {
            $discGate = self::discountGate($request, $soId, 'amend', $discEval, $finalHeader['discount_reason']);
        }

        // A bigger order is checked against the credit limit like a new one (after discount exception gate).
        $gate = ['hold' => false, 'warning' => null, 'approval_id' => null];
        if (!$discGate['hold']) {
            if ($discountRejected) Database::update('sales_orders', ['status' => 'confirmed', 'hold_note' => null], ['id' => $soId]);
            if ($discountRejected || $totals['total'] > (float)$so['total'] + 0.004) $gate = CreditControl::gate($request, $soId, 'amend');
            if (!$gate['hold']) self::reserve($soId, $request);
        }
        return [
            'revision_no' => $revNo,
            'hold' => $gate['hold'],
            'discount_hold' => $discGate['hold'],
            'warning' => $gate['warning'],
            'approval_id' => $discGate['approval_id'] ?? $gate['approval_id'],
            'total_before' => (float)$so['total'],
            'total_after' => $totals['total'],
        ];
    }

    /**
     * Close what is still undelivered on one line (SL-f): the quantity becomes what was delivered, its reservation is
     * released, the order's money and status are recomputed and the change goes in the revision log.
     * @return array{revision_no:int, closed:float, status:string}
     */
    public static function shortClose(Request $request, int $soId, int $lineId, string $reason): array
    {
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$so['fulfil_location_id']);
        if (!in_array($so['status'], ['confirmed', 'to_produce', 'ready', 'part_dispatched'], true)) {
            throw AppException::invalidState($so['status'] === 'credit_hold' ? 'This order is on credit hold — resolve that first.' : 'Only an order still being delivered can have a line short-closed (this one is ' . str_replace('_', ' ', $so['status']) . ').');
        }
        $line = Database::fetch('SELECT * FROM sales_order_lines WHERE id = ? AND so_id = ? FOR UPDATE', [$lineId, $soId]);
        if (!$line) throw AppException::notFound('Order line');
        $open = round((float)$line['qty'] - (float)$line['dispatched_qty'], 3);
        $v = Stock::variant((int)$line['variant_id']);
        if ($open <= 0.0005) throw AppException::businessRule($v['label'] . ' has been delivered in full — nothing is left to close.');
        $othersOpen = (float)Database::value('SELECT COALESCE(SUM(qty),0) FROM sales_order_lines WHERE so_id = ? AND id <> ?', [$soId, $lineId]);
        if ((float)$line['dispatched_qty'] <= 0.0005 && $othersOpen <= 0.0005) throw AppException::businessRule('This is the only line with anything on it. To drop the order, cancel it instead.');

        $before = self::snapshot($soId);
        if ((float)$line['reserved_qty'] > 0) Stock::reserve((int)$line['variant_id'], (int)$so['fulfil_location_id'], -(float)$line['reserved_qty']);
        $disp = (float)$line['dispatched_qty'];
        $rate = (float)$line['rate'];
        $m = Pricing::line($disp, $rate, round($disp * $rate * (float)$line['discount_pct'] / 100, 2), (float)$line['tax_rate'], self::taxIncluded($line['price_rule_id'] !== null ? (int)$line['price_rule_id'] : null));
        Database::execute('UPDATE sales_order_lines SET qty = ?, amount = ?, reserved_qty = 0, short_closed_qty = short_closed_qty + ?, short_close_reason = ? WHERE id = ?',
            [$disp, $m['total'], $open, mb_substr($reason, 0, 255), $lineId]);
        $totals = self::recalcTotals($soId);
        $changes = [['line' => $v['label'], 'field' => 'short_closed', 'from' => (float)$line['qty'], 'to' => $disp]];
        $revNo = self::addRevision($request, $soId, 'short_close', $reason, $before, $changes, (float)$so['total'], $totals['total']);
        Audit::log($request, 'so_line_short_closed', 'sales_orders', $soId, ['qty' => (float)$line['qty']], ['line' => $lineId, 'closed' => $open, 'reason' => $reason, 'revision' => $revNo]);
        $status = self::refresh($soId);
        return ['revision_no' => $revNo, 'closed' => $open, 'status' => $status];
    }

    /** What still needs making or buying, per producible line: ordered − reserved − dispatched − in production. */
    public static function shortfall(int $soId): array
    {
        $lines = Cast::rows(Database::fetchAll(
            "SELECT sl.id AS so_line_id, sl.variant_id, v.variant_sku, v.size, i.id AS item_id, i.name AS item_name, i.item_type, i.sourcing, i.uom, i.customizable,
                    sl.qty, sl.reserved_qty, sl.dispatched_qty, sl.proof_approved, sl.printed_name, sl.logo_ref, sl.fulfilment, sl.fit_type, sl.pattern_id, p.name AS pattern_name,
                    " . self::SHORT_QTY . " AS short_qty, " . self::FIT_PENDING . " AS fit_pending,
                    (SELECT COALESCE(SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
                      WHERE " . self::MATCHED_WORK . " AND w.status NOT IN ('cancelled','closed','completed')) AS in_production
               FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN patterns p ON p.id = sl.pattern_id
              WHERE sl.so_id = ?
                AND i.item_type NOT IN ('accessory', 'essential')
                AND (sl.fit_type <> 'standard' OR (i.sourcing <> 'purchased' AND sl.fulfilment <> 'buy'))
              ORDER BY sl.id", [$soId]
        ), ['qty', 'reserved_qty', 'dispatched_qty', 'short_qty', 'fit_pending', 'in_production'], ['customizable', 'proof_approved'], ['so_line_id', 'variant_id', 'item_id', 'pattern_id']);
        // Older cards may only name the order. Use their remaining standard work once, on a compatible line.
        $legacy = Database::fetchAll("SELECT wl.variant_id, w.pattern_id, SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)) AS remaining
            FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
            WHERE w.sales_order_id = ? AND wl.so_line_id IS NULL AND w.status NOT IN ('cancelled','closed','completed')
            GROUP BY wl.variant_id, w.pattern_id ORDER BY w.pattern_id IS NULL, w.pattern_id, wl.variant_id", [$soId]);
        foreach ($legacy as $work) {
            $remaining = (float)$work['remaining'];
            $pattern = $work['pattern_id'] === null ? null : (int)$work['pattern_id'];
            $compatible = array_filter($lines, fn($line) => $line['fit_type'] === 'standard'
                && $line['variant_id'] === (int)$work['variant_id']
                && ($line['pattern_id'] === null || $line['pattern_id'] === $pattern));
            uasort($compatible, fn($a, $b) => ($b['pattern_id'] !== null) <=> ($a['pattern_id'] !== null));
            foreach ($compatible as $key => $line) {
                if ($remaining <= 0.0005) break;
                $take = min($remaining, max(0.0, $line['short_qty'] - $line['in_production']));
                $lines[$key]['in_production'] += $take;
                $remaining -= $take;
            }
        }
        return $lines;
    }

    /**
     * Website order import (FR-049..FR-052, BR-08). The external order id is
     * unique on sales_orders, so a duplicate or delayed webhook finds the order
     * already there and changes nothing. Unknown SKUs fail the event into the
     * exception queue instead of creating a half order.
     *
     * @return array{0:int, 1:bool} [sales order id, created now]
     */
    public static function websiteOrderId(array $connector, array $order): string
    {
        $value = $order[$connector['order_id_field'] ?: 'id'] ?? $order['id'] ?? '';
        return is_scalar($value) ? trim((string)$value) : '';
    }

    public static function createFromWebsite(array $connector, array $order, ?int $userId): array
    {
        $ext = self::websiteOrderId($connector, $order);
        if ($ext === '') throw AppException::validation(['id' => 'The website order has no id']);
        $extId = $connector['store_id'] . ':' . $ext;
        if (mb_strlen($extId) > 80) throw AppException::validation(['id' => 'The website order id is too long']);
        $existing = Database::fetch('SELECT * FROM sales_orders WHERE external_order_id = ? FOR UPDATE', [$extId]);
        if ($existing) {
            self::websiteReceipt($connector, $order, $existing, $ext, $userId);
            return [(int)$existing['id'], false];
        }

        $cust = is_array($order['customer'] ?? null) ? $order['customer'] : [];
        // A text address, or an object such as {line1, line2, city, state, pincode}.
        $addr = $order['shipping_address'] ?? null;
        $shipTo = is_array($addr) ? implode(', ', array_filter(array_map(fn($v) => is_scalar($v) ? trim((string)$v) : '', $addr))) : trim((string)$addr);
        $shipTo = $shipTo === '' ? null : mb_substr($shipTo, 0, 255);
        $shipState = $order['shipping_state_code'] ?? (is_array($addr) ? ($addr['state_code'] ?? null) : null);
        $shipState = is_scalar($shipState) ? Gst::stateOf((string)$shipState, null) : null;
        $mobile = Phone::normalise((string)($cust['phone'] ?? ''));
        $partyId = $mobile !== '' ? Database::value('SELECT id FROM parties WHERE mobile = ? LIMIT 1', [$mobile]) : null;
        $isB2B = !empty($order['is_b2b']) || !empty($cust['company']);
        if (!$partyId) {
            $partyId = Database::insert('parties', [
                'code' => Sequence::next('party'), 'name' => mb_substr((string)($cust['company'] ?? $cust['name'] ?? 'Website customer'), 0, 160),
                'is_customer' => 1, 'is_institution' => $isB2B ? 1 : 0,
                'mobile' => Phone::isValid($mobile) ? $mobile : null, 'email' => isset($cust['email']) ? mb_substr(strtolower((string)$cust['email']), 0, 190) : null,
                'address' => $shipTo,
                'city' => isset($cust['city']) ? mb_substr((string)$cust['city'], 0, 80) : null,
                'gstin' => isset($cust['gstin']) && preg_match('/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/', strtoupper((string)$cust['gstin'])) ? strtoupper((string)$cust['gstin']) : null,
            ]);
        }
        $lines = [];
        foreach ((array)($order['lines'] ?? []) as $i => $l) {
            $sku = trim((string)($l['sku'] ?? ''));
            $extVar = trim((string)($l['variant_id'] ?? ''));
            $vid = $extVar !== '' ? Database::value('SELECT variant_id FROM sku_mappings WHERE connector_id = ? AND external_variant_id = ?', [$connector['id'], $extVar]) : null;
            $vid ??= $sku !== '' ? Database::value('SELECT id FROM item_variants WHERE variant_sku = ? OR barcode = ?', [$sku, $sku]) : null;
            if (!$vid) throw new AppException("Unknown SKU on line " . ($i + 1) . ": " . ($sku ?: $extVar), 422, 'unknown_sku');
            $qty = (float)($l['qty'] ?? 0);
            if ($qty <= 0) throw AppException::validation(['lines' => 'Line ' . ($i + 1) . ' has no quantity']);
            $c = is_array($l['customization'] ?? null) ? $l['customization'] : [];
            $lines[] = [
                'variant_id' => (int)$vid, 'qty' => $qty, 'rate' => round((float)($l['price'] ?? 0), 2), 'external_line_id' => isset($l['id']) ? (string)$l['id'] : null,
                'printed_name' => isset($c['name']) ? mb_substr((string)$c['name'], 0, 120) : null,
                'role_title' => isset($c['role']) ? mb_substr((string)$c['role'], 0, 120) : null,
                'logo_ref' => isset($c['logo']) ? mb_substr((string)$c['logo'], 0, 255) : null,
                'placement' => isset($c['placement']) ? mb_substr((string)$c['placement'], 0, 80) : null,
                'preview_ref' => isset($c['preview']) ? mb_substr((string)$c['preview'], 0, 255) : null,
                // The website already shows the customer an approved preview (SRS §4.5).
                'proof_approved' => !empty($c['preview']) ? 1 : 0,
            ];
        }
        if (!$lines) throw AppException::validation(['lines' => 'The website order has no lines']);

        $loc = (int)$connector['fulfil_location_id'];
        $subtotal = 0.0;
        $tax = 0.0;
        foreach ($lines as &$l) {
            $p = null;
            $v = Stock::variant($l['variant_id']);
            if ($l['rate'] <= 0) {
                $schoolId = Database::value('SELECT school_id FROM items WHERE id = ?', [$v['item_id']]);
                $p = Pricing::resolve($l['variant_id'], 'online', $schoolId ? (int)$schoolId : null, (int)$partyId, $l['qty']);
                $l['rate'] = $p['rate'] ?? 0.0;
                $l['price_rule_id'] = $p['rule_id'] ?? null;
            }
            $taxRate = $p['tax_rate'] ?? (float)(Database::value('SELECT tax_rate FROM items WHERE id = ?', [$v['item_id']]) ?? 0);
            $l['tax_included'] = (int)($p['tax_included'] ?? true);
            $taxRate = Pricing::slab((float)($p['item_tax_rate'] ?? $taxRate), $v['item_type'], $l['qty'] * $l['rate'], (float)$l['qty'], (bool)$l['tax_included']);
            $m = Pricing::line($l['qty'], $l['rate'], 0, $taxRate, (bool)$l['tax_included']);
            $l['tax_rate'] = $taxRate;
            $l['amount'] = $m['total'];
            $subtotal += $m['taxable'];
            $tax += $m['tax'];
        }
        unset($l);
        $header = [
            'so_no' => Sequence::next('sales_order'), 'channel' => $isB2B ? 'institution' : 'website', 'party_id' => (int)$partyId,
            'ship_to' => $shipTo,
            'shipping_state_code' => $shipState,
            'fulfil_location_id' => $loc, 'order_date' => date('Y-m-d'),
            'required_date' => date('Y-m-d', strtotime('+' . (int)Settings::num('default_buffer_days', 7) . ' days')),
            'notes' => 'Imported from ' . $connector['name'] . (isset($order['payment_status']) ? ' — payment ' . $order['payment_status'] : ''),
            'subtotal' => round($subtotal, 2), 'tax_amount' => round($tax, 2), 'total' => round($subtotal + $tax, 2),
            'status' => 'confirmed', 'external_order_id' => $extId, 'source' => 'website', 'created_by' => $userId,
        ];
        $soId = Database::insert('sales_orders', $header);
        foreach ($lines as $l) Database::insert('sales_order_lines', ['so_id' => $soId] + $l);
        self::websiteReceipt($connector, $order, ['id' => $soId] + $header, $ext, $userId);
        self::reserve($soId);
        return [$soId, true];
    }

    private static function websiteReceipt(array $connector, array $order, array $so, string $ext, ?int $userId): void
    {
        if (($order['payment_status'] ?? '') !== 'paid' || $so['status'] === 'cancelled' || (float)($so['advance_amount'] ?? 0) > 0) return;
        $payment = is_array($order['payment'] ?? null) ? $order['payment'] : [];
        $ref = trim((string)($payment['reference'] ?? $order['payment_reference'] ?? $ext));
        if ($ref === '' || mb_strlen($ref) > 80) throw AppException::validation(['payment.reference' => 'Enter the gateway payment reference']);
        $method = strtolower((string)($payment['method'] ?? $order['payment_method'] ?? 'bank'));
        $method = ['gateway' => 'bank', 'online' => 'bank', 'bank_transfer' => 'bank', 'credit_card' => 'card', 'debit_card' => 'card'][$method] ?? $method;
        $date = $payment['payment_date'] ?? $order['payment_date'] ?? date('Y-m-d');
        $loc = (int)($payment['location_id'] ?? $connector['fulfil_location_id']);
        $in = new Input(['date' => $date, 'amount' => $payment['amount'] ?? $order['payment_amount'] ?? $so['total']]);
        $date = $in->date('date', true);
        $amount = $in->money('amount', true);
        $in->done();
        if ($date > date('Y-m-d')) throw AppException::validation(['payment.date' => 'Receipt date cannot be in the future']);
        if (!(int)Stock::location($loc)['is_active']) throw AppException::validation(['payment.location_id' => 'Choose an active receipt location']);
        if ($amount > (float)$so['total']) throw AppException::validation(['payment.amount' => 'Receipt is more than the order value']);
        $key = hash('sha256', $connector['id'] . '|' . $ref);
        if (Database::value('SELECT 1 FROM order_payments WHERE so_id = ? AND gateway_key IS NOT NULL AND gateway_key <> ?', [$so['id'], $key])) {
            throw AppException::conflict('This order already has a verified gateway receipt.');
        }
        OrderPayments::post($so, $loc, $method, $amount, 'advance', $ref, $date, $userId, null, $key);
    }
}
