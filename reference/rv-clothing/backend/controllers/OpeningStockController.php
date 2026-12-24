<?php
declare(strict_types=1);

/**
 * IN-08 Opening Stock — load the quantities and costs a location starts with, from a grid or a file the
 * browser has already parsed. Always checked first (preview), then posted all together or not at all.
 *   POST /stock/opening/preview { rows: [{ sku | barcode, location_code, qty | metres, unit_cost, lot_no? }], as_of? }
 *   POST /stock/opening         { rows, as_of?, notes? }  (Idempotency-Key required)
 * A row is refused when the SKU or the location is unknown, the quantity or cost is wrong, a fabric has no
 * roll / lot number, the same SKU / location / lot is listed twice, or the SKU already has stock history at that
 * location (use an adjustment then). Opening stock is posted as `opening` movements with their unit cost.
 */
class OpeningStockController
{
    private const MAX_ROWS = 2000;

    public function index(Request $request): void
    {
        $params = [];
        $scope = Scope::sql($request->user, 'm.location_id', $params);
        if ($locationId = (int)$request->query('location_id', 0)) {
            Scope::assert($request, $locationId);
            $scope .= ' AND m.location_id = ?';
            $params[] = $locationId;
        }
        [$rows, $page] = ListQuery::run($request, 'b.id, b.batch_no, b.as_of, b.notes, b.created_at, b.created_by, x.row_count, x.total_value',
            "FROM opening_stock_batches b JOIN (
                SELECT m.source_id, COUNT(*) AS row_count, SUM(ROUND(m.qty * m.unit_cost, 2)) AS total_value
                FROM stock_movements m WHERE m.source_type = 'opening_stock' AND m.movement_type = 'opening'$scope
                GROUP BY m.source_id
             ) x ON x.source_id = b.id",
            $params, ['date' => 'b.as_of', 'posted' => 'b.created_at'], 'posted', 'desc');
        Response::paginated(Cast::rows($rows, ['total_value'], [], ['id', 'row_count', 'created_by']), $page);
    }

    public function preview(Request $request): void
    {
        [$rows, $asOf] = self::input($request);
        Response::success(self::check($request, $rows) + ['as_of' => $asOf ?? date('Y-m-d')]);
    }

    public function store(Request $request): void
    {
        [$rows, $asOf, $notes] = self::input($request);
        Idempotency::run($request, 'stock.opening', function () use ($request, $rows, $asOf, $notes) {
            $no = Sequence::next('opening_stock');
            $res = self::check($request, $rows, true);
            if ($res['totals']['errors'] > 0) {
                $bad = array_values(array_filter($res['rows'], fn($r) => $r['errors']));
                throw new AppException($res['totals']['errors'] . ' row(s) have problems — fix them and try again.', 422, 'validation_error', ['rows' => array_map(fn($r) => ['row' => $r['row'], 'errors' => $r['errors']], $bad)]);
            }
            $uid = (int)$request->user['user_id'];
            $date = $asOf ?? date('Y-m-d');
            $movedAt = $date === date('Y-m-d') ? date('Y-m-d H:i:s') : $date . ' 00:00:00';
            $batch = Database::insert('opening_stock_batches', ['batch_no' => $no, 'as_of' => $date, 'row_count' => count($res['rows']), 'total_value' => $res['totals']['value'], 'notes' => $notes, 'created_by' => $uid]);
            foreach ($res['rows'] as $r) {
                $x = $r['resolved'];
                if ($x['uom'] === 'm') {
                    Database::insert('fabric_rolls', [
                        'roll_no' => $x['lot_no'], 'barcode' => $x['lot_no'], 'variant_id' => $x['variant_id'], 'lot_no' => $x['lot_no'],
                        'home_location_id' => $x['location_id'], 'metres_received' => $x['qty'], 'created_by' => $uid,
                        'supplier_lot' => $x['supplier_lot'], 'shade' => $x['shade'], 'width_in' => $x['width_in'],
                    ]);
                }
                Stock::move($x['variant_id'], $x['location_id'], $x['lot_no'], $x['qty'], 'opening', 'opening_stock', $batch, null, $uid, 'on_hand', "Opening stock $no", $x['unit_cost'], false, $movedAt);
            }
            Audit::log($request, 'opening_stock_posted', 'opening_stock_batches', $batch, null, ['batch_no' => $no, 'rows' => count($res['rows']), 'value' => $res['totals']['value'], 'as_of' => $date]);
            return [['id' => $batch, 'batch_no' => $no, 'rows' => count($res['rows']), 'value' => $res['totals']['value'], 'as_of' => $date], "Opening stock $no posted — " . Stock::many(count($res['rows']), 'line'), 201];
        }, true);
    }

    /** @return array{0: array, 1: ?string, 2: ?string} */
    private static function input(Request $request): array
    {
        $in = new Input($request->body());
        $raw = $in->rows('rows', true, self::MAX_ROWS, 'row');
        $asOf = $in->date('as_of', false, 'As on date');
        $notes = $in->str('notes', false, 255);
        $in->done();
        if ($asOf !== null && $asOf > date('Y-m-d')) throw AppException::validation(['as_of' => 'The date cannot be in the future']);
        return [$raw, $asOf, $notes];
    }

    /**
     * Check every row. Nothing is written.
     * @return array{rows: list<array>, totals: array}
     */
    public static function check(Request $request, array $raw, bool $lock = false): array
    {
        $rows = [];
        $seen = [];
        $seenRolls = [];
        $rowNumbers = [];
        $value = 0.0;
        $errors = 0;
        $qtyByUom = [];
        foreach ($raw as $i => $r) {
            $e = [];
            $n = filter_var($r['row'] ?? $i + 1, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 1048576]]);
            if ($n === false || isset($rowNumbers[$n])) {
                $e[] = 'Give a unique positive source row number.';
                $n = $i + 1;
            }
            $rowNumbers[$n] = true;
            $w = [];
            $x = null;
            $sku = self::text($r['sku'] ?? null);
            $barcode = self::text($r['barcode'] ?? null);
            $locCode = self::text($r['location_code'] ?? $r['location'] ?? null);
            $lot = self::text($r['lot_no'] ?? null) ?? '';
            $supplierLot = self::text($r['supplier_lot'] ?? null);
            $shade = self::text($r['shade'] ?? null);
            $width = self::number($r['width_in'] ?? null);
            $v = null;
            if ($sku === null && $barcode === null) $e[] = 'Give the SKU or the barcode.';
            else {
                $bySku = $sku !== null ? Database::fetch('SELECT id FROM item_variants WHERE variant_sku = ? LIMIT 1', [$sku]) : null;
                $byBar = $barcode !== null ? Database::fetch('SELECT id FROM item_variants WHERE barcode = ? UNION SELECT variant_id AS id FROM variant_barcodes WHERE barcode = ? LIMIT 1', [$barcode, $barcode]) : null;
                if ($sku !== null && !$bySku) $e[] = "Unknown SKU \"$sku\".";
                elseif ($barcode !== null && !$byBar) $e[] = "Unknown barcode \"$barcode\".";
                elseif ($bySku && $byBar && (int)$bySku['id'] !== (int)$byBar['id']) $e[] = 'The SKU and the barcode belong to different items.';
                else $v = Stock::variant((int)($bySku['id'] ?? $byBar['id']));
            }
            if ($v && !(int)$v['stock_tracked']) { $e[] = $v['label'] . ' is not kept in stock.'; $v = null; }

            $loc = null;
            if ($locCode === null) $e[] = 'Give the location code.';
            else {
                $l = Database::fetch('SELECT id FROM locations WHERE code = ?', [$locCode]);
                if (!$l) $e[] = "Unknown location \"$locCode\".";
                else {
                    $loc = Stock::location((int)$l['id']);
                    if (!(int)$loc['tracks_stock'] || !(int)$loc['is_active']) { $e[] = $loc['name'] . ' does not hold stock.'; $loc = null; }
                    elseif (!Scope::allows($request->user, (int)$loc['id'])) { $e[] = 'You do not work at ' . $loc['name'] . '.'; $loc = null; }
                }
            }

            $qty = self::number($r['qty'] ?? null);
            $metres = self::number($r['metres'] ?? null);
            if ($qty === false || $metres === false) $e[] = 'Quantity must be a number.';
            else {
                if ($qty === null && $metres !== null) $qty = $metres;
                elseif ($qty !== null && $metres !== null && abs($qty - $metres) > 0.0005) $e[] = 'Quantity and metres do not match.';
                if ($qty === null) $e[] = 'Give the quantity.';
                elseif ($qty <= 0) $e[] = 'Quantity must be more than zero.';
                elseif (round($qty, 3) != $qty) $e[] = 'Quantity can have at most 3 decimals.';
                elseif ($v && $v['uom'] !== 'm' && abs($qty - round($qty)) > 0.0001) $e[] = $v['label'] . ' is counted in whole ' . ($v['uom'] === 'pc' ? 'pieces' : 'sets') . '.';
            }
            $costRaw = $r['unit_cost'] ?? $r['cost'] ?? null;
            $cost = self::number($costRaw);
            if ($cost === false) $e[] = 'Cost must be a number.';
            elseif ($cost === null) $e[] = 'Give the cost per unit (0 if it has none).';
            elseif ($cost < 0 || $cost > 9999999.99) $e[] = 'Cost is out of range.';
            elseif (round($cost, 2) != $cost) $e[] = 'Cost can have at most 2 decimals.';
            elseif ($cost == 0.0) $w[] = 'Cost is 0 — this stock will be valued at nothing.';

            if ($v) {
                if ($v['uom'] === 'm') {
                    if ($supplierLot !== null && mb_strlen($supplierLot) > 60) $e[] = 'Supplier lot is too long (60 characters at most).';
                    if ($shade !== null && mb_strlen($shade) > 40) $e[] = 'Shade is too long (40 characters at most).';
                    if ($width === false || ($width !== null && ($width <= 0 || $width > 9999.99 || round($width, 2) != $width))) $e[] = 'Width must be positive, with at most 2 decimals.';
                    if ($lot === '') $e[] = 'Fabric needs a roll / lot number.';
                    elseif (mb_strlen($lot) > 30) $e[] = 'Lot number is too long (30 characters at most).';
                    else {
                        $rollKey = mb_strtolower($lot);
                        if (isset($seenRolls[$rollKey])) $e[] = 'Roll / lot is listed twice (same as row ' . $seenRolls[$rollKey] . ').';
                        elseif (Barcodes::taken($lot) || Database::value('SELECT 1 FROM fabric_rolls WHERE lot_no = ? OR roll_no = ? LIMIT 1', [$lot, $lot])) $e[] = "Roll / lot \"$lot\" is already in use.";
                    }
                } elseif ($lot !== '' || $supplierLot !== null || $shade !== null || $width !== null) $e[] = 'Lot numbers and roll specs are for fabric only.';
            }

            if ($v && $loc) {
                $key = $v['id'] . '|' . $loc['id'] . '|' . $lot;
                if (isset($seen[$key])) $e[] = 'Listed twice (same as row ' . $seen[$key] . ').';
                elseif (!$e) $seen[$key] = $n; // a row that is wrong anyway does not make a later good one a duplicate
                if (Database::value("SELECT 1 FROM stock_movements WHERE variant_id = ? AND location_id = ?
                    AND (movement_type <> 'opening' OR source_type <> 'opening_stock' OR lot_no = ?) LIMIT 1" . ($lock ? ' FOR UPDATE' : ''),
                    [(int)$v['id'], (int)$loc['id'], $lot])) {
                    $e[] = $v['label'] . ' already has stock history at ' . $loc['name'] . ' — use a stock adjustment instead.';
                }
            }
            if (!$e && $v && $loc && $qty !== null && $cost !== null) {
                $x = ['variant_id' => (int)$v['id'], 'location_id' => (int)$loc['id'], 'lot_no' => $lot, 'qty' => (float)$qty, 'unit_cost' => (float)$cost, 'uom' => $v['uom'], 'label' => $v['label'], 'sku' => $v['variant_sku'], 'location_name' => $loc['name'], 'value' => round($qty * $cost, 2)];
                $x += ['supplier_lot' => $supplierLot, 'shade' => $shade, 'width_in' => $width];
                if ($v['uom'] === 'm') $seenRolls[mb_strtolower($lot)] = $n;
                $value += $x['value'];
                $qtyByUom[$v['uom']] = round(($qtyByUom[$v['uom']] ?? 0) + $qty, 3);
            }
            if ($e) $errors++;
            $rows[] = ['row' => $n, 'errors' => $e, 'warnings' => $w, 'resolved' => $x, 'label' => $v['label'] ?? null, 'location_name' => $loc['name'] ?? null];
        }
        return ['rows' => $rows, 'totals' => ['rows' => count($rows), 'errors' => $errors, 'ok' => count($rows) - $errors, 'value' => round($value, 2), 'qty_by_uom' => $qtyByUom]];
    }

    private static function text(mixed $v): ?string
    {
        if ($v === null) return null;
        $v = trim((string)$v);
        return $v === '' ? null : $v;
    }

    /** null = blank, false = not a number */
    private static function number(mixed $v): float|false|null
    {
        if ($v === null || (is_string($v) && trim($v) === '')) return null;
        if (is_bool($v)) return false;
        $s = str_replace(',', '', trim((string)$v));
        return is_numeric($s) ? (float)$s : false;
    }
}
