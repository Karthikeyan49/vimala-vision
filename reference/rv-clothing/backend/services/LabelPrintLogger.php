<?php
declare(strict_types=1);

/**
 * Single print-logging service shared by:
 *   - POST /piece-barcodes/printed
 *   - POST /label-prints (standalone variant, bundle, bundle tag, roll, piece, counter sheet)
 *   - POST /label-jobs/{id}/print (piece-barcode lines inside label jobs)
 *
 * Ensures consistent rules everywhere:
 *   - Void or sold piece codes can never be printed.
 *   - Reprinting an already-printed piece requires reprint=true and a reason.
 *   - Printing a plain size/variant barcode for a `barcode_per_piece` item is blocked.
 *   - Every piece print updates `printed_at`/`printed_count`, writes `label_prints`, records a
 *     `piece_barcode_events` entry, and writes an audit log entry.
 */
final class LabelPrintLogger
{
    /**
     * Log printing for already-locked (`FOR UPDATE`) piece_barcode rows inside a transaction.
     *
     * @param array<int, array<string, mixed>> $rows Locked rows from piece_barcodes (with optional transfer_to_location_id)
     * @return array{updated: int, reprinted: int, codes: string[]}
     */
    public static function logPiecePrints(
        Request $request,
        array $rows,
        ?int $printLocationId,
        bool $reprint,
        ?string $reason,
        ?int $jobId = null,
        int $copiesPerPiece = 1
    ): array {
        if (!$rows) {
            return ['updated' => 0, 'reprinted' => 0, 'codes' => []];
        }
        $cleanReason = $reason !== null ? trim($reason) : null;
        if ($cleanReason === '') $cleanReason = null;
        if ($reprint && $cleanReason === null) {
            throw AppException::validation(['reason' => 'Give a reason when reprinting piece barcode labels']);
        }

        $alreadyPrinted = [];
        foreach ($rows as $r) {
            PieceBarcodes::assertAccessibleRow($request, $r);
            $status = (string)($r['status'] ?? '');
            if (in_array($status, ['void', 'sold'], true)) {
                throw AppException::businessRule("Piece {$r['code']} is {$status} and cannot be printed.");
            }
            if ($r['printed_at'] !== null) {
                $alreadyPrinted[] = (string)$r['code'];
            }
        }
        if ($alreadyPrinted && !$reprint && $cleanReason === null) {
            throw AppException::businessRule('Already printed (' . $alreadyPrinted[0] . ') — mark as Reprint and give a reason to print again.');
        }

        $uid = (int)$request->user['user_id'];
        $copies = max(1, min(5, $copiesPerPiece));
        $updated = 0;
        $reprinted = 0;
        $codes = [];
        foreach ($rows as $r) {
            $pbId = (int)$r['id'];
            $locId = $printLocationId ?? (int)$r['location_id'];
            $isReprint = $r['printed_at'] !== null || $reprint;
            Database::execute(
                'UPDATE piece_barcodes SET printed_at = COALESCE(printed_at, NOW()), printed_count = printed_count + 1 WHERE id = ?',
                [$pbId]
            );
            Database::insert('label_prints', [
                'job_id' => $jobId,
                'variant_id' => (int)$r['variant_id'],
                'piece_barcode_id' => $pbId,
                'qty' => $copies,
                'location_id' => $locId,
                'reprint' => $isReprint ? 1 : 0,
                'reason' => $cleanReason,
                'source_kind' => 'piece',
                'printed_by' => $uid,
            ]);
            PieceBarcodes::recordEvent(
                $pbId,
                $isReprint ? 'reprinted' : 'printed',
                (string)$r['status'],
                (string)$r['status'],
                (int)$r['location_id'],
                $locId,
                $jobId ? 'label_job' : 'piece_barcode',
                $jobId ?? $pbId,
                $cleanReason,
                $uid
            );
            $codes[] = (string)$r['code'];
            $updated++;
            if ($isReprint) $reprinted++;
        }

        Audit::log($request, $reprinted > 0 ? 'piece_barcodes_reprinted' : 'piece_barcodes_printed', 'piece_barcodes', (int)$rows[0]['id'], null, [
            'count' => $updated,
            'reprinted' => $reprinted,
            'job_id' => $jobId,
            'reason' => $cleanReason,
            'codes' => array_slice($codes, 0, 20),
        ]);

        return ['updated' => $updated, 'reprinted' => $reprinted, 'codes' => $codes];
    }

    /**
     * Log standalone prints from the Barcode Labels page (POST /label-prints).
     * Must be called inside a transaction.
     *
     * @param array<int, array<string, mixed>> $rows
     */
    public static function logStandaloneLines(
        Request $request,
        int $loc,
        array $rows,
        bool $reprint,
        ?string $reason
    ): int {
        $n = 0;
        $uid = (int)$request->user['user_id'];
        $cleanReason = $reason !== null ? trim($reason) : null;
        if ($cleanReason === '') $cleanReason = null;

        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $vid = $li->int('variant_id', false, 1);
            $bundle = $li->int('bundle_id', false, 1);
            $tag = $li->int('bundle_tag_id', false, 1);
            $rollId = $li->int('roll_id', false, 1);
            $pieceId = $li->int('piece_barcode_id', false, 1);
            $sourceKind = $li->str('source_kind', false, 30);
            $lineNote = $li->str('note', false, 255);
            $qty = $li->int('qty', true, 1, 100000, 'Labels');
            $li->done();

            $isCounterSheet = ($sourceKind === 'counter_sheet');
            if (!$vid && !$bundle && !$tag && !$rollId && !$pieceId && !$isCounterSheet) {
                throw AppException::validation(["lines.$i" => 'Name the item, roll, piece barcode or bundle tag']);
            }

            if ($pieceId) {
                $pb = Database::fetch(
                    'SELECT pb.*, st.to_location_id AS transfer_to_location_id
                       FROM piece_barcodes pb
                       LEFT JOIN stock_transfers st ON st.id = pb.transfer_id
                      WHERE pb.id = ? FOR UPDATE',
                    [$pieceId]
                );
                if (!$pb) throw AppException::validation(["lines.$i" => 'Piece barcode not found']);
                self::logPiecePrints($request, [$pb], $loc, $reprint, $cleanReason, null, min(5, $qty));
                $n += $qty;
                continue;
            }

            if ($vid) {
                $v = Stock::variant($vid);
                // Block printing a plain size barcode for a per-piece item (BC-2).
                if (!$bundle && !$tag && !$rollId && !$isCounterSheet) {
                    $perPiece = (int)Database::value('SELECT barcode_per_piece FROM items WHERE id = ?', [(int)$v['item_id']]);
                    if ($perPiece === 1) {
                        throw AppException::businessRule($v['label'] . ' uses unique piece barcodes — print its piece codes instead of the size barcode.');
                    }
                }
            }
            if ($bundle && !Database::value('SELECT id FROM bundles WHERE id = ?', [$bundle])) {
                throw AppException::notFound('Set or package');
            }
            if ($tag) {
                $bt = Database::fetch('SELECT id, variant_id, location_id FROM bundle_tags WHERE id = ?', [$tag]);
                if (!$bt) throw AppException::validation(["lines.$i" => 'Bundle tag not found']);
                if ($bt['location_id'] !== null) Scope::assert($request, (int)$bt['location_id']);
                $vid = $vid ?? (int)$bt['variant_id'];
                $sourceKind = $sourceKind ?? 'bundle';
            }
            if ($rollId) {
                $rl = Database::fetch('SELECT id, variant_id, home_location_id FROM fabric_rolls WHERE id = ?', [$rollId]);
                if (!$rl) throw AppException::validation(["lines.$i" => 'Fabric roll not found']);
                Scope::assert($request, (int)$rl['home_location_id']);
                $vid = $vid ?? (int)$rl['variant_id'];
                $sourceKind = $sourceKind ?? 'roll';
            }

            Database::insert('label_prints', [
                'variant_id' => $vid,
                'bundle_id' => $bundle,
                'bundle_tag_id' => $tag,
                'roll_id' => $rollId,
                'piece_barcode_id' => null,
                'qty' => $qty,
                'location_id' => $loc,
                'reprint' => $reprint ? 1 : 0,
                'reason' => $cleanReason ?? $lineNote,
                'source_kind' => $sourceKind ?? ($bundle ? 'bundle' : 'variant'),
                'printed_by' => $uid,
            ]);
            $n += $qty;
        }
        return $n;
    }
}
