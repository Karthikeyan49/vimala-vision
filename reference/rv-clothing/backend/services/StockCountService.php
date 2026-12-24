<?php
declare(strict_types=1);

/**
 * The rules of a stock-take session (IN-a), kept out of the controller so the approval handler posts a count
 * with exactly the code the "Post" button uses.
 *
 *   • A line is one SKU (and lot, for fabric) at the count's location.
 *   • Its counted quantity is rebuilt from the entries (scans and typed totals): the adds since the last "set".
 *   • The book quantity is read again every time a line is counted, so selling can go on during the count:
 *     variance = counted − book at that moment. Posting moves exactly that difference.
 *   • Posting writes one `stock_count` movement per line with a difference; a line the stock cannot cover
 *     (a short count when the goods have since been sold) refuses the whole post.
 */
final class StockCountService
{
    /** SQL: this counted line is a big difference that should be counted again (alias l = line, c = count). */
    public const FLAG_SQL = "(l.counted_qty IS NOT NULL AND l.status <> 'recount' AND ABS(l.variance) >= c.flag_min_qty - 0.0005 AND (l.book_qty_at_count <= 0 OR ABS(l.variance) * 100 >= c.flag_pct * l.book_qty_at_count))";

    public const OPEN_STATUSES = ['counting', 'in_review', 'pending_approval'];

    /** Fields that tell the book quantity or the difference: hidden from counters of a blind count. */
    public const BOOK_FIELDS = ['book_qty_at_start', 'book_qty_at_count', 'variance', 'variance_value', 'unit_cost', 'flagged'];

    /** The count row, 404 when missing, location scope enforced. */
    public static function load(Request $request, int $id, bool $lock = false): array
    {
        $c = Database::fetch('SELECT * FROM stock_counts WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$c) throw AppException::notFound('Stock count');
        Scope::assert($request, (int)$c['location_id']);
        return $c;
    }

    /** True while counters must not see what the book says. */
    public static function hidesBook(array $count): bool
    {
        return (int)$count['blind'] === 1 && in_array($count['status'], ['draft', 'counting'], true);
    }

    /** SQL select list for a line (alias l; c count; v variant; i item; ib bin) with the label and the bin. */
    public static function lineSelect(): string
    {
        return "l.id, l.count_id, l.variant_id, l.lot_no, l.book_qty_at_start, l.counted_qty, l.book_qty_at_count, l.variance, l.unit_cost, l.variance_value,
                l.status, l.recount, l.extra, l.counted_at, " . Stock::LABEL_SQL . " AS label, v.variant_sku AS sku, v.barcode, i.uom, i.item_type, ib.bin_code,
                " . self::FLAG_SQL . " AS flagged, cu.name AS counted_by_name";
    }

    public static function lineFrom(): string
    {
        return "FROM stock_count_lines l
                JOIN stock_counts c ON c.id = l.count_id
                JOIN item_variants v ON v.id = l.variant_id
                JOIN items i ON i.id = v.item_id
                LEFT JOIN item_bins ib ON ib.variant_id = l.variant_id AND ib.location_id = c.location_id
                LEFT JOIN users cu ON cu.user_id = l.counted_by";
    }

    public static function castLine(array $r, bool $hideBook): array
    {
        $r = Cast::row($r, ['book_qty_at_start', 'counted_qty', 'book_qty_at_count', 'variance', 'unit_cost', 'variance_value'], ['recount', 'extra', 'flagged'], ['id', 'count_id', 'variant_id']);
        if ($hideBook) foreach (self::BOOK_FIELDS as $f) $r[$f] = $f === 'flagged' ? false : null;
        return $r;
    }

    /** Counts of lines by state, and the money, for the header and the progress bar. */
    public static function progress(array $count, bool $hideBook): array
    {
        $r = Database::fetch(
            "SELECT COUNT(*) AS lines_total,
                    COALESCE(SUM(l.status = 'pending'), 0) AS pending,
                    COALESCE(SUM(l.status = 'counted'), 0) AS counted,
                    COALESCE(SUM(l.status = 'recount'), 0) AS recount,
                    COALESCE(SUM(l.extra), 0) AS extra,
                    COALESCE(SUM(" . self::FLAG_SQL . "), 0) AS flagged,
                    COALESCE(SUM(l.counted_qty IS NOT NULL AND l.variance <> 0), 0) AS with_variance,
                    COALESCE(SUM(IF(l.variance_value < 0, l.variance_value, 0)), 0) AS short_value,
                    COALESCE(SUM(IF(l.variance_value > 0, l.variance_value, 0)), 0) AS excess_value,
                    COALESCE(SUM(l.counted_qty IS NOT NULL AND l.variance <> 0 AND l.unit_cost IS NULL), 0) AS no_cost
               FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id WHERE l.count_id = ?", [(int)$count['id']]);
        $out = [
            'lines' => (int)$r['lines_total'], 'pending' => (int)$r['pending'], 'counted' => (int)$r['counted'], 'recount' => (int)$r['recount'], 'extra' => (int)$r['extra'],
            'flagged' => (int)$r['flagged'], 'with_variance' => (int)$r['with_variance'], 'no_cost' => (int)$r['no_cost'],
            'short_value' => round((float)$r['short_value'], 2), 'excess_value' => round((float)$r['excess_value'], 2),
        ];
        $out['net_value'] = round($out['short_value'] + $out['excess_value'], 2);
        $out['abs_value'] = round(abs($out['short_value']) + $out['excess_value'], 2);
        if ($hideBook) foreach (['flagged', 'with_variance', 'no_cost', 'short_value', 'excess_value', 'net_value', 'abs_value'] as $k) $out[$k] = null;
        return $out;
    }

    // ── starting ───────────────────────────────────────────────────────────

    /** Fill a draft count with the lines of its scope and move it to "counting". */
    public static function start(Request $request, array $count, ?array $variantIds): void
    {
        $id = (int)$count['id'];
        $loc = (int)$count['location_id'];
        $location = Stock::location($loc);
        if (!(int)$location['tracks_stock'] || !(int)$location['is_active']) throw AppException::businessRule($location['name'] . ' does not hold stock.');

        $p = [$loc];
        $where = 'b.location_id = ? AND i.stock_tracked = 1';
        if ($count['scope'] === 'category') { $where .= ' AND i.item_type = ?'; $p[] = $count['category']; }
        $rows = [];
        if ($count['scope'] === 'items') {
            $variantIds = array_values(array_unique(array_map('intval', $variantIds ?? [])));
            if (!$variantIds) throw AppException::validation(['variant_ids' => 'Choose the items to count']);
            $ph = Database::placeholders($variantIds);
            $found = Database::fetchAll("SELECT v.id FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id IN ($ph) AND i.stock_tracked = 1", $variantIds);
            $ok = array_map(fn($r) => (int)$r['id'], $found);
            if (count($ok) !== count($variantIds)) throw AppException::validation(['variant_ids' => 'Some of the chosen items are not kept in stock']);
            $have = [];
            foreach (Database::fetchAll("SELECT variant_id, lot_no, on_hand FROM stock_balances WHERE location_id = ? AND on_hand <> 0 AND variant_id IN ($ph)", array_merge([$loc], $variantIds)) as $b) {
                $rows[] = [(int)$b['variant_id'], (string)$b['lot_no'], (float)$b['on_hand']];
                $have[(int)$b['variant_id']] = true;
            }
            foreach ($variantIds as $vid) if (!isset($have[$vid])) $rows[] = [$vid, '', 0.0];
        } else {
            foreach (Database::fetchAll(
                "SELECT b.variant_id, b.lot_no, b.on_hand FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id
                  WHERE $where AND b.on_hand <> 0 ORDER BY b.variant_id, b.lot_no", $p) as $b) {
                $rows[] = [(int)$b['variant_id'], (string)$b['lot_no'], (float)$b['on_hand']];
            }
        }
        if (!$rows) throw AppException::businessRule('There is no stock at ' . $location['name'] . ' for this scope — nothing to count.');

        // One open count at a time for the same goods at the same place, or two posts would adjust it twice.
        $vids = array_values(array_unique(array_column($rows, 0)));
        $clash = Database::fetch(
            "SELECT c.count_no FROM stock_counts c JOIN stock_count_lines l ON l.count_id = c.id
              WHERE c.location_id = ? AND c.id <> ? AND c.status IN ('counting','in_review','pending_approval') AND l.variant_id IN (" . Database::placeholders($vids) . ') LIMIT 1',
            array_merge([$loc, $id], $vids));
        if ($clash) throw AppException::businessRule($clash['count_no'] . ' is already counting some of these items at ' . $location['name'] . '. Post or cancel it first.');

        foreach (array_chunk($rows, 400) as $chunk) {
            $ph = implode(',', array_fill(0, count($chunk), '(?, ?, ?, ?)'));
            $params = [];
            foreach ($chunk as [$vid, $lot, $book]) array_push($params, $id, $vid, $lot, $book);
            Database::execute("INSERT INTO stock_count_lines (count_id, variant_id, lot_no, book_qty_at_start) VALUES $ph", $params);
        }
        Database::execute("UPDATE stock_counts SET status = 'counting', started_at = NOW() WHERE id = ?", [$id]);
    }

    // ── counting ───────────────────────────────────────────────────────────

    /**
     * Find what a scanned code or an explicit target means in this count.
     * @return array{line: array, created: bool}
     */
    public static function target(array $count, array $e): array
    {
        $countId = (int)$count['id'];
        if (!empty($e['line_id'])) {
            $line = Database::fetch('SELECT * FROM stock_count_lines WHERE id = ? AND count_id = ? FOR UPDATE', [(int)$e['line_id'], $countId]);
            if (!$line) throw AppException::validation(['line_id' => 'That line is not part of this count']);
            return ['line' => $line, 'created' => false];
        }
        $variantId = (int)($e['variant_id'] ?? 0);
        $lot = isset($e['lot_no']) && $e['lot_no'] !== null ? (string)$e['lot_no'] : null;
        if (!$variantId) {
            $code = trim((string)($e['code'] ?? ''));
            if ($code === '') throw AppException::validation(['code' => 'Scan a barcode or choose an item']);
            if (Database::value('SELECT 1 FROM piece_barcodes WHERE code = ? LIMIT 1', [strtoupper($code)])) {
                PieceBarcodes::assertStockCountPiece($countId, (int)$count['location_id'], $code);
            }
            [$variantId, $rollLot] = self::resolveCode($code);
            if ($rollLot !== null) $lot = $rollLot;
        }
        $lines = Database::fetchAll('SELECT * FROM stock_count_lines WHERE count_id = ? AND variant_id = ? FOR UPDATE', [$countId, $variantId]);
        $variant = Stock::variant($variantId);
        if ($lot !== null) {
            foreach ($lines as $l) if ($l['lot_no'] === $lot) return ['line' => $l, 'created' => false];
        } elseif (count($lines) === 1) {
            return ['line' => $lines[0], 'created' => false];
        } elseif (count($lines) > 1) {
            foreach ($lines as $l) if ($l['lot_no'] === '') return ['line' => $l, 'created' => false];
            $lots = array_map(fn($l) => $l['lot_no'], $lines);
            throw new AppException($variant['label'] . ' is held in lots (' . implode(', ', $lots) . '). Scan the roll label or pick the lot.', 422, 'needs_lot', ['lots' => $lots]);
        }
        // Not in the book when the count started: found on the shelf.
        if ($count['scope'] === 'items') throw AppException::businessRule($variant['label'] . ' is not one of the items chosen for this count.');
        if ($count['scope'] === 'category' && $variant['item_type'] !== $count['category']) {
            throw AppException::businessRule($variant['label'] . ' is not a ' . str_replace('_', ' ', (string)$count['category']) . ' item — this count covers ' . str_replace('_', ' ', (string)$count['category']) . ' only.');
        }
        if (!(int)$variant['stock_tracked']) throw AppException::businessRule($variant['label'] . ' is not kept in stock.');
        $lot ??= '';
        if ($variant['uom'] !== 'm' && $lot !== '') $lot = '';
        $book = Stock::bucket($variantId, (int)$count['location_id'], $lot, 'on_hand');
        $lineId = Database::insert('stock_count_lines', ['count_id' => $countId, 'variant_id' => $variantId, 'lot_no' => $lot, 'book_qty_at_start' => $book, 'extra' => 1]);
        return ['line' => Database::fetch('SELECT * FROM stock_count_lines WHERE id = ?', [$lineId]), 'created' => true];
    }

    /** @return array{0:int,1:?string} variant id and, for a fabric roll label, the lot */
    public static function resolveCode(string $code): array
    {
        try {
            $res = BarcodeResolver::resolve($code, ['allow_sku' => true, 'reject_closed_bundle_tag' => true]);
        } catch (AppException $e) {
            if ($e->getCode() === 404) {
                throw AppException::validation(['code' => "No item has the barcode or SKU \"$code\"."]);
            }
            throw $e;
        }
        if ($res['type'] === 'package') {
            if (!empty($res['stocked']) && !empty($res['variant_id'])) {
                return [(int)$res['variant_id'], null];
            }
            $kind = $res['kind'] ?? 'set';
            throw AppException::businessRule("'{$res['label']}' is a {$kind} — scan the individual pieces inside it.");
        }
        if ($res['type'] === 'roll') {
            return [(int)$res['variant_id'], (string)$res['lot_no']];
        }
        return [(int)$res['variant_id'], null];
    }

    /** Record one entry on a line and bring the line up to date. Returns the line row after the change (with _entry_qty). */
    public static function enter(array $count, array $line, string $mode, float $qty, string $source, ?string $code, int $userId, ?string $countedAt = null): array
    {
        $variant = Stock::variant((int)$line['variant_id']);
        $cleanCode = $code !== null ? trim($code) : null;
        if ($cleanCode !== null && $cleanCode !== '') {
            try {
                $resolved = BarcodeResolver::resolve($cleanCode, ['allow_sku' => true, 'reject_closed_bundle_tag' => true]);
            } catch (AppException $e) {
                if ($e->getCode() !== 404) throw $e;
                $resolved = null;
            }
            if ($resolved && $resolved['type'] === 'piece') {
                $upper = (string)$resolved['code'];
                PieceBarcodes::assertStockCountPiece((int)$count['id'], (int)$count['location_id'], $upper);
                if ($mode === 'add' && abs($qty - 1.0) > 0.0005) {
                    throw AppException::validation(['qty' => 'Scanning a unique piece barcode counts 1 piece at a time.']);
                }
                $cleanCode = $upper;
            } elseif ($resolved && $source === 'scan' && $mode === 'add' && abs($qty - 1.0) < 0.0005) {
                if ($resolved['type'] === 'supplier_barcode' && (float)$resolved['qty'] > 1.0) {
                    $qty = (float)$resolved['qty'];
                } elseif ($resolved['type'] === 'bundle_tag' && (float)$resolved['qty'] > 0) {
                    $qty = (float)$resolved['qty'];
                }
            }
        }
        Stock::assertWholeUnits($variant, $qty);
        // The first count after a recount request replaces the old one.
        if ($line['status'] === 'recount') $mode = 'set';
        if ($mode === 'set' && $qty < 0) throw AppException::validation(['qty' => 'A counted total cannot be negative']);
        $current = $line['counted_qty'] === null ? 0.0 : (float)$line['counted_qty'];
        if ($mode === 'add' && round($current + $qty, 3) < 0) {
            throw AppException::businessRule('That would take the count of ' . $variant['label'] . ' below zero (it is ' . Stock::fmt($current) . ').');
        }
        Database::insert('stock_count_entries', [
            'count_id' => (int)$count['id'], 'line_id' => (int)$line['id'], 'variant_id' => (int)$line['variant_id'], 'lot_no' => $line['lot_no'],
            'mode' => $mode, 'qty' => $qty, 'source' => $source, 'code' => $cleanCode !== null ? mb_substr($cleanCode, 0, 80) : null, 'user_id' => $userId,
        ]);
        $rebuilt = self::rebuild($count, (int)$line['id'], $userId, true, $countedAt);
        $rebuilt['_entry_qty'] = $qty;
        return $rebuilt;
    }

    /** Rebuild a line's counted quantity from its live entries; refresh the book quantity when $refreshBook. */
    public static function rebuild(array $count, int $lineId, ?int $userId, bool $refreshBook, ?string $countedAt = null): array
    {
        $line = Database::fetch('SELECT * FROM stock_count_lines WHERE id = ? FOR UPDATE', [$lineId]);
        $entries = Database::fetchAll('SELECT mode, qty FROM stock_count_entries WHERE line_id = ? AND voided = 0 ORDER BY id', [$lineId]);
        if (!$entries) {
            Database::execute("UPDATE stock_count_lines SET counted_qty = NULL, book_qty_at_count = NULL, variance = NULL, unit_cost = NULL, variance_value = NULL,
                               status = 'pending', counted_by = NULL, counted_at = NULL WHERE id = ?", [$lineId]);
            return Database::fetch('SELECT * FROM stock_count_lines WHERE id = ?', [$lineId]);
        }
        $counted = 0.0;
        foreach ($entries as $e) $counted = $e['mode'] === 'set' ? (float)$e['qty'] : round($counted + (float)$e['qty'], 3);
        $counted = max(0.0, round($counted, 3));
        $book = $refreshBook || $line['book_qty_at_count'] === null
            ? Stock::bucket((int)$line['variant_id'], (int)$count['location_id'], $line['lot_no'], 'on_hand')
            : (float)$line['book_qty_at_count'];
        // A paper sheet typed in later: the book as it was when the shelf was counted, before what was sold or moved since.
        if ($refreshBook && $countedAt !== null) {
            $book = round($book - (float)Database::value("SELECT COALESCE(SUM(qty), 0) FROM stock_movements WHERE variant_id = ? AND location_id = ? AND lot_no = ? AND bucket = 'on_hand' AND moved_at > ?",
                [(int)$line['variant_id'], (int)$count['location_id'], $line['lot_no'], $countedAt]), 3);
        }
        $variance = round($counted - $book, 3);
        $cost = self::cost((int)$line['variant_id']);
        $recount = (int)$line['recount'] || $line['status'] === 'recount' ? 1 : 0;
        Database::execute(
            "UPDATE stock_count_lines SET counted_qty = ?, book_qty_at_count = ?, variance = ?, unit_cost = ?, variance_value = ?, status = 'counted', recount = ?,
                    counted_by = COALESCE(?, counted_by), counted_at = COALESCE(?, NOW()) WHERE id = ?",
            [$counted, $book, $variance, $cost, round($variance * ($cost ?? 0.0), 2), $recount, $userId, $countedAt, $lineId]);
        return Database::fetch('SELECT * FROM stock_count_lines WHERE id = ?', [$lineId]);
    }

    public static function cost(int $variantId): ?float
    {
        static $cache = [];
        if (!array_key_exists($variantId, $cache)) $cache[$variantId] = Valuation::bookUnitCost($variantId);
        return $cache[$variantId];
    }

    // ── posting ────────────────────────────────────────────────────────────

    /**
     * What posting would move: for each line the quantity and value of the difference. Uncounted lines follow the policy
     * ('zero' = counted as 0 against today's book; 'keep' = left alone).
     * @return array{rows: list<array>, abs_value: float, uncounted: int, recount: int}
     */
    public static function plan(array $count, string $policy): array
    {
        $loc = (int)$count['location_id'];
        $rows = [];
        $abs = 0.0;
        $uncounted = 0;
        $recount = 0;
        foreach (Database::fetchAll('SELECT * FROM stock_count_lines WHERE count_id = ? ORDER BY id', [(int)$count['id']]) as $l) {
            if ($l['status'] === 'recount') { $recount++; continue; }
            if ($l['counted_qty'] === null) {
                $uncounted++;
                if ($policy !== 'zero') continue;
                $book = Stock::bucket((int)$l['variant_id'], $loc, $l['lot_no'], 'on_hand');
                if ($book == 0.0) continue;
                $cost = self::cost((int)$l['variant_id']);
                $rows[] = ['line' => $l, 'counted' => 0.0, 'book' => $book, 'variance' => -$book, 'cost' => $cost, 'value' => round(-$book * ($cost ?? 0.0), 2)];
                $abs += abs(-$book * ($cost ?? 0.0));
                continue;
            }
            $var = (float)$l['variance'];
            if ($var == 0.0) continue;
            $rows[] = ['line' => $l, 'counted' => (float)$l['counted_qty'], 'book' => (float)$l['book_qty_at_count'], 'variance' => $var,
                'cost' => $l['unit_cost'] === null ? null : (float)$l['unit_cost'], 'value' => (float)$l['variance_value']];
            $abs += abs((float)$l['variance_value']);
        }
        $unknownQty = [];
        foreach ($rows as $r) {
            if ($r['variance'] >= 0 || $r['cost'] !== null) continue;
            $unit = Stock::variant((int)$r['line']['variant_id'])['uom'];
            $unknownQty[$unit] = ($unknownQty[$unit] ?? 0.0) + abs($r['variance']);
        }
        return ['rows' => $rows, 'abs_value' => round($abs, 2), 'uncounted' => $uncounted, 'recount' => $recount,
            'unknown_large_loss' => $unknownQty && max($unknownQty) > Settings::num('adjustment_approval_qty', 50)];
    }

    /** Post the differences as stock movements and close the count. Call inside a transaction, with the count locked. */
    public static function post(Request $request, array $count, string $policy, int $userId): array
    {
        $plan = self::plan($count, $policy);
        if ($plan['recount'] > 0) throw AppException::businessRule($plan['recount'] . ' line(s) are waiting for a recount. Count them again or cancel the recount first.');
        $loc = (int)$count['location_id'];
        $posted = 0;
        $codesCreated = 0;
        foreach ($plan['rows'] as $r) {
            $l = $r['line'];
            if ($l['counted_qty'] === null) { // uncounted, treated as zero
                Database::execute("UPDATE stock_count_lines SET counted_qty = 0, book_qty_at_count = ?, variance = ?, unit_cost = ?, variance_value = ?, status = 'counted', counted_at = NOW(), counted_by = ? WHERE id = ?",
                    [$r['book'], $r['variance'], $r['cost'], $r['value'], $userId, (int)$l['id']]);
            }
            if ($r['variance'] < 0) OrderFlow::loseFrom((int)$l['variant_id'], $loc, -$r['variance'], 'missing at stock count ' . $count['count_no'], $request);
            Stock::move((int)$l['variant_id'], $loc, $l['lot_no'], $r['variance'], 'stock_count', 'stock_count', (int)$count['id'], (int)$l['id'], $userId, 'on_hand',
                'Stock count ' . $count['count_no'] . ($l['counted_qty'] === null ? ' (not counted — taken as zero)' : ''), $r['cost']);
            if ($r['variance'] < 0) {
                PieceBarcodes::voidMissingStockCountPieces((int)$count['id'], (int)$l['id'], (int)$l['variant_id'], $loc, abs($r['variance']), (string)$count['count_no'], $userId);
            } else {
                $codesCreated += PieceBarcodes::registerStockCountSurplus(
                    (int)$count['id'], (string)$count['count_no'], (int)$l['variant_id'], $loc, $r['variance'], $r['cost'], $userId
                );
            }
            $posted++;
        }
        Database::execute("UPDATE stock_counts SET status = 'posted', uncounted_policy = ?, posted_at = NOW(), posted_by = ? WHERE id = ?", [$policy, $userId, (int)$count['id']]);
        Audit::log($request, 'stock_count_posted', 'stock_counts', (int)$count['id'], null, ['count_no' => $count['count_no'], 'lines_moved' => $posted, 'abs_value' => $plan['abs_value'], 'uncounted_policy' => $policy, 'piece_codes_created' => $codesCreated]);
        return ['lines_moved' => $posted, 'abs_value' => $plan['abs_value'], 'uncounted' => $plan['uncounted']];
    }
}
