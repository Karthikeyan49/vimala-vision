<?php
declare(strict_types=1);

/**
 * Supplier bill against the physical receipt (developer brief v2 I3; PUR-02, PUR-03; database/025_inventory_v2.sql).
 *
 * The bill says 100, 95 were counted: the 95 go into stock where they were received, and the 5 wait as a
 * **shortage** "awaiting supplier" — never added to stock, never forgotten. More counted than billed (or an item
 * not on the bill at all) is an **excess** / **wrong item**. Each difference stays open until it is resolved:
 *
 *   supplier_sent  the supplier delivered it (a later receipt, named)
 *   debit_note     charged back to the supplier (a purchase return / debit note, named)
 *   written_off    given up, with a reason
 *   accepted       an excess or wrong item kept (the supplier bills it later)
 *
 *   GET  /receipt-differences?status=open|resolved|all&supplier_id=&location_id=&search=
 *   POST /receipt-differences/{id}/resolve { action, note?, ref_grn_id?, ref_return_id? }
 */
class ReceiptDifferenceController
{
    private const SORT = ['date' => 'd.created_at', 'supplier' => 's.name', 'qty' => 'd.qty', 'value' => 'value'];
    private const ACTIONS = ['supplier_sent', 'debit_note', 'written_off', 'accepted'];

    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE g.status <> \'cancelled\'';
        $status = (string)$request->query('status', 'open');
        if ($status === 'open') $where .= " AND d.status IN ('awaiting', 'pending_approval')";
        if ($status === 'resolved') $where .= " AND d.status NOT IN ('awaiting', 'pending_approval')";
        if ($sid = (int)$request->query('supplier_id', 0)) { $where .= ' AND d.supplier_id = ?'; $params[] = $sid; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND d.location_id = ?'; $params[] = $loc; }
        if ($g = (int)$request->query('grn_id', 0)) { $where .= ' AND d.grn_id = ?'; $params[] = $g; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (g.grn_no LIKE ? OR g.supplier_bill_no LIKE ? OR s.name LIKE ? OR i.name LIKE ? OR v.variant_sku LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'd.location_id', $params);
        [$rows, $pg] = ListQuery::run($request, self::SELECT, self::FROM . $where, $params, self::SORT, 'date', 'desc');
        $cp = [];
        $c = Database::fetch("SELECT COALESCE(SUM(d.status IN ('awaiting','pending_approval')),0) AS open,
                COALESCE(SUM(d.status = 'pending_approval'),0) AS pending_approval,
                COALESCE(SUM(d.status NOT IN ('awaiting','pending_approval')),0) AS resolved,
                COALESCE(SUM(IF(d.status IN ('awaiting','pending_approval') AND d.kind = 'shortage', d.qty * d.rate, 0)),0) AS short_value
              FROM receipt_differences d JOIN goods_receipts g ON g.id = d.grn_id WHERE g.status <> 'cancelled'" . Scope::sql($request->user, 'd.location_id', $cp), $cp);
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => [
            'counts' => ['open' => (int)$c['open'], 'pending_approval' => (int)$c['pending_approval'], 'resolved' => (int)$c['resolved']],
            'open_shortage_value' => round((float)$c['short_value'], 2),
            'writeoff_approval_threshold' => max(0.0, Settings::num('stock_writeoff_approval_value', 2500.0)),
        ]]);
    }

    public function resolve(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $action = $in->enum('action', self::ACTIONS, true, null, 'How it was settled');
        $note = $in->str('note', false, 255, 'Note');
        $refGrn = $in->int('ref_grn_id', false, 1);
        $refReturn = $in->int('ref_return_id', false, 1);
        $refDn = $in->int('ref_debit_note_id', false, 1);
        $raiseDn = $in->bool('raise_debit_note');
        $part = $in->num('qty', false, 0.001, 9999999, 'Pieces settled');
        $in->done();
        Idempotency::run($request, 'receipt_differences.resolve', function () use ($request, $id, $action, $note, $refGrn, $refReturn, $refDn, $raiseDn, $part) {
            $d = Database::fetch('SELECT * FROM receipt_differences WHERE id = ? FOR UPDATE', [$id]);
            if (!$d) throw AppException::notFound('Receipt difference');
            Scope::assert($request, (int)$d['location_id']);
            if ($d['status'] !== 'awaiting') throw AppException::invalidState('This difference is already ' . str_replace('_', ' ', $d['status']) . '.');
            if ($action === 'supplier_sent' && $part === null && $refGrn) {
                // What that receipt brought beyond the order's own pieces is what was sent for this shortage.
                $came = (float)Database::value('SELECT COALESCE(SUM(qty_received), 0) FROM goods_receipt_lines WHERE grn_id = ? AND variant_id = ?', [$refGrn, (int)$d['variant_id']]);
                if ($came > 0 && $came + 0.0005 < (float)$d['qty']) $part = $came;
            }
            if ($part !== null && $part + 0.0005 < (float)$d['qty']) {
                // Only some are settled: the rest stays open on its own line.
                $rest = $d;
                unset($rest['id'], $rest['created_at'], $rest['resolved_by'], $rest['resolved_at'], $rest['approval_id']);
                $rest['qty'] = round((float)$d['qty'] - $part, 3);
                Database::insert('receipt_differences', $rest);
                Database::execute('UPDATE receipt_differences SET qty = ? WHERE id = ?', [$part, $id]);
                $d['qty'] = $part;
            } elseif ($part !== null && $part > (float)$d['qty'] + 0.0005) throw AppException::validation(['qty' => 'Only ' . Stock::fmt((float)$d['qty']) . ' are open']);
            if ($action === 'accepted' && $d['kind'] === 'shortage') throw AppException::validation(['action' => 'A shortage is sent, charged back or written off — not kept']);
            if ($action === 'written_off' && $note === null) throw AppException::validation(['note' => 'Say why it is written off']);
            if ($action === 'supplier_sent') {
                if (!$refGrn) throw AppException::validation(['ref_grn_id' => 'Link the follow-up goods receipt where the supplier sent the missing goods']);
                if ($refGrn === (int)$d['grn_id']) throw AppException::validation(['ref_grn_id' => 'Choose a follow-up goods receipt, not the original receipt']);
                $g = Database::fetch('SELECT supplier_id, status FROM goods_receipts WHERE id = ?', [$refGrn]);
                if (!$g || $g['status'] === 'cancelled' || (int)$g['supplier_id'] !== (int)$d['supplier_id']) {
                    throw AppException::validation(['ref_grn_id' => 'Choose a non-cancelled receipt from the same supplier']);
                }
                if (!Database::value('SELECT 1 FROM goods_receipt_lines WHERE grn_id = ? AND variant_id = ? AND qty_received > 0 LIMIT 1', [$refGrn, (int)$d['variant_id']])) {
                    throw AppException::validation(['ref_grn_id' => 'That follow-up receipt does not contain this item']);
                }
            }
            $linkedDnId = null;
            if ($action === 'debit_note') {
                if (!$raiseDn && !$refDn && !$refReturn) {
                    throw AppException::validation(['ref_debit_note_id' => 'Link a debit note or purchase return, or choose to raise a debit note now']);
                }
                if ($refDn) {
                    $dnRow = Database::fetch("SELECT id, supplier_id, status FROM debit_notes WHERE id = ? AND status <> 'cancelled'", [$refDn]);
                    if (!$dnRow || (int)$dnRow['supplier_id'] !== (int)$d['supplier_id']) {
                        throw AppException::validation(['ref_debit_note_id' => 'Choose a non-cancelled debit note for the same supplier']);
                    }
                    $linkedDnId = (int)$dnRow['id'];
                }
                if ($refReturn) {
                    $prRow = Database::fetch("SELECT id, supplier_id, debit_note_id, status FROM purchase_returns WHERE id = ? AND status <> 'cancelled'", [$refReturn]);
                    if (!$prRow || (int)$prRow['supplier_id'] !== (int)$d['supplier_id']) {
                        throw AppException::validation(['ref_return_id' => 'Choose a purchase return to the same supplier']);
                    }
                    if ($linkedDnId === null && $prRow['debit_note_id'] !== null) {
                        $linkedDnId = (int)$prRow['debit_note_id'];
                    }
                }
                if ($raiseDn && $linkedDnId === null) {
                    $linkedDnId = DebitNoteController::createForDifference($request, $d, $note) ?: null;
                    if ($linkedDnId === null) $note = trim(($note ? $note . ' · ' : '') . 'Not on the supplier\'s bill, so nothing to charge back');
                }
            }
            if ($action === 'written_off') {
                $val = round((float)$d['qty'] * (float)$d['rate'], 2);
                $limit = max(0.0, Settings::num('stock_writeoff_approval_value', 2500.0));
                if ($limit > 0 && $val > $limit + 0.004) {
                    $grnNo = (string)Database::value('SELECT grn_no FROM goods_receipts WHERE id = ?', [(int)$d['grn_id']]);
                    $label = Stock::variant((int)$d['variant_id'])['label'];
                    $aid = Approvals::request(
                        $request,
                        'receipt_diff_writeoff',
                        'receipt_difference',
                        $id,
                        $val,
                        "Write off {$d['kind']} on {$grnNo} ({$label}, ₹" . number_format($val, 2) . "): {$note}",
                        ['grn_no' => $grnNo, 'note' => $note],
                        (int)$d['location_id']
                    );
                    Database::update('receipt_differences', [
                        'status' => 'pending_approval',
                        'resolution_note' => $note,
                        'approval_id' => $aid,
                    ], ['id' => $id]);
                    Audit::log($request, 'receipt_difference_writeoff_requested', 'receipt_differences', $id, ['status' => 'awaiting'], ['status' => 'pending_approval', 'value' => $val, 'approval_id' => $aid, 'note' => $note]);
                    return [self::one($id), 'Write-off of ₹' . number_format($val, 2) . ' exceeds ₹' . number_format($limit, 2) . ' and was sent for approval', 200];
                }
            }
            Database::update('receipt_differences', [
                'status' => $action,
                'resolution_note' => $note,
                'ref_grn_id' => $action === 'supplier_sent' ? $refGrn : null,
                'ref_return_id' => $action === 'debit_note' ? $refReturn : null,
                'ref_debit_note_id' => $action === 'debit_note' ? $linkedDnId : null,
                'resolved_by' => (int)$request->user['user_id'],
                'resolved_at' => date('Y-m-d H:i:s'),
            ], ['id' => $id]);
            Audit::log($request, 'receipt_difference_resolved', 'receipt_differences', $id, ['status' => 'awaiting'], ['status' => $action, 'note' => $note, 'ref_grn_id' => $action === 'supplier_sent' ? $refGrn : null, 'ref_debit_note_id' => $linkedDnId]);
            return [self::one($id), 'Difference settled', 200];
        }, true);
    }

    /** Approvals handler: shortage write-off approved (D-13 / GA2-12). */
    public static function onWriteOffApproved(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $d = Database::fetch('SELECT * FROM receipt_differences WHERE id = ? FOR UPDATE', [$id]);
        if (!$d || $d['status'] !== 'pending_approval') return;
        Database::update('receipt_differences', [
            'status' => 'written_off',
            'resolved_by' => (int)$request->user['user_id'],
            'resolved_at' => date('Y-m-d H:i:s'),
        ], ['id' => $id]);
        Audit::log($request, 'receipt_difference_writeoff_approved', 'receipt_differences', $id, ['status' => 'pending_approval'], ['status' => 'written_off', 'approval_id' => (int)$row['id']]);
    }

    /** Approvals handler: shortage write-off rejected — returns to awaiting (D-13 / GA2-12). */
    public static function onWriteOffRejected(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $d = Database::fetch('SELECT * FROM receipt_differences WHERE id = ? FOR UPDATE', [$id]);
        if (!$d || $d['status'] !== 'pending_approval') return;
        $note = trim((string)(Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$row['id']]) ?? ''));
        $base = trim((string)($d['resolution_note'] ?? ''));
        $nextNote = $note !== '' ? mb_substr(trim(($base !== '' ? $base . ' · ' : '') . 'Write-off rejected: ' . $note), 0, 255) : $d['resolution_note'];
        Database::update('receipt_differences', [
            'status' => 'awaiting',
            'approval_id' => null,
            'resolution_note' => $nextNote,
        ], ['id' => $id]);
        Audit::log($request, 'receipt_difference_writeoff_rejected', 'receipt_differences', $id, ['status' => 'pending_approval'], ['status' => 'awaiting', 'note' => $note]);
    }

    /** The differences of one receipt, for its drawer. */
    public static function forGrn(int $grnId): array
    {
        return self::cast(Database::fetchAll('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE d.grn_id = ? ORDER BY d.id', [$grnId]));
    }

    private static function one(int $id): array
    {
        return self::cast([Database::fetch('SELECT ' . self::SELECT . ' ' . self::FROM . ' WHERE d.id = ?', [$id])])[0];
    }

    private const SELECT = "d.*, g.grn_no, g.receipt_date, g.supplier_bill_no, s.name AS supplier_name, l.name AS location_name, i.uom, ru.name AS resolved_by_name,
        rg.grn_no AS ref_grn_no, pr.return_no AS ref_return_no, dn.dn_no AS ref_dn_no, ROUND(d.qty * d.rate, 2) AS value, " . Stock::LABEL_SQL . " AS label,
        gl.qty_billed, gl.qty_received";

    private const FROM = 'FROM receipt_differences d JOIN goods_receipts g ON g.id = d.grn_id JOIN parties s ON s.id = d.supplier_id JOIN locations l ON l.id = d.location_id
        JOIN item_variants v ON v.id = d.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN goods_receipt_lines gl ON gl.id = d.grn_line_id
        LEFT JOIN users ru ON ru.user_id = d.resolved_by LEFT JOIN goods_receipts rg ON rg.id = d.ref_grn_id LEFT JOIN purchase_returns pr ON pr.id = d.ref_return_id
        LEFT JOIN debit_notes dn ON dn.id = d.ref_debit_note_id';

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, ['qty', 'rate', 'value', 'qty_billed', 'qty_received'], [],
            ['grn_id', 'grn_line_id', 'supplier_id', 'location_id', 'variant_id', 'ref_grn_id', 'ref_return_id', 'ref_debit_note_id', 'approval_id', 'resolved_by', 'created_by']);
    }
}
