<?php
declare(strict_types=1);

/**
 * Label print requests, the print queue and the print log (developer brief v2 I7; BAR-03–06; database/025_inventory_v2.sql).
 *
 * In the peak season goods are labelled where they are, often at a school with a portable printer. A **label job**
 * says what to print, where it is printed, where the goods are and where they are going; it moves
 * requested → printed → attached → checked. Every print — from a job or straight from the Barcode Labels page — is
 * logged with who, where, when and how many, and a reprint says why. Printing, attaching and reprinting never move
 * or add stock.
 *
 *   GET  /label-jobs?status=open|printed|attached|done|cancelled|all&print_location_id=&search=
 *   GET  /label-jobs/{id}
 *   POST /label-jobs { print_location_id, goods_location_id, dest_location_id?, source_type?, source_id?, note?, lines: [{variant_id, qty}] }
 *   POST /label-jobs/from-receipt/{grnId} { print_location_id? }  — accepted pieces still without a receipt label job
 *   POST /label-jobs/{id}/print { lines?: [{line_id, qty}], reprint?, reason? }
 *   POST /label-jobs/{id}/attached · /checked · /cancel { reason }
 *   GET  /label-prints?location_id=&from=&to=&job_id=   ·   POST /label-prints { variant_id | bundle_tag_id, qty, location_id, reprint?, reason? }
 */
class LabelJobController
{
    private const SORT = ['job' => 'j.job_no', 'date' => 'j.created_at', 'status' => 'j.status', 'print_at' => 'pl.name'];
    public const CANCELLED_RECEIPT_REPRINT = 'Replaces a cancelled receipt label job';

    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', 'open');
        $map = ['open' => "j.status = 'requested'", 'printed' => "j.status = 'printed'", 'attached' => "j.status = 'attached'", 'done' => "j.status = 'checked'", 'cancelled' => "j.status = 'cancelled'"];
        if (isset($map[$status])) $where .= ' AND ' . $map[$status];
        if ($loc = (int)$request->query('print_location_id', 0)) { $where .= ' AND j.print_location_id = ?'; $params[] = $loc; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= " AND (j.job_no LIKE ? OR j.note LIKE ? OR wo.wo_no LIKE ?
                       OR (j.source_type = 'receipt' AND EXISTS (SELECT 1 FROM goods_receipts g WHERE g.id = j.source_id AND g.grn_no LIKE ?))
                       OR EXISTS (SELECT 1 FROM label_job_lines jl JOIN item_variants v ON v.id = jl.variant_id JOIN items i ON i.id = v.item_id
                       WHERE jl.job_id = j.id AND (i.name LIKE ? OR v.variant_sku LIKE ?)))";
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= self::scopeSql($request->user, $params);
        [$rows, $pg] = ListQuery::run($request, self::SELECT, self::FROM . $where, $params, self::SORT, 'date', 'desc');
        $cp = [];
        $c = Database::fetch("SELECT COALESCE(SUM(j.status = 'requested'),0) AS o, COALESCE(SUM(j.status = 'printed'),0) AS p, COALESCE(SUM(j.status = 'attached'),0) AS a,
                COALESCE(SUM(j.status = 'checked'),0) AS d FROM label_jobs j WHERE 1 = 1" . self::scopeSql($request->user, $cp), $cp);
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => ['counts' => ['open' => (int)$c['o'], 'printed' => (int)$c['p'], 'attached' => (int)$c['a'], 'done' => (int)$c['d']]]]);
    }

    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $j = self::load($id);
        self::assertViewable($request->user, $j);
        Response::success($j);
    }

    /** GET /label-jobs/work-cards?search= — open and recently closed work cards for the Request labels picker. */
    public function workCards(Request $request): void
    {
        $params = [];
        $where = " WHERE (w.status IN ('released','fabric_issued','in_progress','part_received')
                     OR (w.status IN ('completed','closed') AND (w.updated_at >= DATE_SUB(CURDATE(), INTERVAL 90 DAY) OR w.due_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY))))";
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (w.wo_no LIKE ? OR i.name LIKE ? OR i.sku LIKE ? OR s.name LIKE ? OR ul.name LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sqlEither($request->user, 'w.unit_location_id', 'w.receipt_location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "w.id, w.wo_no, w.status, w.due_date, w.planned_pcs, w.unit_location_id, w.receipt_location_id,
             i.name AS style_name, i.sku AS style_sku, ul.name AS unit_name, rl.name AS receipt_location_name, s.name AS school_name,
             (SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = w.id) AS good_pcs,
             (SELECT GROUP_CONCAT(CONCAT(COALESCE(v.size, '-'), ' × ', TRIM(TRAILING '.000' FROM wl.planned_qty)) ORDER BY v.sort_order SEPARATOR ', ')
                FROM work_order_lines wl JOIN item_variants v ON v.id = wl.variant_id WHERE wl.wo_id = w.id) AS size_mix",
            'FROM work_orders w JOIN items i ON i.id = w.output_item_id JOIN locations ul ON ul.id = w.unit_location_id
             JOIN locations rl ON rl.id = w.receipt_location_id LEFT JOIN schools s ON s.id = w.school_id' . $where,
            $params,
            ['recent' => "(w.status IN ('completed','closed')) ASC, w.id"],
            'recent',
            'desc'
        );
        Response::paginated(Cast::rows($rows, ['planned_pcs', 'good_pcs'], [], ['id', 'unit_location_id', 'receipt_location_id']), $pg);
    }

    /** GET /label-jobs/work-cards/{id} — a work card's output lines per size (pieces made, or planned when not yet received). */
    public function workCard(Request $request): void
    {
        $id = (int)$request->param('id');
        $wo = Database::fetch(
            "SELECT w.id, w.wo_no, w.status, w.unit_location_id, w.receipt_location_id, w.fabric_source_location_id,
                    w.planned_pcs, i.name AS style_name, i.sku AS style_sku, ul.name AS unit_name,
                    rl.name AS receipt_location_name, s.name AS school_name
               FROM work_orders w
               JOIN items i ON i.id = w.output_item_id
               JOIN locations ul ON ul.id = w.unit_location_id
               JOIN locations rl ON rl.id = w.receipt_location_id
               LEFT JOIN schools s ON s.id = w.school_id
              WHERE w.id = ? AND w.status <> 'cancelled'", [$id]
        );
        if (!$wo) throw AppException::notFound('Work card');
        if (!Scope::allows($request->user, (int)$wo['unit_location_id'])
            && !Scope::allows($request->user, (int)$wo['receipt_location_id'])
            && !Scope::allows($request->user, (int)$wo['fabric_source_location_id'])) {
            throw AppException::forbidden('You do not have access to this work card.');
        }
        $rawLines = Cast::rows(Database::fetchAll(
            'SELECT wl.variant_id, wl.planned_qty, wl.good_qty, v.variant_sku, v.size, ' . Stock::LABEL_SQL . ' AS label
               FROM work_order_lines wl
               JOIN item_variants v ON v.id = wl.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE wl.wo_id = ?
              ORDER BY v.sort_order, v.id', [$id]
        ), ['planned_qty', 'good_qty'], [], ['variant_id']);
        $goodTotal = array_sum(array_column($rawLines, 'good_qty'));
        $closedWithOutput = in_array($wo['status'], ['completed', 'closed'], true) && $goodTotal > 0;
        $lines = [];
        foreach ($rawLines as $l) {
            $q = $closedWithOutput
                ? (int)round($l['good_qty'])
                : ($l['good_qty'] > 0 ? (int)round($l['good_qty']) : (int)round($l['planned_qty']));
            if ($q > 0) $lines[] = $l + ['qty' => $q];
        }
        if (!$lines) {
            foreach ($rawLines as $l) {
                $q = (int)round($l['planned_qty']);
                if ($q > 0) $lines[] = $l + ['qty' => $q];
            }
        }
        $wo = Cast::row($wo, ['planned_pcs'], [], ['id', 'unit_location_id', 'receipt_location_id', 'fabric_source_location_id']);
        unset($wo['fabric_source_location_id']);
        $wo['good_pcs'] = round($goodTotal, 3);
        $wo['lines'] = $lines;
        Response::success($wo);
    }

    private static function readJob(Request $request): array
    {
        $in = new Input($request->body());
        $print = $in->int('print_location_id', true, 1, PHP_INT_MAX, 'Print at');
        $goods = $in->int('goods_location_id', true, 1, PHP_INT_MAX, 'Goods are at');
        $dest = $in->int('dest_location_id', false, 1);
        $type = $in->enum('source_type', ['manual', 'receipt', 'job_card', 'transfer'], false, 'manual');
        $src = $in->int('source_id', false, 1);
        $hasWo = $in->has('work_order_id');
        $workOrderId = $in->int('work_order_id', false, 1, PHP_INT_MAX, 'Work card');
        $note = $in->str('note', false, 255);
        $lines = [];
        foreach ($in->rows('lines', true, 200, 'label line') as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
            $qty = $li->int('qty', true, 1, 100000, 'Labels');
            $in->absorb($li, "lines.$i");
            if ($vid && $qty) $lines[$vid] = ($lines[$vid] ?? 0) + $qty;
        }
        $in->done();
        if (!$lines) throw AppException::validation(['lines' => 'Add what to print']);
        if ($workOrderId !== null) {
            if (!Database::value("SELECT 1 FROM work_orders WHERE id = ? AND status <> 'cancelled'", [$workOrderId])) {
                throw AppException::validation(['work_order_id' => 'Work card not found']);
            }
            $type = 'job_card';
            $src = $workOrderId;
        } elseif ($type === 'job_card') {
            if ($src === null || !Database::value("SELECT 1 FROM work_orders WHERE id = ? AND status <> 'cancelled'", [$src])) {
                throw AppException::validation(['work_order_id' => 'Work card not found']);
            }
            $workOrderId = $src;
        }
        return compact('print', 'goods', 'dest', 'type', 'src', 'workOrderId', 'hasWo', 'note', 'lines');
    }

    public function store(Request $request): void
    {
        ['print' => $print, 'goods' => $goods, 'dest' => $dest, 'type' => $type, 'src' => $src, 'workOrderId' => $workOrderId, 'note' => $note, 'lines' => $lines] = self::readJob($request);
        Idempotency::run($request, 'label_jobs.create', function () use ($request, $print, $goods, $dest, $type, $src, $workOrderId, $note, $lines) {
            if ($type === 'receipt') self::assertReceiptCoverage($request, $src, $goods, $lines);
            $id = self::create($request, ['print_location_id' => $print, 'goods_location_id' => $goods, 'dest_location_id' => $dest, 'source_type' => $type, 'source_id' => $src, 'work_order_id' => $workOrderId, 'note' => $note], $lines);
            $j = self::load($id);
            return [$j, $j['job_no'] . ' sent to the print queue at ' . $j['print_location_name'], 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $d = self::readJob($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'label_jobs.update', function () use ($request, $id, $d) {
            $old = self::lock($request, $id);
            if ($old['status'] !== 'requested' || Database::value('SELECT 1 FROM label_job_lines WHERE job_id = ? AND printed_qty > 0', [$id])) throw AppException::invalidState('Labels have already been printed. Cancel the job or reprint with a reason.');
            $head = ['print_location_id' => $d['print'], 'goods_location_id' => $d['goods'], 'dest_location_id' => $d['dest'], 'note' => $d['note']];
            if ($d['workOrderId'] !== null) {
                $head['work_order_id'] = $d['workOrderId'];
                $head['source_type'] = 'job_card';
                $head['source_id'] = $d['workOrderId'];
            } elseif ($d['hasWo'] && $old['source_type'] === 'job_card') {
                $head['work_order_id'] = null;
                $head['source_type'] = 'manual';
                $head['source_id'] = null;
            }
            self::validateJob($head, $d['lines']);
            if (($head['source_type'] ?? $old['source_type']) === 'receipt') {
                self::assertReceiptCoverage($request, (int)$old['source_id'], $d['goods'], $d['lines'], $id);
            }
            $before = Database::fetchAll('SELECT * FROM label_job_lines WHERE job_id = ?', [$id]);
            RecordEdit::save($request, 'label_jobs', $old, $head, 'label_job_updated');
            Database::execute('DELETE FROM label_job_lines WHERE job_id = ?', [$id]);
            foreach ($d['lines'] as $vid => $q) Database::insert('label_job_lines', ['job_id' => $id, 'variant_id' => $vid, 'qty' => $q]);
            Audit::log($request, 'label_job_lines_updated', 'label_jobs', $id, ['lines' => $before], ['lines' => $d['lines']]);
            return [self::load($id), 'Label job saved'];
        }, true);
    }

    private static function assertReceiptCoverage(Request $request, ?int $id, int $goods, array $lines, ?int $excludeJob = null): void
    {
        $g = Database::fetch("SELECT location_id FROM goods_receipts WHERE id = ? AND status NOT IN ('cancelled','returned') FOR UPDATE", [$id]);
        if (!$g || (int)$g['location_id'] !== $goods) throw AppException::validation(['goods_location_id' => 'Use the location on the goods receipt']);
        Scope::assert($request, $goods);
        $remaining = self::uncoveredReceiptLines((int)$id, excludeJob: $excludeJob);
        foreach ($lines as $vid => $qty) {
            if ($qty > ($remaining[$vid] ?? 0)) throw AppException::businessRule('The job exceeds the accepted pieces still waiting for labels on this receipt.');
        }
    }

    /** Queue the accepted quantities that still have no receipt label job. */
    public function fromReceipt(Request $request): void
    {
        $grnId = (int)$request->param('id');
        $in = new Input($request->body());
        $print = $in->int('print_location_id', false, 1);
        $in->done();
        Idempotency::run($request, 'label_jobs.from_receipt', function () use ($request, $grnId, $print) {
            $g = Database::fetch('SELECT id, grn_no, location_id, status FROM goods_receipts WHERE id = ? FOR UPDATE', [$grnId]);
            if (!$g || $g['status'] === 'cancelled') throw AppException::notFound('Goods receipt');
            Scope::assert($request, (int)$g['location_id']);
            $id = self::queueReceiptRemainder($request, $g, $print);
            if ($id === null) {
                if (Database::value("SELECT 1 FROM label_jobs WHERE source_type = 'receipt' AND source_id = ? AND status <> 'cancelled'", [$grnId])) {
                    throw AppException::conflict('The accepted pieces on ' . $g['grn_no'] . ' already have label jobs.');
                }
                throw AppException::businessRule('Nothing accepted on ' . $g['grn_no'] . ' needs a label (fabric is labelled by the roll).');
            }
            $j = self::load($id);
            return [$j, $j['job_no'] . ': labels for ' . $g['grn_no'] . ' queued', 201];
        }, true);
    }

    public static function uncoveredReceiptLines(int $grnId, ?int $excludeJob = null): array
    {
        $lines = [];
        foreach (Database::fetchAll(
            "SELECT gl.variant_id, SUM(gl.qty_accepted) AS accepted, COALESCE(c.qty, 0) AS covered
               FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN (
                   SELECT jl.variant_id, SUM(jl.qty) AS qty
                     FROM label_jobs j JOIN label_job_lines jl ON jl.job_id = j.id
                    WHERE j.source_type = 'receipt' AND j.source_id = ? AND j.status <> 'cancelled' AND j.id <> ?
                    GROUP BY jl.variant_id
               ) c ON c.variant_id = gl.variant_id
              WHERE gl.grn_id = ? AND i.item_type <> 'fabric'
              GROUP BY gl.variant_id, c.qty
              HAVING SUM(gl.qty_accepted) > COALESCE(c.qty, 0)", [$grnId, $excludeJob ?? 0, $grnId]
        ) as $r) {
            $remaining = (int)round((float)$r['accepted']) - (int)$r['covered'];
            if ($remaining > 0) $lines[(int)$r['variant_id']] = $remaining;
        }
        return $lines;
    }

    /** The caller locks the receipt so QC and manual queueing cannot claim the same quantities. */
    public static function queueReceiptRemainder(Request $request, array $g, ?int $print = null): ?int
    {
        $grnId = (int)$g['id'];
        $lines = self::uncoveredReceiptLines($grnId);
        if (!$lines) return null;
        return self::create($request, [
            'print_location_id' => $print ?? (int)$g['location_id'], 'goods_location_id' => (int)$g['location_id'], 'dest_location_id' => null,
            'source_type' => 'receipt', 'source_id' => $grnId, 'note' => 'Labels for ' . $g['grn_no'],
        ], $lines);
    }

    public function printJob(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reprint = $in->bool('reprint', false);
        $reason = $in->str('reason', false, 255, 'Why it is printed again');
        $rows = $in->rows('lines', false, 200, 'label line');
        $explicitCodes = PieceBarcodes::parseCodes($in->raw('piece_codes'));
        $in->done();
        if ($reprint && $reason === null) throw AppException::validation(['reason' => 'Say why the labels are printed again']);
        Idempotency::run($request, 'label_jobs.print', function () use ($request, $id, $reprint, $reason, $rows, $explicitCodes) {
            $j = self::lock($request, $id);
            if ($j['status'] === 'cancelled') throw AppException::invalidState('This job was cancelled.');
            if (!$reprint && $j['status'] !== 'requested') throw AppException::invalidState('Already printed — print again as a reprint, with the reason.');
            $lines = [];
            foreach (Database::fetchAll(
                'SELECT jl.*, i.barcode_per_piece, ' . Stock::LABEL_SQL . ' AS label
                   FROM label_job_lines jl
                   JOIN item_variants v ON v.id = jl.variant_id
                   JOIN items i ON i.id = v.item_id
                  WHERE jl.job_id = ?',
                [$id]
            ) as $l) {
                $lines[(int)$l['id']] = $l;
            }
            $want = [];
            if ($rows) {
                foreach ($rows as $i => $r) {
                    $lid = (int)($r['line_id'] ?? 0);
                    $q = (int)($r['qty'] ?? 0);
                    if (!isset($lines[$lid])) throw AppException::validation(["lines.$i" => 'A line does not belong to this job']);
                    if ($q > 0) $want[$lid] = $q;
                }
            } else {
                foreach ($lines as $lid => $l) {
                    $q = $reprint ? (int)$l['qty'] : (int)$l['qty'] - (int)$l['printed_qty'];
                    if ($q > 0) $want[$lid] = $q;
                }
            }
            if (!$want) throw AppException::validation(['lines' => 'Nothing to print']);
            $uid = (int)$request->user['user_id'];
            $printedPieceCodes = [];
            foreach ($want as $lid => $q) {
                $line = $lines[$lid];
                if (!$reprint && $q > (int)$line['qty'] - (int)$line['printed_qty']) {
                    throw AppException::validation(['lines' => $line['label'] . ': print only the labels still due on this job']);
                }
                if ((int)$line['barcode_per_piece'] === 1) {
                    $picked = self::pickJobLinePieces($j, $line, $q, (bool)$reprint, $explicitCodes, true);
                    if (!$reprint && count($picked) < $q) {
                        throw AppException::businessRule(
                            'Only ' . count($picked) . ' unprinted piece code' . (count($picked) === 1 ? '' : 's') .
                            ' available for ' . $line['label'] . ' (need ' . $q . '). Generate missing piece codes first.'
                        );
                    }
                    if (!$picked) {
                        throw AppException::businessRule('No printable piece codes are available for ' . $line['label'] . '.');
                    }
                    if (!$reprint && $j['source_type'] === 'receipt') {
                        $fresh = array_filter($picked, static fn($pb) => $pb['printed_at'] === null);
                        $replacement = array_filter($picked, static fn($pb) => $pb['printed_at'] !== null);
                        LabelPrintLogger::logPiecePrints($request, $fresh, (int)$j['print_location_id'], false, null, $id);
                        LabelPrintLogger::logPiecePrints($request, $replacement, (int)$j['print_location_id'], true, self::CANCELLED_RECEIPT_REPRINT, $id);
                    } else {
                        LabelPrintLogger::logPiecePrints($request, $picked, (int)$j['print_location_id'], (bool)$reprint, $reason, $id);
                    }
                    array_push($printedPieceCodes, ...array_column($picked, 'code'));
                    if (!$reprint) {
                        Database::execute('UPDATE label_job_lines SET printed_qty = LEAST(qty, printed_qty + ?) WHERE id = ?', [count($picked), $lid]);
                    }
                } else {
                    Database::insert('label_prints', [
                        'job_id' => $id, 'variant_id' => (int)$line['variant_id'], 'qty' => $q,
                        'location_id' => (int)$j['print_location_id'], 'reprint' => $reprint ? 1 : 0,
                        'reason' => $reason, 'source_kind' => 'variant', 'printed_by' => $uid,
                    ]);
                    if (!$reprint) {
                        Database::execute('UPDATE label_job_lines SET printed_qty = LEAST(qty, printed_qty + ?) WHERE id = ?', [$q, $lid]);
                    }
                }
            }
            $left = (int)Database::value('SELECT COALESCE(SUM(qty - printed_qty),0) FROM label_job_lines WHERE job_id = ?', [$id]);
            if (!$reprint && $left <= 0) Database::execute("UPDATE label_jobs SET status = 'printed', printed_by = ?, printed_at = NOW() WHERE id = ?", [$uid, $id]);
            Audit::log($request, $reprint ? 'labels_reprinted' : 'labels_printed', 'label_jobs', $id, null, [
                'labels' => array_sum($want), 'reason' => $reason,
                'piece_codes' => $printedPieceCodes ? array_slice($printedPieceCodes, 0, 20) : null,
            ]);
            $out = self::load($id);
            if ($printedPieceCodes) $out['printed_piece_codes'] = $printedPieceCodes;
            return [$out, array_sum($want) . ' label' . (array_sum($want) === 1 ? '' : 's') . ($reprint ? ' reprinted' : ' printed') . ($left > 0 && !$reprint ? " — $left still to print" : ''), 200];
        }, true);
    }

    /** POST /label-jobs/{id}/attached · /checked — the labels are on the goods; someone checked them. */
    public function step(Request $request): void
    {
        $id = (int)$request->param('id');
        $to = str_ends_with($request->path(), '/checked') ? 'checked' : 'attached';
        Idempotency::run($request, 'label_jobs.' . $to, function () use ($request, $id, $to) {
            $j = Database::fetch('SELECT * FROM label_jobs WHERE id = ? FOR UPDATE', [$id]);
            if (!$j) throw AppException::notFound('Label job');
            Scope::assert($request, (int)$j['goods_location_id'], 'the goods location');
            $from = $to === 'attached' ? 'printed' : 'attached';
            if ($j['status'] !== $from) throw AppException::invalidState($to === 'attached' ? 'Print the labels first.' : 'Mark the labels attached first.');
            $uid = (int)$request->user['user_id'];
            $isSelfCheck = $to === 'checked' && (int)$j['attached_by'] === $uid;
            if ($isSelfCheck && !Approvals::ownerSelfApproves($request->user) && !Permission::can($request->user, 'stock.approve')) {
                throw AppException::businessRule('The labels are checked by someone other than the person who attached them.');
            }
            Database::execute("UPDATE label_jobs SET status = ?, {$to}_by = ?, {$to}_at = NOW() WHERE id = ?", [$to, $uid, $id]);
            if ($to === 'checked') {
                $goodsLoc = (int)$j['goods_location_id'];
                foreach (Database::fetchColumn('SELECT variant_id FROM label_job_lines WHERE job_id = ? ORDER BY variant_id', [$id]) as $vid) {
                    WoReservations::lockStock((int)$vid, $goodsLoc);
                }
                $through = (int)Database::value(
                    "SELECT COALESCE(MAX(m.id), 0) FROM stock_movements m
                       JOIN label_job_lines jl ON jl.job_id = ? AND jl.variant_id = m.variant_id
                      WHERE m.location_id = ? AND m.bucket = 'preparation' FOR UPDATE", [$id, $goodsLoc]
                );
                Database::execute('UPDATE label_jobs SET preparation_checked_through = ? WHERE id = ?', [$through, $id]);
            }
            $auditNew = ['status' => $to];
            if ($isSelfCheck && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, 'label_job_' . $to, 'label_jobs', $id, ['status' => $from], $auditNew);
            return [self::load($id), $to === 'attached' ? 'Labels attached' : 'Labels checked', 200];
        }, true);
    }

    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Idempotency::run($request, 'label_jobs.cancel', function () use ($request, $id, $reason) {
            $j = self::lock($request, $id);
            if (in_array($j['status'], ['checked', 'cancelled'], true)) throw AppException::invalidState('This job is ' . $j['status'] . '.');
            Database::execute("UPDATE label_jobs SET status = 'cancelled', cancel_reason = ? WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'label_job_cancelled', 'label_jobs', $id, ['status' => $j['status']], ['reason' => $reason]);
            return [self::load($id), 'Label job cancelled', 200];
        }, true);
    }

    /**
     * POST /label-jobs/{id}/mark-ready  { note?, qty? } — D-30 explicit transition moving checked goods
     * from preparation stock into on_hand ready-to-sell stock.
     */
    public function markReady(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255);
        $requestedQty = $in->qty('qty', false, false, 'Qty ready');
        $in->done();
        Idempotency::run($request, 'label_jobs.mark_ready', function () use ($request, $id, $note, $requestedQty) {
            $j = Database::fetch('SELECT * FROM label_jobs WHERE id = ? FOR UPDATE', [$id]);
            if (!$j) throw AppException::notFound('Label job');
            $goodsLoc = (int)$j['goods_location_id'];
            Scope::assert($request, $goodsLoc, 'the goods location');
            if ($j['status'] !== 'checked') {
                throw AppException::invalidState('Check the attached labels first before moving stock to ready.');
            }
            $jobLines = self::readyLines($id);
            $moved = 0.0;
            $remainingTarget = $requestedQty;
            foreach ($jobLines as $jl) {
                $vid = (int)$jl['variant_id'];
                $lineCap = (float)$jl['remaining'];
                if ($remainingTarget !== null) {
                    $lineCap = min($lineCap, max(0.0, $remainingTarget));
                }
                if ($lineCap <= 0.0004) continue;
                WoReservations::lockStock($vid, $goodsLoc);
                $prepLots = PreparationStock::coveredLots($j, $vid, $lineCap, null, true);
                foreach ($prepLots as $pl) {
                    $take = $pl['qty'];
                    PreparationController::markReadyLine($request, $vid, $goodsLoc, $pl, $id, note: $note ?: ('Label job ' . $j['job_no']));
                    $moved = round($moved + $take, 3);
                    if ($remainingTarget !== null) $remainingTarget = round($remainingTarget - $take, 3);
                }
            }
            if ($moved <= 0.0004) {
                throw AppException::businessRule('No stock for this label job is currently waiting in preparation.');
            }
            Audit::log($request, 'label_job_marked_ready', 'label_jobs', $id, null, ['job_no' => $j['job_no'], 'moved_qty' => $moved]);
            $out = self::load($id);
            $out['moved_qty'] = $moved;
            return [$out, Stock::fmt($moved) . ' moved from preparation to ready stock', 200];
        }, true);
    }

    public function prints(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND p.location_id = ?'; $params[] = $loc; }
        if ($job = (int)$request->query('job_id', 0)) { $where .= ' AND p.job_id = ?'; $params[] = $job; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND p.printed_at >= ?'; $params[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND p.printed_at < DATE_ADD(?, INTERVAL 1 DAY)'; $params[] = $to; }
        if ((string)$request->query('reprints', '') === '1') $where .= ' AND p.reprint = 1';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (j.job_no LIKE ? OR pb.code LIKE ? OR fr.roll_no LIKE ? OR bt.tag_no LIKE ? OR i.name LIKE ? OR v.variant_sku LIKE ? OR b.name LIKE ? OR p.reason LIKE ? OR u.name LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'p.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "p.*, j.job_no, l.name AS location_name, u.name AS printed_by_name, bt.tag_no, fr.roll_no, pb.code AS piece_code,
             COALESCE(IF(p.source_kind = 'counter_sheet', 'Counter barcode sheet', NULL), " . Stock::LABEL_SQL . ", b.name, CONCAT('Bundle tag ', bt.tag_no), CONCAT('Roll ', fr.roll_no), CONCAT('Piece ', pb.code), 'Labels') AS label",
            'FROM label_prints p LEFT JOIN label_jobs j ON j.id = p.job_id LEFT JOIN locations l ON l.id = p.location_id LEFT JOIN users u ON u.user_id = p.printed_by
             LEFT JOIN bundle_tags bt ON bt.id = p.bundle_tag_id LEFT JOIN bundles b ON b.id = p.bundle_id LEFT JOIN fabric_rolls fr ON fr.id = p.roll_id LEFT JOIN piece_barcodes pb ON pb.id = p.piece_barcode_id
             LEFT JOIN item_variants v ON v.id = COALESCE(p.variant_id, bt.variant_id, fr.variant_id, pb.variant_id) LEFT JOIN items i ON i.id = v.item_id' . $where,
            $params, ['date' => 'p.printed_at', 'qty' => 'p.qty'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, [], ['reprint'], ['job_id', 'variant_id', 'bundle_id', 'bundle_tag_id', 'roll_id', 'piece_barcode_id', 'qty', 'location_id', 'printed_by']), $pg);
    }

    /** A print straight from the Barcode Labels page (no job): logged all the same. */
    public function logPrint(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Printed at');
        $rows = $in->rows('lines', true, 500, 'label line');
        $reprint = $in->bool('reprint', false);
        $reason = $in->str('reason', false, 255, 'Why it is printed again');
        $in->done();
        Scope::assert($request, $loc);
        if ($reprint && ($reason === null || trim($reason) === '')) throw AppException::validation(['reason' => 'Say why the labels are printed again']);
        Idempotency::run($request, 'label_prints.log', function () use ($request, $loc, $rows, $reprint, $reason) {
            $n = LabelPrintLogger::logStandaloneLines($request, $loc, $rows, (bool)$reprint, $reason);
            return [['labels' => $n], "$n label" . ($n === 1 ? '' : 's') . ' logged', 201];
        }, true);
    }

    private static function validateJob(array $head, array $lines): void
    {
        foreach (['print_location_id', 'goods_location_id', 'dest_location_id'] as $k) {
            if ($head[$k] && !Database::value('SELECT 1 FROM locations WHERE id = ? AND is_active = 1', [$head[$k]])) throw AppException::validation([$k => 'Location not found']);
        }
        foreach (array_keys($lines) as $vid) Stock::variant($vid);
    }

    private static function create(Request $request, array $head, array $lines): int
    {
        self::validateJob($head, $lines);
        $no = Sequence::next('label_job');
        $entered = Scope::locations($request->user);
        $id = Database::insert('label_jobs', $head + ['job_no' => $no, 'requested_by' => (int)$request->user['user_id'], 'entered_location_id' => $entered && count($entered) === 1 ? $entered[0] : null]);
        foreach ($lines as $vid => $q) Database::insert('label_job_lines', ['job_id' => $id, 'variant_id' => $vid, 'qty' => $q]);
        Audit::log($request, 'label_job_created', 'label_jobs', $id, null, ['job_no' => $no, 'labels' => array_sum($lines)]);
        return $id;
    }

    private static function lock(Request $request, int $id): array
    {
        $j = Database::fetch('SELECT * FROM label_jobs WHERE id = ? FOR UPDATE', [$id]);
        if (!$j) throw AppException::notFound('Label job');
        Scope::assert($request, (int)$j['print_location_id'], 'the printing place');
        return $j;
    }

    private static function readyLines(int $id): array
    {
        return Database::fetchAll(
            "SELECT jl.variant_id, GREATEST(0, LEAST(jl.qty, jl.printed_qty) - COALESCE(m.moved, 0)) AS remaining
               FROM label_job_lines jl
               LEFT JOIN (
                 SELECT variant_id, SUM(qty) AS moved FROM stock_movements
                  WHERE source_type = 'stock_prep' AND source_line_id = ? AND bucket = 'on_hand' AND movement_type = 'prep_ready'
                  GROUP BY variant_id
               ) m ON m.variant_id = jl.variant_id
              WHERE jl.job_id = ? ORDER BY jl.id",
            [$id, $id]
        );
    }

    public static function load(int $id): array
    {
        $j = Database::fetch('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE j.id = ?', [$id]);
        if (!$j) throw AppException::notFound('Label job');
        $j = self::cast([$j])[0];
        $j['lines'] = Cast::rows(Database::fetchAll(
            'SELECT jl.*, v.variant_sku, v.barcode, v.size, i.name AS item_name, i.print_name, i.short_name, i.brand, i.uom, i.school_id, i.barcode_per_piece, s.name AS school_name, ' . Stock::LABEL_SQL . ' AS label,
                    (SELECT COALESCE(SUM(sb.preparation), 0) FROM stock_balances sb WHERE sb.variant_id = jl.variant_id AND sb.location_id = ?) AS preparation_qty,
                    (SELECT gl.rate FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
                      WHERE gl.variant_id = jl.variant_id AND g.status <> \'cancelled\'
                      ORDER BY g.receipt_date DESC, gl.id DESC LIMIT 1) AS _last_cost
               FROM label_job_lines jl JOIN item_variants v ON v.id = jl.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN schools s ON s.id = i.school_id WHERE jl.job_id = ? ORDER BY i.name, v.sort_order',
            [(int)$j['goods_location_id'], $id]),
            ['preparation_qty'], ['barcode_per_piece'], ['job_id', 'variant_id', 'school_id', 'qty', 'printed_qty']);
        $receiptRates = [];
        $receiptDesigns = [];
        $supplierCode = null;
        if ($j['source_type'] === 'receipt' && !empty($j['source_id'])) {
            $grnId = (int)$j['source_id'];
            foreach (Database::fetchAll('SELECT variant_id, MAX(rate) AS rate, MAX(design_no) AS design_no FROM goods_receipt_lines WHERE grn_id = ? GROUP BY variant_id', [$grnId]) as $gl) {
                if ($gl['rate'] !== null) $receiptRates[(int)$gl['variant_id']] = (float)$gl['rate'];
                if ($gl['design_no'] !== null && $gl['design_no'] !== '') $receiptDesigns[(int)$gl['variant_id']] = (string)$gl['design_no'];
            }
            $sup = Database::fetch('SELECT p.name, p.short_name FROM goods_receipts g JOIN parties p ON p.id = g.supplier_id WHERE g.id = ?', [$grnId]);
            if ($sup) {
                $short = trim((string)($sup['short_name'] ?? ''));
                $firstWord = explode(' ', trim((string)($sup['name'] ?? '')))[0] ?? '';
                $supplierCode = $short !== '' ? $short : ($firstWord !== '' ? $firstWord : null);
            }
        }
        $letters = Barcodes::costCodeLetters();
        $j['cost_code_enabled'] = $letters !== '';
        $waitingQty = 0.0;
        $uom = 'pc';
        $remaining = array_column(self::readyLines($id), 'remaining', 'variant_id');
        foreach ($j['lines'] as &$l) {
            $schoolId = !empty($l['school_id']) ? (int)$l['school_id'] : null;
            $p = Pricing::resolve($l['variant_id'], 'retail', $schoolId);
            $l['price'] = $p['rate'] ?? null;
            $effCost = $receiptRates[(int)$l['variant_id']] ?? ($l['_last_cost'] !== null ? (float)$l['_last_cost'] : null);
            $l['cost_code'] = Barcodes::encodeCostCode($effCost, $letters);
            $l['design_no'] = $receiptDesigns[(int)$l['variant_id']] ?? null;
            $l['supplier_code'] = $supplierCode;
            unset($l['_last_cost']);
            if (!empty($l['barcode_per_piece'])) {
                $isReprintPreview = ($j['status'] !== 'requested') || ((int)$l['printed_qty'] >= (int)$l['qty']);
                $wantCount = $isReprintPreview ? (int)$l['qty'] : max(0, (int)$l['qty'] - (int)$l['printed_qty']);
                $picked = self::pickJobLinePieces($j, $l, max(1, $wantCount), $isReprintPreview, [], false);
                $l['piece_codes'] = array_map(static function (array $pb) use ($letters, $l): array {
                    $pCost = $pb['cost'] !== null ? (float)$pb['cost'] : null;
                    return [
                        'id' => (int)$pb['id'],
                        'code' => (string)$pb['code'],
                        'status' => (string)$pb['status'],
                        'printed_at' => $pb['printed_at'],
                        'sale_rate' => $pb['sale_rate'] !== null ? (float)$pb['sale_rate'] : $l['price'],
                        'cost_code' => Barcodes::encodeCostCode($pCost, $letters) ?? $l['cost_code'],
                        'design_no' => $pb['design_no'] ?? $l['design_no'],
                        'supplier_code' => $l['supplier_code'],
                    ];
                }, $picked);
                $l['unprinted_piece_count'] = count(array_filter($l['piece_codes'], static fn($p) => $p['printed_at'] === null));
            } else {
                $l['piece_codes'] = [];
                $l['unprinted_piece_count'] = 0;
            }
            if ($j['status'] === 'checked') {
                $lots = PreparationStock::coveredLots($j, (int)$l['variant_id'], (float)($remaining[$l['variant_id']] ?? 0));
                $l['preparation_qty'] = round(array_sum(array_column($lots, 'qty')), 3);
                $waitingQty = round($waitingQty + $l['preparation_qty'], 3);
            }
            if (!empty($l['uom'])) $uom = (string)$l['uom'];
        }
        unset($l);
        $j['preparation_summary'] = [
            'waiting_qty' => $waitingQty,
            'uom' => $uom,
            'can_mark_ready' => ($j['status'] === 'checked' && $waitingQty > 0.0004),
        ];
        $j['prints'] = Cast::rows(Database::fetchAll(
            'SELECT p.id, p.qty, p.reprint, p.reason, p.source_kind, p.printed_at, pb.code AS piece_code, u.name AS printed_by_name, l.name AS location_name, ' . Stock::LABEL_SQL . ' AS label
               FROM label_prints p JOIN item_variants v ON v.id = p.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN piece_barcodes pb ON pb.id = p.piece_barcode_id
               LEFT JOIN users u ON u.user_id = p.printed_by
               LEFT JOIN locations l ON l.id = p.location_id WHERE p.job_id = ? ORDER BY p.printed_at DESC, p.id DESC', [$id]), [], ['reprint'], ['qty']);
        return $j;
    }

    /**
     * Pick printable piece codes for a barcode_per_piece label job line (BC-2).
     * Never returns void or sold pieces. For initial print, picks unprinted pieces for this job's
     * source (GRN / work card) or goods location; for reprints, prefers pieces previously printed
     * on this job.
     *
     * @param string[] $explicitCodes
     * @return array<int, array<string, mixed>>
     */
    private static function pickJobLinePieces(array $job, array $line, int $qty, bool $reprint, array $explicitCodes, bool $forUpdate): array
    {
        $vid = (int)$line['variant_id'];
        $goodsLoc = (int)$job['goods_location_id'];
        $jobId = (int)$job['id'];
        $lockSql = $forUpdate ? ' FOR UPDATE' : '';
        $limit = max(1, $qty);
        $baseSelect = 'SELECT pb.*, grl.design_no, st.to_location_id AS transfer_to_location_id
                         FROM piece_barcodes pb
                         LEFT JOIN goods_receipt_lines grl ON grl.id = pb.grn_line_id
                         LEFT JOIN stock_transfers st ON st.id = pb.transfer_id';

        $explicitFilter = $explicitCodes ? ' AND pb.code IN (' . Database::placeholders($explicitCodes) . ')' : '';
        if ($reprint) {
            $prev = Database::fetchAll(
                "$baseSelect WHERE pb.variant_id = ? AND pb.status NOT IN ('void', 'sold')
                   AND EXISTS (SELECT 1 FROM label_prints lp WHERE lp.job_id = ? AND lp.piece_barcode_id = pb.id)
                   $explicitFilter ORDER BY pb.id ASC LIMIT $limit$lockSql",
                [$vid, $jobId, ...$explicitCodes]
            );
            return $prev;
        }

        $printFilter = ' AND pb.printed_at IS NULL';
        if ($job['source_type'] === 'receipt') {
            $printFilter = " AND (pb.printed_at IS NULL OR (
                EXISTS (SELECT 1 FROM label_prints lp JOIN label_jobs j ON j.id = lp.job_id
                         WHERE lp.piece_barcode_id = pb.id AND j.source_type = 'receipt' AND j.source_id = pb.grn_id AND j.status = 'cancelled')
                AND NOT EXISTS (SELECT 1 FROM label_prints lp JOIN label_jobs j ON j.id = lp.job_id
                                 WHERE lp.piece_barcode_id = pb.id AND j.status <> 'cancelled')
            ))";
        }
        $sourceFilter = match ($job['source_type']) {
            'receipt' => ' AND pb.grn_id = ?',
            'job_card' => ' AND pb.wo_id = ?',
            'transfer' => ' AND pb.transfer_id = ?',
            default => '',
        };
        $params = [$vid, $goodsLoc];
        if ($sourceFilter !== '') $params[] = (int)($job['work_order_id'] ?? $job['source_id']);
        return Database::fetchAll(
            "$baseSelect WHERE pb.variant_id = ? AND pb.location_id = ? AND pb.status IN ('preparation', 'in_stock')
             $sourceFilter$printFilter$explicitFilter
             ORDER BY (pb.status = 'preparation') DESC, pb.id ASC LIMIT $limit$lockSql",
            [...$params, ...$explicitCodes]
        );
    }

    private static function assertViewable(?array $user, array $job): void
    {
        if (Scope::locations($user) === null) return;
        if (Scope::allows($user, (int)$job['print_location_id']) || Scope::allows($user, (int)$job['goods_location_id'])) return;
        if (!empty($job['dest_location_id']) && Scope::allows($user, (int)$job['dest_location_id'])) return;
        if ((int)$job['requested_by'] === (int)($user['user_id'] ?? 0)) return;
        throw AppException::forbidden('You do not have access to this location.');
    }

    private const SELECT = "j.*, pl.name AS print_location_name, gl.name AS goods_location_name, dl.name AS dest_location_name, ru.name AS requested_by_name,
        pu.name AS printed_by_name, au.name AS attached_by_name, cu.name AS checked_by_name,
        wo.wo_no AS work_order_no,
        (SELECT COALESCE(SUM(jl.qty),0) FROM label_job_lines jl WHERE jl.job_id = j.id) AS labels,
        (SELECT COALESCE(SUM(jl.printed_qty),0) FROM label_job_lines jl WHERE jl.job_id = j.id) AS printed,
        (SELECT COUNT(*) FROM label_job_lines jl WHERE jl.job_id = j.id) AS line_count,
        CASE
          WHEN j.source_type = 'receipt' THEN (SELECT g.grn_no FROM goods_receipts g WHERE g.id = j.source_id)
          WHEN j.source_type = 'job_card' OR j.work_order_id IS NOT NULL THEN wo.wo_no
          WHEN j.source_type = 'transfer' THEN (SELECT t.transfer_no FROM stock_transfers t WHERE t.id = j.source_id)
          ELSE NULL
        END AS source_ref";

    private const FROM = 'FROM label_jobs j JOIN locations pl ON pl.id = j.print_location_id JOIN locations gl ON gl.id = j.goods_location_id
        LEFT JOIN locations dl ON dl.id = j.dest_location_id LEFT JOIN users ru ON ru.user_id = j.requested_by LEFT JOIN users pu ON pu.user_id = j.printed_by
        LEFT JOIN users au ON au.user_id = j.attached_by LEFT JOIN users cu ON cu.user_id = j.checked_by
        LEFT JOIN work_orders wo ON wo.id = COALESCE(j.work_order_id, IF(j.source_type = \'job_card\', j.source_id, NULL))';

    /** A job is seen where it is printed, where the goods are, or by whoever asked for it. */
    private static function scopeSql(?array $user, array &$params): string
    {
        $ids = Scope::locations($user);
        if ($ids === null) return '';
        if (!$ids) return ' AND j.requested_by = ' . (int)($user['user_id'] ?? 0);
        $ph = Database::placeholders($ids);
        array_push($params, ...$ids, ...$ids);
        return " AND (j.print_location_id IN ($ph) OR j.goods_location_id IN ($ph) OR j.requested_by = " . (int)($user['user_id'] ?? 0) . ')';
    }

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, [], [], ['print_location_id', 'goods_location_id', 'dest_location_id', 'entered_location_id', 'source_id', 'work_order_id', 'requested_by', 'printed_by',
            'attached_by', 'checked_by', 'labels', 'printed', 'line_count']);
    }
}
