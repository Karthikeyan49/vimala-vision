<?php
declare(strict_types=1);

/**
 * V3-2 Parent hostel booking: a parent books a hostel package and/or individual
 * essentials at any branch counter (e.g. Namakkal) with the student's dhobi number,
 * pays an optional advance there, and queues stock reservation + dhobi marking work
 * at the collection branch (e.g. Karur).
 */
class HostelBookingController
{
    /**
     * POST /hostel-bookings
     * {
     *   origin_location_id? (or location_id?), collect_location_id?, fulfil_location_id?,
     *   student_id?, student?: { name, school_id?, dhobi_no?, phone?, parent_name?, ... },
     *   school_id?, dhobi_no?, student_name?, phone?, parent_name?,
     *   bundle_id?/package_id?, package_qty?, packages?: [{ bundle_id?/package_id?, qty? }],
     *   lines?: [{ variant_id, qty, rate?, discount_pct?, override_reason? }],
     *   order_date?, required_date?, collect_from?, delivery_method?,
     *   advance_amount?, payment_method?/method?, payment_ref?/reference?,
     *   party_id?, salesperson_id?, notes?
     * }
     */
    public function store(Request $request): void
    {
        $body = $request->body();
        $in = new Input($body);

        $originLoc = $in->int('origin_location_id', false, 1) ?? $in->int('location_id', false, 1);
        if ($originLoc === null) {
            $mine = Scope::locations($request->user);
            if ($mine && count($mine) === 1) {
                $originLoc = (int)$mine[0];
            } else {
                throw AppException::validation(['origin_location_id' => 'Choose the branch where the booking is taken']);
            }
        }
        $collectLoc = $in->int('collect_location_id', false, 1) ?? $originLoc;
        $fulfilLoc = $in->int('fulfil_location_id', false, 1) ?? $collectLoc;

        $studentIdIn = $in->int('student_id', false, 1);
        $schoolIdIn = $in->int('school_id', false, 1);
        $partyIdIn = $in->int('party_id', false, 1);
        $salespersonId = $in->int('salesperson_id', false, 1);

        $orderDate = $in->date('order_date', false, 'Booking date') ?? date('Y-m-d');
        $collectFrom = $in->date('collect_from', false, 'Collection date');
        $requiredDate = $in->date('required_date', false, 'Required date')
            ?? $collectFrom
            ?? date('Y-m-d', strtotime($orderDate . ' +7 days'));
        $collectFrom ??= $requiredDate;
        $deliveryMethod = $in->str('delivery_method', false, 40) ?? 'pickup';
        $notes = $in->str('notes', false, 2000);
        $accept = $in->bool('accept_date', false);

        $advanceAmount = $in->money('advance_amount', false, true, 9999999.99, 'Advance amount') ?? 0.0;
        $payMethod = $in->str('payment_method', false, 20) ?? $in->str('method', false, 20) ?? 'cash';
        $payRef = $in->str('payment_ref', false, 80) ?? $in->str('reference', false, 80);

        $pkgIdIn = $in->int('bundle_id', false, 1) ?? $in->int('package_id', false, 1);
        $pkgQtyIn = $in->int('package_qty', false, 1, 1000, 'Package qty') ?? 1;
        $packagesIn = $in->rows('packages', false, 50, 'Packages');
        $linesIn = $in->rows('lines', false, 200, 'Items');

        $dhobiTop = $in->str('dhobi_no', false, 20, 'Dhobi number');
        $studentNested = is_array($in->raw('student')) ? $in->raw('student') : null;
        $in->done();

        if ($requiredDate < $orderDate) {
            throw AppException::validation(['required_date' => 'Collection / required date cannot be before booking date']);
        }
        if ($advanceAmount > 0.004 && !in_array($payMethod, OrderPayments::METHODS, true)) {
            throw AppException::validation(['payment_method' => 'Choose cash, upi, card or bank']);
        }

        foreach (['origin_location_id' => $originLoc, 'collect_location_id' => $collectLoc, 'fulfil_location_id' => $fulfilLoc] as $k => $lid) {
            $loc = Stock::location($lid);
            if (!(int)$loc['is_active'] || !(int)$loc['tracks_stock']) {
                throw AppException::validation([$k => 'Choose an active shop, stall or stockroom']);
            }
        }
        Scope::assert($request, $originLoc);

        if ($partyIdIn && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$partyIdIn])) {
            throw AppException::validation(['party_id' => 'Customer not found']);
        }

        $pkgRequests = [];
        if ($pkgIdIn) $pkgRequests[] = ['bundle_id' => $pkgIdIn, 'qty' => $pkgQtyIn];
        foreach ($packagesIn as $idx => $p) {
            $bid = (int)($p['bundle_id'] ?? $p['package_id'] ?? $p['id'] ?? 0);
            $q = (int)($p['qty'] ?? 1);
            if ($bid < 1 || $q < 1) {
                throw AppException::validation(["packages.$idx" => 'Each package needs a valid package and quantity >= 1']);
            }
            $pkgRequests[] = ['bundle_id' => $bid, 'qty' => $q];
        }
        if (!$pkgRequests && !$linesIn) {
            throw AppException::validation(['lines' => 'Choose a hostel package or at least one item']);
        }

        $res = Idempotency::run($request, 'hostel_bookings.create', function () use (
            $request, $body, $originLoc, $collectLoc, $fulfilLoc, $studentIdIn, $schoolIdIn, $partyIdIn,
            $salespersonId, $orderDate, $requiredDate, $collectFrom, $deliveryMethod, $notes,
            $advanceAmount, $payMethod, $payRef, $pkgRequests, $linesIn, $dhobiTop, $studentNested, $accept
        ) {
            [$student, $schoolId] = $this->resolveStudent(
                $request, $body, $studentIdIn, $schoolIdIn, $dhobiTop, $studentNested, $pkgRequests
            );
            $studentId = (int)$student['id'];
            $partyId = $partyIdIn ?: ($student['party_id'] ? (int)$student['party_id'] : MeasurementController::counterParty());

            $rawLines = $this->expandOrderLines($pkgRequests, $linesIn, $schoolId, $partyId);
            if (!$rawLines) {
                throw AppException::validation(['lines' => 'The selected packages have no items to book']);
            }

            // Validate dhobi number if any ordered item has dhobi marking enabled.
            $vids = array_values(array_unique(array_map(fn($l) => (int)$l['variant_id'], $rawLines)));
            $needsMarking = (bool)Database::value(
                'SELECT 1 FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id IN (' . Database::placeholders($vids) . ") AND (i.dhobi_mark <> 'none' OR i.dhobi_stitch = 1) LIMIT 1",
                $vids
            );
            $effectiveDhobi = trim((string)($student['dhobi_no'] ?? ''));
            if ($needsMarking && $effectiveDhobi === '') {
                throw AppException::validation(['dhobi_no' => "Enter the student's dhobi number — booked items require dhobi marking"]);
            }

            // At a stall the stall's price, and a cashier cannot type another one.
            if (!Permission::can($request->user, 'pos.price_override') && !Permission::can($request->user, 'sales.manage')) {
                foreach ($rawLines as &$rl) unset($rl['rate'], $rl['override_reason']);
                unset($rl);
            }
            $priced = SalesOrderService::priceLines([
                'channel' => Stock::location($originLoc)['type'],
                'school_id' => $schoolId,
                'party_id' => $partyId,
                'order_date' => $orderDate,
            ], $rawLines, withFulfilment: true);
            $total = round($priced['subtotal'] + $priced['tax'], 2);

            // Nothing is promised blindly: a day the goods cannot be ready by, or a child who already has an order waiting, is said first.
            if (!$accept) {
                $say = [];
                $promise = SalesOrderService::promise(array_map(fn($l) => ['variant_id' => (int)$l['variant_id'], 'qty' => (float)$l['qty']], $priced['lines']), $fulfilLoc, $schoolId);
                if ($requiredDate < $promise['earliest']) $say[] = 'Stock and production allow ' . date('d M Y', strtotime($promise['earliest'])) . ' at the earliest, not ' . date('d M Y', strtotime($requiredDate)) . '.';
                $waiting = Database::fetchColumn("SELECT so_no FROM sales_orders WHERE student_id = ? AND status IN ('confirmed','to_produce','ready','part_dispatched') ORDER BY id", [$studentId]);
                if ($waiting) $say[] = $student['name'] . ' already has an open order: ' . implode(', ', $waiting) . '.';
                if ($say) throw new AppException(implode(' ', $say) . ' Book it all the same?', 409, 'booking_check', ['earliest' => $promise['earliest'], 'open_orders' => $waiting]);
            }

            // The client: an advance is compulsory. The owner alone may let one go.
            // A small order below that amount needs some advance, not the full price.
            AdvanceController::lockStudent($studentId);
            $credit = min($total, OrderPayments::freeCredit($studentId));
            $least = Settings::num('booking_min_advance', 1500);
            $enough = $least <= 0 || ($total + 0.005 >= $least ? $advanceAmount + $credit + 0.005 >= $least : $advanceAmount + $credit > 0.004);
            if (!$enough && ($request->user['role'] ?? '') !== 'owner') {
                throw AppException::validation(['advance_amount' => $total + 0.005 >= $least
                    ? 'Take an advance of at least Rs. ' . number_format($least, 2) . ' for this booking. Only the owner can book it with less.'
                    : 'Take some advance for this booking. Only the owner can book it without one.']);
            }
            if ($advanceAmount + $credit > $total + 0.005) $credit = max(0.0, round($total - $advanceAmount, 2));
            if ($advanceAmount > $total + 0.005) {
                throw AppException::validation([
                    'advance_amount' => 'Advance (' . number_format($advanceAmount, 2) . ') cannot exceed the booking total (' . number_format($total, 2) . ')',
                ]);
            }

            if ($salespersonId === null) {
                $salespersonId = Database::value('SELECT id FROM staff WHERE user_id = ? AND is_active = 1', [(int)$request->user['user_id']]) ?: null;
            }

            $soNo = Sequence::next('sales_order');
            $soId = Database::insert('sales_orders', [
                'so_no' => $soNo,
                'channel' => 'retail',
                'party_id' => $partyId,
                'school_id' => $schoolId,
                'fulfil_location_id' => $fulfilLoc,
                'origin_location_id' => $originLoc,
                'collect_location_id' => $collectLoc,
                'collect_from' => $collectFrom,
                'student_id' => $studentId,
                'order_date' => $orderDate,
                'required_date' => $requiredDate,
                'discount_amount' => 0.0,
                'delivery_method' => $deliveryMethod,
                'student_credit' => $credit,
                'advance_amount' => 0.0, // OrderPayments::take records advance in order_payments to avoid double counting
                'notes' => $notes,
                'subtotal' => $priced['subtotal'],
                'tax_amount' => $priced['tax'],
                'total' => $total,
                'status' => 'confirmed',
                'source' => 'manual',
                'created_by' => (int)$request->user['user_id'],
                'salesperson_id' => $salespersonId ? (int)$salespersonId : null,
            ]);
            foreach ($priced['lines'] as $l) {
                Database::insert('sales_order_lines', ['so_id' => $soId] + $l);
            }

            SalesOrderService::reserve($soId, $request);

            if ($advanceAmount > 0.004) {
                $soRow = Database::fetch('SELECT * FROM sales_orders WHERE id = ?', [$soId]);
                OrderPayments::take($request, $soRow, $originLoc, $payMethod, $advanceAmount, 'advance', $payRef);
            }

            $jobsCreated = StitchController::createForOrder($request, $soId, $collectLoc, true, false);

            Audit::log($request, 'hostel_booking_created', 'sales_orders', $soId, null, [
                'so_no' => $soNo,
                'student_id' => $studentId,
                'dhobi_no' => $effectiveDhobi ?: null,
                'origin_location_id' => $originLoc,
                'collect_location_id' => $collectLoc,
                'fulfil_location_id' => $fulfilLoc,
                'advance_amount' => $advanceAmount,
                'marking_jobs' => $jobsCreated,
            ]);

            Notify::send('hostel_booking_confirmed', $student['phone'] ?? null, ['booking_no' => $soNo, 'student' => $student['name'], 'school' => (string)($schoolId ? Database::value('SELECT name FROM schools WHERE id = ?', [$schoolId]) : ''),
                'total' => number_format($total, 2), 'date' => date('d M Y', strtotime($requiredDate))], 'sales_order', $soId, $originLoc);
            $payload = self::payload($soId);
            $msg = "Hostel booking {$soNo} confirmed";
            if ($jobsCreated > 0) {
                $msg .= ' — ' . $jobsCreated . ' marking job' . ($jobsCreated === 1 ? '' : 's') . ' queued';
            }
            return [$payload, $msg, 201];
        }, false);

        // Unreachable (Idempotency::run returns never), kept only for clarity if static analysis inspects.
    }

    /** GET /hostel-bookings/{id}/slip — printable booking & dhobi marking slip. */
    public function slip(Request $request): void
    {
        $id = (int)$request->param('id');
        $so = SalesOrderController::load($id);
        $locs = array_values(array_unique(array_filter([
            $so['origin_location_id'] ?? null,
            $so['collect_location_id'] ?? null,
            $so['fulfil_location_id'] ?? null,
        ])));
        $allowed = !$locs;
        foreach ($locs as $lid) {
            if (Scope::allows($request->user, (int)$lid)) {
                $allowed = true;
                break;
            }
        }
        if (!$allowed) throw AppException::forbidden();

        Response::success(self::payload($id, $so));
    }

    /**
     * Resolve or create the student and persist any dhobi number / parent info updates.
     *
     * @return array{0:array<string,mixed>,1:?int}
     */
    private function resolveStudent(
        Request $request,
        array $body,
        ?int $studentId,
        ?int $schoolId,
        ?string $dhobiTop,
        ?array $studentNested,
        array $pkgRequests
    ): array {
        // Infer school_id from nested student payload or first selected package if omitted at top level.
        if ($schoolId === null && $studentNested && !empty($studentNested['school_id'])) {
            $schoolId = (int)$studentNested['school_id'];
        }
        if ($schoolId === null && $pkgRequests) {
            $bSchool = Database::value('SELECT school_id FROM bundles WHERE id = ?', [(int)$pkgRequests[0]['bundle_id']]);
            if ($bSchool) $schoolId = (int)$bSchool;
        }

        if ($studentId !== null) {
            $student = Database::fetch('SELECT * FROM students WHERE id = ? FOR UPDATE', [$studentId]);
            if (!$student) throw AppException::notFound('Student');
            $effectiveSchool = $schoolId ?? ($student['school_id'] !== null ? (int)$student['school_id'] : null);
            $newDhobi = $dhobiTop ?? (isset($studentNested['dhobi_no']) ? trim((string)$studentNested['dhobi_no']) : null);
            if ($newDhobi !== null && $newDhobi !== '') {
                $this->assertUniqueDhobi($effectiveSchool, $newDhobi, $studentId);
            }
            $counterPatch = array_filter([
                'dhobi_no' => $newDhobi ?: null,
                'parent_name' => $studentNested['parent_name'] ?? $body['parent_name'] ?? null,
                'class_name' => $studentNested['class_name'] ?? $body['class_name'] ?? null,
                'section' => $studentNested['section'] ?? $body['section'] ?? null,
                'gender' => $studentNested['gender'] ?? $body['gender'] ?? null,
                'admission_no' => $studentNested['admission_no'] ?? $body['admission_no'] ?? null,
            ], fn($v) => $v !== null && $v !== '');
            if ($counterPatch) {
                StudentController::updateFromCounter($request, $studentId, $counterPatch);
            }
            $newPhone = $this->cleanPhone($studentNested['phone'] ?? $body['phone'] ?? $body['parent_phone'] ?? null);
            if ($newPhone !== null && $newPhone !== '' && $newPhone !== (string)($student['phone'] ?? '')) {
                Database::execute('UPDATE students SET phone = ?, version = version + 1 WHERE id = ?', [$newPhone, $studentId]);
            }
            $fresh = Database::fetch('SELECT * FROM students WHERE id = ?', [$studentId]);
            return [$fresh, $effectiveSchool];
        }

        $src = $studentNested ?? [
            'name' => $body['student_name'] ?? $body['name'] ?? null,
            'school_id' => $schoolId,
            'dhobi_no' => $dhobiTop ?? ($body['dhobi_no'] ?? null),
            'phone' => $body['phone'] ?? $body['parent_phone'] ?? null,
            'parent_name' => $body['parent_name'] ?? null,
            'admission_no' => $body['admission_no'] ?? null,
            'class_name' => $body['class_name'] ?? null,
            'section' => $body['section'] ?? null,
            'gender' => $body['gender'] ?? null,
        ];
        if (!isset($src['school_id']) || !$src['school_id']) $src['school_id'] = $schoolId;
        if (!isset($src['dhobi_no']) && $dhobiTop !== null) $src['dhobi_no'] = $dhobiTop;
        if (isset($src['parent_phone']) && !isset($src['phone'])) $src['phone'] = $src['parent_phone'];
        // Someone without a school may order for later too; the mobile number is what they are known by.
        $src['kind'] = empty($src['school_id']) ? 'regular' : 'student';

        $errPrefix = $studentNested !== null ? 'student' : '';
        $sd = StudentController::read($src, $errPrefix);
        $knownId = StudentController::findExisting($sd);
        if ($knownId) {
            if (!empty($sd['dhobi_no'])) {
                $this->assertUniqueDhobi((int)$sd['school_id'], (string)$sd['dhobi_no'], $knownId);
            }
            StudentController::updateFromCounter($request, $knownId, $sd);
            if (!empty($sd['phone'])) {
                Database::execute('UPDATE students SET phone = COALESCE(NULLIF(phone, \'\'), ?), version = version + 1 WHERE id = ?', [$sd['phone'], $knownId]);
            }
            $id = $knownId;
        } else {
            $id = StudentController::create($request, $sd);
        }
        $fresh = Database::fetch('SELECT * FROM students WHERE id = ?', [$id]);
        return [$fresh, $fresh['school_id'] !== null ? (int)$fresh['school_id'] : $schoolId];
    }

    private function assertUniqueDhobi(?int $schoolId, string $dhobiNo, int $excludeId): void
    {
        if (!$schoolId || $dhobiNo === '') return;
        $other = Database::fetch(
            "SELECT id, name FROM students WHERE kind = 'student' AND school_id = ? AND dhobi_no = ? AND id <> ?",
            [$schoolId, $dhobiNo, $excludeId]
        );
        if ($other) {
            throw AppException::conflict("Dhobi number {$dhobiNo} is already assigned to {$other['name']} in this school");
        }
    }

    private function cleanPhone(mixed $raw): ?string
    {
        if (!is_string($raw) && !is_int($raw)) return null;
        $s = trim((string)$raw);
        if ($s === '') return null;
        return Phone::normalise($s);
    }

    /** Expand selected packages into order lines and append any extra single-item lines. */
    private function expandOrderLines(array $pkgRequests, array $linesIn, ?int $schoolId, int $partyId): array
    {
        $expanded = [];
        foreach ($pkgRequests as $pr) {
            foreach (BundleController::expandForOrder((int)$pr['bundle_id'], (int)$pr['qty'], $schoolId, $partyId) as $line) {
                $expanded[] = $line;
            }
        }

        foreach ($linesIn as $i => $l) {
            $li = new Input($l);
            $vid = $li->int('variant_id', true, 1, PHP_INT_MAX, "Item line #" . ($i + 1));
            $qty = $li->qty('qty', true, false, "Qty line #" . ($i + 1));
            $rate = $li->money('rate', false, true);
            $disc = $li->num('discount_pct', false, 0, 100);
            $reason = $li->str('override_reason', false, 200);
            $li->done();
            $row = ['variant_id' => $vid, 'qty' => $qty, 'discount_pct' => $disc ?? 0.0];
            if ($rate !== null) {
                $row['rate'] = $rate;
                $row['override_reason'] = $reason ?? 'Hostel booking rate';
            }
            $expanded[] = $row;
        }
        return $expanded;
    }

    /** Assemble the unified booking & slip payload used by POST /hostel-bookings and GET /hostel-bookings/{id}/slip. */
    private static function payload(int $soId, ?array $so = null): array
    {
        $so ??= SalesOrderController::load($soId);
        $student = $so['student_id'] ? Database::fetch(
            'SELECT s.id, s.kind, s.student_code, s.admission_no, s.dhobi_no, s.name, s.gender, s.class_name, s.section, s.parent_name, s.phone, s.school_id, sc.name AS school_name
               FROM students s LEFT JOIN schools sc ON sc.id = s.school_id WHERE s.id = ?',
            [(int)$so['student_id']]
        ) : null;
        if ($student) {
            $student = Cast::row($student, [], [], ['id', 'school_id']);
        }

        // Enrich lines with item dhobi_mark so the slip shows what marking applies per item.
        $markMap = [];
        if ($so['lines']) {
            $vids = array_values(array_unique(array_map(fn($l) => (int)$l['variant_id'], $so['lines'])));
            foreach (Database::fetchAll(
                'SELECT v.id, i.dhobi_mark, i.dhobi_stitch FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id IN (' . Database::placeholders($vids) . ')',
                $vids
            ) as $r) {
                $mark = (string)($r['dhobi_mark'] ?? 'none');
                if ($mark === 'none' && (int)$r['dhobi_stitch']) $mark = 'stitch';
                $markMap[(int)$r['id']] = $mark;
            }
        }
        $lines = array_map(fn($l) => $l + ['dhobi_mark' => $markMap[(int)$l['variant_id']] ?? 'none'], $so['lines']);
        $so['lines'] = $lines;

        $payments = Cast::rows(Database::fetchAll(
            'SELECT op.id, op.receipt_no, op.kind, op.method, op.amount, op.created_at, l.name AS location_name, u.name AS by_name
               FROM order_payments op JOIN locations l ON l.id = op.location_id LEFT JOIN users u ON u.user_id = op.received_by
              WHERE op.so_id = ? ORDER BY op.id',
            [$soId]
        ), ['amount'], [], ['id']);

        return [
            'id' => $soId,
            'so_id' => $soId,
            'so_no' => $so['so_no'],
            'dhobi_no' => $student['dhobi_no'] ?? null,
            'order' => $so,
            'business' => InvoicePrintController::business(),
            'student' => $student,
            'lines' => $lines,
            'marking_jobs' => StitchController::forOrder($soId),
            'payment' => OrderPayments::position($so) + ['receipts' => $payments],
        ];
    }
}
