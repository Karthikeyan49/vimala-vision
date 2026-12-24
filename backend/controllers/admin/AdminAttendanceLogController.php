<?php
declare(strict_types=1);

/**
 * the business — GPS Attendance Controller (req.md §3.1)
 *
 * The flow this exists to record:
 *   Technician reaches the customer location → GPS attendance ON
 *   After solving the problem                → upload image
 *   GPS attendance OFF                       → work marked over
 *
 * A GPS session may be tied to a ticket (`ticket_id`), which is what an
 * in-person ticket needs before it can be marked solved
 * (see AdminTicketController::assertMayResolve). A session with `ticket_id`
 * NULL is ordinary daily attendance.
 *
 * GET    /admin/attendance                — list (employee_id, ticket_id, date, month, status)
 * GET    /admin/attendance/open           — sessions currently ON
 * POST   /admin/attendance/check-in       — GPS ON
 * POST   /admin/attendance/check-out      — GPS OFF
 * GET    /admin/attendance/{id}           — one visit, for its detail page
 * POST   /admin/attendance/{id}/proof     — upload the completion photo
 * POST   /admin/attendance/manual         — admin entry / correction
 * PUT    /admin/attendance/{id}           — admin correction
 */
class AdminAttendanceLogController
{
    private const SELECT_BASE = 'SELECT a.*, e.name AS employee_name, t.ticket_number, c.name AS customer_name
                                   FROM attendance_logs a
                                   LEFT JOIN employees e ON e.id = a.employee_id AND e.tenant_id = a.tenant_id
                                   LEFT JOIN tickets   t ON t.id = a.ticket_id   AND t.tenant_id = a.tenant_id
                                   LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = a.tenant_id';

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql      = self::SELECT_BASE . ' WHERE a.tenant_id = ?';
        $params   = [$tenantId];

        // §5 / §3.1 — a technician sees their own GPS sessions only. Applied
        // before the query filters so ?employee_id= cannot point at somebody else.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND a.employee_id = ?';
            $params[] = $ownId;
        }

        if ($eid = $request->query('employee_id')) { $sql .= ' AND a.employee_id = ?'; $params[] = (int)$eid; }
        if ($tid = $request->query('ticket_id'))   { $sql .= ' AND a.ticket_id = ?';   $params[] = (int)$tid; }
        if ($date = $request->query('date'))       { $sql .= ' AND a.date = ?';        $params[] = (string)$date; }
        if ($month = $request->query('month')) {
            // A range on the column, not DATE_FORMAT() of it, so the index is used.
            if (!preg_match('/^\d{4}-\d{2}$/', (string)$month)) Response::error('month must be YYYY-MM', 422);
            $sql .= ' AND a.date >= ? AND a.date < ?';
            $params[] = $month . '-01';
            $params[] = date('Y-m-d', strtotime($month . '-01 +1 month'));
        }
        if ($status = $request->query('status'))   { $sql .= ' AND a.status = ?';      $params[] = (string)$status; }
        if ($from = $request->query('from'))       { $sql .= ' AND a.date >= ?';       $params[] = (string)$from; }
        // ?proof=sent_back — the technician's queue asks only which of their
        // photos came back. As a filter rather than a client-side scan, so the
        // phone does not pull down every session the person has ever logged,
        // every 20 seconds, to find the two that matter.
        if ($request->query('proof') === 'sent_back') {
            $sql .= " AND a.proof_rejected_note IS NOT NULL AND a.proof_rejected_note <> ''
                      AND a.proof_approved_at IS NULL AND a.ticket_id IS NOT NULL";
        }
        if ($to   = $request->query('to'))         { $sql .= ' AND a.date <= ?';       $params[] = (string)$to; }

        // Every job visit is a row, so the whole history outgrows a request's
        // memory within a few years (checklist 4.1: 100,000 rows did). Asked
        // for no particular day, ticket or person, it lists the last 31 days.
        $narrowed = $date || $month || $from || $to || $tid || $eid || $ownId
            || $request->query('proof') === 'sent_back';
        if (!$narrowed) {
            $sql .= ' AND a.date >= ?';
            $params[] = date('Y-m-d', strtotime('-30 days'));
        }

        $sql .= ' ORDER BY a.date DESC, a.id DESC';
        $rows = Database::fetchAll($sql, $params);
        Response::success(array_map([$this, 'format'], $rows));
    }

    /** Sessions with GPS still ON — a technician mid-job. */
    public function open(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql    = self::SELECT_BASE . ' WHERE a.tenant_id = ?
                AND a.check_in_time IS NOT NULL AND a.check_out_time IS NULL';
        $params = [$tenantId];
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND a.employee_id = ?';
            $params[] = $ownId;
        } else {
            // The office view of who is out on a job right now. A session
            // somebody forgot to switch off weeks ago is not "now", and a few
            // years of those would fill the request's memory; the technician's
            // own list above stays complete so they can still close an old one.
            $sql .= ' AND a.date >= ?';
            $params[] = date('Y-m-d', strtotime('-7 days'));
        }
        $rows = Database::fetchAll($sql . ' ORDER BY a.id DESC', $params);
        Response::success(array_map([$this, 'format'], $rows));
    }

    /** req.md §3.1 step 1 — technician reaches the location, GPS attendance ON. */
    /**
     * One job visit.
     *
     * Scoped the way index() is — a technician reads their own visits and no
     * one else's — with a 404 rather than a 403, so a refusal does not confirm
     * that somebody else's visit exists.
     */
    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(self::SELECT_BASE . ' WHERE a.id = ? AND a.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Visit not found', 404);

        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$row['employee_id'] !== $ownId) {
            Response::error('Visit not found', 404);
        }

        Response::success($this->format($row));
    }

    public function checkIn(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $employeeId = (int)($body['employee_id'] ?? 0);
        if ($employeeId <= 0) Response::error('Technician is required', 422);

        // §5 / §3.1 — the same rule index() and proof() already apply, but on the
        // write. `employee_id` arrives in the body, so without this a technician
        // can switch GPS attendance ON in somebody else's name: a job visit and
        // an attendance day (which HR reads for payroll) attributed to a
        // colleague who was never there. A manager or admin is unscoped, so
        // scopeToOwnEmployee() returns null for them and nothing changes.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && $employeeId !== $ownId) {
            Response::error('You can only switch GPS attendance ON for yourself', 403);
        }

        $emp = Database::fetch(
            "SELECT id, name FROM employees WHERE id = ? AND tenant_id = ? AND status = 'active' LIMIT 1",
            [$employeeId, $tenantId]
        );
        if (!$emp) Response::error('Technician not found or inactive', 404);

        $lat = isset($body['latitude'])  ? (float)$body['latitude']  : null;
        $lng = isset($body['longitude']) ? (float)$body['longitude'] : null;
        if ($lat === null || $lng === null) {
            Response::error('GPS coordinates are required to switch attendance ON', 422);
        }

        $ticketId = (int)($body['ticket_id'] ?? 0);
        $locName  = trim((string)($body['location_name'] ?? ''));

        if ($ticketId > 0) {
            $ticket = Database::fetch(
                'SELECT t.id, t.status, t.ticket_number, t.assigned_employee_id, t.accepted_at,
                        c.name AS customer_name, c.address
                   FROM tickets t
                   LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
                  WHERE t.id = ? AND t.tenant_id = ? LIMIT 1',
                [$ticketId, $tenantId]
            );
            if (!$ticket) Response::error('Ticket not found', 404);
            if (in_array($ticket['status'], ['resolved', 'closed'], true)) {
                Response::error('Cannot start a GPS session on a ' . $ticket['status'] . ' ticket', 409);
            }

            /*
             * The session must belong to the technician whose job it is.
             *
             * The check above proved the ticket exists; nothing proved it was
             * THIS technician's. A field technician could post any ticket id and
             * open a GPS attendance session against someone else's job —
             * attaching their own location, and their own proof photo, to work
             * assigned to another person. Ownership and acceptance are both
             * required: an unaccepted job has not started, so there is nothing
             * to be on site for yet.
             */
            // $ownId is already resolved above (non-null only for a technician).
            if ($ownId !== null) {
                // The lead or anyone on the team (migration 207).
                if (!Mptv::isOnTicket($ticket, $ownId)) {
                    Response::error('That job is not assigned to you', 403);
                }
                if (empty($ticket['accepted_at'])) {
                    Response::error('Accept this job before switching GPS attendance ON', 409);
                }
            }

            // One open session per ticket — a second ON would leave the first
            // dangling and the resolve check would read the wrong row.
            $openForTicket = Database::fetch(
                'SELECT id FROM attendance_logs
                  WHERE ticket_id = ? AND tenant_id = ? AND check_out_time IS NULL LIMIT 1',
                [$ticketId, $tenantId]
            );
            if ($openForTicket) Response::error('GPS attendance is already ON for this ticket', 409);

            if ($locName === '') {
                $locName = trim((string)($ticket['customer_name'] ?? '')) ?: ('Ticket ' . $ticket['ticket_number']);
            }
        }

        // A technician can only be in one place at a time.
        $openAnywhere = Database::fetch(
            'SELECT id, ticket_id FROM attendance_logs
              WHERE employee_id = ? AND tenant_id = ? AND check_in_time IS NOT NULL AND check_out_time IS NULL
              LIMIT 1',
            [$employeeId, $tenantId]
        );
        if ($openAnywhere) {
            Response::error('GPS attendance is already ON for ' . $emp['name'] . '. Switch it OFF before starting another job.', 409);
        }

        $now = date('Y-m-d H:i:s');
        $id = Database::insert('attendance_logs', [
            'tenant_id'     => $tenantId,
            'employee_id'   => $employeeId,
            'ticket_id'     => $ticketId > 0 ? $ticketId : null,
            'date'          => date('Y-m-d'),
            'check_in_time' => $now,
            'check_in_lat'  => $lat,
            'check_in_lng'  => $lng,
            'location_name' => $locName,
            'status'        => 'present',
            'method'        => 'gps_auto',
            'notes'         => trim((string)($body['notes'] ?? '')),
        ]);

        // CASCADE C8 — the ticket timeline shows the technician arriving.
        if ($ticketId > 0) {
            Mptv::logTicketNote(
                $ticketId,
                'GPS attendance ON — ' . $emp['name'] . ' at the location.',
                $emp['name'],
                'employee'
            );
        }

        Response::success($this->fetchOne($id, $tenantId), 'GPS attendance ON', 201);
    }

    /** req.md §3.1 step 3 — GPS attendance OFF, work marked over. */
    public function checkOut(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $sessionId  = (int)($body['id'] ?? 0);
        $employeeId = (int)($body['employee_id'] ?? 0);

        if ($sessionId > 0) {
            $session = Database::fetch(
                'SELECT * FROM attendance_logs WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$sessionId, $tenantId]
            );
        } elseif ($employeeId > 0) {
            $session = Database::fetch(
                'SELECT * FROM attendance_logs
                  WHERE employee_id = ? AND tenant_id = ? AND check_in_time IS NOT NULL AND check_out_time IS NULL
                  ORDER BY id DESC LIMIT 1',
                [$employeeId, $tenantId]
            );
        } else {
            Response::error('Either a session id or a technician is required', 422);
        }

        if (!$session)                     Response::error('No open GPS session found', 404);

        // A session id is a plain integer, so without this a technician can
        // switch OFF a colleague's open visit — closing their day early and
        // stamping it with hours and GPS coordinates they never worked.
        // 404 rather than 403, same reasoning as proof(): a 403 would confirm
        // somebody else's session exists.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$session['employee_id'] !== $ownId) {
            Response::error('No open GPS session found', 404);
        }

        if (!$session['check_in_time'])    Response::error('This session was never switched ON', 409);
        if ($session['check_out_time'])    Response::error('GPS attendance is already OFF for this session', 409);

        // §3.1 — the photo comes BEFORE attendance goes off.
        $proof = trim((string)($body['proof_image_path'] ?? $session['proof_image_path'] ?? ''));
        if ($session['ticket_id'] && $proof === '') {
            Response::error('Upload the completion photo before switching GPS attendance OFF', 409);
        }

        $now = date('Y-m-d H:i:s');
        // CASCADE C8 — hours_worked is derived here, never sent by the client.
        $hoursWorked = round((strtotime($now) - strtotime((string)$session['check_in_time'])) / 3600, 2);

        $updates = [
            'check_out_time' => $now,
            'check_out_lat'  => isset($body['latitude'])  ? (float)$body['latitude']  : null,
            'check_out_lng'  => isset($body['longitude']) ? (float)$body['longitude'] : null,
            'hours_worked'   => $hoursWorked,
        ];
        if ($proof !== '') $updates['proof_image_path'] = $proof;

        Database::update('attendance_logs', $updates, ['id' => (int)$session['id'], 'tenant_id' => $tenantId]);

        if ($session['ticket_id']) {
            Mptv::logTicketNote(
                (int)$session['ticket_id'],
                'GPS attendance OFF — work over (' . $hoursWorked . ' h on site). Photo proof attached.',
                Mptv::actorName($request),
                'employee'
            );
        }

        Response::success($this->fetchOne((int)$session['id'], $tenantId), 'GPS attendance OFF — work marked over');
    }

    /**
     * req.md §3.1 step 2 — upload the image after solving the problem.
     * Accepts a multipart `photo` file, or a `proof_image_path` already stored.
     */
    /**
     * Stream the completion photo — req.md §3.1.
     *
     * The photo was being stored under /uploads and then never shown: the page
     * had an "Uploaded" badge and no way to look at the thing it was attesting
     * to, which makes it proof of nothing. Served through here rather than as a
     * static file so /uploads stays closed and the same role rules apply — a
     * technician may only open a session of their own.
     */
    /**
     * The office accepts (or sends back) the technician's proof photo.
     *
     * POST /admin/attendance/{id}/proof/approve   body: { approved: bool, note?: string }
     *
     * This is the decision the removed Job Visits page used to be the home for.
     * A visit is evidence attached to a ticket, not a record worth its own
     * screen, so the judgement now happens where the evidence is read — on the
     * ticket. Migration 137 holds the result.
     *
     * A technician cannot approve their own proof: scopeToOwnEmployee() returns
     * non-null only for field_technician, and this refuses on that alone. The
     * point of the photo is that somebody else looked at it.
     */
    public function approveProof(Request $request): void
    {
        if (Mptv::scopeToOwnEmployee($request) !== null) {
            Response::error('A Field Technician cannot approve their own proof photo', 403);
        }

        $tenantId = Database::tenantId();
        $id       = (int)$request->param('id');
        $body     = $request->body();

        $session = Database::fetch(
            'SELECT id, ticket_id, proof_image_path, proof_approved_at
               FROM attendance_logs WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$session) Response::error('Visit not found', 404);
        if (empty($session['proof_image_path'])) {
            Response::error('There is no photo on this visit to approve yet', 409);
        }

        $approved = !isset($body['approved']) || (bool)$body['approved'];
        $note     = trim((string)($body['note'] ?? ''));

        if ($approved) {
            Database::update('attendance_logs', [
                'proof_approved_at'   => date('Y-m-d H:i:s'),
                'proof_approved_by'   => (int)($request->user['user_id'] ?? 0) ?: null,
                'proof_rejected_note' => null,
            ], ['id' => $id, 'tenant_id' => $tenantId]);
            $msg = 'Proof photo approved';
        } else {
            if ($note === '') Response::error('Say why the photo is being sent back', 422);
            Database::update('attendance_logs', [
                'proof_approved_at'   => null,
                'proof_approved_by'   => null,
                'proof_rejected_note' => $note,
            ], ['id' => $id, 'tenant_id' => $tenantId]);
            $msg = 'Proof photo sent back';
        }

        if (!empty($session['ticket_id'])) {
            Mptv::logTicketNote(
                (int)$session['ticket_id'],
                $approved ? 'Proof photo approved.' : 'Proof photo sent back: ' . $note,
                Mptv::actorName($request)
            );
        }

        Response::success(null, $msg);
    }

    public function proof(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $session = Database::fetch(
            'SELECT id, employee_id, proof_image_path FROM attendance_logs WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$session) Response::error('Session not found', 404);

        // 404, not 403 — a 403 would confirm somebody else's session exists.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$session['employee_id'] !== $ownId) {
            Response::error('Session not found', 404);
        }

        $path = trim((string)($session['proof_image_path'] ?? ''));
        if ($path === '') Response::error('No photo has been uploaded for this visit', 404);

        // External URLs can no longer be stored (uploadProof rejects them), so a
        // row still holding one is stale/hostile data, not a redirect target.
        // Refuse it rather than 302 to an attacker-controlled location.
        if (FileStore::isExternalUrl($path)) {
            Response::error('Proof is not available', 404);
        }

        FileStore::stream($path, 'job-visit-' . $id . '.jpg', null, false);
    }

    public function uploadProof(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $session = Database::fetch(
            'SELECT * FROM attendance_logs WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$session) Response::error('Attendance session not found', 404);

        // proof() already refuses to SHOW another technician's photo; without the
        // same check here anyone could WRITE one — and the write is mirrored onto
        // `tickets.proof_image_path` below, so it replaces the evidence the ticket
        // is judged on. 404 for the same reason proof() uses one.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$session['employee_id'] !== $ownId) {
            Response::error('Attendance session not found', 404);
        }

        $path = null;
        $previousPath = trim((string)($session['proof_image_path'] ?? ''));
        if (!empty($_FILES['photo']['name'])) {
            $stored = FileStore::putAttendanceProof($_FILES['photo']);
            $path   = $stored['file_path'];
        } else {
            $path = trim((string)($request->input('proof_image_path', '')));
            if ($path === '') Response::error('A photo file or proof_image_path is required', 422);
            // A client-supplied path is trusted only if it is a confined local
            // upload. proof() serves this value later: a URL would be handed back
            // as a stored open redirect, and a path outside /uploads would stream
            // an arbitrary server file. Reject both here, at the write.
            if (FileStore::isExternalUrl($path)) {
                Response::error('proof_image_path must be an uploaded file path, not a URL', 422);
            }
            if (FileStore::resolveLocalPath($path) === null) {
                Response::error('Invalid proof_image_path', 422);
            }
        }

        // A replacement photo is un-judged evidence. The office's previous verdict
        // describes a file that no longer exists, so it is cleared with it: left
        // set, an approval stamp would vouch for a photo nobody has looked at, and
        // a send-back note would keep the technician's re-take reading as "sent
        // back" on their phone with no way to clear it.
        $wasSentBack = trim((string)($session['proof_rejected_note'] ?? '')) !== '';
        Database::update('attendance_logs', [
            'proof_image_path'    => $path,
            'proof_approved_at'   => null,
            'proof_approved_by'   => null,
            'proof_rejected_note' => null,
        ], ['id' => $id, 'tenant_id' => $tenantId]);

        // A replacement proof supersedes the old evidence. Remove the local
        // copy only after the database points to the new one, so a failed
        // upload cannot leave the visit without a photo.
        if ($previousPath !== '' && $previousPath !== $path && !FileStore::isExternalUrl($previousPath)) {
            FileStore::deleteLocal($previousPath);
        }

        // Mirror it onto the ticket so the proof is visible where the work is judged.
        if ($session['ticket_id']) {
            Database::update(
                'tickets',
                ['proof_image_path' => $path],
                ['id' => (int)$session['ticket_id'], 'tenant_id' => $tenantId]
            );
            Mptv::logTicketNote(
                (int)$session['ticket_id'],
                $wasSentBack ? 'Completion photo re-taken after being sent back.' : 'Completion photo uploaded.',
                Mptv::actorName($request),
                'employee'
            );
        }

        Response::success($this->fetchOne($id, $tenantId), 'Photo uploaded');
    }

    /** Admin entry / correction for a day with no GPS session. */
    public function manual(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $employeeId = (int)($body['employee_id'] ?? 0);
        if ($employeeId <= 0) Response::error('Employee is required', 422);

        $emp = Database::fetch('SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$employeeId, $tenantId]);
        if (!$emp) Response::error('Employee not found', 404);

        $date     = trim((string)($body['date'] ?? '')) ?: date('Y-m-d');
        $checkIn  = trim((string)($body['check_in_time']  ?? '')) ?: null;
        $checkOut = trim((string)($body['check_out_time'] ?? '')) ?: null;
        $status   = in_array($body['status'] ?? '', ['present', 'absent', 'half_day', 'leave'], true)
            ? (string)$body['status'] : 'present';

        if ($checkIn && $checkOut && strtotime($checkOut) <= strtotime($checkIn)) {
            Response::error('Check-out must be after check-in', 422);
        }

        $hoursWorked = ($checkIn && $checkOut)
            ? round((strtotime($checkOut) - strtotime($checkIn)) / 3600, 2)
            : null;

        // Only ever touch the general daily row (ticket_id IS NULL); ticket
        // sessions belong to the GPS flow and must not be overwritten here.
        $existing = Database::fetch(
            'SELECT id FROM attendance_logs
              WHERE employee_id = ? AND date = ? AND tenant_id = ? AND ticket_id IS NULL LIMIT 1',
            [$employeeId, $date, $tenantId]
        );

        $payload = [
            'check_in_time'  => $checkIn,
            'check_out_time' => $checkOut,
            'hours_worked'   => $hoursWorked,
            'status'         => $status,
            'method'         => 'manual',
            'notes'          => trim((string)($body['notes'] ?? '')),
        ];

        if ($existing) {
            Database::update('attendance_logs', $payload, ['id' => (int)$existing['id'], 'tenant_id' => $tenantId]);
            $id = (int)$existing['id'];
        } else {
            $id = Database::insert('attendance_logs', array_merge($payload, [
                'tenant_id'   => $tenantId,
                'employee_id' => $employeeId,
                'ticket_id'   => null,
                'date'        => $date,
            ]));
        }

        Response::success($this->fetchOne($id, $tenantId), 'Attendance saved');
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $log = Database::fetch('SELECT * FROM attendance_logs WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$log) Response::error('Attendance record not found', 404);

        $updates = [];
        if (array_key_exists('check_in_time', $body))  $updates['check_in_time']  = trim((string)$body['check_in_time'])  ?: null;
        if (array_key_exists('check_out_time', $body)) $updates['check_out_time'] = trim((string)$body['check_out_time']) ?: null;
        if (array_key_exists('location_name', $body))  $updates['location_name']  = trim((string)$body['location_name']);
        if (array_key_exists('notes', $body))          $updates['notes']          = trim((string)$body['notes']);
        if (isset($body['status']) && in_array($body['status'], ['present', 'absent', 'half_day', 'leave'], true)) {
            $updates['status'] = $body['status'];
        }

        // Recompute hours from whichever times end up on the row — a partial
        // edit must not leave hours_worked describing the old pair.
        $checkIn  = array_key_exists('check_in_time', $updates)  ? $updates['check_in_time']  : $log['check_in_time'];
        $checkOut = array_key_exists('check_out_time', $updates) ? $updates['check_out_time'] : $log['check_out_time'];
        if ($checkIn && $checkOut) {
            if (strtotime($checkOut) <= strtotime($checkIn)) Response::error('Check-out must be after check-in', 422);
            $updates['hours_worked'] = round((strtotime($checkOut) - strtotime($checkIn)) / 3600, 2);
        } elseif (array_key_exists('check_in_time', $updates) || array_key_exists('check_out_time', $updates)) {
            $updates['hours_worked'] = null;
        }

        if (!empty($updates)) {
            Database::update('attendance_logs', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Attendance updated');
    }

    // ── internals ────────────────────────────────────────────────────────────

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::SELECT_BASE . ' WHERE a.id = ? AND a.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->format($row) : [];
    }

    private function format(array $row): array
    {
        return [
            'id'               => (int)$row['id'],
            'employee_id'      => (int)$row['employee_id'],
            'employee_name'    => $row['employee_name'] ?? null,
            'ticket_id'        => $row['ticket_id'] !== null ? (int)$row['ticket_id'] : null,
            'ticket_number'    => $row['ticket_number'] ?? null,
            'customer_name'    => $row['customer_name'] ?? null,
            'date'             => $row['date'],
            'check_in_time'    => $row['check_in_time'],
            'check_in_lat'     => $row['check_in_lat']  !== null ? (float)$row['check_in_lat']  : null,
            'check_in_lng'     => $row['check_in_lng']  !== null ? (float)$row['check_in_lng']  : null,
            'check_out_time'   => $row['check_out_time'],
            'check_out_lat'    => $row['check_out_lat'] !== null ? (float)$row['check_out_lat'] : null,
            'check_out_lng'    => $row['check_out_lng'] !== null ? (float)$row['check_out_lng'] : null,
            'location_name'    => $row['location_name'],
            'status'           => $row['status'],
            'hours_worked'     => $row['hours_worked'] !== null ? (float)$row['hours_worked'] : null,
            'method'           => $row['method'],
            'proof_image_path' => $row['proof_image_path'] ?? null,
            'is_open'          => !empty($row['check_in_time']) && empty($row['check_out_time']),
            'notes'            => $row['notes'],
            'created_at'       => $row['created_at'],
        ];
    }
}
