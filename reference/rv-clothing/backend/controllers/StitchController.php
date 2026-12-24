<?php
declare(strict_types=1);

/**
 * Dhobi marking jobs (brief v2 D2, brief v3 V3-2; database/027_collection.sql, 033_hostel_marking.sql).
 *
 * A hostel student's towels, bedsheets, plates, trunks, books or shoes carry the school's dhobi (laundry) number,
 * marked by stitching, printing, engraving, painting or labelling before handover.
 * Each item with `dhobi_mark <> 'none'` creates one job per line:
 * "Stitch dhobi no. 1234 on the towel", "Print dhobi no. 1234 on the plate", etc.
 * Work can be done inside by staff (done / stitched) or sent out to an outside shop in batches (MKB-...)
 * with partial/full returns and per-piece rate/cost tracking, then checked by someone else before handover.
 *
 *   GET  /stitch-jobs?location_id=&status=open|to_do|sent_out|stitched|checked|cancelled|any&method=&worker=staff|outside&party_id=&overdue=1&search=
 *   POST /stitch-jobs/from-order/{soId} { location_id }      POST /stitch-jobs/from-bill/{billId} { location_id? }
 *   POST /stitch-jobs/{id}/stitched { staff_id?, rate? }   · /done { staff_id?, rate? }
 *   POST /stitch-jobs/send-out { job_ids, party_id, rate?, expected_back? }
 *   POST /stitch-jobs/{id}/back { qty, rate? }   · /checked   · /cancel { reason }
 *   GET  /stitch-jobs/batches/{batchNo}
 */
class StitchController
{
    public const METHODS = ['stitch', 'print', 'engrave', 'paint', 'label'];
    public const VERBS = ['stitch' => 'Stitch', 'print' => 'Print', 'engrave' => 'Engrave', 'paint' => 'Paint', 'label' => 'Label'];

    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $batchNo = trim((string)$request->query('batch_no', ''));
        $overdue = in_array((string)$request->query('overdue', ''), ['1', 'true'], true);
        $rawStatus = $request->query('status');
        $status = ($rawStatus !== null && $rawStatus !== '') ? (string)$rawStatus : (($overdue || $batchNo !== '') ? 'any' : 'open');
        if ($status === 'open' || $status === 'to_do') $where .= " AND j.status = 'to_do'";
        elseif ($status === 'done') $where .= " AND j.status = 'stitched'";
        elseif (in_array($status, ['sent_out', 'stitched', 'checked', 'cancelled'], true)) { $where .= ' AND j.status = ?'; $params[] = $status; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND j.location_id = ?'; $params[] = $loc; }
        if ($so = (int)$request->query('so_id', 0)) { $where .= ' AND j.so_id = ?'; $params[] = $so; }
        $method = (string)$request->query('method', '');
        if (in_array($method, self::METHODS, true)) { $where .= ' AND j.method = ?'; $params[] = $method; }
        $worker = (string)$request->query('worker', '');
        if (in_array($worker, ['staff', 'outside'], true)) { $where .= ' AND j.worker_type = ?'; $params[] = $worker; }
        if ($partyId = (int)$request->query('party_id', 0)) { $where .= ' AND j.outside_party_id = ?'; $params[] = $partyId; }
        if ($batchNo !== '') { $where .= ' AND j.batch_no = ?'; $params[] = $batchNo; }
        if ($overdue) {
            $where .= " AND j.status = 'sent_out' AND j.expected_back IS NOT NULL AND j.expected_back < CURDATE()";
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (j.job_no LIKE ? OR j.dhobi_no = ? OR j.batch_no = ? OR st.name LIKE ? OR so.so_no LIKE ? OR op.name LIKE ?)';
            array_push($params, "%$search%", $search, $search, "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'j.location_id', $params);
        [$rows, $pg] = ListQuery::run($request, self::SELECT, self::FROM . $where, $params, ['job' => 'j.job_no', 'date' => 'j.created_at', 'dhobi' => 'j.dhobi_no', 'expected_back' => 'j.expected_back'], 'date', 'desc');
        $cWhere = ' WHERE 1 = 1';
        $cParams = [];
        if ($loc) { $cWhere .= ' AND j.location_id = ?'; $cParams[] = $loc; }
        $cWhere .= Scope::sql($request->user, 'j.location_id', $cParams);
        $c = Database::fetch("SELECT COALESCE(SUM(j.status = 'to_do'),0) AS o, COALESCE(SUM(j.status = 'sent_out'),0) AS out_c,
            COALESCE(SUM(j.status = 'stitched'),0) AS s, COALESCE(SUM(j.status = 'checked'),0) AS c,
            COALESCE(SUM(j.status = 'sent_out' AND j.expected_back IS NOT NULL AND j.expected_back < CURDATE()),0) AS ov
            FROM stitch_jobs j" . $cWhere, $cParams);
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => ['counts' => [
            'open' => (int)$c['o'], 'to_do' => (int)$c['o'], 'sent_out' => (int)$c['out_c'],
            'stitched' => (int)$c['s'], 'checked' => (int)$c['c'], 'overdue' => (int)$c['ov'],
        ]]]);
    }

    public function fromOrder(Request $request): void
    {
        $soId = (int)$request->param('id');
        $in = new Input($request->body());
        $loc = $in->int('location_id', false, 1);
        $in->done();
        Idempotency::run($request, 'stitch_jobs.from_order', function () use ($request, $soId, $loc) {
            $made = self::createForOrder($request, $soId, $loc, false);
            return [self::forOrder($soId), $made . ' dhobi marking job' . ($made === 1 ? '' : 's') . ' made', 201];
        }, true);
    }

    /** Create marking jobs for every dhobi-marked line on a sales order not yet having an active job. */
    public static function createForOrder(Request $request, int $soId, ?int $loc = null, bool $allowEmpty = false, bool $checkScope = true): int
    {
        $so = Database::fetch('SELECT so.*, st.dhobi_no, st.name AS student_name FROM sales_orders so LEFT JOIN students st ON st.id = so.student_id WHERE so.id = ? FOR UPDATE', [$soId]);
        if (!$so) throw AppException::notFound('Sales order');
        $loc ??= (int)($so['collect_location_id'] ?? $so['fulfil_location_id']);
        if ($checkScope) Scope::assert($request, $loc);
        $lines = Database::fetchAll(
            "SELECT sl.id, sl.variant_id, sl.qty, COALESCE(NULLIF(i.dhobi_mark, 'none'), IF(i.dhobi_stitch = 1, 'stitch', 'none')) AS dhobi_mark, i.name AS item_name
               FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id
              WHERE sl.so_id = ? AND (i.dhobi_mark <> 'none' OR i.dhobi_stitch = 1)", [$soId]
        );
        if (!$lines && $allowEmpty) return 0;
        return self::make($request, $loc, $so['dhobi_no'], $so['student_id'] ? (int)$so['student_id'] : null, $so['school_id'] ? (int)$so['school_id'] : null,
            array_map(fn($l) => ['so_id' => $soId, 'so_line_id' => (int)$l['id'], 'variant_id' => (int)$l['variant_id'], 'qty' => (float)$l['qty'], 'method' => $l['dhobi_mark'], 'item_name' => $l['item_name']], $lines), 'so_line_id');
    }

    public function fromBill(Request $request): void
    {
        $billId = (int)$request->param('id');
        $in = new Input($request->body());
        $loc = $in->int('location_id', false, 1);
        $in->done();
        Idempotency::run($request, 'stitch_jobs.from_bill', function () use ($request, $billId, $loc) {
            $b = Database::fetch('SELECT b.*, st.dhobi_no FROM pos_bills b LEFT JOIN students st ON st.id = b.student_id WHERE b.id = ?', [$billId]);
            if (!$b) throw AppException::notFound('Bill');
            $loc ??= (int)$b['location_id'];
            Scope::assert($request, $loc);
            $lines = Database::fetchAll(
                "SELECT pl.id, pl.student_id, lst.dhobi_no, pl.variant_id, pl.qty - pl.returned_qty AS qty, COALESCE(NULLIF(i.dhobi_mark, 'none'), IF(i.dhobi_stitch = 1, 'stitch', 'none')) AS dhobi_mark, i.name AS item_name
                   FROM pos_bill_lines pl LEFT JOIN students lst ON lst.id = pl.student_id JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id
                  WHERE pl.bill_id = ? AND (i.dhobi_mark <> 'none' OR i.dhobi_stitch = 1) AND pl.qty > pl.returned_qty", [$billId]
            );
            // Two children on the bill: each child's pieces get that child's own number.
            if (!$lines) throw AppException::businessRule('Nothing on it needs dhobi marking (set dhobi number marking on towels, plates, etc.).');
            $made = 0;
            $byChild = [];
            foreach ($lines as $l) $byChild[(int)($l['student_id'] ?? 0)][] = $l;
            foreach ($byChild as $child => $lines) $made += self::make($request, $loc, $child ? $lines[0]['dhobi_no'] : $b['dhobi_no'], $child ?: ($b['student_id'] ? (int)$b['student_id'] : null), $b['school_id'] ? (int)$b['school_id'] : null,
                array_map(fn($l) => ['pos_bill_id' => $billId, 'pos_bill_line_id' => (int)$l['id'], 'variant_id' => (int)$l['variant_id'], 'qty' => (float)$l['qty'], 'method' => $l['dhobi_mark'], 'item_name' => $l['item_name']], $lines), 'pos_bill_line_id');
            return [['made' => $made], $made . ' dhobi marking job' . ($made === 1 ? '' : 's') . ' made', 201];
        }, true);
    }

    /**
     * The order or the dhobi number changed: marking not started yet follows it (number, pieces, place); for more pieces on a
     * line whose marking is done, a job for the extra ones is added. Work already done with an old number is raised as an issue.
     */
    public static function followOrder(Request $request, int $soId): void
    {
        $jobs = Database::fetchAll("SELECT * FROM stitch_jobs WHERE so_id = ? AND status <> 'cancelled' ORDER BY id FOR UPDATE", [$soId]);
        if (!$jobs) return;
        $so = Database::fetch('SELECT so.*, st.dhobi_no FROM sales_orders so LEFT JOIN students st ON st.id = so.student_id WHERE so.id = ?', [$soId]);
        $loc = (int)($so['collect_location_id'] ?? $so['fulfil_location_id']);
        $lines = Database::fetchAll("SELECT sl.id, sl.variant_id, sl.qty, COALESCE(NULLIF(i.dhobi_mark, 'none'), IF(i.dhobi_stitch = 1, 'stitch', 'none')) AS dhobi_mark, i.name AS item_name
            FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id WHERE sl.so_id = ? AND (i.dhobi_mark <> 'none' OR i.dhobi_stitch = 1)", [$soId]);
        $more = [];
        foreach ($lines as $l) {
            $mine = array_values(array_filter($jobs, fn($j) => (int)$j['so_line_id'] === (int)$l['id'] || ((int)$j['variant_id'] === (int)$l['variant_id'] && !in_array((int)$j['so_line_id'], array_map('intval', array_column($lines, 'id')), true))));
            $done = array_sum(array_map(fn($j) => $j['status'] === 'to_do' ? 0.0 : (float)$j['qty'], $mine));
            $need = round((float)$l['qty'] - $done, 3);
            $open = array_values(array_filter($mine, fn($j) => $j['status'] === 'to_do'));
            foreach ($mine as $j) Database::execute('UPDATE stitch_jobs SET so_line_id = ? WHERE id = ?', [(int)$l['id'], (int)$j['id']]);
            foreach ($open as $k => $j) {
                if ($k > 0 || $need <= 0.0005) Database::execute("UPDATE stitch_jobs SET status = 'cancelled', cancel_reason = 'The order changed' WHERE id = ?", [(int)$j['id']]);
                else Database::execute('UPDATE stitch_jobs SET qty = ?, location_id = ? WHERE id = ?', [$need, $loc, (int)$j['id']]);
            }
            if (!$open && $need > 0.0005) $more[] = ['so_id' => $soId, 'so_line_id' => (int)$l['id'], 'variant_id' => (int)$l['variant_id'], 'qty' => $need, 'method' => $l['dhobi_mark'], 'item_name' => $l['item_name']];
        }
        foreach ($jobs as $j) if ($j['status'] === 'to_do' && !in_array((int)$j['variant_id'], array_map('intval', array_column($lines, 'variant_id')), true)) Database::execute("UPDATE stitch_jobs SET status = 'cancelled', cancel_reason = 'Taken off the order' WHERE id = ?", [(int)$j['id']]);
        if ($more && trim((string)$so['dhobi_no']) !== '') self::make($request, $loc, $so['dhobi_no'], $so['student_id'] ? (int)$so['student_id'] : null, $so['school_id'] ? (int)$so['school_id'] : null, $more, 'so_line_id', true);
    }

    /** The school corrected a student's dhobi number. */
    public static function followNumber(int $studentId, ?string $old, ?string $new): void
    {
        if ((string)$old === (string)$new || trim((string)$new) === '') return;
        foreach (Database::fetchAll("SELECT * FROM stitch_jobs WHERE student_id = ? AND dhobi_no <> ? AND status <> 'cancelled' FOR UPDATE", [$studentId, $new]) as $j) {
            if ($j['status'] === 'to_do') {
                Database::execute('UPDATE stitch_jobs SET dhobi_no = ?, instruction = REPLACE(instruction, ?, ?) WHERE id = ?', [$new, 'dhobi no. ' . $j['dhobi_no'], 'dhobi no. ' . $new, (int)$j['id']]);
            } elseif ($j['so_id'] && Database::value("SELECT 1 FROM sales_orders WHERE id = ? AND status NOT IN ('delivered','dispatched','cancelled')", [(int)$j['so_id']])) {
                Database::insert('sync_issues', ['source' => 'sales', 'issue_type' => 'marking', 'ref_type' => 'sales_order', 'ref_id' => (int)$j['so_id'], 'location_id' => (int)$j['location_id'],
                    'details' => $j['job_no'] . ' is already marked with dhobi no. ' . $j['dhobi_no'] . "; the number is now $new. Mark it again before handing over.", 'status' => 'open']);
            }
        }
    }

    /** One job per line not yet given one. */
    private static function make(Request $request, int $loc, ?string $dhobi, ?int $studentId, ?int $schoolId, array $rows, string $key, bool $extra = false): int
    {
        if (!$rows) throw AppException::businessRule('Nothing on it needs dhobi marking (set dhobi number marking on towels, plates, etc.).');
        if ($dhobi === null || trim($dhobi) === '') throw AppException::businessRule('The student has no dhobi number — enter it on the student first.');
        $dhobi = trim($dhobi);
        $made = 0;
        foreach ($rows as $r) {
            if (!$extra && Database::value("SELECT 1 FROM stitch_jobs WHERE $key = ? AND status <> 'cancelled'", [$r[$key]])) continue;
            $method = in_array($r['method'] ?? 'stitch', self::METHODS, true) ? $r['method'] : 'stitch';
            $verb = self::VERBS[$method] ?? 'Stitch';
            $itemName = trim((string)($r['item_name'] ?? 'item')) ?: 'item';
            $instruction = mb_substr($verb . ' dhobi no. ' . $dhobi . ' on the ' . $itemName, 0, 255);
            unset($r['method'], $r['item_name']);
            Database::insert('stitch_jobs', $r + [
                'job_no' => Sequence::next('stitch_job'), 'location_id' => $loc, 'student_id' => $studentId, 'school_id' => $schoolId,
                'dhobi_no' => $dhobi, 'method' => $method, 'instruction' => $instruction, 'created_by' => (int)$request->user['user_id'],
            ]);
            $made++;
        }
        if (!$made) throw AppException::conflict('Dhobi marking jobs are already made for these lines.');
        return $made;
    }

    /** POST /stitch-jobs/{id}/stitched · /done { staff_id?, rate? } · /checked · /cancel { reason } */
    public function step(Request $request): void
    {
        $id = (int)$request->param('id');
        $path = $request->path();
        $to = str_ends_with($path, '/checked') ? 'checked' : (str_ends_with($path, '/cancel') ? 'cancelled' : 'stitched');
        $in = new Input($request->body());
        $staff = $in->int('staff_id', false, 1);
        $rate = $in->money('rate', false, true);
        $reason = $in->str('reason', false, 255, 'Reason');
        $in->done();
        Idempotency::run($request, 'stitch_jobs.' . $to, function () use ($request, $id, $to, $staff, $rate, $reason) {
            $j = Database::fetch('SELECT * FROM stitch_jobs WHERE id = ? FOR UPDATE', [$id]);
            if (!$j) throw AppException::notFound('Marking job');
            Scope::assert($request, (int)$j['location_id']);
            $uid = (int)$request->user['user_id'];
            if ($to === 'stitched') {
                if ($j['status'] !== 'to_do') throw AppException::invalidState('This job is ' . $j['status'] . '.');
                if ($staff && !Database::value('SELECT 1 FROM staff WHERE id = ?', [$staff])) throw AppException::validation(['staff_id' => 'Staff member not found']);
                $cost = $rate !== null ? round($rate * (float)$j['qty'], 2) : null;
                Database::update('stitch_jobs', [
                    'status' => 'stitched', 'worker_type' => 'staff', 'stitched_by' => $staff, 'stitched_at' => date('Y-m-d H:i:s'),
                    'checked_by' => null, 'rate' => $rate, 'cost' => $cost,
                ], ['id' => $id]);
                Audit::log($request, 'stitch_done', 'stitch_jobs', $id, null, ['staff_id' => $staff, 'rate' => $rate, 'cost' => $cost, 'by' => $uid]);
            } elseif ($to === 'checked') {
                if ($j['status'] !== 'stitched') {
                    $msg = $j['status'] === 'to_do' ? 'Mark it done first.'
                        : ($j['status'] === 'sent_out' ? 'It is still at the outside marking shop — receive it back before checking.' : 'This job is ' . $j['status'] . '.');
                    throw AppException::invalidState($msg);
                }
                // Whoever marked it done (inside) or sent it out and received it back (an outside shop) cannot also check it (unless owner / stock.approve).
                $markers = array_map('intval', Database::fetchColumn("SELECT DISTINCT user_id FROM audit_log WHERE entity = 'stitch_jobs' AND entity_id = ? AND action IN ('stitch_done','stitch_sent_out','stitch_back')", [$id]));
                $isSelfCheck = in_array($uid, $markers, true);
                if ($isSelfCheck && !Approvals::ownerSelfApproves($request->user) && !Permission::can($request->user, 'stock.approve')) {
                    throw AppException::businessRule('The marking is checked by someone other than who marked it done, sent it out or received it back.');
                }
                Database::update('stitch_jobs', ['status' => 'checked', 'checked_by' => $uid, 'checked_at' => date('Y-m-d H:i:s')], ['id' => $id]);
                Audit::log($request, 'stitch_checked', 'stitch_jobs', $id, null, ($isSelfCheck && Approvals::ownerSelfApproves($request->user)) ? ['self_approved' => true] : null);
            } else {
                if ($j['status'] === 'checked' || $j['status'] === 'cancelled') throw AppException::invalidState('This job is ' . $j['status'] . '.');
                if (!$reason) throw AppException::validation(['reason' => 'Say why it is cancelled']);
                Database::update('stitch_jobs', ['status' => 'cancelled', 'cancel_reason' => $reason], ['id' => $id]);
                Audit::log($request, 'stitch_cancelled', 'stitch_jobs', $id, null, ['reason' => $reason]);
            }
            return [self::one($id), ['stitched' => 'Marked done', 'checked' => 'Checked', 'cancelled' => 'Cancelled'][$to], 200];
        }, true);
    }

    /** POST /stitch-jobs/send-out { job_ids: int[], party_id: int, rate?: float, expected_back?: date } */
    public function sendOut(Request $request): void
    {
        $in = new Input($request->body());
        $ids = $in->ids('job_ids', true, 200, 'Marking jobs');
        $partyId = $in->int('party_id', true, 1, PHP_INT_MAX, 'Marking shop');
        $rate = $in->money('rate', false, true);
        $expectedBack = $in->date('expected_back', false, 'Expected back');
        $in->done();
        $party = Database::fetch('SELECT id, name, is_active, is_job_worker, is_supplier FROM parties WHERE id = ?', [$partyId]);
        if (!$party || !(int)$party['is_active'] || !((int)$party['is_job_worker'] || (int)$party['is_supplier'])) {
            throw AppException::validation(['party_id' => 'Choose an active job worker or supplier']);
        }
        Idempotency::run($request, 'stitch_jobs.send_out', function () use ($request, $ids, $partyId, $party, $rate, $expectedBack) {
            $jobs = Database::fetchAll('SELECT * FROM stitch_jobs WHERE id IN (' . Database::placeholders($ids) . ') FOR UPDATE', $ids);
            if (count($jobs) !== count($ids)) throw AppException::notFound('Marking job');
            $locs = [];
            foreach ($jobs as $j) {
                Scope::assert($request, (int)$j['location_id']);
                $locs[(int)$j['location_id']] = true;
                if ($j['status'] !== 'to_do') throw AppException::invalidState("{$j['job_no']} is already {$j['status']}.");
            }
            if (count($locs) > 1) throw AppException::validation(['job_ids' => 'Jobs in one outside batch must belong to the same location']);
            $batchNo = Sequence::next('marking_batch');
            $now = date('Y-m-d H:i:s');
            $uid = (int)$request->user['user_id'];
            foreach ($jobs as $j) {
                $jid = (int)$j['id'];
                Database::update('stitch_jobs', [
                    'status' => 'sent_out', 'worker_type' => 'outside', 'outside_party_id' => $partyId, 'batch_no' => $batchNo,
                    'sent_qty' => (float)$j['qty'], 'sent_at' => $now, 'sent_by' => $uid, 'expected_back' => $expectedBack,
                    'returned_qty' => 0, 'returned_at' => null, 'rate' => $rate, 'cost' => null,
                ], ['id' => $jid]);
                Audit::log($request, 'stitch_sent_out', 'stitch_jobs', $jid, null, ['batch_no' => $batchNo, 'party_id' => $partyId, 'rate' => $rate, 'expected_back' => $expectedBack]);
            }
            $out = self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE j.batch_no = ? ORDER BY j.id', [$batchNo]));
            return [['batch_no' => $batchNo, 'party_id' => $partyId, 'party_name' => $party['name'], 'expected_back' => $expectedBack, 'count' => count($out), 'jobs' => $out],
                count($out) . ' job' . (count($out) === 1 ? '' : 's') . " sent out ($batchNo)", 200];
        }, true);
    }

    /** POST /stitch-jobs/{id}/back { qty, rate? } — part or all of an outside marking job returned. */
    public function back(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $qty = $in->qty('qty', true, false, 'Qty back');
        $rate = $in->money('rate', false, true);
        $in->done();
        Idempotency::run($request, 'stitch_jobs.back', function () use ($request, $id, $qty, $rate) {
            $j = Database::fetch('SELECT * FROM stitch_jobs WHERE id = ? FOR UPDATE', [$id]);
            if (!$j) throw AppException::notFound('Marking job');
            Scope::assert($request, (int)$j['location_id']);
            if ($j['status'] !== 'sent_out') throw AppException::invalidState('This job is not sent out — its status is ' . $j['status'] . '.');
            $sentQty = (float)($j['sent_qty'] ?? $j['qty']);
            $remaining = round($sentQty - (float)$j['returned_qty'], 3);
            if ($qty > $remaining + 0.0005) {
                throw AppException::validation(['qty' => sprintf('Only %s left outside to come back, not %s', Stock::fmt(max(0, $remaining)), Stock::fmt($qty))]);
            }
            $newReturned = round((float)$j['returned_qty'] + $qty, 3);
            $allBack = $newReturned + 0.0005 >= $sentQty;
            $effectiveRate = $rate ?? ($j['rate'] !== null ? (float)$j['rate'] : null);
            $cost = $effectiveRate !== null ? round($effectiveRate * ($allBack ? $sentQty : $newReturned), 2) : null;
            $now = date('Y-m-d H:i:s');
            $patch = [
                'returned_qty' => $allBack ? $sentQty : $newReturned,
                'returned_at' => $now,
                'rate' => $effectiveRate,
                'cost' => $cost,
            ];
            if ($allBack) {
                $patch['status'] = 'stitched';
                $patch['stitched_at'] = $now;
                $patch['checked_by'] = null;
            }
            Database::update('stitch_jobs', $patch, ['id' => $id]);
            Audit::log($request, 'stitch_back', 'stitch_jobs', $id, null, ['qty' => $qty, 'returned_qty' => $patch['returned_qty'], 'rate' => $effectiveRate, 'cost' => $patch['cost']]);
            return [self::one($id), $allBack ? 'All pieces back — ready to check' : Stock::fmt($qty) . ' recorded back (' . Stock::fmt(max(0, $sentQty - $newReturned)) . ' left outside)', 200];
        }, true);
    }

    /**
     * POST /stitch-jobs/batches/{batchNo}/bill  (Idempotency-Key required) — the marking shop's bill for what came back of one outside batch:
     * { bill_no?, bill_date?, tax_rate?, remarks? }. A service bill to the shop, naming the batch; each job is billed once (D-22: outside marking
     * is a vendor payable; inside marking cost belongs to payroll).
     */
    public function billBatch(Request $request): void
    {
        $batchNo = strtoupper(trim((string)$request->param('batchNo')));
        $in = new Input($request->body());
        $billNo = $in->str('bill_no', false, 60, 'Bill number');
        $date = $in->date('bill_date', false, 'Bill date') ?? date('Y-m-d');
        $rate = $in->num('tax_rate', false, 0, 40, 'GST rate') ?? 0.0;
        $remarks = $in->str('remarks', false, 2000);
        $in->done();
        Idempotency::run($request, 'stitch_jobs.bill_batch', function () use ($request, $batchNo, $billNo, $date, $rate, $remarks) {
            $jobs = Database::fetchAll("SELECT * FROM stitch_jobs WHERE batch_no = ? AND status <> 'cancelled' FOR UPDATE", [$batchNo]);
            if (!$jobs) throw AppException::notFound('Marking batch');
            $locs = [];
            foreach ($jobs as $j) { Scope::assert($request, (int)$j['location_id']); $locs[(int)$j['location_id']] = true; }
            $party = (int)$jobs[0]['outside_party_id'];
            if (!$party) throw AppException::invalidState($batchNo . ' is not an outside batch.');
            $billed = array_values(array_filter($jobs, fn($j) => $j['bill_id'] !== null));
            if ($billed) throw AppException::conflict($batchNo . ' is already billed' . (($b = Database::value('SELECT bill_no FROM supplier_bills WHERE id = ?', [(int)$billed[0]['bill_id']])) ? " on $b" : '') . '.');
            $taxable = 0.0;
            foreach ($jobs as $j) {
                // D-22: the shop is paid after a separate quality check of what came back.
                if ((float)$j['returned_qty'] > 0 && $j['status'] !== 'checked') throw AppException::businessRule($j['job_no'] . ' has not been checked yet — check the pieces that came back, then make the bill.');
                if ((float)$j['returned_qty'] <= 0) continue;
                if ($j['rate'] === null || (float)$j['rate'] <= 0) throw AppException::businessRule($j['job_no'] . ' has no rate — set the rate when the pieces come back, then bill.');
                $taxable += round((float)$j['returned_qty'] * (float)$j['rate'], 2);
            }
            $taxable = round($taxable, 2);
            if ($taxable <= 0) throw AppException::businessRule('Nothing has come back from ' . $batchNo . ' yet, so there is nothing to bill.');
            $w = Database::fetch('SELECT id, name, credit_days FROM parties WHERE id = ? FOR UPDATE', [$party]);
            if (!$w) throw AppException::notFound('Marking shop');
            $tax = round($taxable * $rate / 100, 2);
            $billNo ??= Sequence::next('jw_bill');
            if (Database::value("SELECT 1 FROM supplier_bills WHERE supplier_id = ? AND bill_no = ? AND status <> 'cancelled'", [$party, $billNo])) {
                throw AppException::conflict("Bill $billNo is already recorded for this shop.");
            }
            $days = (int)($w['credit_days'] ?? 0);
            $bid = Database::insert('supplier_bills', [
                'supplier_id' => $party, 'bill_type' => 'service', 'bill_no' => $billNo, 'bill_date' => $date, 'source_type' => 'marking_batch', 'source_id' => null,
                'due_date' => date('Y-m-d', strtotime("$date +$days days")), 'credit_days' => $days, 'taxable' => $taxable, 'tax_amount' => $tax, 'freight' => 0,
                'total' => round($taxable + $tax, 2), 'remarks' => trim('Outside marking ' . $batchNo . ($remarks ? ' — ' . $remarks : '')),
                'created_by' => (int)$request->user['user_id'], 'location_id' => count($locs) === 1 ? array_key_first($locs) : null,
            ]);
            Database::execute('UPDATE stitch_jobs SET bill_id = ? WHERE batch_no = ? AND status <> \'cancelled\' AND returned_qty > 0', [$bid, $batchNo]);
            Audit::log($request, 'marking_batch_billed', 'supplier_bills', $bid, null, ['batch_no' => $batchNo, 'taxable' => $taxable, 'bill_no' => $billNo]);
            return [['bill_id' => $bid, 'bill_no' => $billNo, 'batch_no' => $batchNo, 'taxable' => $taxable, 'tax_amount' => $tax, 'total' => round($taxable + $tax, 2)], "Bill $billNo made for $batchNo", 201];
        }, true);
    }

    /** GET /stitch-jobs/batches/{batchNo} — outside marking batch slip. */
    public function batchSlip(Request $request): void
    {
        $batchNo = strtoupper(trim((string)$request->param('batchNo')));
        $rows = self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE j.batch_no = ? ORDER BY j.id', [$batchNo]));
        if (!$rows) throw AppException::notFound('Marking batch');
        $first = $rows[0];
        Scope::assert($request, (int)$first['location_id']);
        $party = $first['outside_party_id'] ? Database::fetch('SELECT id, code, name, contact_person, mobile, address, city FROM parties WHERE id = ?', [(int)$first['outside_party_id']]) : null;
        Response::success([
            'batch_no' => $first['batch_no'],
            'location_id' => $first['location_id'],
            'location_name' => $first['location_name'],
            'party' => $party ? Cast::row($party, [], [], ['id']) : null,
            'sent_at' => $first['sent_at'],
            'sent_by_name' => $first['sent_by_name'],
            'expected_back' => $first['expected_back'],
            'jobs' => $rows,
            'totals' => [
                'jobs' => count($rows),
                'qty' => round(array_sum(array_column($rows, 'qty')), 3),
                'sent_qty' => round(array_sum(array_map(fn($r) => (float)($r['sent_qty'] ?? $r['qty']), $rows)), 3),
                'returned_qty' => round(array_sum(array_column($rows, 'returned_qty')), 3),
                'cost' => round(array_sum(array_map(fn($r) => (float)($r['cost'] ?? 0), $rows)), 2),
            ],
        ]);
    }

    public static function forOrder(int $soId): array
    {
        return self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE j.so_id = ? ORDER BY j.id', [$soId]));
    }

    private static function one(int $id): array
    {
        return self::cast([Database::fetch('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE j.id = ?', [$id])])[0];
    }

    private const SELECT = "j.*, " . Stock::LABEL_SQL . " AS label, i.name AS item_name, i.uom, st.name AS student_name, st.class_name, sc.name AS school_name, so.so_no, b.bill_no, l.name AS location_name,
        sf.name AS stitched_by_name, cu.name AS checked_by_name, op.name AS outside_party_name, su.name AS sent_by_name,
        (j.status = 'sent_out' AND j.expected_back IS NOT NULL AND j.expected_back < CURDATE()) AS overdue";

    private const FROM = 'FROM stitch_jobs j JOIN item_variants v ON v.id = j.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = j.location_id
        LEFT JOIN students st ON st.id = j.student_id LEFT JOIN schools sc ON sc.id = j.school_id LEFT JOIN sales_orders so ON so.id = j.so_id
        LEFT JOIN pos_bills b ON b.id = j.pos_bill_id LEFT JOIN staff sf ON sf.id = j.stitched_by LEFT JOIN users cu ON cu.user_id = j.checked_by
        LEFT JOIN parties op ON op.id = j.outside_party_id LEFT JOIN users su ON su.user_id = j.sent_by';

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, ['qty', 'sent_qty', 'returned_qty', 'rate', 'cost'], ['overdue'], ['location_id', 'so_id', 'so_line_id', 'pos_bill_id', 'pos_bill_line_id', 'student_id', 'school_id', 'variant_id', 'stitched_by', 'checked_by', 'outside_party_id', 'sent_by', 'created_by']);
    }
}
