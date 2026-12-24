<?php
declare(strict_types=1);

/**
 * SL-02 Retail & Stall POS — one fast billing page for the Karur/Namakkal shops
 * and temporary school stalls, offline-first (SRS §8).
 *
 *   register  the browser becomes a POS device of one location (ST-02 device)
 *   catalog   items, prices (from the ONE price engine) and last-known stock,
 *             cached on the device for billing without a network
 *   sync      bills made on the device — online the same moment, offline later.
 *             (device, local_id) is unique, so a retry never bills or deducts
 *             twice (UAT-10, UAT-11). A bill is never refused once the customer
 *             has paid: an oversell, a stale price or a tender mismatch is
 *             posted and flagged Needs Review in the exception queue.
 *
 * ERP standard (database/018_pos_plus.sql): bills attach to the device's shift; card, on-account and
 * credit-voucher tenders; price override with a reason; void; counter returns can give a credit
 * voucher. Shifts and cash movements are ShiftController; vouchers are VoucherController.
 */
class PosController
{
    // POST /pos/register { device_code }
    public function register(Request $request): void
    {
        $in = new Input($request->body());
        $code = strtoupper((string)$in->str('device_code', true, 30, 'Device ID'));
        $in->done();
        $d = Database::fetch('SELECT d.*, l.name AS location_name, l.type AS location_type, l.is_active AS location_active FROM pos_devices d JOIN locations l ON l.id = d.location_id WHERE d.device_code = ?', [$code]);
        if (!$d || !(int)$d['is_active']) throw AppException::notFound('Active POS device ' . $code);
        if (!(int)$d['location_active']) throw AppException::businessRule($d['location_name'] . ' is closed.');
        self::assertCashier($request, $d);
        Audit::log($request, 'pos_device_registered', 'pos_devices', (int)$d['id']);
        Response::success(self::deviceInfo($d), 'This browser is now ' . $d['name']);
    }

    // GET /pos/devices — devices this user may bill on.
    public function devices(Request $request): void
    {
        $params = [];
        $where = " WHERE d.is_active = 1 AND l.is_active = 1" . Scope::sql($request->user, 'd.location_id', $params);
        $rows = Database::fetchAll("SELECT d.*, l.name AS location_name, l.type AS location_type FROM pos_devices d JOIN locations l ON l.id = d.location_id $where ORDER BY l.name, d.name", $params);
        $out = [];
        foreach ($rows as $d) {
            $allowed = Database::fetchColumn('SELECT user_id FROM pos_device_cashiers WHERE device_id = ?', [$d['id']]);
            if ($allowed && !in_array((int)$request->user['user_id'], array_map('intval', $allowed), true) && !Permission::can($request->user, 'integrations.manage')) continue;
            $out[] = self::deviceInfo($d);
        }
        Response::success($out);
    }

    // GET /pos/catalog?device_id=
    public function catalog(Request $request): void
    {
        $d = $this->device($request, (int)$request->query('device_id', 0));
        $loc = (int)$d['location_id'];
        $channel = Pricing::channelFor($d['location_type']);
        // Only the total free quantity in active warehouses is visible outside the cashier's locations.
        // Aggregate lots before joining the shop's rack so each variant occurs exactly once.
        $rows = Database::fetchAll(
            "SELECT v.id, v.variant_sku, v.size, v.colour, v.tier, v.barcode, i.id AS item_id, i.sku, i.name, i.short_name, i.print_name, i.item_type, i.uom, i.category, i.school_id, i.wearer, i.tax_rate, i.stock_tracked, i.barcode_per_piece,
                    i.kit_fabric_variant_id, i.kit_metres, i.sales_discount_pct, i.lock_discount, i.loyalty_discount_pct,
                    " . Stock::LABEL_SQL . " AS label,
                    COALESCE(NULLIF(TRIM(i.hsn_code), ''), (
                        SELECT TRIM(part.hsn_code) FROM bundles pkg JOIN bundle_items bi ON bi.bundle_id = pkg.id
                        JOIN item_variants pv ON pv.id = bi.variant_id JOIN items part ON part.id = pv.item_id
                        WHERE pkg.variant_id = v.id AND pkg.stocked = 1 AND NULLIF(TRIM(part.hsn_code), '') IS NOT NULL
                        ORDER BY part.tax_rate DESC, bi.qty * part.base_rate DESC, bi.id LIMIT 1
                    )) AS hsn_code, ib.bin_code AS rack,
                    COALESCE(q.available, 0) AS available, COALESCE(q.godown_available, 0) AS godown_available
               FROM item_variants v JOIN items i ON i.id = v.item_id
               LEFT JOIN item_bins ib ON ib.variant_id = v.id AND ib.location_id = ?
               LEFT JOIN (
                   SELECT b.variant_id, SUM(IF(b.location_id = ?, b.on_hand - b.reserved, 0)) AS available,
                          SUM(IF(l.type = 'warehouse' AND l.is_active = 1, b.on_hand - b.reserved, 0)) AS godown_available
                     FROM stock_balances b JOIN locations l ON l.id = b.location_id
                    WHERE b.location_id = ? OR (l.type = 'warehouse' AND l.is_active = 1)
                    GROUP BY b.variant_id
               ) q ON q.variant_id = v.id
              WHERE v.is_active = 1 AND i.is_active = 1
              ORDER BY i.name, v.sort_order", [$loc, $loc, $loc]
        );
        $schools = Database::fetchAll('SELECT id, name, group_id FROM schools WHERE is_active = 1 ORDER BY name');
        $breaks = [];
        foreach (Database::fetchAll("SELECT item_id, variant_id, school_id, school_group_id, min_qty
            FROM price_rules WHERE is_active = 1 AND party_id IS NULL AND channel IN (?, 'all')
            AND valid_from <= CURDATE() AND (valid_to IS NULL OR valid_to >= CURDATE()) ORDER BY min_qty", [$channel]) as $rule) {
            $breaks[(int)$rule['item_id']][] = $rule;
        }
        [$gstLimit, $gstAbove] = Pricing::garmentSlab();
        $pool = Pricing::poolSizes();
        $sizePriced = Pricing::sizePriced();
        $out = [];
        $catalogItems = [];
        foreach ($rows as $r) {
            $r = Cast::row($r, ['tax_rate', 'available', 'godown_available', 'kit_metres', 'sales_discount_pct', 'loyalty_discount_pct'], ['stock_tracked', 'barcode_per_piece', 'lock_discount'], ['item_id', 'school_id', 'kit_fabric_variant_id']);
            $p = Pricing::resolve($r['id'], $channel);
            // A kit sold without stock of its own is limited by its fabric.
            if (!$r['stock_tracked'] && $r['kit_fabric_variant_id'] && $r['kit_metres'] > 0) {
                $can = INF;
                foreach (DispatchController::setFabrics((int)$r['id']) as [$fab, $each]) $can = min($can, floor((Stock::available($fab, $loc) + 0.0005) / $each));
                $r['available'] = $can === INF ? 0 : $can;
            }
            $candidates = array_filter($breaks[$r['item_id']] ?? [], fn($rule) => $rule['variant_id'] === null || (int)$rule['variant_id'] === (int)$r['id']);
            $generic = $special = [];
            foreach ($candidates as $rule) {
                if ($rule['school_id'] === null && $rule['school_group_id'] === null) $generic[] = $rule['min_qty'];
                else $special[] = $rule;
            }
            $schoolPrices = [];
            foreach ($schools as $school) {
                if ($r['school_id'] && $r['school_id'] !== (int)$school['id']) continue;
                $schoolBreaks = [];
                foreach ($special as $rule) {
                    if ($rule['school_id'] !== null && (int)$rule['school_id'] !== (int)$school['id']) continue;
                    if ($rule['school_group_id'] !== null && (int)$rule['school_group_id'] !== (int)$school['group_id']) continue;
                    $schoolBreaks[] = $rule['min_qty'];
                }
                if (!$schoolBreaks) continue;
                $schoolPrices[(int)$school['id']] = self::catalogPrices((int)$r['id'], $channel, (int)$school['id'], array_merge($generic, $schoolBreaks));
            }
            $r['price_breaks'] = self::catalogPrices((int)$r['id'], $channel, null, $generic);
            $r['school_prices'] = (object)$schoolPrices;
            $r['rate'] = $p['rate'] ?? 0.0;
            $r['price_rule_id'] = $p['rule_id'] ?? null;
            $r['tax_included'] = $p['tax_included'] ?? true;
            $r['discount_cap'] = $p['discount_cap'] ?? null;
            $r['pool_sizes'] = $pool && !isset($sizePriced[(int)$r['item_id']]);
            if ($r['item_type'] === 'garment' && $gstLimit > 0 && $r['tax_rate'] > 0 && $r['tax_rate'] < $gstAbove) $r += ['tax_limit' => $gstLimit, 'tax_above' => $gstAbove];
            $out[] = $r;
            $catalogItems[$r['id']] = $r;
        }
        // The rolls here, so a metre sale names the roll it is cut from — offline too (brief v2 I2).
        $rolls = Cast::rows(Database::fetchAll(
            "SELECT r.id AS roll_id, r.roll_no, r.barcode, r.variant_id, r.lot_no, b.on_hand AS metres, r.shade, r.width_in
               FROM fabric_rolls r JOIN stock_balances b ON b.variant_id = r.variant_id AND b.lot_no = r.lot_no AND b.location_id = ?
              WHERE r.status <> 'scrapped' AND b.on_hand > 0 ORDER BY r.variant_id, b.on_hand", [$loc]), ['metres', 'width_in'], [], ['roll_id', 'variant_id']);
        // Supplier barcodes and pack barcodes on a variant (brief v2 I8): a scan of either finds it.
        $alt = Cast::rows(Database::fetchAll('SELECT barcode, variant_id, pack_qty FROM variant_barcodes'), ['pack_qty'], [], ['variant_id']);
        // Meeting 3 · Item 3: per-piece unique barcodes currently in stock here (code -> variant).
        $pieceBarcodes = Cast::rows(
            Database::fetchAll("SELECT code, variant_id, sale_rate FROM piece_barcodes WHERE location_id = ? AND status = 'in_stock' ORDER BY id", [$loc]),
            ['sale_rate'], [], ['variant_id']
        );
        // Corporate clients (institutions that are not schools): their staff are billed as "Corporate" customers.
        $clients = Database::fetchAll('SELECT id, name FROM parties WHERE is_active = 1 AND is_institution = 1 AND is_school = 0 ORDER BY name');
        // Meeting 2: salespeople for the commission, sets and packages at their set price.
        $salespeople = Cast::rows(Database::fetchAll(
            'SELECT id, code, name, commission_pct FROM staff WHERE is_active = 1 AND is_salesperson = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY name', [$loc]),
            ['commission_pct'], [], ['id']);
        Database::execute('UPDATE pos_devices SET last_sync_at = NOW() WHERE id = ?', [$d['id']]);
        Response::success([
            'device' => self::deviceInfo($d), 'channel' => $channel, 'items' => $out, 'schools' => Cast::rows($schools, [], [], ['id', 'group_id']), 'clients' => Cast::rows($clients, [], [], ['id']),
            'stall_school_id' => (int)(PosSchool::event($loc, date('Y-m-d H:i:s'))['school_id'] ?? 0) ?: null,
            'rolls' => $rolls, 'alt_barcodes' => $alt, 'piece_barcodes' => $pieceBarcodes, 'bundle_tag_prefix' => 'BT-',
            // Every offer in force here, whatever the school; the counter picks those for the bill's school (brief v2 S1).
            'promotions' => Promotions::forContext($channel, $loc, null, date('Y-m-d'), true),
            'bundles' => BundleController::forCatalog($catalogItems), 'salespeople' => $salespeople,
            'policy' => ['allow_split_tender' => Settings::bool('allow_split_tender'), 'offline_policy' => $d['offline_policy'], 'can_discount' => Permission::can($request->user, 'pos.discount'),
                         'require_open_shift' => Settings::get('pos_require_open_shift', '1') === '1',
                         'max_discount_pct' => self::discountLimit(),
                         'can_collect_advance' => Permission::can($request->user, 'advances.collect'), 'can_add_student' => Permission::can($request->user, 'students.manage'),
                         'can_override_price' => Permission::can($request->user, 'pos.price_override'), 'can_void' => Permission::can($request->user, 'pos.void'), 'can_cash_out' => Permission::can($request->user, 'pos.cash_out'),
                         'can_return' => Permission::can($request->user, 'pos.return'), 'cash_out_limit' => Settings::num('pos_cash_out_limit'), 'credit_check_mode' => Settings::get('credit_check_mode', 'warn')],
            'shift' => ($sh = PosShifts::openFor((int)$d['id'])) ? PosShifts::present($sh + ['device_name' => $d['name'], 'device_code' => $d['device_code']]) : null,
            'cash_categories' => PosShifts::CATEGORIES, 'drop_targets' => PosShifts::dropTargets($loc),
            'business' => ['name' => Settings::get('business_name'), 'address' => Settings::get('business_address'), 'phone' => Settings::get('business_phone'), 'gstin' => Settings::get('business_gstin'), 'state_code' => Gst::businessState(), 'footer' => Settings::get('invoice_footer'),
                           'logo' => BusinessProfileController::logoDataUri()],
            'generated_at' => date('c'),
        ]);
    }

    private static function catalogPrices(int $variant, string $channel, ?int $school, array $breaks): array
    {
        $breaks[] = 0.001;
        $breaks = array_unique(array_map('floatval', $breaks), SORT_NUMERIC);
        sort($breaks, SORT_NUMERIC);
        $out = [];
        foreach ($breaks as $min) {
            $price = Pricing::resolve($variant, $channel, $school, null, $min);
            if ($price) $out[] = ['min_qty' => $min, 'rate' => $price['rate'], 'price_rule_id' => $price['rule_id'],
                'tax_included' => $price['tax_included'], 'discount_cap' => $price['discount_cap']];
        }
        return $out;
    }

    /**
     * POST /pos/sync { device_id, bills: [ { local_id, bill_no, billed_at, offline, school_id?, customer_name?, customer_phone?, customer_gstin?,
     *   customer_type?: walk_in|student, student_id?, student?: {school_id, name, admission_no?, dhobi_no?, gender?, class_name?, parent_name?, phone?},
     *   student_updates?: {class_name?, section?, gender?, parent_name?, admission_no?, dhobi_no?}  (a known student's details corrected at the counter),
     *   salesperson_id?, lines: [{variant_id, qty, rate, discount?, price_rule_id?, bundle_ref?, note?}],
     *   bundles?: [{ref, bundle_id, qty}], discount?, discount_reason?, payment_type: cash|upi|split|advance,
     *   cash_amount?, upi_amount?, advance_amount?, upi_ref?, tendered?, print_count? } ] }
     * A set is billed as its parts (lines sharing a bundle_ref) whose totals add up to the set price.
     * exchange?: { bill_id, reason, condition?, lines: [{source_line_id, qty}] } — items from an earlier bill come
     * back on this one (same-bill exchange): their value pays like a tender; any money given back is a refund and
     * needs pos.return. Online only: the first bill is checked as it is now.
     * An advance is taken off the student's balance; a typed student (made offline) is found by the
     * school's student ID / dhobi no., or added.
     * Each bill commits on its own, in the order sent, so one bad payload never blocks the queue.
     */
    public function sync(Request $request): void
    {
        $in = new Input($request->body());
        $deviceId = $in->int('device_id', true, 1, PHP_INT_MAX, 'Device');
        $bills = $in->rows('bills', false, 200, 'bill');
        $moves = $in->rows('cash_movements', false, 200, 'cash entry');
        if (!$bills && !$moves) $in->fail('bills', 'Add at least one bill');
        $in->done();
        $d = $this->device($request, $deviceId);
        $results = [];
        foreach ($bills as $raw) {
            $local = (string)($raw['local_id'] ?? '');
            try {
                $results[] = Database::transaction(fn() => $this->postBill($request, $d, $raw));
            } catch (AppException $e) {
                $message = $e->getMessage();
                $errors = $e->errors;
                if ($e->errorCode === 'pos_discount_approval') {
                    try {
                        $approvalId = self::requestDiscountApproval($request, $d, $raw, $message);
                        $message = "Discount approval #$approvalId is pending. Retry this bill after a supervisor approves it.";
                        $errors = ['approval_id' => (string)$approvalId];
                    } catch (AppException $approvalError) {
                        $message = $approvalError->getMessage();
                        $errors = $approvalError->errors;
                    }
                }
                $results[] = ['local_id' => $local, 'status' => 'rejected', 'message' => $message, 'errors' => $errors];
            }
        }
        // Cash in / out made on the device (possibly offline) goes up with the bills, after them, once each.
        $cashResults = [];
        foreach ($moves as $raw) {
            try {
                $cashResults[] = ['local_id' => (string)($raw['local_id'] ?? '')] + Database::transaction(fn() => PosShifts::postMovement($request, $d, $raw, true));
            } catch (AppException $e) {
                $cashResults[] = ['local_id' => (string)($raw['local_id'] ?? ''), 'status' => 'rejected', 'message' => $e->getMessage(), 'errors' => $e->errors];
            }
        }
        Database::execute('UPDATE pos_devices SET last_sync_at = NOW() WHERE id = ?', [$d['id']]);
        $accepted = count(array_filter($results, fn($r) => in_array($r['status'], ['accepted', 'needs_review', 'duplicate'], true)));
        Response::success(['results' => $results, 'cash_results' => $cashResults], "$accepted of " . count($results) . (count($results) === 1 ? ' bill sent' : ' bills sent') . ($cashResults ? ', ' . Stock::many(count($cashResults), 'cash entry', 'cash entries') : ''));
    }

    private function postBill(Request $request, array $d, array $raw): array
    {
        $in = new Input($raw);
        $local = (string)$in->str('local_id', true, 36, 'Local id');
        $billNo = (string)$in->str('bill_no', true, 40, 'Receipt no');
        $billedAt = $in->datetime('billed_at', true, 'Bill time');
        $offline = $in->bool('offline');
        // A stall whose close waits for approval takes no new bills (an offline bill is already sold and is never refused).
        if (!$offline) StallController::assertNotClosing((int)$d['location_id']);
        $shiftId = $in->int('shift_id', false, 1);
        $schoolId = $in->int('school_id', false, 1);
        $custName = $in->str('customer_name', false, 120);
        $custPhone = $in->str('customer_phone', false, 15);
        $custGstin = $in->str('customer_gstin', false, 15, 'Customer GSTIN');
        if ($custGstin !== null) {
            $custGstin = strtoupper(trim($custGstin));
            if (!Gst::validGstin($custGstin)) $in->fail('customer_gstin', 'Enter a valid customer GSTIN.');
        }
        $loyaltyCardNo = $in->str('loyalty_card_no', false, 40, 'Loyalty card no.');
        $billDiscount = $in->money('discount', false, true) ?? 0.0;
        $discReason = $in->str('discount_reason', false, 120);
        $ptype = $in->enum('payment_type', ['cash', 'upi', 'split', 'advance', 'exchange', 'card', 'account', 'mixed'], true, null, 'Payment type');
        $cash = $in->money('cash_amount', false, true) ?? 0.0;
        $upi = $in->money('upi_amount', false, true) ?? 0.0;
        $advance = $in->money('advance_amount', false, true) ?? 0.0;
        $card = $in->money('card_amount', false, true) ?? 0.0;
        $cardRef = $in->str('card_ref', false, 40, 'Card reference');
        $account = $in->money('account_amount', false, true) ?? 0.0;
        $partyId = $in->int('party_id', false, 1);
        $voucherRows = $in->rows('vouchers', false, 10, 'voucher');
        $offersOk = $in->bool('offers_ok', false);   // the customer said yes to offers on their phone
        $custType = $in->enum('customer_type', ['walk_in', 'student', 'corporate', 'regular'], false, 'walk_in');
        $studentId = $in->int('student_id', false, 1);
        $studentRaw = is_array($in->raw('student')) ? $in->raw('student') : null;
        // A known student whose details the counter corrected (class moved up, parent's name added).
        $studentUpdates = is_array($in->raw('student_updates')) ? $in->raw('student_updates') : null;
        $salesId = $in->int('salesperson_id', false, 1);
        $bundleRows = $in->rows('bundles', false, 100, 'set');
        $exchangeRaw = is_array($in->raw('exchange')) ? $in->raw('exchange') : null;
        $upiRef = $in->str('upi_ref', false, 60);
        $tendered = $in->money('tendered', false, true);
        $prints = $in->int('print_count', false, 0, 1000) ?? 0;
        $rows = $in->rows('lines', true, 200, 'item');
        $in->done();
        if (!preg_match('/^[A-Za-z0-9\-]{8,36}$/', $local)) throw AppException::validation(['local_id' => 'Local id is not valid']);
        if (!str_starts_with($billNo, $d['receipt_prefix'] . '-')) throw AppException::validation(['bill_no' => 'Receipt number does not belong to this device']);

        // Idempotent: the same device + local id is the same bill — never a second one.
        Database::fetch('SELECT id FROM pos_devices WHERE id = ? FOR UPDATE', [$d['id']]);
        $existing = Database::fetch('SELECT id, bill_no, sync_status FROM pos_bills WHERE device_id = ? AND local_id = ? FOR UPDATE', [$d['id'], $local]);
        if ($existing) {
            if ($prints > 0) Database::execute('UPDATE pos_bills SET print_count = GREATEST(print_count, ?) WHERE id = ?', [$prints, $existing['id']]);
            return ['local_id' => $local, 'status' => 'duplicate', 'bill_id' => (int)$existing['id'], 'bill_no' => $existing['bill_no'], 'message' => 'Already synced'];
        }
        if (Database::value('SELECT 1 FROM pos_bills WHERE bill_no = ?', [$billNo])) {
            throw AppException::conflict("Receipt number $billNo was already used by another bill on this device");
        }
        // Switched off while the counter was offline: the money is already taken, so the bill is kept and looked at.
        $splitOff = $ptype === 'split' && !Settings::bool('allow_split_tender');
        if ($splitOff && !$offline) throw AppException::validation(['payment_type' => 'Part cash, part UPI is not allowed']);

        $loc = (int)$d['location_id'];
        $channel = Pricing::channelFor($d['location_type']);
        $uid = (int)$request->user['user_id'];
        $issues = $splitOff ? [['payment', 'Paid part cash, part UPI while offline; this is switched off in Settings']] : [];
        $discountExceptions = [];
        $lines = [];
        $shift = $offline ? PosShifts::covering((int)$d['id'], $billedAt, true) : PosShifts::openFor((int)$d['id'], true);
        $staleShift = false;
        if ($offline && $shiftId) {
            $named = Database::fetch('SELECT * FROM pos_shifts WHERE id = ? AND device_id = ? AND opened_at <= ? AND (closed_at IS NULL OR closed_at >= ?) FOR UPDATE',
                [$shiftId, $d['id'], $billedAt, $billedAt]);
            if ($named) {
                $shift = $named;
            } else {
                $stale = Database::fetch('SELECT shift_no FROM pos_shifts WHERE id = ? AND device_id = ?', [$shiftId, $d['id']]);
                if (!$stale) throw AppException::validation(['shift_id' => 'The bill time is outside the selected counter shift.']);
                $staleShift = true;
                $issues[] = ['payment', "Offline bill time was outside cached shift {$stale['shift_no']}"];
            }
        }
        $configured = Settings::get('pos_require_open_shift');
        // Legacy clients omitted shift_id. Once a counter starts keeping shifts, it follows the same default.
        $reportsShift = array_key_exists('shift_id', $raw) || Database::value('SELECT 1 FROM pos_shifts WHERE device_id = ? LIMIT 1', [$d['id']]);
        $requireShift = $configured === '1' || ($configured === null && $reportsShift);
        if ((!$shift || (!$offline && $shiftId && $shiftId !== (int)$shift['id'])) && $requireShift) {
            if (!$offline || ($shiftId !== null && !$staleShift)) throw AppException::validation(['shift_id' => 'Open a shift on this counter before completing the sale.']);
            if (!$staleShift) $issues[] = ['payment', 'Historical offline bill has no shift covering its bill time'];
        }
        if (!$shift && $configured === '0') {
            Audit::log($request, 'pos_shift_exception', 'pos_devices', (int)$d['id'], null, ['local_id' => $local, 'billed_at' => $billedAt]);
        }

        // The customer: a school's student, a corporate client's staff member or a regular customer — chosen online,
        // or typed at an offline stall (found by the phone, the school's ID or the name, or added).
        $person = $custType !== 'walk_in';
        if ($person && !$studentId && $studentRaw) {
            $sd = StudentController::read($studentRaw + ['kind' => $custType] + ($custType === 'student' ? ['school_id' => $schoolId] : []), 'student');
            $known = StudentController::findExisting($sd);
            // Typed again for a person already on file (same ID, or same name on the same mobile): the newer class etc. is kept.
            if ($known) StudentController::updateFromCounter($request, $known, $sd);
            $studentId = $known ?? StudentController::create($request, $sd);
        } elseif ($person && $studentId && $studentUpdates) {
            StudentController::updateFromCounter($request, $studentId, $studentUpdates);
        }
        if (!$studentId && !$studentRaw && $loyaltyCardNo !== null) {
            $foundByCard = Database::value('SELECT id FROM students WHERE loyalty_card_no = ? AND is_active = 1 LIMIT 1', [$loyaltyCardNo]);
            if ($foundByCard) {
                $studentId = (int)$foundByCard;
            }
        }
        $student = null;
        if ($studentId) {
            $student = Database::fetch('SELECT id, kind, name, school_id, party_id, class_name, gender, phone, loyalty_card_no FROM students WHERE id = ?', [$studentId]);
            if (!$student) throw AppException::validation(['student_id' => 'Customer not found']);
            $custType = $student['kind'];
            if ($student['school_id'] !== null) $schoolId ??= (int)$student['school_id'];
            $custName ??= $student['name'];
            $custPhone ??= $student['phone'];
            if ($loyaltyCardNo === null && !empty($student['loyalty_card_no'])) {
                $loyaltyCardNo = (string)$student['loyalty_card_no'];
            }
        }
        if ($advance > 0 && !$student) throw AppException::validation(['advance_amount' => 'An advance can only be used for a customer on file']);
        $stallEvent = PosSchool::event($loc, $billedAt);
        $pricingSchool = $schoolId ?? ((int)($stallEvent['school_id'] ?? 0) ?: null);
        $schoolGroup = $pricingSchool ? ((int)Database::value('SELECT group_id FROM schools WHERE id = ?', [$pricingSchool]) ?: null) : null;
        $commission = null;
        if ($salesId) {
            $sp = Database::fetch('SELECT id, commission_pct FROM staff WHERE id = ? AND is_salesperson = 1', [$salesId]);
            if (!$sp) throw AppException::validation(['salesperson_id' => 'Salesperson not found']);
            $commission = (float)$sp['commission_pct'];
        }
        // Sets sold on this bill: ref => [bundle row, how many].
        $bundles = [];
        foreach ($bundleRows as $br) {
            $ref = (string)($br['ref'] ?? '');
            $b = Database::fetch('SELECT id, name, price, school_id, school_group_id, is_active, stocked FROM bundles WHERE id = ?', [(int)($br['bundle_id'] ?? 0)]);
            if ($ref === '' || !$b || (int)$b['stocked']) throw AppException::validation(['bundles' => 'A set on the bill is not known']);
            if (!(int)$b['is_active'] || !BundleController::eligible($b, $pricingSchool, $schoolGroup)) {
                $msg = $b['name'] . ((int)$b['is_active'] ? ' is for another school' : ' is inactive');
                if (!$offline) throw AppException::validation(['bundles' => $msg]);
                $issues[] = ['stale_catalog', $msg];
            }
            $bundles[$ref] = ['row' => $b, 'qty' => max(1, (int)($br['qty'] ?? 1)), 'total' => 0.0, 'parts' => []];
        }
        $subtotal = 0.0;
        $unlockedSubtotal = 0.0;
        $seenPieces = $children = [];
        $priceQty = Pricing::quantities(array_map(fn($r) => ['variant_id' => (int)$r['variant_id'], 'qty' => (float)$r['qty']],
            array_filter($rows, fn($r) => is_array($r) && empty($r['bundle_ref']) && is_numeric($r['variant_id'] ?? null) && is_numeric($r['qty'] ?? null))));
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', true, 1);
            $qty = $li->qty('qty', true, false, 'Quantity');
            $rate = $li->money('rate', true, true, 9999999.99, 'Rate');
            $hasDisc = $li->has('discount');
            $disc = $li->money('discount', false, true) ?? 0.0;
            $lineDiscPct = $li->num('discount_pct', false, 0, 100, 'Line discount %');
            $lineDiscReason = $li->str('discount_reason', false, 120, 'Line discount reason');
            $loyaltyDisc = round($li->money('loyalty_discount', false, true) ?? 0.0, 2);
            $ref = $li->str('bundle_ref', false, 36);
            $note = $li->str('note', false, 120);
            $lotNo = $li->str('lot_no', false, 40);          // the roll the metres were cut from (brief v2 I2)
            // The offer the counter applied (brief v2 S1): worked out again below and compared.
            $promoId = $li->int('promotion_id', false, 1);
            $promoDisc = $li->money('promo_discount', false, true) ?? 0.0;
            $origRate = $li->money('original_rate', false, true);
            $priceWhy = $li->str('price_reason', false, 120);
            $lineSalesId = $li->int('salesperson_id', false, 1);
            $pieceCode = $li->str('piece_code', false, 60, 'Piece barcode');
            $lineStudent = $li->int('student_id', false, 1);   // for another child than the bill's
            $in->absorb($li, "lines.$i");
            $in->done();
            if ($pieceCode !== null) {
                if (abs($qty - 1.0) > 0.0005 && !$offline) {
                    throw AppException::validation(["lines.$i.qty" => "Piece code $pieceCode is for 1 piece"]);
                }
                if (isset($seenPieces[$pieceCode])) {
                    if (!$offline) throw AppException::validation(["lines.$i.piece_code" => "Piece code $pieceCode is already on this bill"]);
                    $issues[] = ['oversold', "Piece code $pieceCode appeared more than once on offline bill"];
                }
                $seenPieces[$pieceCode] = true;
            }
            if ($lineStudent !== null && $lineStudent === ($student ? (int)$student['id'] : null)) $lineStudent = null;
            if ($lineStudent !== null) {
                $children[$lineStudent] ??= Database::fetch('SELECT id, name, school_id, class_name, gender FROM students WHERE id = ?', [$lineStudent]);
                if (!$children[$lineStudent]) throw AppException::validation(["lines.$i.student_id" => 'The other child is not on file']);
                if ((int)$children[$lineStudent]['school_id'] !== (int)$schoolId) throw AppException::validation(["lines.$i.student_id" => $children[$lineStudent]['name'] . ' is in another school: make a bill of its own']);
            }
            $lineCommission = null;
            if ($lineSalesId !== null) {
                $lsp = Database::fetch(
                    'SELECT id, commission_pct FROM staff WHERE id = ? AND is_active = 1 AND is_salesperson = 1 AND (location_id = ? OR location_id IS NULL)',
                    [$lineSalesId, $loc]
                );
                if (!$lsp) throw AppException::validation(["lines.$i.salesperson_id" => 'Salesperson not found at this location']);
                $lineCommission = (float)$lsp['commission_pct'];
            }
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            if ($ref !== null && !isset($bundles[$ref])) throw AppException::validation(["lines.$i" => 'A set line has no set']);
            // A stocked package sells as itself; the bill keeps what was in it (brief v2 S3).
            if ($note === null && ($pkg = Database::fetch('SELECT id FROM bundles WHERE variant_id = ? AND stocked = 1', [$vid]))) {
                $note = mb_substr('Contains: ' . implode(', ', array_map(fn($p) => Stock::fmt((float)$p['qty']) . ' × ' . $p['label'], Database::fetchAll(
                    'SELECT bi.qty, ' . Stock::LABEL_SQL . ' AS label FROM bundle_items bi JOIN item_variants v ON v.id = bi.variant_id JOIN items i ON i.id = v.item_id WHERE bi.bundle_id = ?', [(int)$pkg['id']]))), 0, 120);
            }
            $itemMeta = Database::fetch('SELECT category, item_type, tax_rate, lock_discount, sales_discount_pct, loyalty_discount_pct FROM items WHERE id = ?', [(int)$v['item_id']]);
            $itemLocked = (int)($itemMeta['lock_discount'] ?? 0) === 1;
            $p = Pricing::resolve($vid, $channel, $pricingSchool, null, $priceQty[$i] ?? $qty, substr($billedAt, 0, 10));
            // A piece with its own sticker sells at the price printed on it, as in SSRETAIL (meeting 3): goods bought
            // at different prices keep their own sticker price.
            if ($pieceCode !== null) {
                $sticker = Database::value('SELECT sale_rate FROM piece_barcodes WHERE code = ? AND variant_id = ?', [$pieceCode, $vid]);
                if ($sticker !== null && (float)$sticker > 0) {
                    $p = ['rate' => (float)$sticker, 'rule_id' => null, 'rule_name' => 'Sticker price', 'tax_included' => true,
                          'discount_cap' => $p['discount_cap'] ?? null, 'tax_rate' => $p['tax_rate'] ?? (float)($itemMeta['tax_rate'] ?? 0), 'source' => 'piece'];
                }
            }
            $override = null;
            if ($ref !== null) {
                // A part of a set carries its share of the set price, not its own price.
                if (!$p) {
                    $msg = $v['label'] . ' has no price for this school and quantity.';
                    if (!$offline) throw AppException::validation(["lines.$i" => $msg]);
                    $issues[] = ['stale_catalog', $msg];
                }
            } elseif ($p && abs($rate - $p['rate']) > 0.004 && (!$offline || $priceWhy !== null || ($origRate !== null && abs($origRate - $rate) > 0.004))) {
                // The cashier changed the price on purpose (POS-d): it needs the permission and a reason.
                if (!Permission::can($request->user, 'pos.price_override')) {
                    if (!$offline) throw AppException::forbidden($v['label'] . ': changing the price needs a supervisor (price override).');
                    $issues[] = ['price_mismatch', $v['label'] . ' price changed from ' . $p['rate'] . ' to ' . $rate . ' by someone without the price-override permission'];
                } elseif ($priceWhy === null) {
                    if (!$offline) throw AppException::validation(["lines.$i" => $v['label'] . ': give a reason for changing the price']);
                    $issues[] = ['price_mismatch', $v['label'] . ' price changed from ' . $p['rate'] . ' to ' . $rate . ' without a reason'];
                }
                $override = ['original_rate' => $p['rate'], 'override_reason' => $priceWhy, 'override_by' => $uid];
            } elseif (!$p) {
                $issues[] = ['price_mismatch', $v['label'] . ' had no current price; billed at ' . $rate];
            } elseif (abs($p['rate'] - $rate) > 0.004) {
                $issues[] = [$offline ? 'stale_catalog' : 'price_mismatch', $v['label'] . ' billed at ' . $rate . ', price rule says ' . $p['rate']];
            }
            $gross = round($qty * $rate, 2);
            if (!$hasDisc && $lineDiscPct !== null && $lineDiscPct > 0) {
                $disc = round($gross * $lineDiscPct / 100, 2) + $loyaltyDisc;
            } elseif ($loyaltyDisc > 0.004 && $disc < $loyaltyDisc - 0.004) {
                $disc = round($disc + $loyaltyDisc, 2);
            }
            if ($disc > $gross + 0.004) {
                if (!$offline) throw AppException::validation(["lines.$i.discount" => $v['label'] . ': discount cannot exceed line value']);
                $issues[] = ['price_mismatch', $v['label'] . ' discount ' . $disc . ' exceeds line value'];
            }
            $manualDisc = max(0.0, round($disc - $loyaltyDisc, 2));
            if ($loyaltyDisc > 0.004) {
                $maxLoyPct = (float)($itemMeta['loyalty_discount_pct'] ?? 0);
                $maxLoyAmt = round($gross * $maxLoyPct / 100, 2);
                if ($loyaltyCardNo === null || $loyaltyCardNo === '' || $maxLoyPct <= 0 || $loyaltyDisc > $maxLoyAmt + 0.05) {
                    if (!$offline) throw AppException::validation(["lines.$i.loyalty_discount" => $v['label'] . ': loyalty discount is not valid for this item or bill']);
                    $issues[] = ['price_mismatch', $v['label'] . ' loyalty discount ' . $loyaltyDisc . ' does not match card rule'];
                }
            }
            if ($itemLocked && $manualDisc > 0.004) {
                if (!$offline) throw AppException::validation(["lines.$i.discount" => $v['label'] . ': discount is locked on this item']);
                $issues[] = ['price_mismatch', $v['label'] . ' has discount locked'];
            }
            $preset = !$itemLocked && $lineDiscReason === null && abs($manualDisc - round($gross * (float)($itemMeta['sales_discount_pct'] ?? 0) / 100, 2)) <= 0.004;
            $cap = min(self::discountLimit(), $p['discount_cap'] ?? 100.0);
            // A discount inside the item's cap (the price rule's, or the shop-wide ceiling when the rule has none) is the cashier's call, as before.
            // Above it the permission, a reason and a second approval are needed (D-34).
            if ($manualDisc > round($gross * $cap / 100, 2) + 0.004 && !$preset) {
                if (!Permission::can($request->user, 'pos.discount')) self::discountViolation($issues, $offline, "lines.$i.discount", $v['label'] . ': a discount above ' . $cap . '% needs a supervisor', true);
                if (!$lineDiscReason) self::discountViolation($issues, $offline, "lines.$i.discount", $v['label'] . ': give a reason for the discount');
                $discountExceptions[] = $v['label'] . ': discount above ' . $cap . '%';
            }
            $priceCut = $override ? max(0, round(($p['rate'] - $rate) * $qty, 2)) : 0.0;
            if ($priceCut > 0.004 && $itemLocked) self::discountViolation($issues, $offline, "lines.$i.rate", $v['label'] . ': discount is locked on this item');
            if ($priceCut > 0.004 && $priceCut + $manualDisc > round(($gross + $priceCut) * $cap / 100, 2) + 0.004) {
                $discountExceptions[] = $v['label'] . ': price reduction and discount above ' . $cap . '%';
            }
            $itemTax = (float)($itemMeta['tax_rate'] ?? 0);
            if ($ref !== null) { $promoId = null; $promoDisc = 0.0; }
            if ($promoDisc > $qty * $rate - $disc + 0.004) throw AppException::validation(["lines.$i" => $v['label'] . ': the offer is more than the line']);
            $included = $ref !== null || ($p['tax_included'] ?? true);
            $taxRate = Pricing::slab($itemTax, $itemMeta['item_type'] ?? null, $qty * $rate - $disc - $promoDisc, $qty, $included);
            $m = Pricing::line($qty, $rate, $disc + $promoDisc, $taxRate, $included);
            $lines[] = ['variant_id' => $vid, 'qty' => $qty, 'rate' => $rate, 'price_rule_id' => $ref !== null ? null : ($p['rule_id'] ?? null),
                        'discount' => $disc, 'discount_pct' => $lineDiscPct !== null ? round($lineDiscPct, 2) : null, 'discount_reason' => $lineDiscReason,
                        'loyalty_discount' => $loyaltyDisc > 0 ? $loyaltyDisc : null, 'tax_rate' => $taxRate, 'line_total' => $m['total'],
                        'bundle_id' => $ref !== null ? (int)$bundles[$ref]['row']['id'] : null, 'bundle_ref' => $ref, 'note' => $note,
                        'lot_no' => $lotNo !== null && $lotNo !== '' && $v['uom'] === 'm' ? $lotNo : null,
                        'salesperson_id' => $lineSalesId, 'commission_pct' => $lineCommission, 'piece_code' => $pieceCode, 'student_id' => $lineStudent,
                        'promotion_id' => $promoDisc > 0 ? $promoId : null, 'promo_discount' => $promoDisc > 0 ? $promoDisc : 0.0,
                        '_category' => $itemMeta['category'] ?? null, '_manual_disc' => $manualDisc, '_locked' => $itemLocked, '_tax' => $m['tax'],
                        '_cap' => $cap, '_gross' => $gross, '_price_cut' => $priceCut, '_item_tax' => $itemTax, '_type' => $itemMeta['item_type'] ?? null, '_incl' => $included] + ($override ?? []);
            if ($ref !== null) { $bundles[$ref]['total'] += $m['total']; $bundles[$ref]['parts'][$vid] = ($bundles[$ref]['parts'][$vid] ?? 0) + $qty; }
            $subtotal += $m['total'];
            if (!$itemLocked) $unlockedSubtotal += $m['total'];
        }
        // Offers (brief v2 S1): the server works out the same engine on the billed lines and flags any difference.
        $engine = [];
        foreach ($lines as $k => $l) {
            $vv = Stock::variant($l['variant_id']);
            $engine[$k] = ['key' => $k, 'variant_id' => $l['variant_id'], 'item_id' => (int)$vv['item_id'], 'category' => $l['_category'],
                           'qty' => $l['qty'], 'rate' => $l['rate'], 'manual' => $l['_manual_disc'] > 0 || array_key_exists('original_rate', $l), 'bundle' => $l['bundle_ref'] !== null];
        }
        $offers = Promotions::forContext($channel, $loc, $pricingSchool, substr($billedAt, 0, 10));
        if ($offers || array_filter($lines, fn($l) => $l['promo_discount'] > 0)) {
            $want = Promotions::apply(array_values($engine), $offers)['lines'];
            foreach (array_values($lines) as $k => $l) {
                if (abs($want[$k]['promo_discount'] - $l['promo_discount']) > 0.05 || ($l['promo_discount'] > 0 && $want[$k]['promotion_id'] !== $l['promotion_id'])) {
                    $issues[] = [$offline ? 'stale_catalog' : 'price_mismatch', sprintf('%s: offer %s billed, the offers in force give %s', Stock::variant($l['variant_id'])['label'],
                        number_format($l['promo_discount'], 2), number_format($want[$k]['promo_discount'], 2))];
                }
            }
        }
        foreach ($bundles as $ref => $b) {
            $want = round((float)$b['row']['price'] * $b['qty'], 2);
            if (abs($b['total'] - $want) > 0.05) $issues[] = [$offline ? 'stale_catalog' : 'price_mismatch', $b['row']['name'] . ' billed at ' . round($b['total'], 2) . ', set price is ' . $want];
            // M3: a child may need shirt 30 with pant 28. Another size of the same garment keeps the set and its price; another garment does not.
            $garment = PosSwaps::garment(...);
            $need = $got = [];
            foreach (Database::fetchAll('SELECT variant_id, qty FROM bundle_items WHERE bundle_id = ?', [$b['row']['id']]) as $part) {
                $k = $garment((int)$part['variant_id']);
                $need[$k] = ($need[$k] ?? 0) + (float)$part['qty'] * $b['qty'];
            }
            foreach ($b['parts'] as $partId => $q) { $k = $garment((int)$partId); $got[$k] = ($got[$k] ?? 0) + $q; }
            foreach (array_keys($need + $got) as $k) {
                if (abs(($need[$k] ?? 0) - ($got[$k] ?? 0)) > 0.0005) {
                    if (!$offline) throw AppException::validation(['bundles' => $b['row']['name'] . ': the parts on the bill do not match the set']);
                    $issues[] = ['price_mismatch', $b['row']['name'] . ': the parts on the bill do not match the set'];
                    break;
                }
            }
        }
        $net = round($subtotal - $billDiscount, 2);
        if ($net < 0) throw AppException::validation(['discount' => 'Discount is more than the bill']);
        if ($billDiscount > 0.004) {
            if ($unlockedSubtotal <= 0.004) {
                if (!$offline) throw AppException::validation(['discount' => 'Bill discount cannot be applied when all items have discount locked']);
                $issues[] = ['price_mismatch', 'Bill discount applied when all items have discount locked'];
            } elseif ($billDiscount > $unlockedSubtotal + 0.004) {
                if (!$offline) throw AppException::validation(['discount' => 'Bill discount is more than the discountable items on the bill']);
                $issues[] = ['price_mismatch', 'Bill discount exceeds discountable items total'];
            }
            if (!Permission::can($request->user, 'pos.discount')) self::discountViolation($issues, $offline, 'discount', 'Applying a bill discount needs a supervisor', true);
            if (!$discReason) self::discountViolation($issues, $offline, 'discount', 'Give a reason for the discount (F7)');
            if ($billDiscount > round($unlockedSubtotal * self::discountLimit() / 100, 2) + 0.004) $discountExceptions[] = 'Bill discount above ' . self::discountLimit() . '%';
        }
        $base = $unlockedSubtotal > 0.004 && $billDiscount <= $unlockedSubtotal + 0.004 ? $unlockedSubtotal : $subtotal;
        $weight = $tax = $allocated = $allocatedTax = 0.0;
        foreach ($lines as &$l) {
            $eligible = $base === $subtotal || !$l['_locked'];
            if ($eligible) $weight += $l['line_total'];
            $nextShare = $base > 0 ? round($billDiscount * $weight / $base, 2) : 0.0;
            $share = round($nextShare - $allocated, 2);
            if ($share > 0.004 && $share + $l['_price_cut'] + $l['_manual_disc'] > round(($l['_gross'] + $l['_price_cut']) * $l['_cap'] / 100, 2) + 0.004) {
                $discountExceptions[] = Stock::variant($l['variant_id'])['label'] . ': combined discounts above ' . $l['_cap'] . '%';
            }
            $total = round($l['line_total'] - $share, 2);
            // The bill discount can bring a garment back under the GST limit.
            if ($l['_incl'] && $share > 0.004 && ($now = Pricing::slab($l['_item_tax'], $l['_type'], $total, $l['qty'], true)) !== (float)$l['tax_rate']) {
                $l['tax_rate'] = $now;
                $l['_tax'] = $l['line_total'] - $l['line_total'] * 100 / (100 + $now);
            }
            $tax += $l['line_total'] > 0 ? $l['_tax'] * ($total / $l['line_total']) : 0.0;
            $lineTax = round(round($tax, 2) - $allocatedTax, 2);
            $l['money_snapshot'] = json_encode([
                'gross' => round($l['qty'] * $l['rate'], 2), 'discount' => round($l['discount'] + $l['promo_discount'], 2),
                'order_discount' => $share, 'taxable' => round($total - $lineTax, 2), 'tax' => $lineTax,
                'tax_rate' => $l['tax_rate'], 'total' => $total, 'discount_locked' => $l['_locked'],
            ], JSON_THROW_ON_ERROR);
            $allocated = $nextShare;
            $allocatedTax = round($tax, 2);
        }
        unset($l);
        $billTaxAmount = $allocatedTax;
        $discountApproval = null;
        if ($discountExceptions) {
            $reason = implode('; ', array_unique($discountExceptions));
            if ($offline) {
                $issues[] = ['price_mismatch', $reason . ' (offline discount exception)'];
            } else {
                $discountApproval = Database::value("SELECT id FROM approval_requests WHERE kind = 'pos_discount' AND ref_type = 'pos_device'
                    AND ref_id = ? AND requested_by = ? AND status = 'approved' AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.fingerprint')) = ? LIMIT 1",
                    [$d['id'], $uid, self::discountFingerprint($raw)]);
                if (!$discountApproval) throw new AppException($reason, 422, 'pos_discount_approval');
            }
        }
        $advance = round(min($advance, $net), 2);
        // Same-bill exchange: the items come back first (quarantine, like any return); their value pays.
        $exchange = $exchangeRaw ? $this->takeExchange($request, $exchangeRaw, $loc, $offline, $lines) : null;
        $credit = $exchange ? $exchange['value'] : 0.0;
        $creditUsed = round(min($credit, max(0, $net - $advance)), 2);
        $moneyBack = round($credit - $creditUsed, 2);
        if ($moneyBack > 0.004 && !Permission::can($request->user, 'pos.return')) {
            throw AppException::forbidden(sprintf('The return is worth %s more than the new items — giving money back needs a supervisor.', number_format($moneyBack, 2)));
        }
        // Old payloads (cash / upi / split / advance / exchange, nothing else) are worked out exactly as before.
        $legacy = !$voucherRows && $card <= 0 && $account <= 0 && !in_array($ptype, ['card', 'account', 'mixed'], true);
        $voucher = 0.0;
        $vplan = [];
        $acctParty = null;
        if ($legacy) {
            if ($ptype === 'advance') { $advance = round($net - $creditUsed, 2); $cash = 0.0; $upi = 0.0; }
            if ($ptype === 'exchange') { $cash = 0.0; $upi = 0.0; }
            if ($ptype === 'cash') { $cash = round($net - $advance - $creditUsed, 2); $upi = 0.0; }
            if ($ptype === 'upi') { $upi = round($net - $advance - $creditUsed, 2); $cash = 0.0; }
        } else {
            if (in_array($ptype, ['advance', 'exchange'], true)) throw AppException::validation(['payment_type' => 'An advance or exchange bill cannot also take card, voucher or account amounts']);
            // Card / voucher / on-account (POS-b, POS-e). Vouchers are spent first, then the rest as the payment type says.
            $vres = $voucherRows ? PosTenders::plan($voucherRows, round($net - $advance - $creditUsed, 2), $billedAt, !$offline, $issues) : ['plan' => [], 'total' => 0.0];
            $vplan = $vres['plan'];
            $voucher = $vres['total'];
            $rest = round($net - $advance - $creditUsed - $voucher, 2);
            if ($ptype === 'cash') { $cash = round($rest - $card - $account, 2); $upi = 0.0; }
            elseif ($ptype === 'upi') { $upi = round($rest - $card - $account, 2); $cash = 0.0; }
            elseif ($ptype === 'card') { $card = round($rest - $account, 2); $cash = 0.0; $upi = 0.0; }
            elseif ($ptype === 'account') { $account = round($rest - $card, 2); $cash = 0.0; $upi = 0.0; }
            if (min($cash, $upi, $card, $account) < -0.009) throw AppException::validation(['payment_type' => 'The card, voucher, advance and account amounts add up to more than the bill']);
            $cash = max(0.0, $cash); $upi = max(0.0, $upi); $card = max(0.0, $card); $account = max(0.0, $account);
            if ($card > 0.004 && !$cardRef) {
                if (!$offline) throw AppException::validation(['card_ref' => 'Enter the last 4 digits or the approval number from the card slip']);
                $issues[] = ['payment', 'Card payment of ' . number_format($card, 2) . ' without a slip reference'];
            }
            if ($account > 0.004) {
                if (!$partyId) throw AppException::validation(['party_id' => 'Choose the customer to put this bill on account']);
                $acctParty = PosTenders::accountParty($partyId);
                $chk = PosTenders::creditCheck($acctParty, $account);
                if (!$chk['ok']) {
                    if (Permission::can($request->user, 'sales.credit_override')) $issues[] = ['payment', 'On account ' . number_format($account, 2) . ' allowed over the credit limit by ' . ($request->user['name'] ?? 'a supervisor') . ': ' . $chk['message']];
                    elseif (!$offline) throw AppException::businessRule((string)$chk['message']);
                    else $issues[] = ['payment', 'On account ' . number_format($account, 2) . ' made offline: ' . $chk['message']];
                }
            }
        }
        if ($partyId && !$acctParty && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$partyId])) throw AppException::validation(['party_id' => 'Customer not found']);
        if (abs($cash + $upi + $card + $account + $voucher + $advance + $creditUsed - $net) > 0.009) {
            $issues[] = ['payment', "Cash $cash + UPI $upi" . ($card > 0 ? " + card $card" : '') . ($account > 0 ? " + account $account" : '') . ($voucher > 0 ? " + voucher $voucher" : '')
                . ($advance > 0 ? " + advance $advance" : '') . ($creditUsed > 0 ? " + exchange $creditUsed" : '') . " does not equal the bill $net"];
        }
        $storedType = $ptype;
        if (!$legacy && ($voucher > 0 || count(array_filter([$cash, $upi, $card, $account, $advance, $creditUsed], fn($x) => $x > 0.004)) > 1) && !in_array($ptype, ['split'], true)) $storedType = 'mixed';
        if ($ptype === 'split' && ($card > 0 || $account > 0 || $voucher > 0)) $storedType = 'mixed';
        if ($shift && $shift['status'] !== 'open') {
            $issues[] = ['payment', 'Reached the server after shift ' . $shift['shift_no'] . ' was closed; its cash is not in that Z report'];
        }
        if ($advance > 0) {
            AdvanceController::lockStudent((int)$student['id']);
            $bal = AdvanceController::available((int)$student['id']);
            if ($advance > $bal + 0.004) {
                $totalBal = AdvanceController::balance((int)$student['id']);
                $msg = $totalBal > $bal + 0.004
                    ? sprintf('%s has only %s available in advance (pending refund held).', $student['name'], number_format($bal, 2))
                    : sprintf('%s has only %s in advance.', $student['name'], number_format($bal, 2));
                if (!$offline) throw AppException::businessRule($msg);
                $issues[] = ['payment', sprintf('Advance %s used offline; %s had only %s available', number_format($advance, 2), $student['name'], number_format($bal, 2))];
            }
        }

        $billId = Database::insert('pos_bills', [
            'bill_no' => $billNo, 'device_id' => (int)$d['id'], 'local_id' => $local, 'location_id' => $loc, 'cashier_id' => $uid,
            'school_id' => $schoolId, 'stall_event_id' => $stallEvent['id'] ?? null,
            'customer_type' => $custType, 'student_id' => $student ? (int)$student['id'] : null,
            // The customer as they were at the sale: an old bill keeps the class it was sold in after the student moves up.
            'class_name' => $student['class_name'] ?? null, 'gender' => $student['gender'] ?? null,
            'client_party_id' => $student && $student['party_id'] !== null ? (int)$student['party_id'] : null,
            'salesperson_id' => $salesId, 'commission_pct' => $commission, 'advance_amount' => $advance, 'customer_name' => $custName,
            'loyalty_card_no' => $loyaltyCardNo, 'customer_gstin' => $custGstin,
            'exchange_credit' => $creditUsed, 'exchange_return_id' => $exchange['return_id'] ?? null, 'customer_phone' => $custPhone !== null ? Phone::normalise($custPhone) : null,
            'billed_at' => $billedAt, 'subtotal' => round($subtotal, 2), 'discount' => $billDiscount, 'discount_reason' => $discReason,
            'tax_amount' => $billTaxAmount, 'net_amount' => $net, 'payment_type' => $storedType,
            'cash_amount' => $cash, 'upi_amount' => $upi, 'upi_ref' => $upiRef, 'upi_verified' => 0,
            'card_amount' => $card, 'card_ref' => $card > 0 ? $cardRef : null, 'account_amount' => $account, 'voucher_amount' => $voucher,
            'party_id' => $partyId, 'shift_id' => $shift ? (int)$shift['id'] : null,
            'tendered' => $tendered, 'change_given' => $tendered !== null ? round(max(0, $tendered - $cash), 2) : null,
            'offline' => $offline ? 1 : 0, 'print_count' => $prints,
        ]);
        if ($offersOk && $custPhone !== null) CampaignController::consentAtCounter($request, $custPhone, $custName, $student ? (int)$student['id'] : null, $schoolId);
        $lineIds = [];
        foreach ($lines as $lk => $l) {
            $v = Stock::variant($l['variant_id']);
            // The pattern sold, from the school, class and boy / girl at the sale (a uniform with patterns by class group).
            if ($student && $v['item_type'] === 'garment') {
                $child = $children[$l['student_id'] ?? 0] ?? $student;
                $l['pattern_id'] = ClassLabels::patternFor($schoolId, (int)$v['item_id'], $child['class_name'], $child['gender']);
            }
            $lineRow = $l;
            unset($lineRow['_category'], $lineRow['_manual_disc'], $lineRow['_locked'], $lineRow['_tax'], $lineRow['_cap'], $lineRow['_gross'], $lineRow['_price_cut'], $lineRow['_item_tax'], $lineRow['_type'], $lineRow['_incl']);
            $lid = Database::insert('pos_bill_lines', ['bill_id' => $billId] + $lineRow);
            $lineIds[$lk] = $lid;
            if (!empty($l['piece_code'])) {
                $pc = (string)$l['piece_code'];
                $pb = Database::fetch('SELECT * FROM piece_barcodes WHERE code = ? FOR UPDATE', [$pc]);
                if (!$pb) {
                    if (!$offline) throw AppException::validation(['lines' => "Piece code $pc was not found"]);
                    $issues[] = ['unknown_sku', "Piece $pc was sold offline and not found on server"];
                } elseif ((int)$pb['variant_id'] !== (int)$l['variant_id']) {
                    if (!$offline) throw AppException::validation(['lines' => "Piece code $pc belongs to another variant"]);
                    $issues[] = ['stale_catalog', "Piece $pc was sold offline against another variant"];
                } elseif ($pb['status'] === 'in_stock') {
                    if ((int)$pb['location_id'] !== $loc) {
                        if (!$offline) throw AppException::businessRule("Piece $pc belongs to another location.");
                        $issues[] = ['oversold', "Piece $pc was sold offline from another location"];
                    }
                    Database::execute("UPDATE piece_barcodes SET status = 'sold', bill_id = ?, bill_line_id = ? WHERE id = ?", [$billId, $lid, (int)$pb['id']]);
                    PieceBarcodes::recordEvent((int)$pb['id'], 'pos_sold', 'in_stock', 'sold', $loc, $loc, 'pos_bill', $billId, 'Sold on ' . $billNo, $uid);
                } else {
                    if (!$offline) {
                        $reasonMsg = $pb['status'] === 'void'
                            ? "Piece $pc is void" . (!empty($pb['void_reason']) ? ': ' . $pb['void_reason'] : '.')
                            : "Piece $pc was already {$pb['status']}.";
                        throw AppException::businessRule($reasonMsg);
                    }
                    $issues[] = ['oversold', "Piece $pc was already " . str_replace('_', ' ', $pb['status']) . " (bill #" . ($pb['bill_id'] ?? '?') . ")"];
                }
            }
            $free = (int)$v['stock_tracked'] ? Stock::available($l['variant_id'], $loc) : INF;
            // Online, an oversell is refused like any other sale. Offline, the goods are already with
            // the customer: the bill posts (the location may go below zero) and is flagged (FR-028).
            if ($free < $l['qty'] - 0.0005) {
                if (!$offline) throw AppException::businessRule('Not enough stock of ' . $v['label'] . ': ' . Stock::fmt(max(0, $free)) . ' available.');
                $issues[] = ['oversold', $v['label'] . ': sold ' . Stock::fmt($l['qty']) . ' offline, only ' . Stock::fmt(max(0, $free)) . ' was free'];
            }
            if ($l['lot_no'] !== null && (int)$v['stock_tracked']) {
                // Metres cut from the roll the cashier chose. Online a short roll is refused; offline the cloth is already
                // with the customer, so the rest comes from the oldest roll and the bill is flagged.
                $roll = Database::value('SELECT roll_no FROM fabric_rolls WHERE variant_id = ? AND lot_no = ?', [$l['variant_id'], $l['lot_no']]) ?: 'Lot ' . $l['lot_no'];
                $inRoll = Stock::bucket($l['variant_id'], $loc, $l['lot_no'], 'on_hand');
                if ($inRoll + 0.0005 >= $l['qty']) {
                    Stock::move($l['variant_id'], $loc, $l['lot_no'], -$l['qty'], 'pos_sale', 'pos_bill', $billId, $lid, $uid, 'on_hand', $billNo, null, $offline);
                } else {
                    if (!$offline) throw AppException::businessRule(sprintf('%s has only %s m left here — choose another roll.', $roll, Stock::fmt(max(0, $inRoll))));
                    $take = max(0.0, round($inRoll, 3));
                    if ($take > 0) Stock::move($l['variant_id'], $loc, $l['lot_no'], -$take, 'pos_sale', 'pos_bill', $billId, $lid, $uid, 'on_hand', $billNo, null, true);
                    DispatchController::takeStock($l['variant_id'], $loc, round($l['qty'] - $take, 3), 'pos_sale', 'pos_bill', $billId, $lid, $uid, $billNo, true);
                    $issues[] = ['roll_short', sprintf('%s: %s m sold from %s offline, which had %s m; the rest was taken from the oldest roll', $v['label'], Stock::fmt($l['qty']), $roll, Stock::fmt(max(0, $inRoll)))];
                }
                continue;
            }
            if ($v['item_type'] === 'fabric' && !$offline && (int)$v['stock_tracked'] && Database::value("SELECT COALESCE(MAX(on_hand), 0) FROM stock_balances WHERE variant_id = ? AND location_id = ?", [$l['variant_id'], $loc]) + 0.0005 < $l['qty']) {
                throw AppException::businessRule($v['label'] . ': no roll here has ' . Stock::fmt($l['qty']) . ' m in one length. Choose the roll, or bill the pieces one by one.');
            }
            DispatchController::takeStock($l['variant_id'], $loc, $l['qty'], 'pos_sale', 'pos_bill', $billId, $lid, $uid, $billNo, $offline);
            if ($offline && ($under = Stock::available($l['variant_id'], $loc)) < -0.0005) OrderFlow::loseFrom($l['variant_id'], $loc, -$under, "sold offline on $billNo", $request);
            self::settleLateSale($v, $loc, $l['qty'], $billedAt, $offline, $billNo, $billId, $lid, $uid, $issues);
        }
        if ($advance > 0) {
            AdvanceController::entry($request, (int)$student['id'], 'applied', $advance, 'adjustment', $billNo, $loc, ['pos_bill_id' => $billId]);
        }
        if ($vplan) PosTenders::apply($request, $vplan, $billId, $loc, $billNo);
        if ($account > 0.004 && $acctParty) PosTenders::invoiceFor($billId, $acctParty, $account, $billTaxAmount, $net, $billedAt, $loc, $uid, $custGstin);
        if ($exchange) {
            PosSwaps::record($exchange['return_id'], $exchange['quote'], $lineIds);
            // Money given back over the new items is paid from the drawer: a refund on the return (day close counts it).
            Database::update('sales_returns', ['exchange_bill_id' => $billId, 'refund_type' => $moneyBack > 0.004 ? 'refund' : 'exchange', 'refund_amount' => max(0, $moneyBack)], ['id' => $exchange['return_id']]);
            Database::execute("INSERT INTO pos_return_meta (return_id, bill_id, shift_id, device_id, settle, cash_refund) VALUES (?, ?, ?, ?, 'exchange', ?)
                               ON DUPLICATE KEY UPDATE shift_id = VALUES(shift_id), device_id = VALUES(device_id), settle = 'exchange', cash_refund = VALUES(cash_refund)",
                [$exchange['return_id'], $exchange['bill_id'], $shift ? (int)$shift['id'] : null, (int)$d['id'], max(0, $moneyBack)]);
        }
        foreach ($issues as [$type, $detail]) {
            Database::insert('sync_issues', ['source' => 'pos', 'ref_type' => 'pos_bill', 'ref_id' => $billId, 'issue_type' => $type, 'location_id' => $loc, 'details' => $detail]);
        }
        if ($issues) Database::execute("UPDATE pos_bills SET sync_status = 'needs_review' WHERE id = ?", [$billId]);
        // The bill to the customer's phone (ST-03 Messages), when they gave one.
        Notify::send('pos_bill', $custPhone, [
            'bill_no' => $billNo, 'total' => number_format($net, 2), 'advance_used' => $advance > 0 ? ' (₹' . number_format($advance, 2) . ' from the advance)' : '',
            'items' => Notify::itemsText(array_map(fn($l) => ['qty' => $l['qty'], 'label' => Stock::variant($l['variant_id'])['label']], $lines)),
            'customer_name' => (string)($custName ?? ''), 'location' => (string)$d['location_name'],
        ], 'pos_bill', $billId, $loc);
        Database::execute('UPDATE pos_devices SET last_receipt_no = ? WHERE id = ? AND (last_receipt_no IS NULL OR last_receipt_no < ?)', [$billNo, $d['id'], $billNo]);
        Audit::log($request, 'pos_bill', 'pos_bills', $billId, null, ['bill_no' => $billNo, 'net' => $net, 'offline' => $offline, 'issues' => count($issues), 'discount_approval_id' => $discountApproval]);
        return ['local_id' => $local, 'status' => $issues ? 'needs_review' : 'accepted', 'bill_id' => $billId, 'bill_no' => $billNo, 'student_id' => $student ? (int)$student['id'] : null,
                'exchange' => $exchange ? ['return_no' => $exchange['return_no'], 'credit' => $credit, 'used' => $creditUsed, 'money_back' => max(0, $moneyBack)] : null,
                'shift_id' => $shift ? (int)$shift['id'] : null, 'invoice_id' => $account > 0.004 ? (int)Database::value('SELECT invoice_id FROM pos_bills WHERE id = ?', [$billId]) : null,
                'message' => $issues ? implode('; ', array_column($issues, 1)) : 'Synced'];
    }

    /**
     * The return half of a same-bill exchange, inside the bill's transaction: the earlier bill's lines come
     * back (DispatchController::recordReturn — quarantine, returned_qty, the earlier bill's status) as an
     * exchange, and their value is the credit. @return array{return_id:int, return_no:string, value:float}
     */
    /**
     * A bill made offline before a stock count, reaching us after it: the piece was already missing when the shelf was counted,
     * so the count took it off. It is put back once, or the book would be one short.
     */
    private static function settleLateSale(array $v, int $loc, float $qty, string $billedAt, bool $offline, string $billNo, int $billId, int $lineId, int $uid, array &$issues): void
    {
        if (!$offline || !(int)$v['stock_tracked']) return;
        $line = Database::fetch("SELECT l.id, l.lot_no, c.id AS count_id, c.count_no, c.status FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id
            WHERE l.variant_id = ? AND c.location_id = ? AND l.counted_at > ? AND l.counted_qty IS NOT NULL AND c.status <> 'cancelled' ORDER BY l.counted_at LIMIT 1 FOR UPDATE", [(int)$v['id'], $loc, $billedAt]);
        if (!$line) return;
        if ($line['status'] === 'posted') {
            Stock::move((int)$v['id'], $loc, '', $qty, 'stock_count', 'stock_count', (int)$line['count_id'], (int)$line['id'], $uid, 'on_hand', "$billNo was sold before {$line['count_no']} and is already in its difference");
        } else {
            Database::execute('UPDATE stock_count_lines SET book_qty_at_count = book_qty_at_count - ?, variance = variance + ?, variance_value = ROUND((variance) * COALESCE(unit_cost, 0), 2) WHERE id = ?', [$qty, $qty, (int)$line['id']]);
        }
        $issues[] = ['oversold', $v['label'] . ": sold before the stock count {$line['count_no']} but sent after it; the count was corrected"];
    }

    private static function discountLimit(): float
    {
        return min(100.0, max(0.0, Settings::num('pos_max_bill_discount_pct', 10.0)));
    }

    private static function discountViolation(array &$issues, bool $offline, string $field, string $message, bool $forbidden = false): void
    {
        if (!$offline) throw $forbidden ? AppException::forbidden($message) : AppException::validation([$field => $message]);
        $issues[] = ['price_mismatch', $message];
    }

    private static function discountFingerprint(array $bill): string
    {
        $keys = ['local_id', 'bill_no', 'school_id', 'student_id', 'student', 'lines', 'bundles', 'discount', 'discount_reason'];
        return hash('sha256', json_encode(array_intersect_key($bill, array_flip($keys)), JSON_THROW_ON_ERROR));
    }

    private static function requestDiscountApproval(Request $request, array $device, array $bill, string $reason): int
    {
        return Database::transaction(function () use ($request, $device, $bill, $reason) {
            Database::fetch('SELECT id FROM pos_devices WHERE id = ? FOR UPDATE', [$device['id']]);
            $fingerprint = self::discountFingerprint($bill);
            $prior = Database::fetch("SELECT id, status FROM approval_requests WHERE kind = 'pos_discount' AND ref_type = 'pos_device'
                AND ref_id = ? AND requested_by = ? AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.fingerprint')) = ? ORDER BY id DESC LIMIT 1",
                [$device['id'], $request->user['user_id'], $fingerprint]);
            if ($prior) {
                if ($prior['status'] === 'rejected') throw AppException::businessRule('The discount approval was declined. Change the discount before retrying.');
                return (int)$prior['id'];
            }
            $discountAmount = (float)($bill['discount'] ?? 0) + array_sum(array_map(
                fn($l) => (float)($l['discount'] ?? 0),
                is_array($bill['lines'] ?? null) ? $bill['lines'] : []
            ));
            return Approvals::request($request, 'pos_discount', 'pos_device', (int)$device['id'], round($discountAmount, 2),
                mb_substr($bill['bill_no'] . ' · ' . $reason, 0, 255), ['fingerprint' => $fingerprint, 'bill_no' => $bill['bill_no']], (int)$device['location_id']);
        });
    }

    public static function onDiscountApproved(Request $request, array $approval): void
    {
        // The counter retries the original receipt after the decision. The approval is bound to its pricing payload.
    }

    public static function onDiscountRejected(Request $request, array $approval): void
    {
        Audit::log($request, 'pos_discount_declined', 'approval_requests', (int)$approval['id'], null, ['bill_no' => $approval['payload']['bill_no'] ?? null]);
    }

    private function takeExchange(Request $request, array $raw, int $loc, bool $offline, array $newLines): array
    {
        if ($offline) throw AppException::validation(['exchange' => 'An exchange needs the network: the first bill is checked as it is now.']);
        $in = new Input($raw);
        $billId = $in->int('bill_id', true, 1, PHP_INT_MAX, 'Bill being exchanged');
        $reason = $in->str('reason', true, 60, 'Why it came back');
        $cond = $in->enum('condition', ['resellable', 'damaged', 'to_check'], false, 'to_check');
        $rows = $in->rows('lines', true, 100, 'item coming back');
        $expected = $in->money('expected_credit', false, true);
        $allowedBy = $in->str('allowed_by', false, 120, 'Allowed by');
        $barcode = $in->raw('barcode_present');
        $in->done();
        [$bill, $lines, $quote] = self::returnQuote($request, $billId, $rows, true, $loc, array_map(fn($l) => ['variant_id' => $l['variant_id'], 'qty' => $l['qty'], 'total' => $l['line_total'], 'bundle_ref' => $l['bundle_ref'] ?? null], $newLines));
        if ($expected !== null && abs($quote['value'] - $expected) > 0.004) {
            throw AppException::conflict('Exchange credit changed. Review the selected return items and confirm the credit again.');
        }
        [$ret] = DispatchController::recordReturn($request, 'pos_bill', $billId, $loc, date('Y-m-d'), $reason, $cond, 'exchange', 'Exchanged at the counter', $lines, false);
        Database::update('sales_returns', ['offer_clawback' => $quote['offer_clawback'], 'allowed_by' => $allowedBy ?: ($request->user['name'] ?? null), 'barcode_present' => is_bool($barcode) ? (int)$barcode : null], ['id' => (int)$ret['id']]);
        return ['return_id' => (int)$ret['id'], 'return_no' => (string)$ret['return_no'], 'value' => $quote['value'], 'bill_id' => $billId, 'source' => $bill, 'quote' => $quote['swap']];
    }

    public static function returnMoney(array $bill): array
    {
        $money = InvoiceService::returnSourceLines('pos_bill', $bill);
        foreach (Database::fetchAll('SELECT id, money_snapshot FROM pos_bill_lines WHERE bill_id = ? AND money_snapshot IS NOT NULL', [(int)$bill['id']]) as $line) {
            $money[$line['id']] = json_decode($line['money_snapshot'], true, flags: JSON_THROW_ON_ERROR);
        }
        return $money;
    }

    public function returnPreview(Request $request): void
    {
        $in = new Input($request->body());
        $rows = $in->rows('lines', true, 200);
        $loc = $in->int('location_id', false, 1);
        // The cart of an exchange: another size of the same garment keeps the offer or set it was bought in.
        $new = [];
        foreach ($in->rows('new_lines', false, 200) as $i => $r) {
            $li = new Input($r);
            $new[] = ['variant_id' => $li->int('variant_id', true, 1), 'qty' => $li->num('qty', true, 0), 'total' => $li->money('total', true, true), 'bundle_ref' => $li->str('bundle_ref', false, 36)];
            $in->absorb($li, "new_lines.$i");
        }
        $in->done();
        [, , $quote] = Database::transaction(fn() => self::returnQuote($request, (int)$request->param('id'), $rows, false, $loc, $new));
        unset($quote['swap']);
        Response::success($quote);
    }

    private static function returnQuote(Request $request, int $billId, array $rows, bool $lock, ?int $loc = null, array $newLines = []): array
    {
        $bill = Database::fetch('SELECT * FROM pos_bills WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$billId]);
        if (!$bill) throw AppException::notFound('Bill');
        // Bought at a stall or another branch, brought back here: what counts is the counter that takes it.
        Scope::assert($request, $loc ?? (int)$bill['location_id']);
        if ($bill['status'] === 'void') throw AppException::invalidState('This bill is void.');
        $money = self::returnMoney($bill);
        $lines = $quoted = $back = [];
        foreach ($rows as $row) {
            $input = new Input($row);
            $id = $input->int('source_line_id', true, 1);
            $qty = $input->num('qty', true, 0);
            $input->done();
            if ($qty <= 0) continue;
            if (isset($lines[$id])) throw AppException::validation(['lines' => 'Select each return line once.']);
            $line = Database::fetch('SELECT * FROM pos_bill_lines WHERE id = ? AND bill_id = ?', [$id, $billId]);
            if (!$line) throw AppException::validation(['lines' => 'A line is not on this bill']);
            $variant = Stock::variant((int)$line['variant_id']);
            Stock::assertWholeUnits($variant, $qty);
            $cap = (float)$line['qty'] - (float)$line['returned_qty'];
            if ($qty > $cap + 0.0005) throw AppException::businessRule($variant['label'] . ': only ' . Stock::fmt(max(0, $cap)) . ' can still be returned.');
            $codes = PieceBarcodes::parseCodes($row['piece_codes'] ?? ($row['piece_code'] ?? null));
            $sold = Database::fetchColumn("SELECT code FROM piece_barcodes WHERE bill_id = ? AND bill_line_id = ? AND status = 'sold'", [$billId, $id]);
            if (($sold || $codes) && (count($codes) !== (int)$qty || array_diff($codes, $sold))) {
                throw AppException::validation(['piece_codes' => 'Scan the exact returned piece barcode(s) for this item (' . (int)$qty . ' expected).']);
            }
            $lines[$id] = ['line_id' => $id, 'qty' => $qty, 'piece_codes' => $codes];
            $part = InvoiceService::slice($money[$id], (float)$line['qty'], (float)$line['returned_qty'], $qty);
            $quoted[] = ['source_line_id' => $id, 'value' => $part['total']];
            $back[] = ['line' => $line, 'qty' => $qty, 'total' => $part['total']];
        }
        if (!$lines) throw AppException::validation(['lines' => 'Return at least one item']);
        $swap = PosSwaps::quote($bill, $back, $newLines);
        return [$bill, array_values($lines), ['lines' => $quoted, 'offer_clawback' => $swap['clawback'], 'value' => $swap['value'], 'swapped' => $swap['swapped'], 'swap' => $swap]];
    }

    // GET /pos/bills?tab=today|all|review|sales&location_id=&device_id=&date=&search=
    public function bills(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $tab = (string)$request->query('tab', 'today');
        $date = (string)$request->query('date', '') ?: date('Y-m-d');
        if ($tab === 'today') { $where .= ' AND DATE(b.billed_at) = ?'; $params[] = $date; }
        $range = new Input(['from' => $request->query('from'), 'to' => $request->query('to')]);
        $from = $range->date('from', false);
        $to = $range->date('to', false);
        $range->done();
        if ($from) { $where .= ' AND b.billed_at >= ?'; $params[] = $from; }
        if ($to) { $where .= ' AND b.billed_at < DATE_ADD(?, INTERVAL 1 DAY)'; $params[] = $to; }
        if ($tab === 'review') $where .= " AND b.sync_status = 'needs_review'";
        if ($tab === 'sales') {
            $where .= " AND b.status <> 'void'";
            $locations = array_values(array_filter(array_map('intval', explode(',', (string)$request->query('location_ids', '')))));
            if ($locations) {
                $where .= ' AND b.location_id IN (' . Database::placeholders($locations) . ')';
                array_push($params, ...$locations);
            }
            $where .= match ($request->query('channel')) {
                'stall' => " AND l.type = 'stall'",
                'retail_pos' => " AND l.type <> 'stall'",
                default => '',
            };
        }
        // UPI receipts not yet reconciled (AC-02: offline UPI stays pending until verified).
        if ($tab === 'upi') $where .= " AND b.upi_amount > 0 AND b.upi_verified = 0 AND b.status <> 'void'";
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND b.location_id = ?'; $params[] = $loc; }
        if ($dev = (int)$request->query('device_id', 0)) { $where .= ' AND b.device_id = ?'; $params[] = $dev; }
        if ($sh = (int)$request->query('shift_id', 0)) { $where .= ' AND b.shift_id = ?'; $params[] = $sh; }
        if ($tab === 'void') $where .= " AND b.status = 'void'";
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (b.bill_no LIKE ? OR b.customer_name LIKE ? OR b.customer_phone LIKE ? OR b.upi_ref LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%"); }
        // A cashier sees their own counter's bills; a bill brought back from another branch or a stall is found by its full number only.
        if ($search !== '' && $request->query('for_return') === '1' && Permission::canAny($request->user, ['pos.return', 'pos.use']) && Database::value('SELECT 1 FROM pos_bills WHERE bill_no = ?', [$search])) {
            $where = ' WHERE b.bill_no = ?';
            $params = [$search];
        } else {
            $where .= Scope::sql($request->user, 'b.location_id', $params);
        }
        [$rows, $pg] = ListQuery::run($request,
            'b.id, b.bill_no, b.billed_at, b.net_amount, b.payment_type, b.cash_amount, b.upi_amount, b.upi_ref, b.upi_verified, b.status, b.sync_status, b.offline, b.print_count,
             b.customer_name, b.customer_phone, b.customer_gstin, b.advance_amount, b.card_amount, b.account_amount, b.voucher_amount, b.shift_id, b.void_reason, l.name AS location_name, u.name AS cashier_name, d.name AS device_name, sh.shift_no,
             (SELECT SUM(qty) FROM pos_bill_lines WHERE bill_id = b.id) AS item_qty',
            'FROM pos_bills b JOIN locations l ON l.id = b.location_id JOIN users u ON u.user_id = b.cashier_id JOIN pos_devices d ON d.id = b.device_id LEFT JOIN pos_shifts sh ON sh.id = b.shift_id' . $where,
            $params, ['date' => 'b.billed_at', 'net' => 'b.net_amount', 'no' => 'b.bill_no'], 'date', 'desc');
        $tp = [];
        $twhere = " WHERE DATE(b.billed_at) = ? AND b.status <> 'void'";
        $tp[] = $date;
        if ($loc) { $twhere .= ' AND b.location_id = ?'; $tp[] = $loc; }
        if ($dev) { $twhere .= ' AND b.device_id = ?'; $tp[] = $dev; }
        $twhere .= Scope::sql($request->user, 'b.location_id', $tp);
        $t = Database::fetch("SELECT COUNT(*) AS bills, COALESCE(SUM(net_amount),0) AS total, COALESCE(SUM(cash_amount),0) AS cash, COALESCE(SUM(upi_amount),0) AS upi,
                                 COALESCE(SUM(card_amount),0) AS card, COALESCE(SUM(account_amount),0) AS on_account, COALESCE(SUM(voucher_amount),0) AS voucher FROM pos_bills b $twhere", $tp);
        Response::paginated(Cast::rows($rows, ['net_amount', 'cash_amount', 'upi_amount', 'advance_amount', 'card_amount', 'account_amount', 'voucher_amount', 'item_qty'], ['offline', 'upi_verified'], ['shift_id']), $pg, 200, [
            'summary' => ['day' => $date, 'totals' => Cast::row($t, ['total', 'cash', 'upi', 'card', 'on_account', 'voucher'], [], ['bills'])],
        ]);
    }

    // GET /pos/bills/{id}
    public function bill(Request $request): void
    {
        $b = self::loadBill((int)$request->param('id'));
        if (!($request->query('for_return') === $b['bill_no'] && Permission::canAny($request->user, ['pos.return', 'pos.use']))) Scope::assert($request, (int)$b['location_id']);
        Response::success($b);
    }

    // POST /pos/bills/{id}/printed — a reprint: counted, never a new bill or movement (UAT-19).
    public function printed(Request $request): void
    {
        $id = (int)$request->param('id');
        $b = Database::fetch('SELECT location_id FROM pos_bills WHERE id = ?', [$id]);
        if (!$b) throw AppException::notFound('Bill');
        Scope::assert($request, (int)$b['location_id']);
        Database::execute('UPDATE pos_bills SET print_count = print_count + 1 WHERE id = ?', [$id]);
        Response::success(self::loadBill($id), 'Reprinted');
    }

    /**
     * POST /pos/bills/{id}/return  (Idempotency-Key required)
     * { reason, condition?, refund_type?: refund|exchange|none|voucher, device_id?, lines:[{source_line_id, qty}] }
     * refund = cash from the drawer; voucher = a credit voucher for the value (POS-e). When part of the bill was put
     * on account and is still unpaid, the returned value first lowers what the customer owes (a credit note against
     * that invoice); only the rest is refunded or turned into a voucher.
     */
    public function returnBill(Request $request): void
    {
        $id = (int)$request->param('id');
        $b = Database::fetch('SELECT location_id FROM pos_bills WHERE id = ?', [$id]);
        if (!$b) throw AppException::notFound('Bill');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 60, 'Return reason');
        $cond = $in->enum('condition', ['resellable', 'damaged', 'to_check'], false, 'to_check');
        $refund = $in->enum('refund_type', ['refund', 'exchange', 'none', 'voucher'], false, 'refund');
        $deviceId = $in->int('device_id', false, 1);
        $allowedBy = $in->str('allowed_by', false, 120, 'Allowed by');
        $barcode = $in->raw('barcode_present');
        $payBy = $in->enum('refund_method', ['cash', 'upi'], false, 'cash', 'Paid back by');
        $rows = $in->rows('lines', true, 200);
        $in->done();
        if (!is_bool($barcode)) $barcode = null;
        // The goods and the money are booked where they are handed over: a stall may be closed by then, or in another town.
        $b['location_id'] = $deviceId ? (int)self::resolveDevice($request, $deviceId)['location_id'] : (int)$b['location_id'];
        Scope::assert($request, (int)$b['location_id']);
        if (!(int)Stock::location((int)$b['location_id'])['is_active']) throw AppException::validation(['device_id' => 'The place that sold it is closed. Take the return at a counter that is open.']);
        Idempotency::run($request, 'pos.return', function () use ($request, $id, $b, $reason, $cond, $refund, $deviceId, $rows, $allowedBy, $barcode, $payBy) {
            if ($refund === 'exchange') throw AppException::validation(['refund_type' => 'Start the exchange in New sale to use the return credit.']);
            $loc = (int)$b['location_id'];
            [$bill, $lines, $quote] = self::returnQuote($request, $id, $rows, true, $loc);
            $swap = $quote['swap'];
            [$ret, $msg, $status] = DispatchController::recordReturn($request, 'pos_bill', $id, $loc, date('Y-m-d'), $reason, $cond, $refund === 'voucher' ? 'none' : $refund, null, $lines, false);
            $rid = (int)$ret['id'];
            $value = $quote['value'];
            // Whose word it was on, and whether the label was still there (without one it is labelled again before it is sold).
            Database::update('sales_returns', ['offer_clawback' => $quote['offer_clawback'], 'allowed_by' => $allowedBy ?: ($request->user['name'] ?? null), 'barcode_present' => $barcode === null ? null : (int)$barcode], ['id' => $rid]);
            PosSwaps::record($rid, $swap);
            $shift = PosShifts::forReturn($request, $loc, $deviceId);
            $uid = (int)$request->user['user_id'];

            // The unpaid on-account part of the bill comes off first: the goods are no longer owed for.
            $offset = 0.0;
            $cnNo = null;
            if ($refund !== 'exchange' && $bill['invoice_id']) {
                $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [(int)$bill['invoice_id']]);
                $owed = $inv && $inv['status'] !== 'cancelled' ? round((float)$inv['total'] - (float)$inv['paid'], 2) : 0.0;
                $offset = round(min($value, max(0.0, $owed)), 2);
                if ($offset > 0.004) {
                    $cn = InvoiceService::creditNote($rid, $offset, $uid);
                    $cnNo = Database::value('SELECT invoice_no FROM invoices WHERE id = ?', [$cn]) ?: null;
                    Database::insert('doc_settlements', ['doc_type' => 'invoice', 'doc_id' => (int)$inv['id'], 'source_type' => 'credit_note', 'source_id' => $cn, 'amount' => $offset,
                        'note' => 'Goods returned at the counter: ' . $ret['return_no'], 'created_by' => $uid]);
                    InvoiceService::refreshPaid('invoice', (int)$inv['id']);
                    NoteController::refreshNote($cn);   // the note is used up on the bill, not open credit
                }
            }
            $rest = round($value - $offset, 2);
            $cash = $toAdvance = 0.0;
            $voucherId = null;
            if ($refund === 'refund') {
                // Only money that was really paid on the bill goes out as money; what was paid from the advance or by voucher goes back there.
                $paid = (float)$bill['cash_amount'] + (float)$bill['upi_amount'] + (float)$bill['card_amount'] + (float)$bill['exchange_credit']
                    - (float)Database::value('SELECT COALESCE(SUM(cash_refund + upi_refund), 0) FROM pos_return_meta WHERE bill_id = ?', [$id]);
                if ((float)$bill['account_amount'] > 0.004) $paid += max(0.0, (float)$bill['account_amount'] - ($owed ?? 0.0));   // what the customer has paid on the account since
                $cash = round(min($rest, max(0.0, $paid)), 2);
                $other = round($rest - $cash, 2);
                if ($other > 0.004 && (float)$bill['advance_amount'] > 0.004 && $bill['student_id']) {
                    $toAdvance = $other;
                    AdvanceController::lockStudent((int)$bill['student_id']);
                    AdvanceController::entry($request, (int)$bill['student_id'], 'deposit', $toAdvance, 'adjustment', $ret['return_no'], $loc, ['pos_bill_id' => $id, 'note' => 'Back on the advance: return ' . $ret['return_no']]);
                } elseif ($other > 0.004) {
                    $voucherId = PosTenders::issue($request, $loc, $other, ['customer_name' => $bill['customer_name'], 'customer_phone' => $bill['customer_phone'], 'party_id' => $bill['party_id'] ? (int)$bill['party_id'] : null,
                        'source_type' => 'return', 'source_return_id' => $rid, 'source_bill_id' => $id, 'reason' => 'Return ' . $ret['return_no'] . ': was paid by voucher']);
                }
                Database::update('sales_returns', ['refund_amount' => $cash, 'refund_type' => $cash <= 0.004 && $offset > 0.004 ? 'credit_note' : 'refund'], ['id' => $rid]);
            } elseif ($refund === 'voucher' && $rest > 0.004) {
                $voucherId = PosTenders::issue($request, $loc, $rest, [
                    'customer_name' => $bill['customer_name'], 'customer_phone' => $bill['customer_phone'], 'party_id' => $bill['party_id'] ? (int)$bill['party_id'] : null,
                    'source_type' => 'return', 'source_return_id' => $rid, 'source_bill_id' => $id, 'reason' => 'Return ' . $ret['return_no'] . ' of bill ' . $bill['bill_no'] . ': ' . $reason,
                ]);
            }
            Database::insert('pos_return_meta', ['return_id' => $rid, 'bill_id' => $id, 'shift_id' => $shift ? (int)$shift['id'] : null, 'device_id' => $deviceId ?: ($shift ? (int)$shift['device_id'] : null),
                'settle' => $refund, 'cash_refund' => $payBy === 'cash' ? $cash : 0, 'upi_refund' => $payBy === 'upi' ? $cash : 0, 'voucher_id' => $voucherId, 'account_offset' => $offset]);
            $out = Cast::row(Database::fetch('SELECT * FROM sales_returns WHERE id = ?', [$rid]), ['refund_amount']);
            $out['value'] = $value;
            $out['cash_refund'] = $payBy === 'cash' ? $cash : 0.0;
            $out['upi_refund'] = $payBy === 'upi' ? $cash : 0.0;
            $out['advance_back'] = $toAdvance;
            $out['account_offset'] = $offset;
            $out['voucher'] = $voucherId ? Cast::row(Database::fetch('SELECT id, code, amount, balance, expires_on, customer_name, customer_phone FROM credit_vouchers WHERE id = ?', [$voucherId]), ['amount', 'balance'], [], ['id']) : null;
            Notify::send('return_issued', $bill['customer_phone'], [
                'return_no' => $ret['return_no'],
                'credit_note_no' => $cnNo ?? ($out['voucher']['code'] ?? '—'),
                'so_no' => $bill['bill_no'],
                'customer_name' => (string)($bill['customer_name'] ?? ''),
                'amount' => number_format($value, 2),
            ], 'sales_return', $rid, $loc);
            if ($voucherId) $msg = 'Return ' . $ret['return_no'] . ' recorded — ' . ($cash > 0.004 ? number_format($cash, 2) . ' to give back and ' : '') . 'credit voucher ' . $out['voucher']['code'] . ' for ' . number_format((float)$out['voucher']['amount'], 2);
            elseif ($toAdvance > 0.004) $msg = 'Return ' . $ret['return_no'] . ' recorded — ' . ($cash > 0.004 ? number_format($cash, 2) . ' to give back and ' : '') . number_format($toAdvance, 2) . " back on the student's advance";
            return [$out, $msg, $status];
        }, true);
    }

    /**
     * POST /pos/bills/{id}/void  (Idempotency-Key required)  { reason }  — POS-c.
     * Only before the bill's shift is closed (and its day closed), and never once something was returned or exchanged
     * against it. Stock goes back (pos_void), advance / voucher tenders are restored, an on-account invoice is cancelled,
     * an exchange taken on the bill is undone while its items are still waiting to be checked.
     */
    public function voidBill(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason for voiding');
        $in->done();
        Idempotency::run($request, 'pos.void', function () use ($request, $id, $reason) {
            $b = Database::fetch('SELECT * FROM pos_bills WHERE id = ? FOR UPDATE', [$id]);
            if (!$b) throw AppException::notFound('Bill');
            Scope::assert($request, (int)$b['location_id']);
            $uid = (int)$request->user['user_id'];
            $loc = (int)$b['location_id'];
            if ($b['status'] === 'void') throw AppException::invalidState('This bill is already void.');
            $returned = Database::value("SELECT 1 FROM sales_returns WHERE source_type = 'pos_bill' AND source_id = ? AND (notes IS NULL OR notes NOT LIKE 'Undone:%') LIMIT 1", [$id])
                || (float)Database::value('SELECT COALESCE(SUM(returned_qty),0) FROM pos_bill_lines WHERE bill_id = ?', [$id]) > 0.0005 || in_array($b['status'], ['returned', 'part_returned'], true);
            if ($returned) throw AppException::businessRule('Items on ' . $b['bill_no'] . ' were returned or exchanged, so it cannot be voided. Record a return for the rest instead.');
            if ($b['shift_id']) {
                $sh = Database::fetch('SELECT shift_no, status FROM pos_shifts WHERE id = ? FOR UPDATE', [(int)$b['shift_id']]);
                if ($sh && $sh['status'] !== 'open') throw AppException::businessRule('Shift ' . $sh['shift_no'] . ' is closed, so ' . $b['bill_no'] . ' can no longer be voided. Take a return instead.');
            }
            if ($b['settlement_id']) throw AppException::businessRule('The day was already closed for this counter, so ' . $b['bill_no'] . ' can no longer be voided. Take a return instead.');

            // The invoice for the on-account part goes with the bill — unless money has already been put against it.
            if ($b['invoice_id']) {
                $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [(int)$b['invoice_id']]);
                if ($inv && $inv['status'] !== 'cancelled') {
                    if ((float)$inv['paid'] > 0.004) throw AppException::businessRule(sprintf('Invoice %s for the on-account part already has %s paid against it. Cancel that payment first.', $inv['invoice_no'], number_format((float)$inv['paid'], 2)));
                    Database::execute("UPDATE invoices SET status = 'cancelled' WHERE id = ?", [(int)$inv['id']]);
                }
            }
            // An exchange taken on this bill is undone while the returned pieces are still in quarantine.
            if ($b['exchange_return_id']) {
                $r = Database::fetch('SELECT * FROM sales_returns WHERE id = ? FOR UPDATE', [(int)$b['exchange_return_id']]);
                if ($r) {
                    if ($r['status'] !== 'quarantined' || (float)Database::value('SELECT COALESCE(SUM(restocked_qty + written_off_qty),0) FROM sales_return_lines WHERE return_id = ?', [(int)$r['id']]) > 0.0005) {
                        throw AppException::businessRule('The items taken back on ' . $b['bill_no'] . ' were already checked, so it cannot be voided.');
                    }
                    if ((float)$r['refund_amount'] > 0.004) throw AppException::businessRule('Money was given back on ' . $b['bill_no'] . ' (exchange), so it cannot be voided.');
                    foreach (Database::fetchAll('SELECT * FROM sales_return_lines WHERE return_id = ?', [(int)$r['id']]) as $rl) {
                        Database::execute('UPDATE pos_bill_lines SET returned_qty = GREATEST(0, returned_qty - ?) WHERE id = ?', [(float)$rl['qty'], (int)$rl['source_line_id']]);
                        if ((int)Stock::variant((int)$rl['variant_id'])['stock_tracked']) {
                            Stock::move((int)$rl['variant_id'], (int)$r['location_id'], '', -(float)$rl['qty'], 'pos_void', 'sales_return', (int)$r['id'], (int)$rl['id'], $uid, 'quarantine', 'Exchange undone: ' . $b['bill_no'] . ' voided');
                        }
                    }
                    PosSwaps::undo((int)$r['id']);
                    $originalLocation = (int)Database::value('SELECT location_id FROM pos_bills WHERE id = ?', [(int)$r['source_id']]);
                    PieceBarcodes::undoPosExchangeReturn($request, (int)$r['id'], $originalLocation, $reason);
                    $open = (float)Database::value('SELECT COALESCE(SUM(qty - returned_qty),0) FROM pos_bill_lines WHERE bill_id = ?', [(int)$r['source_id']]);
                    $any = (float)Database::value('SELECT COALESCE(SUM(returned_qty),0) FROM pos_bill_lines WHERE bill_id = ?', [(int)$r['source_id']]);
                    Database::execute("UPDATE pos_bills SET status = ? WHERE id = ? AND status <> 'void'", [$any > 0.0005 ? ($open > 0.0005 ? 'part_returned' : 'returned') : 'completed', (int)$r['source_id']]);
                    Database::execute("UPDATE sales_returns SET status = 'written_off', refund_type = 'none', refund_amount = 0, exchange_bill_id = NULL, notes = ? WHERE id = ?",
                        ['Undone: exchange bill ' . $b['bill_no'] . ' was voided (stock reversed, not written off)', (int)$r['id']]);
                    Database::execute('UPDATE pos_return_meta SET cash_refund = 0, settle = \'none\' WHERE return_id = ?', [(int)$r['id']]);
                }
            }
            // Stock goes back exactly where it came from, lot by lot (cut-kit fabric included).
            foreach (Database::fetchAll("SELECT * FROM stock_movements WHERE source_type = 'pos_bill' AND source_id = ? AND movement_type = 'pos_sale' AND bucket = 'on_hand'", [$id]) as $m) {
                Stock::move((int)$m['variant_id'], (int)$m['location_id'], (string)$m['lot_no'], -(float)$m['qty'], 'pos_void', 'pos_bill', $id, $m['source_line_id'] !== null ? (int)$m['source_line_id'] : null, $uid, 'on_hand', 'Void: ' . $reason);
            }
            if ((float)$b['advance_amount'] > 0 && $b['student_id']) {
                AdvanceController::lockStudent((int)$b['student_id']);
                AdvanceController::entry($request, (int)$b['student_id'], 'deposit', (float)$b['advance_amount'], 'adjustment', $b['bill_no'], $loc,
                    ['pos_bill_id' => $id, 'note' => 'Back on the advance: bill ' . $b['bill_no'] . ' voided — ' . $reason]);
            }
            $vback = PosTenders::restore($request, $id);
            PieceBarcodes::restoreForVoidedBill($request, $id, $reason);
            Database::execute("UPDATE pos_bills SET status = 'void', voided_at = NOW(), voided_by = ?, void_reason = ? WHERE id = ?", [$uid, $reason, $id]);
            Database::execute("UPDATE sync_issues SET status = 'resolved', resolution = 'Bill voided', resolved_by = ?, resolved_at = NOW() WHERE ref_type = 'pos_bill' AND ref_id = ? AND status = 'open'", [$uid, $id]);
            Database::execute("UPDATE pos_bills SET sync_status = IF(sync_status = 'needs_review', 'resolved', sync_status) WHERE id = ?", [$id]);
            Audit::log($request, 'pos_bill_voided', 'pos_bills', $id, ['status' => $b['status'], 'net' => $b['net_amount']], ['reason' => $reason, 'voucher_restored' => $vback, 'advance_restored' => (float)$b['advance_amount']]);
            return [self::loadBill($id), 'Bill ' . $b['bill_no'] . ' voided — stock and payments put back', 200];
        }, true);
    }

    // GET /pos/customers?q= — customers approved for credit (a limit is set), with what they can still take on account.
    public function customers(Request $request): void
    {
        $q = trim((string)$request->query('q', ''));
        $params = [];
        $where = " WHERE p.is_active = 1 AND (p.is_customer = 1 OR p.is_school = 1 OR p.is_institution = 1) AND p.credit_limit IS NOT NULL AND p.credit_limit > 0";
        if ($q !== '') { $where .= ' AND (p.name LIKE ? OR p.mobile LIKE ? OR p.code LIKE ?)'; array_push($params, "%$q%", "%$q%", "%$q%"); }
        $rows = Database::fetchAll("SELECT p.id, p.code, p.name, p.mobile, p.credit_limit, p.credit_days, p.gstin, p.state_code FROM parties p $where ORDER BY p.name LIMIT 12", $params);
        foreach ($rows as &$r) {
            $r['credit_limit'] = (float)$r['credit_limit'];
            $r['exposure'] = PosTenders::exposure((int)$r['id']);
            $r['available'] = round($r['credit_limit'] - $r['exposure'], 2);
            $r['id'] = (int)$r['id'];
        }
        unset($r);
        Response::success($rows);
    }

    public static function loadBill(int $id): array
    {
        $b = Database::fetch(
            'SELECT b.*, l.name AS location_name, l.address AS location_address, u.name AS cashier_name, d.name AS device_name, d.device_code, s.name AS school_name,
                    st.name AS student_name, st.student_code, st.admission_no, sp.name AS salesperson_name
               FROM pos_bills b JOIN locations l ON l.id = b.location_id JOIN users u ON u.user_id = b.cashier_id JOIN pos_devices d ON d.id = b.device_id
               LEFT JOIN schools s ON s.id = b.school_id LEFT JOIN students st ON st.id = b.student_id LEFT JOIN staff sp ON sp.id = b.salesperson_id WHERE b.id = ?', [$id]
        );
        if (!$b) throw AppException::notFound('Bill');
$b = Cast::row($b, ['subtotal', 'discount', 'tax_amount', 'net_amount', 'cash_amount', 'upi_amount', 'advance_amount', 'exchange_credit', 'tendered', 'change_given', 'commission_pct', 'card_amount', 'account_amount', 'voucher_amount'], ['offline', 'upi_verified'], ['location_id', 'device_id', 'school_id', 'print_count', 'student_id', 'salesperson_id', 'exchange_return_id', 'shift_id', 'invoice_id', 'party_id']);
        $b['shift_no'] = $b['shift_id'] ? Database::value('SELECT shift_no FROM pos_shifts WHERE id = ?', [$b['shift_id']]) : null;
        $party = $b['party_id'] ? Database::fetch('SELECT name, state_code, gstin FROM parties WHERE id = ?', [$b['party_id']]) : null;
        $b['party_name'] = $party['name'] ?? null;
        $place = $b['customer_gstin'] ? Gst::placeOfSupply(null, $b['customer_gstin'])
                                     : Gst::placeOfSupply($party['state_code'] ?? null, $party['gstin'] ?? null);
        $b['tax_split'] = Gst::split($b['tax_amount'], $place);
        $b['invoice_no'] = $b['invoice_id'] ? Database::value('SELECT invoice_no FROM invoices WHERE id = ?', [$b['invoice_id']]) : null;
        $b['voided_by_name'] = !empty($b['voided_by']) ? Database::value('SELECT name FROM users WHERE user_id = ?', [(int)$b['voided_by']]) : null;
        $b['vouchers'] = Cast::rows(Database::fetchAll(
            'SELECT r.amount, r.reversed_at, v.code FROM voucher_redemptions r JOIN credit_vouchers v ON v.id = r.voucher_id WHERE r.bill_id = ? ORDER BY r.id', [$id]), ['amount']);
        $b['lines'] = Cast::rows(Database::fetchAll(
            'SELECT pl.*, (SELECT lst.name FROM students lst WHERE lst.id = pl.student_id) AS student_name, v.variant_sku, v.size, v.tier, i.name AS item_name, i.print_name, i.uom, i.hsn_code, bu.name AS bundle_name, pr.name AS promotion_name, lsp.name AS salesperson_name,
                    pb.status AS piece_status
               FROM pos_bill_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN bundles bu ON bu.id = pl.bundle_id LEFT JOIN promotions pr ON pr.id = pl.promotion_id LEFT JOIN staff lsp ON lsp.id = pl.salesperson_id
               LEFT JOIN piece_barcodes pb ON pb.code = pl.piece_code
              WHERE pl.bill_id = ? ORDER BY pl.id', [$id]
        ), ['qty', 'rate', 'discount', 'discount_pct', 'loyalty_discount', 'tax_rate', 'line_total', 'returned_qty', 'original_rate', 'promo_discount', 'commission_pct'], [], ['variant_id', 'bundle_id', 'promotion_id', 'salesperson_id']);
        $pieces = [];
        foreach (Database::fetchAll("SELECT bill_line_id, code FROM piece_barcodes WHERE bill_id = ? AND status = 'sold' ORDER BY id", [$id]) as $piece) {
            $pieces[(int)$piece['bill_line_id']][] = $piece['code'];
        }
        foreach ($b['lines'] as &$line) {
            $line['return_piece_codes'] = $pieces[(int)$line['id']] ?? [];
            if (($line['hsn_code'] === null || trim((string)$line['hsn_code']) === '') && ($pkgBid = Database::value('SELECT id FROM bundles WHERE variant_id = ? AND stocked = 1 LIMIT 1', [(int)$line['variant_id']]))) {
                $line['hsn_code'] = BundleController::packageHsn((int)$pkgBid);
            }
        }
        unset($line);
        $b['offer_saving'] = round(array_sum(array_column($b['lines'], 'promo_discount')), 2);
        $b['loyalty_saving'] = round(array_sum(array_map(fn($x) => (float)($x['loyalty_discount'] ?? 0), $b['lines'])), 2);
        $b['issues'] = Database::fetchAll("SELECT id, issue_type, details, status, resolution FROM sync_issues WHERE ref_type = 'pos_bill' AND ref_id = ? ORDER BY id", [$id]);
        $b['exchange'] = $b['exchange_return_id'] ? Database::fetch(
            'SELECT r.return_no, r.refund_amount, ob.bill_no AS from_bill_no FROM sales_returns r JOIN pos_bills ob ON ob.id = r.source_id WHERE r.id = ?', [(int)$b['exchange_return_id']]) : null;
        $b['business'] = ['name' => Settings::get('business_name'), 'address' => Settings::get('business_address'), 'phone' => Settings::get('business_phone'), 'gstin' => Settings::get('business_gstin'), 'state_code' => Gst::businessState(), 'footer' => Settings::get('invoice_footer')];
        return $b;
    }

    private function device(Request $request, int $id): array
    {
        return self::resolveDevice($request, $id);
    }

    /** The active POS device for a request: the user must be a cashier at its location. */
    public static function resolveDevice(Request $request, int $id): array
    {
        $d = Database::fetch('SELECT d.*, l.name AS location_name, l.type AS location_type, l.is_active AS location_active FROM pos_devices d JOIN locations l ON l.id = d.location_id WHERE d.id = ?', [$id]);
        if (!$d || !(int)$d['is_active']) throw AppException::notFound('Active POS device');
        self::assertCashier($request, $d);
        return $d;
    }

    /** The device is locked to its stall: the user must work there and, when the device lists cashiers, be one. */
    private static function assertCashier(Request $request, array $d): void
    {
        Scope::assert($request, (int)$d['location_id'], $d['location_name']);
        if (!(int)($request->user['pos_allowed'] ?? 0) && !Permission::can($request->user, 'integrations.manage')) {
            throw AppException::forbidden('Your login is not allowed to bill at the counter.');
        }
        $allowed = array_map('intval', Database::fetchColumn('SELECT user_id FROM pos_device_cashiers WHERE device_id = ?', [$d['id']]));
        if ($allowed && !in_array((int)$request->user['user_id'], $allowed, true) && !Permission::can($request->user, 'integrations.manage')) {
            throw AppException::forbidden('You are not a cashier on ' . $d['name'] . '.');
        }
    }

    private static function deviceInfo(array $d): array
    {
        return [
            'id' => (int)$d['id'], 'device_code' => $d['device_code'], 'name' => $d['name'], 'location_id' => (int)$d['location_id'],
            'location_name' => $d['location_name'], 'location_type' => $d['location_type'], 'receipt_prefix' => $d['receipt_prefix'],
            'printer_type' => $d['printer_type'], 'printer_name' => $d['printer_name'], 'offline_policy' => $d['offline_policy'],
            'last_receipt_no' => $d['last_receipt_no'], 'last_sync_at' => $d['last_sync_at'],
        ];
    }
}
