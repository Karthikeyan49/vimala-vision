<?php
declare(strict_types=1);

/**
 * Meeting 3 M1 — Bill-wise counter (POS) sales register for the Reports Hub (group "sales").
 * Contract: backend/reports/README.md.
 *
 * Lists every POS bill in the chosen period (filtered by location scope / location_ids and optional
 * device_id), showing shop, counter, cashier, salesperson, customer / student, pieces, gross,
 * discount, net, tax, tender split and status. Void bills and returned bills are both shown with
 * their status; void bills are excluded from totals.
 */
return [
    'counter_bills' => [
        'sales',
        'Counter bills register',
        'Every counter (POS) bill in the period with bill number, date & time, counter, customer, items, tax, net amount, payment split and status',
        'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT b.id, b.bill_no, b.billed_at,
                           l.name AS location,
                           d.name AS counter,
                           u.name AS cashier,
                           COALESCE(sp.name, '') AS salesperson,
                           COALESCE(NULLIF(st.name, ''), NULLIF(b.customer_name, ''), pt.name, '') AS customer,
                           COALESCE(NULLIF(b.loyalty_card_no, ''), '') AS loyalty,
                           COALESCE(la.pieces, 0) AS pieces,
                           ROUND(COALESCE(la.gross, b.subtotal), 2) AS gross,
                           ROUND(COALESCE(la.line_discount, 0), 2) AS line_discount,
                           ROUND(COALESCE(la.loyalty_discount, 0), 2) AS loyalty_discount,
                           ROUND(b.discount + COALESCE(la.line_discount, 0) + COALESCE(la.loyalty_discount, 0), 2) AS discount,
                           b.net_amount AS net,
                           b.tax_amount AS tax,
                           b.cash_amount AS cash,
                           b.upi_amount AS upi,
                           b.card_amount AS card,
                           b.voucher_amount AS voucher,
                           b.advance_amount AS advance,
                           b.exchange_credit AS exchange,
                           b.account_amount AS on_account,
                           b.status
                      FROM pos_bills b
                      JOIN locations l ON l.id = b.location_id
                      JOIN pos_devices d ON d.id = b.device_id
                      JOIN users u ON u.user_id = b.cashier_id
                      LEFT JOIN staff sp ON sp.id = b.salesperson_id
                      LEFT JOIN students st ON st.id = b.student_id
                      LEFT JOIN parties pt ON pt.id = b.party_id
                      LEFT JOIN (
                          SELECT pl.bill_id,
                                 SUM(pl.qty) AS pieces,
                                 SUM(pl.qty * pl.rate) AS gross,
                                 SUM(pl.discount + COALESCE(pl.promo_discount, 0)) AS line_discount,
                                 SUM(COALESCE(pl.loyalty_discount, 0)) AS loyalty_discount
                            FROM pos_bill_lines pl
                           GROUP BY pl.bill_id
                      ) la ON la.bill_id = b.id
                     WHERE DATE(b.billed_at) BETWEEN ? AND ?"
                . ReportController::loc($f, 'b.location_id', $p);

            if ($deviceId = (int)($f['device_id'] ?? $r->query('device_id', 0))) {
                $sql .= ' AND b.device_id = ?';
                $p[] = $deviceId;
            }
            if ($f['school_id']) {
                $sql .= ' AND b.school_id = ?';
                $p[] = $f['school_id'];
            }
            if ($f['party_id']) {
                $sql .= ' AND b.party_id = ?';
                $p[] = $f['party_id'];
            }
            $sql .= ' ORDER BY b.billed_at DESC, b.id DESC';

            $rows = Database::fetchAll($sql, $p);
            $totals = [
                'bills'            => 0,
                'pieces'           => 0.0,
                'gross'            => 0.0,
                'line_discount'    => 0.0,
                'loyalty_discount' => 0.0,
                'discount'         => 0.0,
                'net'              => 0.0,
                'tax'              => 0.0,
                'cash'             => 0.0,
                'upi'              => 0.0,
                'card'             => 0.0,
                'voucher'          => 0.0,
                'advance'          => 0.0,
                'exchange'         => 0.0,
                'on_account'       => 0.0,
            ];
            foreach ($rows as &$x) {
                $isVoid = ($x['status'] ?? '') === 'void';
                if (!$isVoid) {
                    $totals['bills']++;
                    foreach (['pieces', 'gross', 'line_discount', 'loyalty_discount', 'discount', 'net', 'tax', 'cash', 'upi', 'card', 'voucher', 'advance', 'exchange', 'on_account'] as $k) {
                        $totals[$k] = round($totals[$k] + (float)($x[$k] ?? 0), $k === 'pieces' ? 3 : 2);
                    }
                }
                $x['_open'] = '/sales/pos?tab=today';
                unset($x['id']);
            }
            unset($x);

            return ReportController::out([
                ReportController::col('bill_no', 'Bill no.'),
                ReportController::col('billed_at', 'Date & time', 'datetime'),
                ReportController::col('location', 'Shop'),
                ReportController::col('counter', 'Counter'),
                ReportController::col('cashier', 'Cashier'),
                ReportController::col('salesperson', 'Salesperson'),
                ReportController::col('customer', 'Customer / student'),
                ReportController::col('loyalty', 'Loyalty'),
                ReportController::col('pieces', 'Pieces', 'qty'),
                ReportController::col('gross', 'Gross', 'money'),
                ReportController::col('line_discount', 'Line disc.', 'money'),
                ReportController::col('loyalty_discount', 'Loyalty disc.', 'money'),
                ReportController::col('discount', 'Discount', 'money'),
                ReportController::col('net', 'Net', 'money'),
                ReportController::col('tax', 'Tax', 'money'),
                ReportController::col('cash', 'Cash', 'money'),
                ReportController::col('upi', 'UPI', 'money'),
                ReportController::col('card', 'Card', 'money'),
                ReportController::col('voucher', 'Voucher', 'money'),
                ReportController::col('advance', 'Advance', 'money'),
                ReportController::col('exchange', 'Exchange', 'money'),
                ReportController::col('on_account', 'On account', 'money'),
                ReportController::col('status', 'Status'),
            ], $rows, $totals);
        },
        'period',
    ],
];
