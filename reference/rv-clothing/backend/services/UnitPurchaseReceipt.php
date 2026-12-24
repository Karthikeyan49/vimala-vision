<?php
declare(strict_types=1);

/** Supplier deliveries issued at the unit, inside the posting or QC transaction. */
final class UnitPurchaseReceipt
{
    private const OPEN = "'released','fabric_issued','in_progress','part_received'";
    public const SUPPLIER_DOC_MSG = "Enter the supplier's bill or delivery challan no. and date. It goes on the job-work challan.";

    /** Supplier's bill no + date, or else its DC no + date. */
    public static function supplierDoc(array $head): ?array
    {
        $billNo = trim((string)($head['supplier_bill_no'] ?? $head['bill'] ?? ''));
        $billDate = trim((string)($head['supplier_bill_date'] ?? ''));
        if ($billNo !== '' && $billDate !== '') return ['no' => $billNo, 'date' => $billDate];
        $dcNo = trim((string)($head['dc_no'] ?? ''));
        $dcDate = trim((string)($head['dc_date'] ?? ''));
        if ($dcNo !== '' && $dcDate !== '') return ['no' => $dcNo, 'date' => $dcDate];
        return null;
    }

    /** Outside job workers need the supplier's bill or DC reference for the Rule 45 challan. */
    public static function requireSupplierDoc(int $unitLocationId, array $head): ?array
    {
        if (JobworkChallan::party($unitLocationId) === null) return null;
        $doc = self::supplierDoc($head);
        if ($doc === null) {
            throw AppException::validation([
                'supplier_bill_no' => self::SUPPLIER_DOC_MSG,
                'supplier_bill_date' => self::SUPPLIER_DOC_MSG,
                'dc_no' => self::SUPPLIER_DOC_MSG,
                'dc_date' => self::SUPPLIER_DOC_MSG,
            ]);
        }
        return $doc;
    }

    public static function cards(Request $request): void
    {
        $location = (int)$request->query('location_id', 0);
        if (!$location) throw AppException::validation(['location_id' => 'Choose the receiving unit.']);
        Scope::assert($request, $location);
        $where = 'WHERE w.unit_location_id = ? AND w.status IN (' . self::OPEN . ')';
        $params = [$location];
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (w.wo_no LIKE ? OR i.name LIKE ?)';
            array_push($params, "%$search%", "%$search%");
        }
        [$rows, $page] = ListQuery::run($request, 'w.id, w.wo_no, i.name AS style_name',
            "FROM work_orders w JOIN items i ON i.id = w.output_item_id $where", $params, ['wo_no' => 'w.wo_no'], 'wo_no', 'desc');
        Response::paginated($rows, $page);
    }

    public static function lockCard(?int $id, int $unit, bool $finishingQc = false): array
    {
        // A card can finish its planned sizes while QC is pending. It still owns that material until close.
        $statuses = self::OPEN . ($finishingQc ? ",'completed'" : '');
        $card = $id ? Database::fetch("SELECT * FROM work_orders WHERE id = ? AND unit_location_id = ? AND status IN ($statuses) FOR UPDATE", [$id, $unit]) : null;
        if (!$card) throw AppException::validation(['work_order_id' => 'Choose a released, open work card at this unit.']);
        return $card;
    }

    public static function checkMaterial(array $card, array $variant, ?array $poLine, int $index): void
    {
        $key = "lines.$index.variant_id";
        if (!in_array($variant['item_type'], ['fabric', 'accessory'], true)) {
            throw AppException::validation(['lines' => 'Only fabric and trims can be received at a unit.']);
        }
        if ($variant['item_type'] === 'fabric' && ($card['issue_kind'] !== 'fabric' || (int)$card['fabric_variant_id'] !== (int)$variant['id'])) {
            $msg = 'Choose a work card that uses this fabric.';
            throw AppException::validation(['work_order_id' => $msg, $key => $msg]);
        }
        if (!empty($poLine['plan_fabric_id']) && (int)$card['plan_id'] !== (int)Database::value('SELECT plan_id FROM plan_fabrics WHERE id = ?', [(int)$poLine['plan_fabric_id']])) {
            throw AppException::validation(['work_order_id' => 'Choose a work card from the purchase order’s school job card.']);
        }
    }

    public static function requireQcDone(int $cardId): void
    {
        if (Database::value("SELECT 1 FROM goods_receipts WHERE work_order_id = ? AND status = 'pending_qc' LIMIT 1", [$cardId])) {
            throw AppException::businessRule('Finish QC on the purchase receipt for this work card first.');
        }
    }

    /** Lock the planning stock before the receipt changes stock at the unit, in the same order as a normal issue. */
    public static function lockReservedStock(array $card): void
    {
        $source = (int)$card['fabric_source_location_id'];
        $variants = Database::fetchColumn('SELECT variant_id FROM wo_reservations WHERE wo_id = ? AND location_id = ? AND open_qty > 0 ORDER BY variant_id', [(int)$card['id'], $source]);
        foreach ($variants as $vid) WoReservations::lockStock((int)$vid, $source);
    }

    /** The caller posts accepted stock to preparation first. Each pair then assigns that exact lot to the card. */
    public static function issue(Request $request, array $card, array $grn, string $date, array $lines): ?int
    {
        if (!$lines) return null;
        $id = (int)$card['id'];
        $unit = (int)$card['unit_location_id'];
        $source = (int)$card['fabric_source_location_id'];
        $uid = (int)$request->user['user_id'];
        $grnId = (int)$grn['id'];
        $grnNo = (string)$grn['grn_no'];
        $issued = [];
        $challanLines = [];
        $hasFabric = false;
        $reference = "From supplier receipt $grnNo";
        $movedAt = date('Y-m-d H:i:s');
        WoTrims::snapshot($id, (int)$card['output_item_id']);
        foreach ($lines as $line) {
            $vid = (int)$line['variant_id'];
            $qty = (float)$line['qty_accepted'];
            $lot = (string)$line['lot_no'];
            $rate = (float)$line['rate'];
            $grnLineId = isset($line['id']) ? (int)$line['id'] : null;
            $taxRate = array_key_exists('tax_rate', $line) && $line['tax_rate'] !== null ? (float)$line['tax_rate'] : null;
            // This delivery fills the same requirement as material already reserved at the planned source.
            WoReservations::consume($id, $vid, $source, $qty);
            if ($line['item_type'] === 'accessory') {
                WoTrims::recordIssue($card, $vid, $unit, $qty, [[$lot, $qty]], $rate, $date, $uid, $reference, $movedAt);
                $challanLines[] = ['variant_id' => $vid, 'qty' => $qty, 'wo_issue_id' => null, 'grn_line_id' => $grnLineId, 'rate' => $rate, 'tax_rate' => $taxRate];
            } else {
                $hasFabric = true;
                $issue = Database::insert('wo_issues', [
                    'issue_no' => Sequence::next('wo_issue'), 'wo_id' => $id, 'variant_id' => $vid, 'kind' => 'fabric',
                    'lot_no' => $lot, 'from_location_id' => $unit, 'metres' => $qty, 'issue_date' => $date,
                    'challan' => $reference, 'created_by' => $uid,
                ]);
                Stock::move($vid, $unit, $lot, -$qty, 'wo_issue', 'wo_issue', $issue, $id, $uid, 'preparation', $reference, $rate, false, $movedAt);
                Stock::move($vid, $unit, $lot, $qty, 'wo_issue', 'wo_issue', $issue, $id, $uid, 'on_hand', $reference, $rate, false, $movedAt);
                $challanLines[] = ['variant_id' => $vid, 'qty' => $qty, 'wo_issue_id' => $issue, 'grn_line_id' => $grnLineId, 'rate' => $rate, 'tax_rate' => $taxRate];
            }
            $issued[] = ['variant_id' => $vid, 'lot_no' => $lot, 'qty' => $qty];
        }
        $challanId = null;
        if (JobworkChallan::party($unit) !== null) {
            $doc = self::supplierDoc($grn);
            $challanId = JobworkChallan::create($request, $card, $challanLines, (string)$grn['receipt_date'], 'job_work', null, [
                'supplier_id' => (int)$grn['supplier_id'],
                'grn_id' => $grnId,
                'grn_no' => $grnNo,
                'supplier_doc_no' => $doc['no'] ?? null,
                'supplier_doc_date' => $doc['date'] ?? null,
            ]);
        }
        Database::execute("UPDATE work_orders SET status = IF(? AND status = 'released', 'fabric_issued', status), first_issued_on = COALESCE(first_issued_on, ?), version = version + 1 WHERE id = ?", [$hasFabric ? 1 : 0, $date, $id]);
        if (!empty($card['plan_id'])) ProductionPlans::refreshHolds((int)$card['plan_id']);
        Audit::log($request, 'wo_material_received_from_supplier', 'work_orders', $id, null, ['grn_no' => $grnNo, 'challan_id' => $challanId, 'lines' => $issued]);
        return $challanId;
    }
}
