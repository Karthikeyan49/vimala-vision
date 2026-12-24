<?php
declare(strict_types=1);

/**
 * An order's progress and reservations (developer brief v2 S2, S4; services/OrderFlow.php).
 *
 *   POST /sales-orders/{id}/progress    { stage: prepared|packed|at_point, lines: [{line_id, qty}], note? }  pieces moved on (− corrects)
 *   POST /sales-orders/{id}/reallocate  { from_so_id, variant_id, qty, reason }  reserved stock taken from a later order for this one
 *   POST /sales-orders/allocate         { variant_id, location_id }   free stock to the waiting orders by priority
 *   POST /sales-orders/release-expired  release reservations past the expiry setting now (the nightly job runs the same)
 */
class OrderFlowController
{
    public function progress(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $stage = $in->enum('stage', array_keys(OrderFlow::STAGES), true, null, 'Stage');
        $note = $in->str('note', false, 255);
        $rows = $in->rows('lines', true, 300, 'line');
        $in->done();
        $blocked = null;
        $work = function () use ($request, $id, $stage, $note, $rows, &$blocked) {
            $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$id]);
            if (!$so) throw AppException::notFound('Sales order');
            Scope::assert($request, (int)$so['fulfil_location_id']);
            if (in_array($so['status'], ['draft', 'pending_approval', 'credit_hold', 'cancelled', 'delivered'], true)) {
                throw AppException::invalidState('The order is ' . str_replace('_', ' ', $so['status']) . '.');
            }
            $col = $stage . '_qty';
            $prev = ['prepared' => null, 'packed' => 'prepared_qty', 'at_point' => 'packed_qty'][$stage];
            $nextCol = ['prepared' => 'packed_qty', 'packed' => 'at_point_qty', 'at_point' => null][$stage];
            $uid = (int)$request->user['user_id'];
            $moved = 0.0;
            $changed = false;
            foreach ($rows as $i => $r) {
                $l = Database::fetch(
                    'SELECT sl.*, i.dhobi_mark, i.dhobi_stitch, i.customizable
                       FROM sales_order_lines sl
                       JOIN item_variants v ON v.id = sl.variant_id
                       JOIN items i ON i.id = v.item_id
                      WHERE sl.id = ? AND sl.so_id = ? FOR UPDATE',
                    [(int)($r['line_id'] ?? 0), $id]
                );
                if (!$l) throw AppException::validation(["lines.$i" => 'A line does not belong to this order']);
                $q = round((float)($r['qty'] ?? 0), 3);
                if (abs($q) < 0.0005) continue;
                $label = Stock::variant((int)$l['variant_id'])['label'];
                $after = round((float)$l[$col] + $q, 3);
                $stockCap = min((float)$l['qty'], round((float)$l['reserved_qty'] + (float)$l['dispatched_qty'], 3));
                $cap = $prev === null ? $stockCap : min($stockCap, (float)$l[$prev]);
                if ($after < -0.0005) throw AppException::validation(["lines.$i" => "$label: cannot go below zero"]);
                if ($q < 0 && $nextCol !== null && $after < (float)$l[$nextCol] - 0.0005) {
                    $nextLabel = str_replace('_', ' ', str_replace('_qty', '', $nextCol));
                    throw AppException::validation(["lines.$i" => sprintf('%s: %s are already %s — reduce that stage first', $label, Stock::fmt((float)$l[$nextCol]), $nextLabel)]);
                }
                // Guard outside/unchecked marking and unapproved customisation proofs before preparation & packing transitions.
                if ($q > 0) {
                    $sentOut = Database::fetch("SELECT status, batch_no FROM stitch_jobs WHERE so_line_id = ? AND status = 'sent_out' LIMIT 1", [(int)$l['id']]);
                    if ($sentOut) {
                        $batchInfo = !empty($sentOut['batch_no']) ? " ({$sentOut['batch_no']})" : '';
                        $reason = "$label: currently sent outside for dhobi marking{$batchInfo} — receive and check it before moving to " . strtolower(OrderFlow::STAGES[$stage]) . '.';
                        $blocked = ['so_line_id' => (int)$l['id'], 'stage' => $stage, 'qty' => $q,
                            'item_name' => $label, 'note' => $note, 'blocked_reason' => $reason];
                        throw AppException::businessRule($reason);
                    }
                    $unfinished = Database::value("SELECT status FROM stitch_jobs WHERE so_line_id = ? AND status IN ('to_do','stitched') LIMIT 1", [(int)$l['id']]);
                    if ($unfinished) throw AppException::businessRule("$label: its dhobi marking is not checked yet ($unfinished).");
                    if ($so['student_id'] !== null && (($l['dhobi_mark'] ?? 'none') !== 'none' || (int)$l['dhobi_stitch'] === 1)) {
                        $checkedQty = (float)Database::value("SELECT COALESCE(SUM(qty),0) FROM stitch_jobs WHERE so_line_id = ? AND status = 'checked'", [(int)$l['id']]);
                        if ($checkedQty + 0.0005 < $after) throw AppException::businessRule(sprintf('%s: requires checked dhobi marking (checked %s of %s).', $label, Stock::fmt($checkedQty), Stock::fmt($after)));
                    }
                    if (($l['printed_name'] !== null || $l['logo_ref'] !== null) && !(int)$l['proof_approved']) {
                        throw AppException::businessRule("$label: personalisation proof is not approved yet.");
                    }
                    if ($after > $cap + 0.0005) {
                        $source = $cap === $stockCap ? 'reserved or dispatched' : str_replace(['_qty', '_'], ['', ' '], $prev);
                        throw AppException::validation(["lines.$i" => sprintf('%s: only %s %s %s', $label, Stock::fmt($cap), $cap === 1.0 ? 'is' : 'are', $source)]);
                    }
                }
                Database::execute("UPDATE sales_order_lines SET `$col` = ? WHERE id = ?", [$after, (int)$l['id']]);
                Database::insert('order_progress', ['so_id' => $id, 'so_line_id' => (int)$l['id'], 'stage' => $stage, 'qty' => $q, 'note' => $note, 'user_id' => $uid]);
                $moved += $q;
                $changed = true;
            }
            if (!$changed) throw AppException::validation(['lines' => 'Enter how many moved on']);
            Audit::log($request, 'so_progress', 'sales_orders', $id, null, ['stage' => $stage, 'qty' => $moved, 'note' => $note]);
            return [SalesOrderController::load($id, $request->user), Stock::fmt($moved) . ' ' . strtolower(OrderFlow::STAGES[$stage]), 200];
        };
        try {
            Idempotency::run($request, 'sales_orders.progress', $work, true);
        } catch (AppException $e) {
            // The progress transaction has rolled back. Record the refusal without posting any quantities.
            if ($blocked !== null) Audit::log($request, 'so_progress_refused', 'sales_orders', $id, null, $blocked);
            throw $e;
        }
    }

    public function reallocate(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $from = $in->int('from_so_id', true, 1, PHP_INT_MAX, 'From order');
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $toLineId = $in->int('so_line_id', false, 1);
        $fromLineId = $in->int('from_so_line_id', false, 1);
        $qty = $in->qty('qty', true, false, 'Qty');
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        if ($from === $id) throw AppException::validation(['from_so_id' => 'Choose another order']);
        Idempotency::run($request, 'sales_orders.reallocate', function () use ($request, $id, $from, $vid, $toLineId, $fromLineId, $qty, $reason) {
            $to = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$id]);
            $src = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$from]);
            if (!$to || !$src) throw AppException::notFound('Sales order');
            Scope::assert($request, (int)$to['fulfil_location_id']);
            if ((int)$to['fulfil_location_id'] !== (int)$src['fulfil_location_id']) throw AppException::businessRule('Both orders must be filled from the same location.');
            $sl = $fromLineId
                ? Database::fetch('SELECT * FROM sales_order_lines WHERE id = ? AND so_id = ? AND variant_id = ? AND reserved_qty > 0 FOR UPDATE', [$fromLineId, $from, $vid])
                : Database::fetch('SELECT * FROM sales_order_lines WHERE so_id = ? AND variant_id = ? AND reserved_qty > 0 ORDER BY id LIMIT 1 FOR UPDATE', [$from, $vid]);
            $tl = $toLineId
                ? Database::fetch('SELECT * FROM sales_order_lines WHERE id = ? AND so_id = ? AND variant_id = ? FOR UPDATE', [$toLineId, $id, $vid])
                : Database::fetch('SELECT * FROM sales_order_lines WHERE so_id = ? AND variant_id = ? ORDER BY id LIMIT 1 FOR UPDATE', [$id, $vid]);
            $label = Stock::variant($vid)['label'];
            if (!$sl) throw AppException::businessRule("{$src['so_no']} holds no $label.");
            if (!$tl) throw AppException::validation(['variant_id' => "$label is not on {$to['so_no']}"]);
            $need = round((float)$tl['qty'] - (float)$tl['reserved_qty'] - (float)$tl['dispatched_qty'], 3);
            if ($qty > (float)$sl['reserved_qty'] + 0.0005) throw AppException::businessRule(sprintf('%s holds only %s of %s.', $src['so_no'], Stock::fmt((float)$sl['reserved_qty']), $label));
            if ($qty > $need + 0.0005) throw AppException::businessRule(sprintf('%s needs only %s more %s.', $to['so_no'], Stock::fmt(max(0, $need)), $label));
            // The reservation moves between the orders; the stock's reserved total at the location does not change.
            Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty - ? WHERE id = ?', [$qty, (int)$sl['id']]);
            Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty + ?, reserved_at = NOW() WHERE id = ?', [$qty, (int)$tl['id']]);
            $uid = (int)$request->user['user_id'];
            $loc = (int)$to['fulfil_location_id'];
            Database::insert('reservation_log', ['so_id' => $from, 'so_line_id' => (int)$sl['id'], 'variant_id' => $vid, 'location_id' => $loc, 'qty' => -$qty, 'event' => 'reallocated_from', 'other_so_id' => $id, 'reason' => $reason, 'user_id' => $uid]);
            Database::insert('reservation_log', ['so_id' => $id, 'so_line_id' => (int)$tl['id'], 'variant_id' => $vid, 'location_id' => $loc, 'qty' => $qty, 'event' => 'reallocated_to', 'other_so_id' => $from, 'reason' => $reason, 'user_id' => $uid]);
            SalesOrderService::refresh($from);
            SalesOrderService::refresh($id);
            Audit::log($request, 'so_reallocated', 'sales_orders', $id, null, ['from' => $src['so_no'], 'variant_id' => $vid, 'qty' => $qty, 'reason' => $reason]);
            return [SalesOrderController::load($id, $request->user), sprintf('%s %s moved from %s', Stock::fmt($qty), $label, $src['so_no']), 200];
        }, true);
    }

    public function allocate(Request $request): void
    {
        $in = new Input($request->body());
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $in->done();
        Scope::assert($request, $loc);
        $done = Database::transaction(fn() => OrderFlow::allocate($vid, $loc, $request));
        Response::success($done, $done ? count($done) . ' order line(s) reserved' : 'Nothing free to give, or no order waiting');
    }

    public function releaseExpired(Request $request): void
    {
        $out = Database::transaction(fn() => OrderFlow::releaseExpired($request));
        Response::success($out, $out ? count($out) . ' reservation(s) released' : 'No reservation is past the expiry');
    }
}
