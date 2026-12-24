<?php
declare(strict_types=1);

/**
 * SC-03 Stall settlement sheet — one server-side source of truth for A4 print and CSV.
 * Reads the stall's existing reconciliation, sales, trial_stock, stock_adjustments,
 * approval request, and pos_shifts (or the saved snapshot once closed).
 */
final class StallSettlement
{
    public const TENDER_LABELS = [
        'cash'       => 'Cash',
        'upi'        => 'UPI',
        'card'       => 'Card',
        'voucher'    => 'Voucher',
        'advance'    => 'Advance',
        'exchange'   => 'Exchange credit',
        'on_account' => 'On account',
    ];

    /**
     * Build the full settlement payload for GET /stalls/{id}/settlement (JSON or CSV)
     * and for capturing the snapshot when closing a stall.
     *
     * @param array<string,mixed>      $event            Row from StallController::load()
     * @param array<string,mixed>      $rec              Output of StallController::reconciliation()
     * @param array<string,mixed>      $sales            Output of StallController::sales()
     * @param array<string,mixed>|null $approval         Latest stall_close approval request, if any
     * @param array<string,mixed>|null $snapshotOverride Snapshot being captured inside completeClose()
     * @return array<string,mixed>
     */
    public static function build(
        array $event,
        array $rec,
        array $sales,
        ?array $approval,
        ?string $printedBy = null,
        ?array $snapshotOverride = null
    ): array {
        $loc = (int)$event['location_id'];
        $window = $rec['window'];
        $eventNo = (string)$event['event_no'];

        $snapshot = $snapshotOverride;
        if ($snapshot === null) {
            $rawSnap = array_key_exists('settlement_snapshot', $event)
                ? $event['settlement_snapshot']
                : Database::value('SELECT settlement_snapshot FROM stall_events WHERE id = ?', [(int)$event['id']]);
            if (!empty($rawSnap)) {
                $decoded = json_decode((string)$rawSnap, true);
                if (is_array($decoded)) $snapshot = $decoded;
            }
        }

        // Customer returns restocked into on_hand at the stall during the window.
        $custReturned = [];
        foreach (Database::fetchAll(
            "SELECT variant_id,
                    SUM(IF(bucket = 'on_hand' AND (movement_type = 'restock' OR (movement_type = 'prep_ready' AND source_type = 'sales_return')), qty, 0)) AS restocked
               FROM stock_movements
              WHERE location_id = ? AND moved_at >= ? AND moved_at <= ?
              GROUP BY variant_id",
            [$loc, $window['from'], $window['to']]
        ) as $r) {
            $custReturned[(int)$r['variant_id']] = round((float)$r['restocked'], 3);
        }

        // Posted damage and stall-close count adjustments inside the window.
        $adjByVar = [];
        foreach (Database::fetchAll(
            "SELECT variant_id,
                    SUM(IF(reason = 'damage', -diff_qty, 0)) AS damage_adj,
                    SUM(IF(reason = 'damage' AND reference = ?, -diff_qty, 0)) AS close_damage_adj,
                    SUM(IF(reason = 'count' AND reference = ?, diff_qty, 0)) AS close_count_adj
               FROM stock_adjustments
              WHERE location_id = ? AND status = 'posted'
                AND COALESCE(approved_at, created_at) >= ? AND COALESCE(approved_at, created_at) <= ?
              GROUP BY variant_id",
            [$eventNo, $eventNo, $loc, $window['from'], $window['to']]
        ) as $r) {
            $adjByVar[(int)$r['variant_id']] = [
                'damage_adj'       => round((float)$r['damage_adj'], 3),
                'close_damage_adj' => round((float)$r['close_damage_adj'], 3),
                'close_count_adj'  => round((float)$r['close_count_adj'], 3),
            ];
        }

        // Live trial pieces (released on close, so closed stalls read from the saved snapshot).
        $trialLive = [];
        if ($snapshot === null && $event['status'] !== 'closed') {
            foreach (TrialStockController::at($loc) as $t) {
                $trialLive[(int)$t['variant_id']] = round((float)$t['qty'], 3);
            }
        }

        // Index snapshot lines or pending approval lines by variant_id.
        $snapByVar = [];
        if ($snapshot !== null && !empty($snapshot['lines']) && is_array($snapshot['lines'])) {
            foreach ($snapshot['lines'] as $l) {
                $snapByVar[(int)$l['variant_id']] = $l;
            }
        }

        $pendingByVar = [];
        $isPending = $event['status'] === 'closing' && $approval && $approval['status'] === 'pending_approval';
        if ($snapshot === null && $isPending && is_array($approval['payload'] ?? null)) {
            $p = $approval['payload'];
            if (!empty($p['lines']) && is_array($p['lines'])) {
                foreach ($p['lines'] as $l) {
                    $pendingByVar[(int)$l['variant_id']] = $l;
                }
            } else {
                $diffsByVar = [];
                foreach ((array)($p['diffs'] ?? []) as $d) {
                    $diffsByVar[(int)$d['variant_id']] = $d;
                }
                foreach ((array)($p['book'] ?? []) as $vid => $bq) {
                    $vid = (int)$vid;
                    $d = $diffsByVar[$vid] ?? null;
                    $dmg = (float)($d['damaged_qty'] ?? 0);
                    $book = round((float)$bq, 3);
                    $cnt = $d ? round((float)$d['counted_qty'], 3) : $book;
                    $pendingByVar[$vid] = [
                        'variant_id'  => $vid,
                        'book_qty'    => $book,
                        'counted_qty' => $cnt,
                        'damaged_qty' => $dmg,
                        'diff_qty'    => $d ? round((float)$d['diff_qty'], 3) : round(($cnt + $dmg) - $book, 3),
                    ];
                }
                foreach ($diffsByVar as $vid => $d) {
                    if (!isset($pendingByVar[$vid])) {
                        $pendingByVar[$vid] = [
                            'variant_id'  => $vid,
                            'book_qty'    => round((float)($d['book_qty'] ?? 0), 3),
                            'counted_qty' => round((float)($d['counted_qty'] ?? 0), 3),
                            'damaged_qty' => round((float)($d['damaged_qty'] ?? 0), 3),
                            'diff_qty'    => round((float)($d['diff_qty'] ?? 0), 3),
                        ];
                    }
                }
            }
        }

        $recByVar = [];
        foreach ($rec['rows'] as $r) {
            $recByVar[(int)$r['variant_id']] = $r;
        }
        $allVarIds = array_keys($recByVar);
        foreach (array_keys($snapByVar) as $vid) {
            if (!isset($recByVar[$vid])) $allVarIds[] = $vid;
        }
        foreach (array_keys($pendingByVar) as $vid) {
            if (!isset($recByVar[$vid])) $allVarIds[] = $vid;
        }
        $extraInfo = [];
        $missingIds = array_values(array_filter($allVarIds, fn($vid) => !isset($recByVar[$vid])));
        if ($missingIds) {
            foreach (Database::fetchAll(
                'SELECT v.id, v.variant_sku, v.size, i.name AS item_name, i.uom, i.item_type, ' . Stock::LABEL_SQL . ' AS label
                   FROM item_variants v JOIN items i ON i.id = v.item_id
                  WHERE v.id IN (' . Database::placeholders($missingIds) . ')',
                $missingIds
            ) as $v) {
                $extraInfo[(int)$v['id']] = $v;
            }
        }

        $rows = [];
        $totals = [];
        foreach ($allVarIds as $vid) {
            $r = $recByVar[$vid] ?? null;
            if ($r === null) {
                $info = $extraInfo[$vid] ?? null;
                if (!$info) continue;
                $r = [
                    'variant_id'  => $vid,
                    'label'       => $info['label'],
                    'variant_sku' => $info['variant_sku'],
                    'size'        => $info['size'],
                    'item_name'   => $info['item_name'],
                    'uom'         => $info['uom'],
                    'opening'     => 0.0,
                    'sent_in'     => 0.0,
                    'sold'        => 0.0,
                    'cut_out'     => 0.0,
                    'cut_in'      => 0.0,
                    'returned'    => 0.0,
                    'other'       => 0.0,
                    'on_hand'     => 0.0,
                    'expected'    => 0.0,
                ];
            }
            $adj = $adjByVar[$vid] ?? ['damage_adj' => 0.0, 'close_damage_adj' => 0.0, 'close_count_adj' => 0.0];
            $custRet = $custReturned[$vid] ?? 0.0;
            $sentBack = round((float)$r['returned'], 3);
            $otherAdj = round((float)$r['other'] - $custRet + $adj['damage_adj'] - $adj['close_count_adj'], 3);

            if ($snapshot !== null) {
                $sLine = $snapByVar[$vid] ?? null;
                $trial = round((float)($sLine['trial_qty'] ?? 0), 3);
                $damagedAtClose = round((float)($sLine['damaged_qty'] ?? 0), 3);
                $priorDamaged = round((float)($sLine['prior_damaged'] ?? max(0.0, $adj['damage_adj'] - $adj['close_damage_adj'])), 3);
                $damaged = round($priorDamaged + $damagedAtClose, 3);
                $shouldBeThere = $sLine !== null ? round((float)$sLine['book_qty'], 3) : 0.0;
                $counted = $sLine !== null ? round((float)$sLine['counted_qty'], 3) : ($sentBack > 0 ? $sentBack : 0.0);
                $difference = $sLine !== null ? round((float)$sLine['diff_qty'], 3) : round(($counted + $damagedAtClose) - $shouldBeThere, 3);
            } elseif ($isPending && isset($pendingByVar[$vid])) {
                $pLine = $pendingByVar[$vid];
                $trial = round($trialLive[$vid] ?? 0.0, 3);
                $damagedAtClose = round((float)($pLine['damaged_qty'] ?? 0), 3);
                $damaged = round($adj['damage_adj'] + $damagedAtClose, 3);
                $shouldBeThere = round((float)($pLine['book_qty'] ?? $r['on_hand']), 3);
                $counted = round((float)($pLine['counted_qty'] ?? $shouldBeThere), 3);
                $difference = round((float)($pLine['diff_qty'] ?? (($counted + $damagedAtClose) - $shouldBeThere)), 3);
            } elseif ($event['status'] === 'closed') {
                // Legacy closed stall without a saved snapshot: reconstruct from ledger + adjustments.
                $trial = 0.0;
                $damagedAtClose = round($adj['close_damage_adj'], 3);
                $damaged = round($adj['damage_adj'], 3);
                $shouldBeThere = round((float)$r['expected'] + $sentBack + $adj['close_damage_adj'] - $adj['close_count_adj'], 3);
                $counted = $sentBack;
                $difference = round(($counted + $damagedAtClose) - $shouldBeThere, 3);
            } else {
                $trial = round($trialLive[$vid] ?? 0.0, 3);
                $damagedAtClose = 0.0;
                $damaged = round($adj['damage_adj'], 3);
                $shouldBeThere = round((float)$r['on_hand'], 3);
                $counted = null;
                $difference = null;
            }

            $row = [
                'variant_id'       => $vid,
                'label'            => $r['label'],
                'item_name'        => $r['item_name'],
                'size'             => $r['size'],
                'variant_sku'      => $r['variant_sku'],
                'uom'              => $r['uom'],
                'opening'          => round((float)$r['opening'], 3),
                'sent_in'          => round((float)$r['sent_in'], 3),
                'sold'             => round((float)$r['sold'], 3),
                'returned'         => $custRet,
                'cut_out'          => round((float)$r['cut_out'], 3),
                'cut_in'           => round((float)$r['cut_in'], 3),
                'trial'            => $trial,
                'damaged'          => $damaged,
                'damaged_at_close' => $damagedAtClose,
                'sent_back'        => $sentBack,
                'other_adj'        => $otherAdj,
                'should_be_there'  => $shouldBeThere,
                'counted'          => $counted,
                'difference'       => $difference,
            ];
            $rows[] = $row;

            $u = (string)$row['uom'];
            $t = &$totals[$u];
            $t ??= [
                'uom'             => $u,
                'opening'         => 0.0,
                'sent_in'         => 0.0,
                'sold'            => 0.0,
                'returned'        => 0.0,
                'cut_out'         => 0.0,
                'cut_in'          => 0.0,
                'trial'           => 0.0,
                'damaged'         => 0.0,
                'sent_back'       => 0.0,
                'other_adj'       => 0.0,
                'should_be_there' => 0.0,
                'counted'         => null,
                'difference'      => null,
                '_has_counted'    => false,
            ];
            foreach (['opening', 'sent_in', 'sold', 'returned', 'cut_out', 'cut_in', 'trial', 'damaged', 'sent_back', 'other_adj', 'should_be_there'] as $k) {
                $t[$k] = round($t[$k] + $row[$k], 3);
            }
            if ($row['counted'] !== null) {
                $t['_has_counted'] = true;
                $t['counted'] = round(($t['counted'] ?? 0.0) + $row['counted'], 3);
                $t['difference'] = round(($t['difference'] ?? 0.0) + ($row['difference'] ?? 0.0), 3);
            }
            unset($t);
        }

        usort($rows, fn($a, $b) => [$a['uom'] === 'm' ? 0 : 1, $a['item_name'], (string)$a['size']] <=> [$b['uom'] === 'm' ? 0 : 1, $b['item_name'], (string)$b['size']]);
        $totalsOut = [];
        foreach ($totals as $t) {
            unset($t['_has_counted']);
            $totalsOut[] = $t;
        }

        // Shifts and cash handed over during the stall window.
        $cash = self::cashSummary($loc, $window);

        $modes = [];
        foreach (self::TENDER_LABELS as $key => $label) {
            $modes[] = ['key' => $key, 'label' => $label, 'amount' => round((float)($sales['totals'][$key] ?? 0), 2)];
        }

        $people = [
            'opened_by_name'      => $event['opened_by_name'] ?? null,
            'counted_by_name'     => $snapshot !== null ? ($snapshot['counted_by_name'] ?? ($event['closed_by_name'] ?? null)) : ($approval['requested_by_name'] ?? ($event['closed_by_name'] ?? null)),
            'checked_by_name'     => $snapshot !== null ? ($snapshot['checked_by_name'] ?? null) : (($approval && $approval['status'] === 'approved') ? ($approval['decided_by_name'] ?? null) : null),
            'approval_request_no' => $snapshot !== null ? ($snapshot['approval_request_no'] ?? null) : ($approval['request_no'] ?? null),
            'approval_status'     => $snapshot !== null ? ($snapshot['approval_status'] ?? null) : ($approval['status'] ?? null),
            'approval_decided_at' => $snapshot !== null ? ($snapshot['approval_decided_at'] ?? null) : ($approval['decided_at'] ?? null),
        ];

        $eventOut = $event;
        unset($eventOut['settlement_snapshot']);

        return [
            'event'      => $eventOut,
            'window'     => $window,
            'ledger_ok'  => (bool)$rec['ledger_ok'],
            'rows'       => $rows,
            'totals'     => $totalsOut,
            'sales'      => [
                'days'   => $sales['days'],
                'totals' => $sales['totals'],
                'modes'  => $modes,
            ],
            'cash'       => $cash,
            'people'     => $people,
            'printed_at' => date('Y-m-d H:i:s'),
            'printed_by' => $printedBy,
        ];
    }

    /**
     * Cash shifts and drawer handover figures for the stall location inside the event window.
     *
     * @param array{from:string,to:string} $window
     * @return array<string,mixed>
     */
    private static function cashSummary(int $loc, array $window): array
    {
        $raw = Database::fetchAll(
            "SELECT s.id, s.shift_no, s.status, s.opened_at, s.closed_at,
                    s.opening_float, s.expected_cash, s.counted_cash, s.variance,
                    u.name AS cashier_name, cu.name AS closed_by_name, au.name AS approved_by_name,
                    (SELECT COALESCE(SUM(m.amount), 0) FROM pos_cash_movements m WHERE m.shift_id = s.id AND m.type = 'drop') AS drops,
                    (SELECT COALESCE(SUM(m.amount), 0) FROM pos_cash_movements m WHERE m.shift_id = s.id AND m.type = 'paid_in') AS paid_in,
                    (SELECT COALESCE(SUM(m.amount), 0) FROM pos_cash_movements m WHERE m.shift_id = s.id AND m.type = 'paid_out') AS paid_out
               FROM pos_shifts s
               JOIN users u ON u.user_id = s.user_id
               LEFT JOIN users cu ON cu.user_id = s.closed_by
               LEFT JOIN users au ON au.user_id = s.approved_by
              WHERE s.location_id = ? AND s.opened_at >= ? AND s.opened_at <= ?
              ORDER BY s.opened_at ASC, s.id ASC",
            [$loc, $window['from'], $window['to']]
        );
        $shifts = [];
        $openingFloat = 0.0;
        $drops = 0.0;
        $paidIn = 0.0;
        $paidOut = 0.0;
        $expectedSum = 0.0;
        $countedSum = 0.0;
        $varianceSum = 0.0;
        $anyClosed = false;

        foreach ($raw as $s) {
            $row = Cast::row($s, ['opening_float', 'expected_cash', 'counted_cash', 'variance', 'drops', 'paid_in', 'paid_out'], [], ['id']);
            $shifts[] = $row;
            $openingFloat += (float)$row['opening_float'];
            $drops += (float)$row['drops'];
            $paidIn += (float)$row['paid_in'];
            $paidOut += (float)$row['paid_out'];
            if ($row['counted_cash'] !== null) {
                $anyClosed = true;
                $countedSum += (float)$row['counted_cash'];
                $expectedSum += (float)($row['expected_cash'] ?? 0);
                $varianceSum += (float)($row['variance'] ?? 0);
            }
        }

        $handedOver = ($anyClosed || $drops > 0.004) ? round($countedSum + $drops, 2) : null;

        return [
            'shifts_count'     => count($shifts),
            'opening_float'    => round($openingFloat, 2),
            'expected_cash'    => $anyClosed ? round($expectedSum, 2) : null,
            'counted_cash'     => $anyClosed ? round($countedSum, 2) : null,
            'drops'            => round($drops, 2),
            'paid_in'          => round($paidIn, 2),
            'paid_out'         => round($paidOut, 2),
            'cash_handed_over' => $handedOver,
            'variance'         => $anyClosed ? round($varianceSum, 2) : null,
            'shifts'           => $shifts,
        ];
    }

    /**
     * Render the exact same settlement payload as CSV (RFC 4180, UTF-8).
     *
     * @param array<string,mixed> $sheet Output of self::build()
     */
    public static function toCsv(array $sheet): string
    {
        $fh = fopen('php://temp', 'r+');
        $e = $sheet['event'];
        $p = $sheet['people'];
        $st = $sheet['sales']['totals'];
        $c = $sheet['cash'];
        $num = fn($v, int $dec = 3) => $v === null ? '' : number_format((float)$v, $dec, '.', '');
        $money = fn($v) => $v === null ? '' : number_format((float)$v, 2, '.', '');
        // A name or note starting with = + @ must not run as a formula in Excel.
        $safe = fn($v) => is_string($v) && $v !== '' && in_array($v[0], ['=', '+', '@'], true) ? "'" . $v : $v;
        $put = fn(array $cells) => fputcsv($fh, array_map($safe, $cells));
        $dmy = fn(?string $d) => $d ? date('d-m-Y', strtotime($d)) : '';

        $put(['Stall settlement sheet']);
        $put(['Stall', $e['event_no']]);
        $put(['School', $e['school_name']]);
        $put(['Location', $e['location_name'] . ' (' . $e['location_code'] . ')']);
        $put(['Status', $e['status']]);
        $put(['Opens', $dmy($e['open_date'])]);
        $put(['Closes', $dmy($e['close_date'])]);
        $put(['Return transfer', $e['return_transfer_no'] ?? '']);
        $put(['Counted by', $p['counted_by_name'] ?? '']);
        $put(['Checked by', $p['checked_by_name'] ?? '']);
        if (!empty($e['close_note'])) $put(['Close note', $e['close_note']]);
        $put([]);

        $put(['Stock by item and size']);
        $put([
            'Item / size', 'SKU', 'Unit', 'Opening', 'Sent', 'Sold', 'Returned',
            'Cut out', 'Cut in', 'Trial', 'Damaged', 'Sent back', 'Other adj',
            'Should be there', 'Counted', 'Difference',
        ]);
        foreach ($sheet['rows'] as $r) {
            $put([
                $r['label'], $r['variant_sku'], $r['uom'],
                $num($r['opening']), $num($r['sent_in']), $num($r['sold']), $num($r['returned']),
                $num($r['cut_out']), $num($r['cut_in']), $num($r['trial']), $num($r['damaged']),
                $num($r['sent_back']), $num($r['other_adj']),
                $num($r['should_be_there']), $num($r['counted']), $num($r['difference']),
            ]);
        }
        foreach ($sheet['totals'] as $t) {
            $put([
                'Total (' . $t['uom'] . ')', '', $t['uom'],
                $num($t['opening']), $num($t['sent_in']), $num($t['sold']), $num($t['returned']),
                $num($t['cut_out']), $num($t['cut_in']), $num($t['trial']), $num($t['damaged']),
                $num($t['sent_back']), $num($t['other_adj']),
                $num($t['should_be_there']), $num($t['counted']), $num($t['difference']),
            ]);
        }
        $put([]);

        $put(['Money summary']);
        $put(['Mode', 'Amount']);
        foreach ($sheet['sales']['modes'] as $m) {
            $put([$m['label'], $money($m['amount'])]);
        }
        $put(['Bill total', $money($st['net'])]);
        $put(['Returns', $money(-1 * (float)$st['returns'])]);
        $put(['Net after returns', $money($st['net_after_returns'])]);
        $put(['Tender difference', $money($st['tender_diff'])]);
        $put(['Cash counted at shift close', $money($c['counted_cash'])]);
        $put(['Cash drops', $money($c['drops'])]);
        $put(['Cash handed over', $money($c['cash_handed_over'])]);
        $put(['Expected cash', $money($c['expected_cash'])]);
        $put(['Cash variance', $money($c['variance'])]);
        $put([]);

        if (!empty($c['shifts'])) {
            $put(['Shifts']);
            $put(['Shift', 'Cashier', 'Closed by', 'Approved by', 'Opening float', 'Expected cash', 'Counted cash', 'Drops', 'Variance']);
            foreach ($c['shifts'] as $s) {
                $put([
                    $s['shift_no'], $s['cashier_name'], $s['closed_by_name'] ?? '', $s['approved_by_name'] ?? '',
                    $money($s['opening_float']), $money($s['expected_cash']), $money($s['counted_cash']),
                    $money($s['drops']), $money($s['variance']),
                ]);
            }
            $put([]);
        }

        $put(['Sign-off']);
        $put(['Counted by', $p['counted_by_name'] ?? '', 'Signature:']);
        $put(['Checked by', $p['checked_by_name'] ?? '', 'Signature:']);

        rewind($fh);
        $csv = (string)stream_get_contents($fh);
        fclose($fh);
        return $csv;
    }
}
