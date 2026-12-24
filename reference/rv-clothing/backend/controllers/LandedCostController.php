<?php
declare(strict_types=1);

/**
 * PU-j Landed cost — freight, loading, transport or any other cost of getting goods in, spread over the
 * accepted lines of a goods receipt by value (quantity × rate) or by quantity. Each share is written as a
 * `stock_cost_adjustments` row (source `landed_cost`), which the stock valuation adds to the item's cost.
 * Deleting a landed cost takes its shares back out.
 */
class LandedCostController
{
    // GET /goods-receipts/{id}/landed-costs
    public function index(Request $request): void
    {
        $this->grn((int)$request->param('id'), $request);
        Response::success(self::forGrn((int)$request->param('id')));
    }

    // GET /goods-receipts/{id}/landed-costs/preview?amount=&basis=value|qty — how an amount would be spread.
    public function preview(Request $request): void
    {
        $id = (int)$request->param('id');
        $this->grn($id, $request);
        $amount = (float)$request->query('amount', 0);
        $mixedUom = self::hasMixedUoms($id);
        $basis = (string)$request->query('basis', 'value') === 'qty' ? 'qty' : 'value';
        $effBasis = ($mixedUom && $basis === 'qty') ? 'value' : $basis;
        if ($amount <= 0) Response::success(['basis' => $effBasis, 'mixed_uom' => $mixedUom, 'amount' => 0.0, 'lines' => self::allocate($id, 0.0, $effBasis, false)]);
        Response::success(['basis' => $effBasis, 'mixed_uom' => $mixedUom, 'amount' => round($amount, 2), 'lines' => self::allocate($id, round($amount, 2), $effBasis, false)]);
    }

    /**
     * POST /goods-receipts/{id}/landed-costs  (Idempotency-Key required)
     * { description, amount, basis?: value|qty, supplier_id?, bill_ref?, supplier_bill_id?, expense_id?, lc_date? }
     */
    public function store(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $desc = $in->str('description', true, 160, 'What the cost is for');
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $basis = $in->enum('basis', ['value', 'qty'], false, 'value');
        $supplier = $in->int('supplier_id', false, 1);
        $ref = $in->str('bill_ref', false, 60);
        $billId = $in->int('supplier_bill_id', false, 1);
        $expenseId = $in->int('expense_id', false, 1);
        $date = $in->date('lc_date', false, 'Date') ?? date('Y-m-d');
        $in->done();
        Idempotency::run($request, 'landed_costs.create', function () use ($request, $id, $desc, $amount, $basis, $supplier, $ref, $billId, $expenseId, $date) {
            $g = Database::fetch('SELECT * FROM goods_receipts WHERE id = ? FOR UPDATE', [$id]);
            if (!$g) throw AppException::notFound('Goods receipt');
            Scope::assert($request, (int)$g['location_id']);
            if ($g['status'] === 'cancelled') throw AppException::invalidState('This goods receipt was cancelled.');
            if ($supplier !== null && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$supplier])) throw AppException::validation(['supplier_id' => 'Contact not found']);
            if ($billId !== null) {
                $sb = Database::fetch("SELECT id, bill_no, supplier_id FROM supplier_bills WHERE id = ? AND status <> 'cancelled'", [$billId]);
                if (!$sb) throw AppException::validation(['supplier_bill_id' => 'Choose a non-cancelled supplier bill']);
                $ref ??= $sb['bill_no'];
                $supplier ??= (int)$sb['supplier_id'];
            }
            if ($expenseId !== null && !Database::value("SELECT 1 FROM expenses WHERE id = ? AND status <> 'cancelled'", [$expenseId])) {
                throw AppException::validation(['expense_id' => 'Choose a non-cancelled expense voucher']);
            }
            if ($basis === 'qty' && self::hasMixedUoms($id)) {
                throw AppException::validation(['basis' => 'This receipt mixes different units of measure (e.g. metres and pieces); spread landed cost by value instead.']);
            }
            if ($billId !== null && Database::value('SELECT 1 FROM landed_costs WHERE grn_id = ? AND supplier_bill_id = ?', [$id, $billId])) throw AppException::conflict('That bill is already in the cost of this receipt.');
            $alloc = self::add($request, $id, $desc, $amount, $basis, ['supplier_id' => $supplier, 'bill_ref' => $ref, 'supplier_bill_id' => $billId, 'expense_id' => $expenseId], $date);
            return [PurchaseController::loadGrn($id), 'Landed cost of ₹' . number_format($amount, 2) . ' spread over ' . count($alloc) . ' line' . (count($alloc) === 1 ? '' : 's'), 201];
        }, true);
    }

    /** Spread a cost over a receipt's accepted lines and put the shares in the stock cost. Call in a transaction. */
    public static function add(Request $request, int $grnId, string $desc, float $amount, string $basis, array $refs, string $date): array
    {
        $g = Database::fetch('SELECT id, location_id FROM goods_receipts WHERE id = ?', [$grnId]);
        $alloc = self::allocate($grnId, $amount, $basis, true);
        $lcId = Database::insert('landed_costs', $refs + ['lc_no' => Sequence::next('landed_cost'), 'grn_id' => $grnId, 'description' => mb_substr($desc, 0, 160), 'amount' => $amount, 'basis' => $basis, 'lc_date' => $date, 'created_by' => (int)$request->user['user_id']]);
        foreach ($alloc as $a) {
            Database::insert('landed_cost_lines', ['landed_cost_id' => $lcId, 'grn_line_id' => $a['grn_line_id'], 'variant_id' => $a['variant_id'], 'lot_no' => $a['lot_no'], 'qty_basis' => $a['qty_basis'], 'amount' => $a['amount']]);
            Database::insert('stock_cost_adjustments', ['variant_id' => $a['variant_id'], 'location_id' => (int)$g['location_id'], 'lot_no' => $a['lot_no'], 'source_type' => 'landed_cost', 'source_id' => $lcId,
                'qty_basis' => $a['qty_basis'], 'amount' => $a['amount'], 'adj_date' => $date, 'created_by' => (int)$request->user['user_id']]);
        }
        Audit::log($request, 'landed_cost_added', 'landed_costs', $lcId, null, ['grn_id' => $grnId, 'amount' => $amount, 'basis' => $basis, 'lines' => count($alloc)] + $refs);
        return $alloc;
    }

    // DELETE /landed-costs/{id} — removes the cost and its shares in the stock cost (blocked once received stock has been consumed/moved).
    public function destroy(Request $request): void
    {
        $id = (int)$request->param('id');
        $grn = Database::transaction(function () use ($request, $id) {
            $lc = Database::fetch('SELECT * FROM landed_costs WHERE id = ? FOR UPDATE', [$id]);
            if (!$lc) throw AppException::notFound('Landed cost');
            $g = Database::fetch('SELECT id, location_id FROM goods_receipts WHERE id = ?', [(int)$lc['grn_id']]);
            Scope::assert($request, (int)$g['location_id']);
            // GA2-14: prevent retroactive valuation corruption if any affected line's stock was already sold/issued/transferred/returned.
            $lcLines = Database::fetchAll('SELECT variant_id, lot_no, qty_basis FROM landed_cost_lines WHERE landed_cost_id = ?', [$id]);
            foreach ($lcLines as $ll) {
                $have = Stock::bucket((int)$ll['variant_id'], (int)$g['location_id'], (string)$ll['lot_no'], 'on_hand')
                    + Stock::bucket((int)$ll['variant_id'], (int)$g['location_id'], (string)$ll['lot_no'], 'preparation');
                if ($have + 0.0005 < (float)$ll['qty_basis']) {
                    $v = Stock::variant((int)$ll['variant_id']);
                    throw AppException::invalidState("Cannot remove {$lc['lc_no']}: stock from {$v['label']} has already been sold, issued, transferred or returned.");
                }
            }
            Database::execute("DELETE FROM stock_cost_adjustments WHERE source_type = 'landed_cost' AND source_id = ?", [$id]);
            Database::execute('DELETE FROM landed_cost_lines WHERE landed_cost_id = ?', [$id]);
            Database::execute('DELETE FROM landed_costs WHERE id = ?', [$id]);
            Audit::log($request, 'landed_cost_removed', 'landed_costs', $id, ['lc_no' => $lc['lc_no'], 'amount' => $lc['amount']], null);
            return PurchaseController::loadGrn((int)$lc['grn_id']);
        });
        Response::success($grn, 'Landed cost removed');
    }

    /** The landed costs of a receipt with their shares, for the receipt's detail. */
    public static function forGrn(int $grnId): array
    {
        $rows = Database::fetchAll(
            'SELECT lc.*, p.name AS supplier_name, u.name AS created_by_name, sb.bill_no AS supplier_bill_no, ex.exp_no AS expense_no
               FROM landed_costs lc
               LEFT JOIN parties p ON p.id = lc.supplier_id
               LEFT JOIN users u ON u.user_id = lc.created_by
               LEFT JOIN supplier_bills sb ON sb.id = lc.supplier_bill_id
               LEFT JOIN expenses ex ON ex.id = lc.expense_id
              WHERE lc.grn_id = ? ORDER BY lc.id', [$grnId]
        );
        foreach ($rows as &$r) {
            $r['lines'] = Cast::rows(Database::fetchAll(
                'SELECT l.grn_line_id, l.variant_id, l.lot_no, l.qty_basis, l.amount, ' . Stock::LABEL_SQL . ' AS label FROM landed_cost_lines l JOIN item_variants v ON v.id = l.variant_id JOIN items i ON i.id = v.item_id
                  WHERE l.landed_cost_id = ? ORDER BY l.id', [(int)$r['id']]
            ), ['qty_basis', 'amount'], [], ['grn_line_id', 'variant_id']);
        }
        unset($r);
        return Cast::rows($rows, ['amount'], [], ['id', 'grn_id', 'supplier_id', 'supplier_bill_id', 'expense_id']);
    }

    public static function hasMixedUoms(int $grnId): bool
    {
        return (int)Database::value(
            'SELECT COUNT(DISTINCT i.uom) FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id
              WHERE gl.grn_id = ? AND gl.qty_accepted > 0',
            [$grnId]
        ) > 1;
    }

    /**
     * Spread $amount over the accepted lines; the last line takes the paise left over.
     * @return array<int,array{grn_line_id:int, variant_id:int, lot_no:string, label:string, qty_basis:float, base:float, amount:float}>
     */
    public static function allocate(int $grnId, float $amount, string $basis, bool $strict): array
    {
        $lines = Database::fetchAll(
            'SELECT gl.id, gl.variant_id, gl.lot_no, gl.qty_accepted, gl.rate, ' . Stock::LABEL_SQL . ' AS label FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id
              WHERE gl.grn_id = ? AND gl.qty_accepted > 0 ORDER BY gl.id', [$grnId]
        );
        if (!$lines) {
            if ($strict) throw AppException::businessRule('Nothing has been accepted on this receipt yet, so there is no stock to add the cost to. Finish QC first.');
            return [];
        }
        $weights = [];
        foreach ($lines as $l) $weights[] = $basis === 'qty' ? (float)$l['qty_accepted'] : (float)$l['qty_accepted'] * (float)$l['rate'];
        $total = array_sum($weights);
        if ($total <= 0) {
            // Free goods have no value to follow: fall back to quantity.
            $weights = array_map(fn($l) => (float)$l['qty_accepted'], $lines);
            $total = array_sum($weights);
        }
        $out = [];
        $given = 0.0;
        foreach ($lines as $i => $l) {
            $share = $i === count($lines) - 1 ? round($amount - $given, 2) : round($amount * $weights[$i] / $total, 2);
            $given += $share;
            $out[] = ['grn_line_id' => (int)$l['id'], 'variant_id' => (int)$l['variant_id'], 'lot_no' => (string)$l['lot_no'], 'label' => $l['label'],
                'qty_basis' => (float)$l['qty_accepted'], 'base' => round($weights[$i], 2), 'amount' => $share,
                'per_unit' => (float)$l['qty_accepted'] > 0 ? round($share / (float)$l['qty_accepted'], 4) : 0.0];
        }
        return $out;
    }

    private function grn(int $id, Request $request): array
    {
        $g = Database::fetch('SELECT id, location_id FROM goods_receipts WHERE id = ?', [$id]);
        if (!$g) throw AppException::notFound('Goods receipt');
        Scope::assert($request, (int)$g['location_id']);
        return $g;
    }
}
