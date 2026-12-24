<?php
declare(strict_types=1);

/**
 * One queue for anything that needs a second person (database/003_foundation.sql,
 * approval_requests). A module asks for an approval with request(); the approver decides on the
 * Approvals list; on approve the module's own handler does the work, in the same transaction as
 * the decision, so an approved request can never be left undone (or done twice).
 *
 * Each kind names the permission an approver needs and the handler that carries it out. A module
 * adds its kind here (one line) and keeps the handler in its own controller.
 *
 * Rules: a non-owner requester can never decide their own request; a request is decided once. The owner may decide
 * (approve or reject) their own request of any kind (ownerSelfApproves(), 6 Dec 2026).
 */
final class Approvals
{
    /** kind => [label, permission to decide, handler [Class, staticMethod] called with the request row]. */
    /**
     * kind => [label, permission to decide, on-approve handler, on-reject handler?]. A handler gets
     * (Request $request, array $approvalRow) inside the decision's transaction; the row's `payload`
     * is already decoded. The ERP-standard kinds below are owned by their workstream
     * (docs/ERP-GAP-ANALYSIS.md §11), which writes the handler methods named here.
     */
    public const KINDS = [
        'advance_refund' => ['Advance refund', 'refunds.approve', [AdvanceController::class, 'onRefundApproved']],
        'stall_close'    => ['Stall close with a difference', 'stalls.manage', [StallController::class, 'onCloseApproved']],
        // ── ERP standard ──
        'po_approval'     => ['Purchase order above the limit', 'purchase.approve', [PurchaseController::class, 'onPoApproved'], [PurchaseController::class, 'onPoRejected']],
        'requisition'     => ['Purchase requisition', 'purchase.approve', [RequisitionController::class, 'onApproved'], [RequisitionController::class, 'onRejected']],
        'receipt_diff_writeoff' => ['Receipt shortage write-off above the limit', 'purchase.approve', [ReceiptDifferenceController::class, 'onWriteOffApproved'], [ReceiptDifferenceController::class, 'onWriteOffRejected']],
        'stock_count'     => ['Stock count difference above the limit', 'stock.approve', [StockCountController::class, 'onApproved'], [StockCountController::class, 'onRejected']],
        'credit_override' => ['Order beyond the credit limit', 'sales.credit_override', [CreditControl::class, 'onApproved'], [CreditControl::class, 'onRejected']],
        // A counter discount above the item's cap or the shop-wide ceiling (D-34): the supervisor decides, then the counter retries the same bill.
        'pos_discount'    => ['Counter discount above the limit', 'pos.discount', [PosController::class, 'onDiscountApproved'], [PosController::class, 'onDiscountRejected']],
        'goodwill_voucher' => ['Goodwill credit voucher above the limit', 'vouchers.manage', [VoucherController::class, 'onGoodwillApproved'], [VoucherController::class, 'onGoodwillRejected']],
        'dispatch_reversal' => ['In-transit dispatch reversal', 'sales.dispatch', [DispatchController::class, 'onReversalApproved'], [DispatchController::class, 'onReversalRejected']],
        'sales_discount'  => ['Sales order discount exception', 'sales.credit_override', [SalesOrderService::class, 'onDiscountApproved'], [SalesOrderService::class, 'onDiscountRejected']],
        'expense'           => ['Expense above the limit', 'expenses.approve', [ExpenseController::class, 'onApproved'], [ExpenseController::class, 'onRejected']],
        'invoice_write_off' => ['Invoice write-off above the limit', 'accounts.manage', [NoteController::class, 'onWriteOffApproved'], [NoteController::class, 'onWriteOffRejected']],
        'leave'           => ['Leave request', 'leave.approve', [LeaveController::class, 'onApproved'], [LeaveController::class, 'onRejected']],
        'salary_advance'  => ['Salary advance', 'payroll.manage', [PayrollController::class, 'onAdvanceApproved'], [PayrollController::class, 'onAdvanceRejected']],
        // FR-023: a stock transfer waits for approval when the `transfer_approval` rule is on.
        'transfer'        => ['Stock transfer', 'stock.approve', [TransferController::class, 'onApproved'], [TransferController::class, 'onRejected']],
        'transfer_loss'   => ['Transfer transit loss above the limit', 'stock.approve', [TransferController::class, 'onLossApproved'], [TransferController::class, 'onLossRejected']],
        'transfer_damage_writeoff' => ['Damaged-in-transit write-off above the limit', 'stock.approve', [TransferController::class, 'onDamageWriteOffApproved'], [TransferController::class, 'onDamageWriteOffRejected']],
        // A school production plan (and each revision of it): the approval counts stock, holds fabric and places the purchase.
        'production_plan' => ['School job card', 'production.approve', [ProductionPlanController::class, 'onApproved'], [ProductionPlanController::class, 'onRejected']],
        'wo_yield' => ['Work Card yield variance', 'production.approve', [WorkOrderController::class, 'onVarianceApproved'], [WorkOrderController::class, 'onVarianceRejected']],
        'wo_terms' => ['Work Card terms', 'production.approve', [WorkOrderController::class, 'onTermsApproved'], [WorkOrderController::class, 'onTermsRejected']],
    ];

    /** Open a request. Call inside the caller's transaction. Returns the new id. */
    public static function request(Request $request, string $kind, string $refType, int $refId, ?float $amount, string $reason, array $payload = [], ?int $locationId = null): int
    {
        if (!isset(self::KINDS[$kind])) throw new AppException("Unknown approval kind $kind", 500, 'server_error');
        if (Database::value("SELECT 1 FROM approval_requests WHERE kind = ? AND ref_type = ? AND ref_id = ? AND status = 'pending_approval'", [$kind, $refType, $refId])) {
            throw AppException::conflict('A request for this is already waiting for approval.');
        }
        $id = Database::insert('approval_requests', [
            'request_no'   => Sequence::next('approval'),
            'kind'         => $kind,
            'ref_type'     => $refType,
            'ref_id'       => $refId,
            'amount'       => $amount,
            'reason'       => $reason,
            'payload'      => $payload ? json_encode($payload, JSON_UNESCAPED_UNICODE) : null,
            'location_id'  => $locationId,
            'requested_by' => (int)$request->user['user_id'],
        ]);
        Audit::log($request, 'approval_requested', 'approval_requests', $id, null, ['kind' => $kind, 'ref' => "$refType#$refId", 'amount' => $amount]);
        return $id;
    }

    /** Whether the signed-in user (role = owner) may approve, decide, check or verify their own entries directly. */
    public static function ownerSelfApproves(array $user): bool
    {
        return ($user['role'] ?? '') === 'owner';
    }

    /**
     * May this user decide a request they asked for themselves? Only the owner, for any approval kind.
     * Everyone else keeps the two-person rule.
     */
    public static function mayApproveOwn(string $kind, array $user): bool
    {
        return self::ownerSelfApproves($user);
    }

    public static function decidableKinds(array $user): array
    {
        return array_keys(array_filter(self::KINDS, fn(array $kind) => Permission::can($user, $kind[1])));
    }

    /** Department assignment for the two routed staff processes, for queries using alias a. */
    public static function departmentScopeSql(array $user, array &$params): string
    {
        if (self::ownerSelfApproves($user)) return '';
        $params[] = (int)$user['user_id'];
        return " AND NOT EXISTS (
            SELECT 1 FROM staff ast
            JOIN approval_routes ar ON ar.department IN (ast.department, '*')
             AND ar.kind = CASE a.kind WHEN 'leave' THEN 'leave' WHEN 'salary_advance' THEN 'payroll' END
            WHERE ast.id = CASE a.kind
              WHEN 'leave' THEN COALESCE((SELECT staff_id FROM leave_requests WHERE id = a.ref_id),
                NULLIF(JSON_UNQUOTE(JSON_EXTRACT(a.payload, '$.staff_id')), 'null'))
              WHEN 'salary_advance' THEN COALESCE((SELECT staff_id FROM salary_advances WHERE id = a.ref_id),
                NULLIF(JSON_UNQUOTE(JSON_EXTRACT(a.payload, '$.staff_id')), 'null'))
            END
            GROUP BY ar.kind HAVING MAX(ar.user_id = ?) = 0
        )";
    }

    public static function departmentAllows(array $user, int $id): bool
    {
        $params = [$id];
        $scope = self::departmentScopeSql($user, $params);
        return $scope === '' || Database::value('SELECT 1 FROM approval_requests a WHERE a.id = ?' . $scope, $params) !== null;
    }

    /** Approve or reject. Runs the kind's handler on approve. Returns the decided row. */
    public static function decide(Request $request, int $id, bool $approve, ?string $note): array
    {
        return Database::transaction(function () use ($request, $id, $approve, $note) {
            $row = Database::fetch('SELECT * FROM approval_requests WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Approval request');
            if ($row['status'] !== 'pending_approval') throw AppException::invalidState('This request was already ' . str_replace('_', ' ', $row['status']) . '.');
            $kind = self::KINDS[$row['kind']] ?? null;
            if (!$kind) throw new AppException('Unknown approval kind', 500, 'server_error');
            Permission::assert($request, $kind[1]);
            $isSelf = (int)$row['requested_by'] === (int)$request->user['user_id'];
            if ($isSelf && !self::mayApproveOwn((string)$row['kind'], $request->user)) {
                throw AppException::forbidden('You asked for this, so someone else has to approve it.');
            }
            if ($row['location_id'] !== null) Scope::assert($request, (int)$row['location_id']);
            if (in_array($row['kind'], ['leave', 'salary_advance'], true) && !self::departmentAllows($request->user, $id)) {
                throw AppException::forbidden('Only the assigned department approvers can decide this request.');
            }
            Database::update('approval_requests', [
                'status' => $approve ? 'approved' : 'rejected', 'decided_by' => (int)$request->user['user_id'],
                'decided_at' => date('Y-m-d H:i:s'), 'decision_note' => $note,
            ], ['id' => $id]);
            $row['status'] = $approve ? 'approved' : 'rejected';
            $row['payload'] = $row['payload'] ? json_decode((string)$row['payload'], true) : [];
            if ($approve) call_user_func($kind[2], $request, $row);
            elseif (isset($kind[3])) call_user_func($kind[3], $request, $row);
            $auditNew = ['note' => $note];
            if ($isSelf && self::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, $approve ? 'approval_approved' : 'approval_rejected', 'approval_requests', $id, null, $auditNew);
            return $row;
        });
    }
}
