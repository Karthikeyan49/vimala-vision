<?php
declare(strict_types=1);

final class PreparationStock
{
    /** The remaining lots and piece identities covered by a checked label job. */
    public static function coveredLots(array $job, int $vid, float $limit, ?string $lot = null, bool $lock = false): array
    {
        if ($limit <= 0.0004) return [];
        $loc = (int)$job['goods_location_id'];
        $params = [$vid, $loc];
        $lotFilter = '';
        if ($lot !== null) {
            $lotFilter = ' AND b.lot_no = ?';
            $params[] = $lot;
        }
        $balances = Database::fetchAll(
            "SELECT b.lot_no, b.preparation FROM stock_balances b
              WHERE b.variant_id = ? AND b.location_id = ? AND b.preparation > 0$lotFilter
              ORDER BY b.lot_no" . ($lock ? ' FOR UPDATE' : ''), $params
        );
        if (!$balances) return [];
        $batches = PieceBarcodes::isPieceTracked($vid)
            ? self::printedPieces($job, $vid, $loc, $lock)
            : self::waitingBatches($job, $vid, $loc, $lock);
        $covered = [];
        foreach ($balances as $balance) {
            $lotNo = $balance['lot_no'];
            $room = min($limit, (float)$balance['preparation']);
            $qty = 0.0;
            $pieceIds = [];
            $workOrders = [];
            foreach ($batches[$lotNo] ?? [] as $batch) {
                $take = min($room, $batch['qty']);
                if ($take <= 0.0004) break;
                $qty = round($qty + $take, 3);
                array_push($pieceIds, ...$batch['piece_ids']);
                if ($woId = $batch['wo_id']) $workOrders[$woId] = round(($workOrders[$woId] ?? 0) + $take, 3);
                $room = round($room - $take, 3);
                $limit = round($limit - $take, 3);
            }
            if ($qty > 0.0004) $covered[] = ['lot_no' => $lotNo, 'qty' => $qty, 'piece_ids' => $pieceIds, 'work_orders' => $workOrders];
            if ($limit <= 0.0004) break;
        }
        return $covered;
    }

    public static function source(array $job): ?string
    {
        return match ($job['source_type']) {
            'receipt' => 'receipt:' . (int)$job['source_id'],
            'job_card' => 'job_card:' . (int)($job['work_order_id'] ?? $job['source_id']),
            'transfer' => 'transfer:' . (int)$job['source_id'],
            default => null,
        };
    }

    private static function printedPieces(array $job, int $vid, int $loc, bool $lock): array
    {
        $sourceFilter = match ($job['source_type']) {
            'receipt' => ' AND pb.grn_id = ?',
            'job_card' => ' AND pb.wo_id = ?',
            'transfer' => ' AND pb.transfer_id = ?',
            default => '',
        };
        $params = [$vid, $loc, (int)$job['id'], LabelJobController::CANCELLED_RECEIPT_REPRINT];
        if ($sourceFilter !== '') $params[] = (int)($job['work_order_id'] ?? $job['source_id']);
        $rows = Database::fetchAll(
            "SELECT pb.id, pb.wo_id, b.lot_no
               FROM piece_barcodes pb LEFT JOIN goods_receipt_lines gl ON gl.id = pb.grn_line_id
               JOIN stock_balances b ON b.variant_id = pb.variant_id AND b.location_id = pb.location_id
                                     AND b.lot_no = COALESCE(gl.lot_no, '') AND b.preparation > 0
              WHERE pb.variant_id = ? AND pb.location_id = ? AND pb.status = 'preparation'
                AND EXISTS (SELECT 1 FROM label_prints lp WHERE lp.job_id = ? AND lp.piece_barcode_id = pb.id
                             AND (lp.reprint = 0 OR lp.reason = ?))
                $sourceFilter ORDER BY pb.id" . ($lock ? ' FOR UPDATE' : ''), $params
        );
        $batches = [];
        foreach ($rows as $row) {
            $batches[$row['lot_no']][] = ['qty' => 1.0, 'piece_ids' => [(int)$row['id']], 'wo_id' => (int)$row['wo_id']];
        }
        return $batches;
    }

    /** Replay the preparation ledger so receipts and work cards sharing a lot keep their own quantities. */
    private static function waitingBatches(array $job, int $vid, int $loc, bool $lock): array
    {
        $moves = Database::fetchAll(
            "SELECT m.id, b.lot_no, m.qty, m.moved_at,
                    CASE WHEN m.movement_type = 'wo_output' AND m.source_type = 'wo_receipt' THEN m.source_line_id
                         WHEN m.movement_type = 'wo_output' AND m.source_type = 'work_order' THEN m.source_id END AS wo_id,
                    CASE
                        WHEN m.source_type = 'goods_receipt' THEN CONCAT('receipt:', m.source_id)
                        WHEN m.source_type = 'supplier_return' THEN CONCAT('receipt:', gl.grn_id)
                        WHEN m.source_type = 'wo_receipt' THEN CONCAT('job_card:', m.source_line_id)
                        WHEN m.source_type = 'work_order' THEN CONCAT('job_card:', m.source_id)
                        WHEN m.source_type = 'wo_issue' THEN CONCAT('job_card:', wi.wo_id)
                        WHEN m.source_type = 'wo_trim' THEN CONCAT('job_card:', m.source_id)
                        WHEN m.source_type = 'stock_transfer' THEN CONCAT('transfer:', m.source_id)
                        WHEN j.source_type = 'receipt' THEN CONCAT('receipt:', j.source_id)
                        WHEN j.source_type = 'job_card' THEN CONCAT('job_card:', COALESCE(j.work_order_id, j.source_id))
                        WHEN j.source_type = 'transfer' THEN CONCAT('transfer:', j.source_id)
                    END AS origin
               FROM stock_movements m
               JOIN stock_balances b ON b.variant_id = m.variant_id AND b.location_id = m.location_id AND b.lot_no = m.lot_no
               LEFT JOIN goods_receipt_lines gl ON m.source_type = 'supplier_return' AND gl.id = m.source_line_id
               LEFT JOIN wo_issues wi ON m.source_type = 'wo_issue' AND wi.id = m.source_id
               LEFT JOIN label_jobs j ON m.source_type = 'stock_prep' AND j.id = m.source_line_id
              WHERE m.variant_id = ? AND m.location_id = ? AND m.bucket = 'preparation' AND b.preparation > 0
              ORDER BY m.id" . ($lock ? ' FOR UPDATE' : ''), [$vid, $loc]
        );
        $batches = [];
        foreach ($moves as $m) {
            $lot = $m['lot_no'];
            $qty = (float)$m['qty'];
            if ($qty > 0) {
                $batches[$lot][$m['id']] = ['qty' => $qty, 'origin' => $m['origin'], 'moved_at' => $m['moved_at'], 'wo_id' => (int)$m['wo_id']];
                continue;
            }
            $left = -$qty;
            // Older movements can lack a source or were posted against the pooled lot.
            $origins = $m['origin'] === null ? [null] : [$m['origin'], null];
            foreach ($origins as $origin) {
                foreach ($batches[$lot] ?? [] as $id => $batch) {
                    if ($left <= 0.0004) break 2;
                    if ($origin !== null && $origin !== $batch['origin']) continue;
                    $take = min($left, $batch['qty']);
                    $left = round($left - $take, 3);
                    $batches[$lot][$id]['qty'] = round($batch['qty'] - $take, 3);
                    if ($batches[$lot][$id]['qty'] <= 0.0004) unset($batches[$lot][$id]);
                }
            }
        }
        $origin = self::source($job);
        $cutoff = $job['preparation_checked_through'];
        $out = [];
        foreach ($batches as $lot => $rows) {
            foreach ($rows as $id => $batch) {
                if ($origin !== null && $batch['origin'] !== $origin) continue;
                if ($cutoff !== null ? $id > (int)$cutoff : $batch['moved_at'] > $job['checked_at']) continue;
                $out[$lot][] = ['qty' => $batch['qty'], 'piece_ids' => [], 'wo_id' => $batch['wo_id']];
            }
        }
        return $out;
    }
}
