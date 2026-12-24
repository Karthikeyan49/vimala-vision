<?php
declare(strict_types=1);

/**
 * What a technician used on a job, and the approval that takes it out of stock.
 * Migration 157.
 *
 * GET    /admin/tickets/{id}/materials          — what is claimed on this job
 * POST   /admin/tickets/{id}/materials          — record a line (office or technician)
 * DELETE /admin/tickets/{id}/materials/{mid}    — remove a line, while it is still pending
 * POST   /admin/tickets/{id}/materials/{mid}/approve — the help desk agrees; stock moves
 * POST   /admin/tickets/{id}/materials/{mid}/reject  — the help desk refuses; nothing moves
 * GET    /admin/ticket-materials/pending        — the desk's queue across all jobs
 *
 * ## Nothing here moves stock except approve()
 *
 * `stock_issues` IS the inventory truth — on-hand is derived from it as
 * `stock_qty − consumed − still out` (see AdminInventoryDashboardController's
 * GONE_SUBQUERY). Writing a row there is therefore the same act as moving the
 * material. A technician's claim must not do that, which is the entire reason
 * `ticket_materials` exists as a separate table.
 *
 * ## Approval settles one of two ways, and only one moves on-hand
 *
 * 1. **The technician already drew it.** An open issue for the same person and
 *    product with enough outstanding absorbs the claim: outstanding becomes
 *    consumed. On-hand does NOT move, and must not — the material left the
 *    shelf when it was issued and has been subtracted ever since. Moving it
 *    again is the double-count this whole design exists to avoid.
 *
 * 2. **They took it straight to the job.** A closed issue is created
 *    (issued = consumed = quantity), which is what actually reduces on-hand.
 *    Only this path checks the shelf, because only this path spends it.
 *
 * Reversal undoes exactly what approval did, which is why `stock_issue_id` is
 * recorded rather than re-derived: two claims for the same product on the same
 * ticket are otherwise indistinguishable.
 */
class AdminTicketMaterialController
{
    /** Rows a technician may still change. Once approved it is inventory, not a claim. */
    private const EDITABLE = ['pending', 'rejected'];

    public function index(Request $request): void
    {
        $ticketId = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $this->assertTicketVisible($ticketId, $tenantId, $request);

        $me = Mptv::actorEmployeeId($request);
        Response::success([
            // `recorded_by_me`: a line you recorded is approved by somebody else
            // (migration 208); the session cannot say whose line it is for an
            // admin login, so the server does.
            'materials' => array_map(fn(array $r): array => $this->format($r) + ['recorded_by_me' => $me !== null && (int)($r['recorded_by'] ?? 0) === $me],
                                     $this->rows($ticketId, $tenantId)),
            // What the picker offers, with the specifications the desk asked to
            // see beside each name. Sent with the list so the panel is one
            // request rather than two on every ticket open.
            'catalogue' => $this->catalogue($tenantId),
        ]);
    }

    public function store(Request $request): void
    {
        $ticketId = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $ticket = $this->assertTicketVisible($ticketId, $tenantId, $request);
        if (in_array((string)$ticket['status'], ['closed'], true)) {
            Response::error('This ticket is closed — material cannot be added to it any more', 409);
        }

        $quantity  = $this->quantity($body['quantity'] ?? null);
        $assetType = trim((string)($body['asset_type'] ?? ''));

        if ($assetType !== '') {
            // Asset line (migration 175): a type and a quantity. There must be at
            // least one unit of it on the shelf to be worth recording; approval
            // checks the whole quantity is there at the moment it is taken out.
            $avail = Database::fetch(
                "SELECT COUNT(*) AS c FROM machines
                  WHERE tenant_id = ? AND inventory_class = 'asset'
                    AND status = 'in_stock' AND item_type = ?",
                [$tenantId, $assetType]
            );
            if ((int)($avail['c'] ?? 0) === 0) {
                Response::error('No "' . $assetType . '" units are in stock', 422);
            }
            $id = Database::insert('ticket_materials', [
                'tenant_id'   => $tenantId,
                'ticket_id'   => $ticketId,
                'product_id'  => null,
                'item_kind'   => 'asset',
                'asset_type'  => $assetType,
                'quantity'    => $quantity,
                'uom'         => 'nos',
                'status'      => 'pending',
                'recorded_by' => Mptv::actorEmployeeId($request),
                'notes'       => trim((string)($body['notes'] ?? '')) ?: null,
            ]);
            $noteName = $assetType;
        } else {
            // A stock item from the catalogue. Which of the two kinds of stock it
            // is decides how approval takes it out, so it is read off the item
            // here rather than trusted from the client:
            //
            //   serial — counted in units (ONTs, switches): approval marks that
            //            many in-stock units issued, the way an asset line does.
            //   stock  — counted by quantity (cable, connectors): approval writes
            //            the stock-issue ledger, which is what on-hand reads.
            $productId = (int)($body['product_id'] ?? 0);
            if ($productId <= 0) Response::error('Choose what was used', 422);
            $product = Database::fetch(
                'SELECT id, name, sku, unit, is_serialised FROM products WHERE id = ? AND tenant_id = ? AND is_active = 1 LIMIT 1',
                [$productId, $tenantId]
            );
            if (!$product) Response::error('That item is not in the catalogue', 422);

            $serial = (int)($product['is_serialised'] ?? 0) === 1;
            if ($serial) {
                if ((float)(int)$quantity !== $quantity) {
                    Response::error($product['name'] . ' is counted in whole units', 422);
                }
                if ($this->serialUnitsInStock($tenantId, $product) === 0) {
                    Response::error('No "' . $product['name'] . '" units are in stock', 422);
                }
            } elseif ($this->onHand($tenantId, $productId) <= 0) {
                Response::error('"' . $product['name'] . '" is out of stock', 422);
            }

            $id = Database::insert('ticket_materials', [
                'tenant_id'   => $tenantId,
                'ticket_id'   => $ticketId,
                'product_id'  => $productId,
                'item_kind'   => $serial ? 'serial' : 'stock',
                'quantity'    => $quantity,
                'uom'         => (string)($product['unit'] ?? '') ?: ($serial ? 'nos' : ''),
                'status'      => 'pending',
                'recorded_by' => Mptv::actorEmployeeId($request),
                'notes'       => trim((string)($body['notes'] ?? '')) ?: null,
            ]);
            $noteName = ($product['unit'] ?? '') . ' ' . $product['name'];
        }

        Mptv::logTicketNote(
            $ticketId,
            'Material recorded: ' . $this->trimZeros($quantity) . ' ' . $noteName . ' (awaiting approval).',
            Mptv::actorName($request),
            Mptv::scopeToOwnEmployee($request) !== null ? 'employee' : 'admin'
        );

        $row = Database::fetch('SELECT * FROM ticket_materials WHERE id = ? LIMIT 1', [$id]);
        Response::success($this->format($this->hydrate($row, $tenantId)), 'Material recorded', 201);
    }

    public function destroy(Request $request): void
    {
        $ticketId = (int)$request->param('id');
        $id       = (int)$request->param('material_id');
        $tenantId = Database::tenantId();

        $this->assertTicketVisible($ticketId, $tenantId, $request);
        $row = $this->one($id, $ticketId, $tenantId);

        if (!in_array((string)$row['status'], self::EDITABLE, true)) {
            Response::error(
                'This line has been approved and the stock has already moved. Reject it first if it was wrong.',
                409
            );
        }

        // A technician may withdraw their own claim; the desk may remove any.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId !== null && (int)($row['recorded_by'] ?? 0) !== $ownId) {
            Response::error('That line was not recorded by you', 403);
        }

        Database::execute(
            'DELETE FROM ticket_materials WHERE id = ? AND tenant_id = ?',
            [$id, $tenantId]
        );
        Response::success(null, 'Line removed');
    }

    /**
     * The help desk agrees, and the stock moves.
     *
     * Refused to a Field Technician outright: the point of the approval is that
     * somebody other than the person who used it agrees it was used.
     */
    public function approve(Request $request): void
    {
        if (Mptv::scopeToOwnEmployee($request) !== null) {
            Response::error('A Field Technician cannot approve their own material usage', 403);
        }
        self::assertMayApprove($request);

        $ticketId = (int)$request->param('id');
        $id       = (int)$request->param('material_id');
        $tenantId = Database::tenantId();

        $row = $this->one($id, $ticketId, $tenantId);
        // Whoever wrote the line down is not the one who agrees it was used —
        // even when they also hold the approval grant.
        $actor = Mptv::actorEmployeeId($request);
        if ($actor !== null && (int)($row['recorded_by'] ?? 0) === $actor) {
            Response::error('You recorded this line yourself, so somebody else has to approve it.', 403);
        }
        if ((string)$row['status'] === 'approved') {
            Response::error('That line is already approved', 409);
        }

        $kind      = (string)($row['item_kind'] ?? 'stock');
        $isAsset   = $kind === 'asset';
        // A serialised stock line is taken out unit by unit, exactly like an
        // asset line — only how the units are found differs.
        $byUnit    = $isAsset || $kind === 'serial';
        $productId = $isAsset ? 0 : (int)$row['product_id'];
        $quantity  = (float)$row['quantity'];

        Database::beginTransaction();
        try {
            // A double-click on Approve used to pass the status check above
            // twice and take the stock twice. The line is locked and read again.
            $fresh = Database::fetch(
                'SELECT status FROM ticket_materials WHERE id = ? AND tenant_id = ? LIMIT 1 FOR UPDATE',
                [$id, $tenantId]
            );
            if ((string)($fresh['status'] ?? '') === 'approved') {
                Database::rollBack();
                Response::error('That line is already approved', 409);
            }
            if ($byUnit) {
                // Take exactly this many in-stock units out of inventory
                // (migration 175). Serial-unique, so N distinct units are marked
                // issued, not a scalar decrement — and their ids are kept so a
                // reject can put those same units back.
                $ids = $isAsset
                    ? $this->consumeAssets($tenantId, (string)($row['asset_type'] ?? ''), (int)$quantity)
                    : $this->consumeSerialStock($tenantId, $productId, (int)$quantity);
                Database::update('ticket_materials', [
                    'status'               => 'approved',
                    'approved_by'          => Mptv::actorEmployeeId($request),
                    'approved_at'          => date('Y-m-d H:i:s'),
                    'consumed_machine_ids' => json_encode($ids),
                    'reject_reason'        => null,
                ], ['id' => $id, 'tenant_id' => $tenantId]);
            } else {
                $issueId = $this->absorb($tenantId, $row, $productId, $quantity, $request);
                Database::update('ticket_materials', [
                    'status'         => 'approved',
                    'approved_by'    => Mptv::actorEmployeeId($request),
                    'approved_at'    => date('Y-m-d H:i:s'),
                    'stock_issue_id' => $issueId,
                    'reject_reason'  => null,
                ], ['id' => $id, 'tenant_id' => $tenantId]);
            }

            Database::commit();
        } catch (ShelfShortException $e) {
            Database::rollBack();
            Response::error($e->getMessage(), 409);
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[TicketMaterial] approve failed for ' . $id . ': ' . $e->getMessage());
            Response::error('Could not take that material out of stock', 500);
        }

        $name = $isAsset ? (string)($row['asset_type'] ?? 'asset') : $this->productName($productId, $tenantId);
        Mptv::logTicketNote(
            $ticketId,
            'Material approved and taken out of stock: '
                . $this->trimZeros($quantity) . ' ' . (string)$row['uom'] . ' ' . $name . '.',
            Mptv::actorName($request)
        );

        Response::success(
            $this->format($this->hydrate(
                Database::fetch('SELECT * FROM ticket_materials WHERE id = ? LIMIT 1', [$id]),
                $tenantId
            )),
            'Approved — ' . $this->trimZeros($quantity) . ' ' . $name . ' taken out of stock'
        );
    }

    /**
     * The desk refuses the line, or takes back an approval.
     *
     * Taking back an approval must put the stock back exactly as it was, which
     * is what `stock_issue_id` makes possible.
     */
    public function reject(Request $request): void
    {
        if (Mptv::scopeToOwnEmployee($request) !== null) {
            Response::error('A Field Technician cannot rule on their own material usage', 403);
        }
        self::assertMayApprove($request);

        $ticketId = (int)$request->param('id');
        $id       = (int)$request->param('material_id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $row    = $this->one($id, $ticketId, $tenantId);
        $reason = trim((string)($body['reason'] ?? ''));
        if ($reason === '') Response::error('Say why the line is being sent back', 422);

        $wasApproved = (string)$row['status'] === 'approved';

        $kind    = (string)($row['item_kind'] ?? 'stock');
        $isAsset = $kind === 'asset';

        Database::beginTransaction();
        try {
            if ($wasApproved) {
                // Put the units back exactly as approval took them out — the same
                // machines for an asset or serialised line, the stock issue for a
                // quantity one.
                if ($isAsset || $kind === 'serial') $this->releaseAssets($tenantId, $row['consumed_machine_ids'] ?? null);
                else                                 $this->release($tenantId, $row);
            }

            Database::update('ticket_materials', [
                'status'               => 'rejected',
                'approved_by'          => null,
                'approved_at'          => null,
                'stock_issue_id'       => null,
                'consumed_machine_ids' => null,
                'reject_reason'        => mb_substr($reason, 0, 255),
            ], ['id' => $id, 'tenant_id' => $tenantId]);

            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[TicketMaterial] reject failed for ' . $id . ': ' . $e->getMessage());
            Response::error('Could not send that line back', 500);
        }

        $name = $isAsset ? (string)($row['asset_type'] ?? 'asset') : $this->productName((int)$row['product_id'], $tenantId);
        Mptv::logTicketNote(
            $ticketId,
            ($wasApproved ? 'Material approval reversed and stock restored: ' : 'Material line refused: ')
                . $this->trimZeros((float)$row['quantity']) . ' ' . (string)$row['uom'] . ' '
                . $name . ' — ' . $reason,
            Mptv::actorName($request)
        );

        Response::success(null, $wasApproved ? 'Approval reversed and the stock put back' : 'Line sent back');
    }

    /** Everything waiting on the desk, newest job first. */
    /**
     * POST /admin/ticket-materials/{material_id}/approve — the inventory queue's
     * way in. The line knows its ticket, so the queue does not need to, and the
     * path sits under /admin/ticket-materials so it answers to the Material
     * Approvals grant rather than to Tickets.
     */
    public function approveById(Request $request): void
    {
        $request->params['id'] = (string)$this->ticketOf((int)$request->param('material_id'));
        $this->approve($request);
    }

    /** POST /admin/ticket-materials/{material_id}/reject — see approveById(). */
    public function rejectById(Request $request): void
    {
        $request->params['id'] = (string)$this->ticketOf((int)$request->param('material_id'));
        $this->reject($request);
    }

    private function ticketOf(int $materialId): int
    {
        $row = Database::fetch(
            'SELECT ticket_id FROM ticket_materials WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$materialId, Database::tenantId()]
        );
        if (!$row) Response::error('Material line not found', 404);
        return (int)$row['ticket_id'];
    }

    /**
     * Approving takes the material OUT OF STOCK, so it belongs to whoever looks
     * after the inventory — the Material Approvals grant (StaffAccess), which
     * the owner gives to that person in Access Control. Admins always may.
     *
     * Checked here as well as by the route, because the older ticket-scoped
     * paths (/admin/tickets/{id}/materials/{mid}/approve) answer to the Tickets
     * grant — which the whole help desk holds.
     */
    public static function mayApprove(Request $request): bool
    {
        if (($request->user['user_type'] ?? '') === 'admin') return true;
        $role = AdminMiddleware::mptvRole($request);
        if ($role === null || !StaffAccess::isConfigurableRole($role)) return false;
        return StaffAccess::userMay((int)($request->user['user_id'] ?? 0), $role, 'material_approvals', 'POST');
    }

    private static function assertMayApprove(Request $request): void
    {
        if (!self::mayApprove($request)) {
            Response::error(
                'Approving material takes it out of stock, so it is done by whoever manages the inventory. '
                . 'Ask an administrator for the Material Approvals permission.',
                403
            );
        }
    }

    public function pending(Request $request): void
    {
        if (Mptv::scopeToOwnEmployee($request) !== null) {
            Response::error('This queue belongs to the inventory manager', 403);
        }

        $tenantId = Database::tenantId();
        // LEFT JOIN products: an asset line names a type, not a product, and an
        // inner join silently left every asset line out of the desk's queue.
        $rows = Database::fetchAll(
            "SELECT m.*, p.name AS product_name, p.unit AS product_unit, p.sku AS product_sku,
                    t.ticket_number, t.status AS ticket_status, t.title AS ticket_title,
                    COALESCE(o.name, c.name) AS ticket_subject,
                    e.name AS recorded_by_name
               FROM ticket_materials m
               JOIN tickets  t ON t.id = m.ticket_id  AND t.tenant_id = m.tenant_id
               LEFT JOIN products  p ON p.id = m.product_id AND p.tenant_id = m.tenant_id
               LEFT JOIN operators o ON o.id = t.operator_id AND o.tenant_id = t.tenant_id
               LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
               LEFT JOIN employees e ON e.id = m.recorded_by AND e.tenant_id = m.tenant_id
              WHERE m.tenant_id = ? AND m.status = 'pending'
              ORDER BY m.recorded_at ASC",
            [$tenantId]
        );
        $me = Mptv::actorEmployeeId($request);
        Response::success(array_map(fn(array $r): array => $this->format($r) + ['recorded_by_me' => $me !== null && (int)($r['recorded_by'] ?? 0) === $me], $rows));
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * Put the claim onto the issue ledger and return the issue that took it.
     *
     * @throws ShelfShortException when the shelf cannot cover a fresh draw.
     */
    private function absorb(int $tenantId, array $row, int $productId, float $quantity, Request $request): int
    {
        $employeeId = (int)($row['recorded_by'] ?? 0);

        // 1 ─ an open issue this person already holds, with enough left on it.
        if ($employeeId > 0) {
            $open = Database::fetch(
                'SELECT id, qty_issued, qty_returned, qty_consumed
                   FROM stock_issues
                  WHERE tenant_id = ? AND employee_id = ? AND product_id = ? AND closed_at IS NULL
                    AND (qty_issued - qty_returned - qty_consumed) >= ?
                  ORDER BY issued_at ASC LIMIT 1',
                [$tenantId, $employeeId, $productId, $quantity]
            );
            if ($open) {
                Database::execute(
                    'UPDATE stock_issues
                        SET qty_consumed = qty_consumed + ?,
                            ticket_id = COALESCE(ticket_id, ?)
                      WHERE id = ? AND tenant_id = ?',
                    [$quantity, (int)$row['ticket_id'], (int)$open['id'], $tenantId]
                );
                return (int)$open['id'];
            }
        }

        // 2 ─ nothing outstanding to draw against, so this comes off the shelf.
        // The product row is locked first so a stock issue or another approval
        // drawing on the same item waits, then counts what this one left.
        Database::fetch('SELECT id FROM products WHERE id = ? AND tenant_id = ? LIMIT 1 FOR UPDATE', [$productId, $tenantId]);
        $available = $this->onHand($tenantId, $productId);
        if ($quantity > $available + 1e-9) {
            throw new ShelfShortException(
                $this->productName($productId, $tenantId) . ': only '
                . $this->trimZeros($available) . ' ' . (string)$row['uom']
                . ' on hand, cannot take ' . $this->trimZeros($quantity)
                . '. Issue it to the technician first if it is already out of the store.'
            );
        }

        $now = date('Y-m-d H:i:s');
        return Database::insert('stock_issues', [
            'tenant_id'          => $tenantId,
            'product_id'         => $productId,
            'employee_id'        => $employeeId,
            'ticket_id'          => (int)$row['ticket_id'],
            'qty_issued'         => $quantity,
            'qty_returned'       => 0,
            'qty_consumed'       => $quantity,
            'uom'                => (string)$row['uom'] ?: 'Piece',
            'issued_at'          => $now,
            // Issued and consumed in the same act, so it is closed on creation:
            // nothing about it is outstanding.
            'closed_at'          => $now,
            'ticket_material_id' => (int)$row['id'],
            'notes'              => 'Used on ticket #' . (int)$row['ticket_id'],
        ]);
    }

    /** Undo exactly what absorb() did for this claim. */
    private function release(int $tenantId, array $row): void
    {
        $issueId = (int)($row['stock_issue_id'] ?? 0);
        if ($issueId <= 0) return;

        $issue = Database::fetch(
            'SELECT id, qty_consumed, ticket_material_id FROM stock_issues WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$issueId, $tenantId]
        );
        if (!$issue) return;

        // Created BY this claim → it exists only to represent it, so it goes.
        if ((int)($issue['ticket_material_id'] ?? 0) === (int)$row['id']) {
            Database::execute('DELETE FROM stock_issues WHERE id = ? AND tenant_id = ?', [$issueId, $tenantId]);
            return;
        }

        // Otherwise it was somebody's pre-existing draw: give the consumed part
        // back to outstanding, never below zero.
        Database::execute(
            'UPDATE stock_issues
                SET qty_consumed = GREATEST(qty_consumed - ?, 0)
              WHERE id = ? AND tenant_id = ?',
            [(float)$row['quantity'], $issueId, $tenantId]
        );
    }

    /**
     * What is actually on the shelf for one product.
     *
     * The same arithmetic AdminInventoryDashboardController uses, deliberately:
     * `stock_qty` is everything ever received and would overstate the shelf by
     * everything in a van plus everything ever buried.
     */
    private function onHand(int $tenantId, int $productId): float
    {
        $row = Database::fetch(
            'SELECT p.stock_qty
                  - COALESCE((SELECT SUM(si.qty_consumed)
                                   + SUM(CASE WHEN si.closed_at IS NULL
                                              THEN si.qty_issued - si.qty_returned - si.qty_consumed
                                              ELSE 0 END)
                                FROM stock_issues si
                               WHERE si.tenant_id = p.tenant_id AND si.product_id = p.id), 0) AS on_hand
               FROM products p
              WHERE p.id = ? AND p.tenant_id = ? LIMIT 1',
            [$productId, $tenantId]
        );
        return max(0.0, (float)($row['on_hand'] ?? 0));
    }

    /**
     * The picker's options: assets AND stock, each with what is on the shelf.
     *
     * Assets only, by type, was migration 175's call — but every unit MP TV
     * actually carries is stock (ONTs, switches, cable), so the picker offered
     * nothing at all. Now it offers all three, each marked with its kind:
     *
     *   asset  — by TYPE, "Switch · 4 on hand"; the value sent back is the type.
     *   serial — a serialised stock item, counted in in-stock units.
     *   stock  — a quantity item, counted as received minus consumed minus out.
     *
     * Items with nothing on the shelf are left out: recording a line the store
     * cannot cover only makes the desk refuse it later.
     */
    private function catalogue(int $tenantId): array
    {
        $assets = Database::fetchAll(
            "SELECT m.item_type AS asset_type, COUNT(*) AS on_hand
               FROM machines m
              WHERE m.tenant_id = ? AND m.inventory_class = 'asset'
                AND m.status = 'in_stock' AND TRIM(COALESCE(m.item_type, '')) <> ''
              GROUP BY m.item_type
              ORDER BY m.item_type ASC",
            [$tenantId]
        );
        $out = array_map(static fn (array $r): array => [
            'kind'       => 'asset',
            'asset_type' => (string)$r['asset_type'],
            'product_id' => null,
            'name'       => (string)$r['asset_type'],
            'sku'        => null,
            'unit'       => 'nos',
            'on_hand'    => (float)$r['on_hand'],
        ], $assets);

        $products = Database::fetchAll(
            'SELECT id, name, sku, unit, is_serialised FROM products
              WHERE tenant_id = ? AND is_active = 1 ORDER BY name ASC',
            [$tenantId]
        );
        foreach ($products as $p) {
            $serial = (int)($p['is_serialised'] ?? 0) === 1;
            $onHand = $serial
                ? (float)$this->serialUnitsInStock($tenantId, $p)
                : $this->onHand($tenantId, (int)$p['id']);
            if ($onHand <= 0) continue;
            $out[] = [
                'kind'       => $serial ? 'serial' : 'stock',
                'asset_type' => null,
                'product_id' => (int)$p['id'],
                'name'       => (string)$p['name'],
                'sku'        => $p['sku'] ?? null,
                'unit'       => (string)($p['unit'] ?? '') ?: ($serial ? 'nos' : ''),
                'on_hand'    => $onHand,
            ];
        }
        return $out;
    }

    /**
     * The in-stock serialised units that belong to a catalogue item.
     *
     * The same match the item's own edit uses (AdminProductsController): a unit
     * carries the item's code, or — for a unit loaded before item codes were
     * written — the item's name.
     */
    private const SERIAL_UNIT_MATCH = "m.tenant_id = ? AND m.inventory_class = 'stock' AND m.status = 'in_stock'
                 AND (m.item_code = ? OR ((m.item_code IS NULL OR m.item_code = '')
                      AND (LOWER(TRIM(m.name)) = ? OR LOWER(TRIM(m.item_type)) = ?)))";

    private function serialUnitParams(int $tenantId, array $product): array
    {
        $name = mb_strtolower(trim((string)($product['name'] ?? '')));
        return [$tenantId, (string)($product['sku'] ?? ''), $name, $name];
    }

    private function serialUnitsInStock(int $tenantId, array $product): int
    {
        $row = Database::fetch(
            'SELECT COUNT(*) AS c FROM machines m WHERE ' . self::SERIAL_UNIT_MATCH,
            $this->serialUnitParams($tenantId, $product)
        );
        return (int)($row['c'] ?? 0);
    }

    /**
     * Take {@param $quantity} in-stock units of a serialised stock item out of
     * inventory and return their ids — the stock twin of consumeAssets().
     */
    private function consumeSerialStock(int $tenantId, int $productId, int $quantity): array
    {
        if ($quantity < 1) throw new ShelfShortException('A serialised line needs a whole quantity of at least one');
        $product = Database::fetch(
            'SELECT id, name, sku FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$productId, $tenantId]
        );
        if (!$product) throw new ShelfShortException('That item is no longer in the catalogue');

        $units = Database::fetchAll(
            'SELECT m.id FROM machines m WHERE ' . self::SERIAL_UNIT_MATCH . '
              ORDER BY m.id ASC LIMIT ' . (int)$quantity,
            $this->serialUnitParams($tenantId, $product)
        );
        if (count($units) < $quantity) {
            throw new ShelfShortException(
                'Only ' . count($units) . ' "' . $product['name'] . '" in stock — cannot take ' . $quantity . ' out'
            );
        }
        $ids = array_map(static fn (array $u): int => (int)$u['id'], $units);
        Database::execute(
            'UPDATE machines SET status = ?, updated_at = NOW()
              WHERE tenant_id = ? AND id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')',
            array_merge(['issued', $tenantId], $ids)
        );
        return $ids;
    }

    private function rows(int $ticketId, int $tenantId): array
    {
        return Database::fetchAll(
            'SELECT m.*, p.name AS product_name, p.unit AS product_unit, p.sku AS product_sku,
                    e.name AS recorded_by_name, a.name AS approved_by_name
               FROM ticket_materials m
               LEFT JOIN products p ON p.id = m.product_id AND p.tenant_id = m.tenant_id
               LEFT JOIN employees e ON e.id = m.recorded_by AND e.tenant_id = m.tenant_id
               LEFT JOIN employees a ON a.id = m.approved_by AND a.tenant_id = m.tenant_id
              WHERE m.ticket_id = ? AND m.tenant_id = ?
              ORDER BY m.recorded_at ASC, m.id ASC',
            [$ticketId, $tenantId]
        );
    }

    private function one(int $id, int $ticketId, int $tenantId): array
    {
        $row = Database::fetch(
            'SELECT * FROM ticket_materials WHERE id = ? AND ticket_id = ? AND tenant_id = ? LIMIT 1',
            [$id, $ticketId, $tenantId]
        );
        if (!$row) Response::error('That material line is not on this ticket', 404);
        return $row;
    }

    private function hydrate(?array $row, int $tenantId): array
    {
        if (!$row) return [];
        $p = Database::fetch(
            'SELECT name, unit, sku FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [(int)$row['product_id'], $tenantId]
        ) ?: [];
        return array_merge($row, [
            'product_name' => $p['name'] ?? null,
            'product_unit' => $p['unit'] ?? null,
            'product_sku'  => $p['sku'] ?? null,
        ]);
    }

    /**
     * §5 — a technician may only see a ticket assigned to them, on this read as
     * on every other. Returns the ticket so callers can check its status.
     */
    private function assertTicketVisible(int $ticketId, int $tenantId, Request $request): array
    {
        $ticket = Database::fetch(
            'SELECT id, status, assigned_employee_id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$ticketId, $tenantId]
        );
        if (!$ticket) Response::error('Ticket not found', 404);

        $ownId = Mptv::scopeToOwnEmployee($request);
        // On the job means its lead or anyone on its team (migration 207).
        if ($ownId !== null && !Mptv::isOnTicket($ticket, $ownId)) {
            // 404 rather than 403, the way show() does: whether a ticket exists
            // is not something an unassigned technician needs to learn.
            Response::error('Ticket not found', 404);
        }
        return $ticket;
    }

    private function productName(int $productId, int $tenantId): string
    {
        $row = Database::fetch(
            'SELECT name FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$productId, $tenantId]
        );
        return (string)($row['name'] ?? 'That item');
    }

    private function quantity(mixed $raw): float
    {
        if (!is_numeric($raw)) Response::error('Quantity must be a number', 422);
        $quantity = round((float)$raw, 3);
        if ($quantity <= 0) Response::error('Quantity has to be more than zero', 422);
        if ($quantity > 99_999_999) Response::error('Quantity is beyond the supported limit', 422);
        return $quantity;
    }

    /** "200.000" reads as a measurement; "200" reads as an amount of wire. */
    private function trimZeros(float $value): string
    {
        return rtrim(rtrim(number_format($value, 3, '.', ''), '0'), '.') ?: '0';
    }

    private function format(array $row): array
    {
        return [
            'id'               => (int)$row['id'],
            'ticket_id'        => (int)$row['ticket_id'],
            'ticket_number'    => $row['ticket_number'] ?? null,
            // Only the desk's queue joins these — it lists lines across jobs.
            'ticket_title'     => $row['ticket_title'] ?? null,
            'ticket_subject'   => $row['ticket_subject'] ?? null,
            'product_id'       => isset($row['product_id']) && $row['product_id'] !== null ? (int)$row['product_id'] : null,
            'product_name'     => $row['product_name'] ?? null,
            'product_sku'      => $row['product_sku'] ?? null,
            // An asset line (migration 175) names a type, not a product. `item_name`
            // is what the panel prints for either kind without caring which it is.
            'item_kind'        => (string)($row['item_kind'] ?? 'stock'),
            'asset_type'       => $row['asset_type'] ?? null,
            'item_name'        => (string)($row['item_kind'] ?? 'stock') === 'asset'
                                    ? ($row['asset_type'] ?? 'Asset')
                                    : ($row['product_name'] ?? null),
            'quantity'         => (float)$row['quantity'],
            'uom'              => (string)($row['uom'] ?? ''),
            'status'           => (string)$row['status'],
            'recorded_by'      => isset($row['recorded_by']) && $row['recorded_by'] !== null ? (int)$row['recorded_by'] : null,
            'recorded_by_name' => $row['recorded_by_name'] ?? null,
            'recorded_at'      => $row['recorded_at'],
            'approved_by_name' => $row['approved_by_name'] ?? null,
            'approved_at'      => $row['approved_at'],
            'stock_issue_id'   => isset($row['stock_issue_id']) && $row['stock_issue_id'] !== null ? (int)$row['stock_issue_id'] : null,
            'reject_reason'    => $row['reject_reason'] ?? null,
            'notes'            => $row['notes'] ?? null,
        ];
    }

    /**
     * Take {@param $quantity} in-stock units of an asset type OUT of inventory by
     * marking them issued, and return the exact ids taken — assets are serial-
     * unique, so this is N distinct units, never a scalar decrement, and the ids
     * are what a reject uses to put those same units back. A shelf that cannot
     * cover the quantity raises, which approve() turns into a 409.
     */
    private function consumeAssets(int $tenantId, string $type, int $quantity): array
    {
        if ($type === '')     throw new ShelfShortException('This asset line has no type to take from stock');
        if ($quantity < 1)    throw new ShelfShortException('An asset line needs a whole quantity of at least one');

        // FOR UPDATE: two approvals of the same asset type at once must not
        // both pick — and both mark issued — the same physical units.
        $units = Database::fetchAll(
            "SELECT id FROM machines
              WHERE tenant_id = ? AND inventory_class = 'asset'
                AND status = 'in_stock' AND item_type = ?
              ORDER BY id ASC LIMIT " . (int)$quantity . " FOR UPDATE",
            [$tenantId, $type]
        );
        if (count($units) < $quantity) {
            throw new ShelfShortException(
                'Only ' . count($units) . ' "' . $type . '" in stock — cannot take ' . $quantity . ' out'
            );
        }

        $ids = array_map(static fn (array $u): int => (int)$u['id'], $units);
        Database::execute(
            'UPDATE machines SET status = ?, updated_at = NOW()
              WHERE tenant_id = ? AND id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')',
            array_merge(['issued', $tenantId], $ids)
        );
        return $ids;
    }

    /** Put the units an asset approval consumed back on the shelf, on a reject. */
    private function releaseAssets(int $tenantId, ?string $idsJson): void
    {
        $ids = $idsJson ? json_decode($idsJson, true) : [];
        if (!is_array($ids) || $ids === []) return;
        $ids = array_map('intval', $ids);
        Database::execute(
            "UPDATE machines SET status = 'in_stock', updated_at = NOW()
              WHERE tenant_id = ? AND status = 'issued'
                AND id IN (" . implode(',', array_fill(0, count($ids), '?')) . ')',
            array_merge([$tenantId], $ids)
        );
    }
}

/** Raised when the shelf cannot cover a fresh draw; turned into a 409 by approve(). */
class ShelfShortException extends \RuntimeException {}
