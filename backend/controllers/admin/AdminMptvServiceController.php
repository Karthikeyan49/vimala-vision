<?php
declare(strict_types=1);

/**
 * Returns & Service — migration 204.
 *
 * A box that was sold comes back with a problem. It is taken back into
 * inventory, sent out to a service centre, comes back in, and then either goes
 * back to the customer, onto the shelf, into Old stock, or is scrapped. Each of
 * those turns is one event on the unit's CASE.
 *
 * THE SERIAL IS CHECKED AT EVERY PHYSICAL TURN, against the serial the previous
 * turn recorded rather than against the master record alone:
 *
 *   received from the customer   vs  the serial they were given
 *   sent to the service centre   vs  the serial received
 *   back from the service centre vs  the serial sent
 *   handed back to the customer  vs  the serial that came back
 *   a replacement handed over    vs  the replacement unit's own serial
 *
 * The desk ticks "same serial" or types what is on the box. A different serial
 * is kept on the event (expected vs noted), flags the case, and becomes the
 * unit's serial — the record has to describe the box actually on the shelf.
 *
 * GET  /admin/service-cases                   — the register
 * GET  /admin/service-cases/returnable        — units a party holds / a search
 * GET  /admin/service-cases/{id}              — one case and its turns
 * POST /admin/service-cases                   — take a unit back (opens a case)
 * POST /admin/service-cases/{id}/send         — outward to a service centre
 * POST /admin/service-cases/{id}/back         — inward from the service centre
 * POST /admin/service-cases/{id}/replacement  — hand the party a unit from stock
 * POST /admin/service-cases/{id}/close        — delivered / restocked / old stock / scrapped
 */
class AdminMptvServiceController
{
    private const STATUSES = ['received', 'at_service', 'serviced', 'closed'];
    private const OUTCOMES = ['delivered', 'restocked', 'old_stock', 'scrapped'];
    private const RESULTS  = ['repaired', 'replaced', 'not_repairable'];

    private const SORTABLE = [
        'case_code'   => 'sc.case_code',
        'received_on' => 'sc.received_on',
        'status'      => 'sc.status',
        'updated'     => 'sc.updated_at',
    ];

    private const FROM = ' FROM mptv_service_cases sc
                           JOIN machines m ON m.id = sc.unit_id AND m.tenant_id = sc.tenant_id
                      LEFT JOIN customers c ON c.id = sc.customer_id AND c.tenant_id = sc.tenant_id
                      LEFT JOIN operators o ON o.id = sc.operator_id AND o.tenant_id = sc.tenant_id
                      LEFT JOIN machines rm ON rm.id = sc.replacement_unit_id AND rm.tenant_id = sc.tenant_id
                      LEFT JOIN mptv_sales s ON s.id = sc.sale_id AND s.tenant_id = sc.tenant_id';

    private const SELECT = 'sc.*, m.machine_id AS unit_code, m.serial_no AS unit_serial, m.status AS unit_status,
                            m.inventory_class AS unit_class,
                            COALESCE(NULLIF(m.name, \'\'), NULLIF(m.item_type, \'\'), m.model) AS item_name,
                            c.name AS customer_name, c.customer_code, c.code AS customer_manual_code,
                            o.name AS operator_name, COALESCE(NULLIF(o.code, \'\'), o.operator_code) AS operator_tccl,
                            rm.machine_id AS replacement_code, rm.serial_no AS replacement_serial,
                            s.sale_code';

    // ── Reading ─────────────────────────────────────────────────────────────

    public function index(Request $request): void
    {
        $this->requireTables();
        $tenantId = Database::tenantId();
        $sql      = self::FROM . ' WHERE sc.tenant_id = ?';
        $params   = [$tenantId];

        $status = (string)$request->query('status', '');
        if ($status === 'open') {
            $sql .= " AND sc.status <> 'closed'";
        } elseif (in_array($status, self::STATUSES, true)) {
            $sql .= ' AND sc.status = ?';
            $params[] = $status;
        }
        if (in_array($p = (string)$request->query('party_type', ''), ['customer', 'operator'], true)) {
            $sql .= ' AND sc.party_type = ?';
            $params[] = $p;
        }
        if ($request->query('mismatch') === '1') $sql .= ' AND sc.serial_mismatch = 1';
        if (($u = (int)$request->query('unit_id')) > 0) { $sql .= ' AND sc.unit_id = ?'; $params[] = $u; }
        if ($q = trim((string)$request->query('search', ''))) {
            $sql .= ' AND (sc.case_code LIKE ? OR m.machine_id LIKE ? OR m.serial_no LIKE ?
                           OR sc.issued_serial LIKE ? OR sc.current_serial LIKE ? OR sc.service_centre LIKE ?
                           OR c.name LIKE ? OR o.name LIKE ? OR o.code LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 9; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request, self::SELECT, $sql, $params, self::SORTABLE, 'updated', 'desc'
        );

        // The tiles above the register count every case, not the page.
        $counts = ['received' => 0, 'at_service' => 0, 'serviced' => 0, 'closed' => 0, 'mismatch_open' => 0];
        foreach (Database::fetchAll(
            "SELECT status, COUNT(*) AS n, SUM(CASE WHEN serial_mismatch = 1 AND status <> 'closed' THEN 1 ELSE 0 END) AS mm
               FROM mptv_service_cases WHERE tenant_id = ? GROUP BY status",
            [$tenantId]
        ) as $r) {
            if (isset($counts[$r['status']])) $counts[$r['status']] = (int)$r['n'];
            $counts['mismatch_open'] += (int)$r['mm'];
        }
        $pagination['summary'] = $counts;

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    public function show(Request $request): void
    {
        $this->requireTables();
        $tenantId = Database::tenantId();
        $case     = $this->fetchCase((int)$request->param('id'), $tenantId);

        $events = Database::fetchAll(
            'SELECT e.*, u.name AS recorded_by, um.machine_id AS unit_code
               FROM mptv_service_case_events e
          LEFT JOIN users u ON u.user_id = e.created_by
          LEFT JOIN machines um ON um.id = e.unit_id AND um.tenant_id = e.tenant_id
              WHERE e.case_id = ? AND e.tenant_id = ?
              ORDER BY e.id ASC',
            [(int)$case['id'], $tenantId]
        );

        $data = $this->format($case);
        $data['events'] = array_map(static fn (array $e): array => [
            'id'              => (int)$e['id'],
            'step'            => (string)$e['step'],
            'event_date'      => $e['event_date'],
            'unit_id'         => (int)$e['unit_id'],
            'unit_code'       => $e['unit_code'] ?? null,
            'expected_serial' => $e['expected_serial'],
            'serial_no'       => $e['serial_no'],
            'serial_matched'  => $e['serial_matched'] === null ? null : ((int)$e['serial_matched'] === 1),
            'service_centre'  => (string)$e['service_centre'],
            'result'          => $e['result'],
            'notes'           => $e['notes'],
            'recorded_by'     => $e['recorded_by'] ?? null,
            'created_at'      => $e['created_at'],
        ], $events);

        Response::success($data);
    }

    /**
     * Units that can be taken back: what one party holds now, or a search over
     * every unit that is out with somebody. Each carries its holder and the
     * serial they were given, so the return form can say what to check.
     */
    public function returnable(Request $request): void
    {
        $this->requireTables();
        $tenantId  = Database::tenantId();
        $partyType = (string)$request->query('party_type', '');
        $partyId   = (int)$request->query('party_id');
        $search    = trim((string)$request->query('search', ''));

        $base = "SELECT m.id, m.machine_id, m.serial_no, m.mac_address, m.status, m.inventory_class,
                        COALESCE(NULLIF(m.name, ''), NULLIF(m.item_type, ''), m.model) AS item_name
                   FROM machines m
                  WHERE m.tenant_id = ? AND m.status IN ('issued', 'active')";

        if (in_array($partyType, ['customer', 'operator'], true) && $partyId > 0) {
            $col = $partyType === 'customer' ? 'customer_id' : 'operator_id';
            $active = Mptv::activeSaleLine('li');
            // Candidates from every way a unit reaches a party; unitHolder()
            // then decides which of them this party actually holds NOW.
            $sql = $base . " AND (
                       EXISTS (SELECT 1 FROM mptv_sale_items li
                                 JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = m.tenant_id
                                WHERE li.unit_id = m.id AND s.status <> 'void' AND s.{$col} = ?{$active})
                    OR EXISTS (SELECT 1 FROM mptv_service_cases sc
                                WHERE sc.replacement_unit_id = m.id AND sc.tenant_id = m.tenant_id AND sc.{$col} = ?)"
                . ($partyType === 'operator'
                    ? " OR EXISTS (SELECT 1 FROM mptv_box_replacements r
                                    WHERE r.new_unit_id = m.id AND r.tenant_id = m.tenant_id
                                      AND r.mode = 'swap' AND r.operator_id = ?)"
                    : '')
                . ') ORDER BY m.machine_id ASC LIMIT 500';
            $params = [$tenantId, $partyId, $partyId];
            if ($partyType === 'operator') $params[] = $partyId;
            $rows = Database::fetchAll($sql, $params);
        } elseif ($search !== '') {
            $like = '%' . $search . '%';
            $rows = Database::fetchAll(
                $base . ' AND (m.machine_id LIKE ? OR m.serial_no LIKE ? OR m.mac_address LIKE ?)
                          ORDER BY m.machine_id ASC LIMIT 50',
                [$tenantId, $like, $like, $like]
            );
        } else {
            Response::error('Say whose units to list, or search for one', 422);
        }

        $out = [];
        foreach ($rows as $r) {
            $holder = Mptv::unitHolder((int)$r['id'], $tenantId);
            if ($partyId > 0) {
                $heldId = $partyType === 'customer' ? ($holder['customer_id'] ?? null) : ($holder['operator_id'] ?? null);
                if (!$holder || $holder['party_type'] !== $partyType || (int)$heldId !== $partyId) continue;
            }
            $out[] = [
                'id'          => (int)$r['id'],
                'machine_id'  => (string)$r['machine_id'],
                'item_name'   => (string)($r['item_name'] ?? ''),
                'serial_no'   => $r['serial_no'],
                'mac_address' => (string)($r['mac_address'] ?? ''),
                'status'      => (string)$r['status'],
                'holder'      => $holder,
            ];
        }
        Response::success($out);
    }

    // ── Opening a case: the unit comes back ─────────────────────────────────

    public function store(Request $request): void
    {
        $this->requireTables();
        $body     = $request->body();
        $tenantId = Database::tenantId();
        $actor    = $this->actor($request);

        $unit   = $this->fetchUnit((int)($body['unit_id'] ?? 0), $tenantId);
        $source = (string)($body['source'] ?? 'return');
        if (!in_array($source, ['return', 'old_stock'], true)) Response::error('Source must be return or old_stock', 422);
        $this->assertNoOpenCase((int)$unit['id'], $tenantId);

        $receivedOn = $this->date($body['received_on'] ?? null, 'Received on');
        $problem    = $this->text($body['problem'] ?? '', 2000, 'The problem');
        $notes      = $this->text($body['notes'] ?? '', 2000, 'Notes');

        $party = ['party_type' => null, 'customer_id' => null, 'operator_id' => null, 'sale_id' => null];
        if ($source === 'return') {
            if (!in_array($unit['status'], ['issued', 'active'], true)) {
                Response::error($unit['machine_id'] . ' is not out with anybody (it is ' . $this->statusWord($unit['status'])
                    . ') — only a unit that was sold or handed out can be returned', 409);
            }
            $holder = Mptv::unitHolder((int)$unit['id'], $tenantId);
            $named  = $this->namedParty($body, $tenantId);
            if ($holder && $named) {
                $heldId  = $holder['party_type'] === 'customer' ? $holder['customer_id'] : $holder['operator_id'];
                $namedId = $named['party_type'] === 'customer' ? $named['customer_id'] : $named['operator_id'];
                if ($holder['party_type'] !== $named['party_type'] || (int)$heldId !== (int)$namedId) {
                    Response::error($unit['machine_id'] . ' is with ' . ($holder['party_name'] ?? 'another party')
                        . ' — record the return from them', 409);
                }
            }
            $who = $holder ?? $named;
            if (!$who) Response::error('Who is returning ' . $unit['machine_id'] . '? Pick the customer or operator', 422);
            $party = [
                'party_type'  => $who['party_type'],
                'customer_id' => $who['customer_id'],
                'operator_id' => $who['operator_id'],
                'sale_id'     => $holder['sale_id'] ?? null,
            ];
        } else {
            if ($unit['status'] !== 'returned') {
                Response::error($unit['machine_id'] . ' is not in Old stock', 409);
            }
            // Old stock remembers whose box it was, when a box adjustment says.
            $swap = Database::fetch(
                'SELECT operator_id FROM mptv_box_replacements WHERE old_unit_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 1',
                [(int)$unit['id'], $tenantId]
            );
            if ($swap) $party = ['party_type' => 'operator', 'customer_id' => null, 'operator_id' => (int)$swap['operator_id'], 'sale_id' => null];
        }

        // The turn itself. A return is checked against the serial the party was
        // given; a box taken off our own Old stock shelf has nothing to be
        // compared with here — its first check is on the way out to service.
        $issued = trim((string)($unit['serial_no'] ?? ''));
        if ($source === 'return') {
            [$serial, $matched] = $this->notedSerial($body, $issued, 'Serial on the returned box');
        } else {
            $serial = $issued !== '' ? $issued : null;
            $matched = null;
        }
        if ($serial !== null) $this->assertSerialFree($serial, (int)$unit['id'], $tenantId);

        // Optionally straight out to service in the same press (Old stock's
        // "Send to service" does this).
        $send = is_array($body['send'] ?? null) ? $this->validatedSend($body['send'], $serial, $receivedOn, $tenantId) : null;
        if ($send) $this->assertSerialFree($send['serial'], (int)$unit['id'], $tenantId);

        Database::beginTransaction();
        try {
            [$caseId, $code] = Mptv::insertWithCode('mptv_service_cases', 'case_code', 'SRV', $tenantId, [
                'tenant_id'      => $tenantId,
                'unit_id'        => (int)$unit['id'],
                'source'         => $source,
                'party_type'     => $party['party_type'],
                'customer_id'    => $party['customer_id'],
                'operator_id'    => $party['operator_id'],
                'sale_id'        => $party['sale_id'],
                'problem'        => $problem,
                'status'         => 'received',
                'issued_serial'  => $issued !== '' ? $issued : null,
                'current_serial' => $serial,
                'serial_mismatch'=> $matched === 0 ? 1 : 0,
                'received_on'    => $receivedOn,
                'notes'          => $notes,
                'created_by'     => $actor,
            ]);
            $this->event($tenantId, $caseId, (int)$unit['id'], 'received', $receivedOn, $issued, $serial, $matched, '', null,
                $source === 'old_stock' ? trim('Taken from Old stock. ' . $notes) : $notes, $actor);

            $this->setUnit((int)$unit['id'], $tenantId, 'under_repair', $serial, $unit['serial_no']);

            if ($send) $this->applySend($tenantId, $caseId, (int)$unit['id'], $send, $actor, $serial);

            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->formatById($caseId, $tenantId), $send
            ? $code . ' opened and sent to ' . $send['centre']
            : $code . ' opened — ' . $unit['machine_id'] . ' is back in inventory', 201);
    }

    // ── Outward to the service centre ───────────────────────────────────────

    public function send(Request $request): void
    {
        $this->requireTables();
        $tenantId = Database::tenantId();
        $case     = $this->fetchCase((int)$request->param('id'), $tenantId);
        if (!in_array($case['status'], ['received', 'serviced'], true)) {
            Response::error($case['case_code'] . ' is ' . $this->caseWord($case['status']) . ' — it cannot be sent to service now', 409);
        }
        $send = $this->validatedSend($request->body(), $case['current_serial'], (string)$case['back_on'] ?: (string)$case['received_on'], $tenantId);
        $this->assertSerialFree($send['serial'], (int)$case['unit_id'], $tenantId);

        Database::beginTransaction();
        try {
            $this->applySend($tenantId, (int)$case['id'], (int)$case['unit_id'], $send, $this->actor($request), $case['current_serial']);
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }
        Response::success($this->formatById((int)$case['id'], $tenantId), 'Sent to ' . $send['centre']);
    }

    // ── Inward from the service centre ──────────────────────────────────────

    public function back(Request $request): void
    {
        $this->requireTables();
        $body     = $request->body();
        $tenantId = Database::tenantId();
        $case     = $this->fetchCase((int)$request->param('id'), $tenantId);
        if ($case['status'] !== 'at_service') {
            Response::error($case['case_code'] . ' is not at a service centre', 409);
        }
        $backOn = $this->date($body['back_on'] ?? null, 'Back on');
        if ($case['sent_on'] && $backOn < (string)$case['sent_on']) {
            Response::error('It cannot come back before it was sent (' . $case['sent_on'] . ')', 422);
        }
        $result = (string)($body['result'] ?? 'repaired');
        if (!in_array($result, self::RESULTS, true)) Response::error('Result must be one of: ' . implode(', ', self::RESULTS), 422);
        $notes = $this->text($body['notes'] ?? '', 2000, 'Notes');

        // Checked against what went OUT, not only the master record: the
        // question is whether this is the box we sent.
        [$serial, $matched] = $this->notedSerial($body, $case['current_serial'], 'Serial on the box that came back');
        $this->assertSerialFree($serial, (int)$case['unit_id'], $tenantId);
        $unit = $this->fetchUnit((int)$case['unit_id'], $tenantId);

        Database::beginTransaction();
        try {
            $this->event($tenantId, (int)$case['id'], (int)$case['unit_id'], 'back', $backOn, $case['current_serial'], $serial, $matched,
                (string)$case['service_centre'], $result, $notes, $this->actor($request));
            Database::execute(
                "UPDATE mptv_service_cases
                    SET status = 'serviced', back_on = ?, current_serial = ?,
                        serial_mismatch = GREATEST(serial_mismatch, ?), updated_at = NOW()
                  WHERE id = ? AND tenant_id = ?",
                [$backOn, $serial, $matched === 0 ? 1 : 0, (int)$case['id'], $tenantId]
            );
            $this->setUnit((int)$case['unit_id'], $tenantId, 'under_repair', $serial, $unit['serial_no']);
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }
        Response::success($this->formatById((int)$case['id'], $tenantId), 'Back from ' . ($case['service_centre'] ?: 'service'));
    }

    // ── A unit from stock handed over instead ───────────────────────────────

    public function replacement(Request $request): void
    {
        $this->requireTables();
        $body     = $request->body();
        $tenantId = Database::tenantId();
        $case     = $this->fetchCase((int)$request->param('id'), $tenantId);
        if ($case['status'] === 'closed') Response::error($case['case_code'] . ' is closed', 409);
        if (!in_array((string)$case['party_type'], ['customer', 'operator'], true)) {
            Response::error('Nobody is waiting for this unit — there is no one to give a replacement to', 409);
        }
        if (!empty($case['replacement_unit_id'])) {
            Response::error('A replacement was already given on ' . $case['case_code'], 409);
        }

        $rep = $this->fetchUnit((int)($body['replacement_unit_id'] ?? 0), $tenantId);
        if ((int)$rep['id'] === (int)$case['unit_id']) Response::error('The replacement has to be a different unit', 422);
        if ($rep['status'] !== 'in_stock') {
            Response::error($rep['machine_id'] . ' is ' . $this->statusWord($rep['status']) . ' — a replacement has to come off the shelf', 409);
        }
        if ($claim = $this->saleClaim((int)$rep['id'], $tenantId)) {
            Response::error($rep['machine_id'] . ' is already on ' . $claim . ' — pick another unit', 409);
        }
        $givenOn = $this->date($body['given_on'] ?? null, 'Given on');
        $notes   = $this->text($body['notes'] ?? '', 2000, 'Notes');
        // Checked against the replacement's own record: is this the box we
        // think we are handing over.
        [$serial, $matched] = $this->notedSerial($body, $rep['serial_no'], 'Serial on the replacement box');
        $this->assertSerialFree($serial, (int)$rep['id'], $tenantId);

        Database::beginTransaction();
        try {
            $this->event($tenantId, (int)$case['id'], (int)$rep['id'], 'replacement', $givenOn, $rep['serial_no'], $serial, $matched,
                '', null, $notes, $this->actor($request));
            Database::execute(
                'UPDATE mptv_service_cases
                    SET replacement_unit_id = ?, serial_mismatch = GREATEST(serial_mismatch, ?), updated_at = NOW()
                  WHERE id = ? AND tenant_id = ?',
                [(int)$rep['id'], $matched === 0 ? 1 : 0, (int)$case['id'], $tenantId]
            );
            $this->setUnit((int)$rep['id'], $tenantId, 'issued', $serial, $rep['serial_no']);
            // The returned unit is no longer theirs — they hold the replacement.
            Mptv::releaseUnitFromSales((int)$case['unit_id'], $tenantId);
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }
        Response::success($this->formatById((int)$case['id'], $tenantId), $rep['machine_id'] . ' handed over as the replacement');
    }

    // ── Where it ends up ────────────────────────────────────────────────────

    public function close(Request $request): void
    {
        $this->requireTables();
        $body     = $request->body();
        $tenantId = Database::tenantId();
        $case     = $this->fetchCase((int)$request->param('id'), $tenantId);

        if ($case['status'] === 'closed') Response::error($case['case_code'] . ' is already closed', 409);
        if ($case['status'] === 'at_service') {
            Response::error($case['case_code'] . ' is still at ' . ($case['service_centre'] ?: 'the service centre') . ' — record it back first', 409);
        }
        $outcome = (string)($body['outcome'] ?? '');
        if (!in_array($outcome, self::OUTCOMES, true)) Response::error('Outcome must be one of: ' . implode(', ', self::OUTCOMES), 422);
        $closedOn = $this->date($body['closed_on'] ?? null, 'Date');
        $notes    = $this->text($body['notes'] ?? '', 2000, 'Notes');
        $unit     = $this->fetchUnit((int)$case['unit_id'], $tenantId);

        $expected = null; $serial = null; $matched = null;
        if ($outcome === 'delivered') {
            if (!in_array((string)$case['party_type'], ['customer', 'operator'], true) || $case['source'] !== 'return') {
                Response::error('This unit came off our own shelf — there is nobody to hand it back to', 409);
            }
            if (!empty($case['replacement_unit_id'])) {
                Response::error('They already have a replacement (' . ($case['replacement_code'] ?? 'unit') . ') — put this one in stock, Old stock or scrap it', 409);
            }
            // Checked against what came back from service (or was received).
            $expected = $case['current_serial'];
            [$serial, $matched] = $this->notedSerial($body, $expected, 'Serial on the box handed back');
            $this->assertSerialFree($serial, (int)$unit['id'], $tenantId);
        }

        $unitStatus = match ($outcome) {
            'delivered' => 'issued',
            'restocked' => 'in_stock',
            'old_stock' => 'returned',
            'scrapped'  => 'scrapped',
        };

        Database::beginTransaction();
        try {
            $this->event($tenantId, (int)$case['id'], (int)$unit['id'], $outcome, $closedOn, $expected, $serial, $matched,
                '', null, $notes, $this->actor($request));
            Database::execute(
                "UPDATE mptv_service_cases
                    SET status = 'closed', outcome = ?, closed_on = ?,
                        current_serial = COALESCE(?, current_serial),
                        serial_mismatch = GREATEST(serial_mismatch, ?), updated_at = NOW()
                  WHERE id = ? AND tenant_id = ?",
                [$outcome, $closedOn, $serial, $matched === 0 ? 1 : 0, (int)$case['id'], $tenantId]
            );
            $this->setUnit((int)$unit['id'], $tenantId, $unitStatus, $serial, $unit['serial_no']);
            // Anything but going back to the buyer ends their hold on it, so the
            // box can be sold again without voiding the sale it went out on.
            if ($outcome !== 'delivered') Mptv::releaseUnitFromSales((int)$unit['id'], $tenantId);
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        $message = match ($outcome) {
            'delivered' => $unit['machine_id'] . ' handed back',
            'restocked' => $unit['machine_id'] . ' is back in sellable stock',
            'old_stock' => $unit['machine_id'] . ' moved to Old stock',
            'scrapped'  => $unit['machine_id'] . ' scrapped',
        };
        Response::success($this->formatById((int)$case['id'], $tenantId), $message);
    }

    // ── Internals ───────────────────────────────────────────────────────────

    /**
     * The serial noted at a turn: the expected one when "same serial" is
     * ticked, otherwise what was typed off the box.
     *
     * @return array{0:string,1:?int} [serial, matched: 1 same, 0 different, null nothing to compare]
     */
    private function notedSerial(array $body, ?string $expected, string $label): array
    {
        $expected = trim((string)$expected);
        $same  = filter_var($body['serial_matches'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $typed = trim((string)($body['serial_no'] ?? ''));
        if ($same) {
            if ($expected === '') {
                Response::error($label . ': there is no serial on record to compare with — type the serial on the box', 422);
            }
            return [$expected, 1];
        }
        if ($typed === '') Response::error($label . ': tick "same serial" or type the serial on the box', 422);
        if (strlen($typed) > 120) Response::error($label . ' is longer than 120 characters', 422);
        if ($expected === '') return [$typed, null];
        return [$typed, strcasecmp($typed, $expected) === 0 ? 1 : 0];
    }

    /** A serial cannot move onto this unit while another unit carries it. */
    private function assertSerialFree(string $serial, int $unitId, int $tenantId): void
    {
        $clash = Database::fetch(
            'SELECT machine_id FROM machines WHERE tenant_id = ? AND LOWER(serial_no) = LOWER(?) AND id <> ? LIMIT 1',
            [$tenantId, $serial, $unitId]
        );
        if ($clash) {
            Response::error('Serial ' . $serial . ' is already on unit ' . $clash['machine_id']
                . ' — that is a different box on our books. Check the box, or record this against that unit', 409);
        }
    }

    /** @return array{serial:string,matched:?int,date:string,centre:string,vendor_id:?int,notes:string} */
    private function validatedSend(array $body, ?string $expected, string $notBefore, int $tenantId): array
    {
        $date = $this->date($body['sent_on'] ?? null, 'Sent on');
        if ($notBefore !== '' && $date < $notBefore) {
            Response::error('It cannot be sent before it was received (' . $notBefore . ')', 422);
        }
        $vendorId = (int)($body['vendor_id'] ?? 0);
        $centre   = trim((string)($body['service_centre'] ?? ''));
        if ($vendorId > 0) {
            $vendor = Database::fetch('SELECT id, name FROM mptv_vendors WHERE id = ? AND tenant_id = ? LIMIT 1', [$vendorId, $tenantId]);
            if (!$vendor) Response::error('That vendor does not exist', 404);
            if ($centre === '') $centre = (string)$vendor['name'];
        }
        if ($centre === '') Response::error('Which service centre is it going to?', 422);
        if (strlen($centre) > 150) Response::error('Service centre is longer than 150 characters', 422);
        // Checked against what was received: is this the box that came back.
        [$serial, $matched] = $this->notedSerial($body, $expected, 'Serial on the box going to service');
        return [
            'serial' => $serial, 'matched' => $matched, 'date' => $date, 'centre' => $centre,
            'vendor_id' => $vendorId > 0 ? $vendorId : null,
            'notes' => $this->text($body['notes'] ?? '', 2000, 'Notes'),
        ];
    }

    private function applySend(int $tenantId, int $caseId, int $unitId, array $send, ?int $actor, ?string $expected): void
    {
        $this->event($tenantId, $caseId, $unitId, 'sent', $send['date'], $expected, $send['serial'], $send['matched'],
            $send['centre'], null, $send['notes'], $actor);
        Database::execute(
            "UPDATE mptv_service_cases
                SET status = 'at_service', sent_on = ?, back_on = NULL, service_centre = ?, vendor_id = ?,
                    current_serial = ?, serial_mismatch = GREATEST(serial_mismatch, ?), updated_at = NOW()
              WHERE id = ? AND tenant_id = ?",
            [$send['date'], $send['centre'], $send['vendor_id'], $send['serial'], $send['matched'] === 0 ? 1 : 0, $caseId, $tenantId]
        );
        $unit = Database::fetch('SELECT serial_no FROM machines WHERE id = ? AND tenant_id = ?', [$unitId, $tenantId]);
        $this->setUnit($unitId, $tenantId, 'under_repair', $send['serial'], $unit['serial_no'] ?? null);
    }

    /** Status, plus the serial when the turn noted a different one. */
    private function setUnit(int $unitId, int $tenantId, string $status, ?string $serial, ?string $currentSerial): void
    {
        $changeSerial = $serial !== null && strcasecmp($serial, trim((string)$currentSerial)) !== 0;
        Database::execute(
            'UPDATE machines SET status = ?' . ($changeSerial ? ', serial_no = ?' : '') . ', updated_at = NOW()
              WHERE id = ? AND tenant_id = ?',
            $changeSerial ? [$status, $serial, $unitId, $tenantId] : [$status, $unitId, $tenantId]
        );
    }

    private function event(int $tenantId, int $caseId, int $unitId, string $step, string $date, ?string $expected,
                           ?string $serial, ?int $matched, string $centre, ?string $result, string $notes, ?int $actor): void
    {
        Database::insert('mptv_service_case_events', [
            'tenant_id'       => $tenantId,
            'case_id'         => $caseId,
            'unit_id'         => $unitId,
            'step'            => $step,
            'event_date'      => $date,
            'expected_serial' => ($expected !== null && trim($expected) !== '') ? trim($expected) : null,
            'serial_no'       => $serial,
            'serial_matched'  => $matched,
            'service_centre'  => $centre,
            'result'          => $result,
            'notes'           => $notes !== '' ? $notes : null,
            'created_by'      => $actor,
        ]);
    }

    /** The newest non-void sale line still claiming a unit (a draft holds it too). */
    private function saleClaim(int $unitId, int $tenantId): ?string
    {
        $row = Database::fetch(
            "SELECT s.sale_code, s.status FROM mptv_sale_items li
               JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = li.tenant_id
              WHERE li.unit_id = ? AND li.tenant_id = ? AND s.status <> 'void'" . Mptv::activeSaleLine('li') . '
              ORDER BY s.id DESC LIMIT 1',
            [$unitId, $tenantId]
        );
        return $row ? $row['sale_code'] . ' (' . $row['status'] . ')' : null;
    }

    private function assertNoOpenCase(int $unitId, int $tenantId): void
    {
        $open = Database::fetch(
            "SELECT case_code FROM mptv_service_cases WHERE unit_id = ? AND tenant_id = ? AND status <> 'closed' LIMIT 1",
            [$unitId, $tenantId]
        );
        if ($open) Response::error('This unit is already on ' . $open['case_code'] . ' — continue that case', 409);
    }

    /** A party named in the body, validated. */
    private function namedParty(array $body, int $tenantId): ?array
    {
        $type = (string)($body['party_type'] ?? '');
        if ($type === 'customer' && ($id = (int)($body['customer_id'] ?? 0)) > 0) {
            $row = Database::fetch('SELECT id, name FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
            if (!$row) Response::error('Customer not found', 404);
            return ['party_type' => 'customer', 'customer_id' => $id, 'operator_id' => null, 'party_name' => $row['name'], 'sale_id' => null];
        }
        if ($type === 'operator' && ($id = (int)($body['operator_id'] ?? 0)) > 0) {
            $row = Database::fetch('SELECT id, name FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
            if (!$row) Response::error('Operator not found', 404);
            return ['party_type' => 'operator', 'customer_id' => null, 'operator_id' => $id, 'party_name' => $row['name'], 'sale_id' => null];
        }
        return null;
    }

    private function fetchUnit(int $id, int $tenantId): array
    {
        if ($id <= 0) Response::error('Pick the unit', 422);
        $unit = Database::fetch(
            'SELECT id, machine_id, serial_no, status, inventory_class FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$unit) Response::error('That unit does not exist', 404);
        return $unit;
    }

    private function fetchCase(int $id, int $tenantId): array
    {
        $row = Database::fetch('SELECT ' . self::SELECT . self::FROM . ' WHERE sc.id = ? AND sc.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Service case not found', 404);
        return $row;
    }

    private function formatById(int $id, int $tenantId): array
    {
        return $this->format($this->fetchCase($id, $tenantId));
    }

    private function format(array $r): array
    {
        $isCustomer = ($r['party_type'] ?? null) === 'customer';
        return [
            'id'                  => (int)$r['id'],
            'case_code'           => (string)$r['case_code'],
            'unit_id'             => (int)$r['unit_id'],
            'unit_code'           => $r['unit_code'] ?? null,
            'unit_status'         => $r['unit_status'] ?? null,
            'unit_class'          => $r['unit_class'] ?? null,
            'unit_serial'         => $r['unit_serial'] ?? null,
            'item_name'           => (string)($r['item_name'] ?? ''),
            'source'              => (string)$r['source'],
            'party_type'          => $r['party_type'],
            'customer_id'         => $r['customer_id'] !== null ? (int)$r['customer_id'] : null,
            'operator_id'         => $r['operator_id'] !== null ? (int)$r['operator_id'] : null,
            'party_name'          => $isCustomer ? ($r['customer_name'] ?? null) : ($r['operator_name'] ?? null),
            'party_code'          => $isCustomer ? ((($r['customer_manual_code'] ?? '') !== '') ? $r['customer_manual_code'] : ($r['customer_code'] ?? null)) : ($r['operator_tccl'] ?? null),
            'sale_id'             => $r['sale_id'] !== null ? (int)$r['sale_id'] : null,
            'sale_code'           => $r['sale_code'] ?? null,
            'problem'             => $r['problem'],
            'status'              => (string)$r['status'],
            'outcome'             => $r['outcome'],
            'service_centre'      => (string)$r['service_centre'],
            'vendor_id'           => $r['vendor_id'] !== null ? (int)$r['vendor_id'] : null,
            'issued_serial'       => $r['issued_serial'],
            'current_serial'      => $r['current_serial'],
            'serial_mismatch'     => (int)$r['serial_mismatch'] === 1,
            'replacement_unit_id' => $r['replacement_unit_id'] !== null ? (int)$r['replacement_unit_id'] : null,
            'replacement_code'    => $r['replacement_code'] ?? null,
            'replacement_serial'  => $r['replacement_serial'] ?? null,
            'received_on'         => $r['received_on'],
            'sent_on'             => $r['sent_on'],
            'back_on'             => $r['back_on'],
            'closed_on'           => $r['closed_on'],
            'notes'               => $r['notes'],
            'created_at'          => $r['created_at'],
            'updated_at'          => $r['updated_at'],
        ];
    }

    private function date(mixed $raw, string $label): string
    {
        $date = trim((string)($raw ?? ''));
        if ($date === '') $date = date('Y-m-d');
        $d = DateTime::createFromFormat('Y-m-d', $date);
        if (!$d || $d->format('Y-m-d') !== $date) Response::error($label . ' must be a real date (YYYY-MM-DD)', 422);
        if ($date > date('Y-m-d')) Response::error($label . ' cannot be in the future', 422);
        return $date;
    }

    private function text(mixed $raw, int $max, string $label): string
    {
        if (is_array($raw) || is_object($raw)) Response::error($label . ' must be text', 422);
        $text = trim((string)$raw);
        if (strlen($text) > $max) Response::error($label . ' is longer than ' . $max . ' characters', 422);
        return $text;
    }

    private function actor(Request $request): ?int
    {
        return (int)($request->user['user_id'] ?? 0) ?: null;
    }

    private function statusWord(string $status): string
    {
        return match ($status) {
            'in_stock' => 'in stock', 'issued' => 'sold', 'under_repair' => 'in service',
            'returned' => 'in Old stock', 'scrapped' => 'scrapped', 'on_order' => 'on order',
            default => str_replace('_', ' ', $status),
        };
    }

    private function caseWord(string $status): string
    {
        return match ($status) {
            'at_service' => 'at the service centre', 'serviced' => 'back from service',
            'closed' => 'closed', default => 'received',
        };
    }

    private function requireTables(): void
    {
        if (!Mptv::hasServiceCases()) Response::error('Returns & Service is not set up yet — run migration 204', 503);
    }
}
