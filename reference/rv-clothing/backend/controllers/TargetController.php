<?php
declare(strict_types=1);

/**
 * SL-g Sales targets — a monthly target per salesperson, school, channel or location, and what was achieved.
 *
 * Achievement of a month = invoices of orders (GST-inclusive, the month of the invoice) less credit notes of the month,
 * plus counter bills (the month of the bill) less counter returns of the month. A salesperson is the order's salesperson or
 * the counter bill's salesperson (staff); a channel is the order channel, or `counter` for counter bills. Quantity is the
 * pieces on those documents, less returned pieces.
 */
class TargetController
{
    public const CHANNELS = [
        'school' => 'School orders',
        'wholesale' => 'Wholesale',
        'institution' => 'Institutions',
        'website' => 'Website',
        'retail' => 'Retail orders',
        'retail_pos' => 'Retail shops (POS)',
        'stall' => 'School stalls (POS)',
        'counter' => 'Counter and stalls (all POS)',
    ];
    public const BASIS_NOTE = 'A sale counts for the salesperson on the bill or order. Order invoices and counter bills are added; returns, exchanges and credit notes are taken off. Shops and stalls are counted apart.';
    private const DIMENSIONS = ['salesperson', 'school', 'channel', 'location'];

    // GET /targets?period=YYYY-MM&to_period=YYYY-MM&dimension=&channel=&location_id=&school_id=
    public function index(Request $request): void
    {
        $period = $this->period((string)$request->query('period', date('Y-m')));
        $toPeriodRaw = trim((string)$request->query('to_period', ''));
        $toPeriod = $toPeriodRaw !== '' ? $this->period($toPeriodRaw, 'to_period') : $period;
        if ($toPeriod < $period) {
            throw AppException::validation(['to_period' => 'End month must be on or after the start month']);
        }
        $months = self::monthRange($period, $toPeriod);
        if (count($months) > 12) {
            throw AppException::validation(['to_period' => 'Choose a range of at most 12 months']);
        }
        $dim = (string)$request->query('dimension', '');
        $filterChannel = trim((string)$request->query('channel', ''));
        $filterLoc = (int)$request->query('location_id', 0) ?: null;
        $filterSchool = (int)$request->query('school_id', 0) ?: null;

        $ph = Database::placeholders($months);
        $params = $months;
        $where = " WHERE t.period IN ($ph)";
        if (in_array($dim, self::DIMENSIONS, true)) { $where .= ' AND t.dimension = ?'; $params[] = $dim; }
        $targets = Database::fetchAll("SELECT t.* FROM sales_targets t$where ORDER BY FIELD(t.dimension, 'salesperson','school','channel','location'), t.period, t.id", $params);
        $achByMonth = [];
        $unattrByDim = [];
        $dimsPresent = array_unique(array_merge(array_column($targets, 'dimension'), in_array($dim, self::DIMENSIONS, true) ? [$dim] : []));
        foreach ($months as $m) {
            foreach ($dimsPresent as $d) {
                $achByMonth[$m][$d] = self::achievement($m, $d);
                $u = self::unattributed($m, $d);
                $unattrByDim[$d]['amount'] = round(($unattrByDim[$d]['amount'] ?? 0.0) + $u['amount'], 2);
                $unattrByDim[$d]['qty'] = round(($unattrByDim[$d]['qty'] ?? 0.0) + $u['qty'], 3);
                $unattrByDim[$d]['docs'] = ($unattrByDim[$d]['docs'] ?? 0) + $u['docs'];
            }
        }
        // Single month: one row per target; multi-month range: aggregate per (dimension, ref_key) across the range.
        $rows = [];
        if (count($months) === 1) {
            foreach ($targets as $t) {
                if ($t['dimension'] === 'channel' && $filterChannel !== '' && $t['ref_value'] !== $filterChannel) continue;
                if ($t['dimension'] === 'location' && $filterLoc && (int)$t['ref_id'] !== $filterLoc) continue;
                if ($t['dimension'] === 'school' && $filterSchool && (int)$t['ref_id'] !== $filterSchool) continue;
                $rows[] = self::row($t, $achByMonth[$period][$t['dimension']][$t['ref_key']] ?? ['amount' => 0.0, 'qty' => 0.0]);
            }
        } else {
            $grouped = [];
            foreach ($targets as $t) {
                if ($t['dimension'] === 'channel' && $filterChannel !== '' && $t['ref_value'] !== $filterChannel) continue;
                if ($t['dimension'] === 'location' && $filterLoc && (int)$t['ref_id'] !== $filterLoc) continue;
                if ($t['dimension'] === 'school' && $filterSchool && (int)$t['ref_id'] !== $filterSchool) continue;
                $gk = $t['dimension'] . '|' . $t['ref_key'];
                if (!isset($grouped[$gk])) {
                    $grouped[$gk] = $t + ['_ach_amount' => 0.0, '_ach_qty' => 0.0, '_seen_months' => []];
                    $grouped[$gk]['target_amount'] = 0.0;
                    $grouped[$gk]['target_qty'] = null;
                    $grouped[$gk]['period'] = "$period..$toPeriod";
                }
                $grouped[$gk]['target_amount'] = round((float)$grouped[$gk]['target_amount'] + (float)$t['target_amount'], 2);
                if ($t['target_qty'] !== null) {
                    $grouped[$gk]['target_qty'] = round((float)($grouped[$gk]['target_qty'] ?? 0) + (float)$t['target_qty'], 3);
                }
                $m = (string)$t['period'];
                if (!isset($grouped[$gk]['_seen_months'][$m])) {
                    $grouped[$gk]['_seen_months'][$m] = true;
                    $a = $achByMonth[$m][$t['dimension']][$t['ref_key']] ?? ['amount' => 0.0, 'qty' => 0.0];
                    $grouped[$gk]['_ach_amount'] = round($grouped[$gk]['_ach_amount'] + $a['amount'], 2);
                    $grouped[$gk]['_ach_qty'] = round($grouped[$gk]['_ach_qty'] + $a['qty'], 3);
                }
            }
            foreach ($grouped as $g) {
                $rows[] = self::row($g, ['amount' => $g['_ach_amount'], 'qty' => $g['_ach_qty']]);
            }
        }
        $sum = [];
        foreach ($rows as $r) {
            $sum[$r['dimension']]['target'] = round(($sum[$r['dimension']]['target'] ?? 0) + $r['target_amount'], 2);
            $sum[$r['dimension']]['achieved'] = round(($sum[$r['dimension']]['achieved'] ?? 0) + $r['achieved_amount'], 2);
        }
        foreach ($sum as $d => $x) $sum[$d]['pct'] = $x['target'] > 0 ? round($x['achieved'] / $x['target'] * 100, 1) : null;
        $firstTs = strtotime($period . '-01');
        $lastTs = strtotime(date('Y-m-t', strtotime($toPeriod . '-01')));
        $days = (int)round(($lastTs - $firstTs) / 86400) + 1;
        $todayTs = strtotime(date('Y-m-d'));
        $elapsed = $todayTs < $firstTs ? 0 : ($todayTs > $lastTs ? $days : (int)round(($todayTs - $firstTs) / 86400) + 1);
        Response::success([
            'period' => $period,
            'to_period' => $toPeriod,
            'rows' => $rows,
            'summary' => $sum,
            'unattributed' => $unattrByDim,
            'basis' => self::BASIS_NOTE,
            'month' => ['days' => $days, 'elapsed' => $elapsed, 'pace_pct' => round($elapsed / max(1, $days) * 100, 1)],
        ]);
    }

    // GET /targets/{id}/breakdown — contributing invoices, credit/debit notes, POS bills and POS returns for one target
    public function breakdown(Request $request): void
    {
        $id = (int)$request->param('id');
        $t = Database::fetch('SELECT * FROM sales_targets WHERE id = ?', [$id]);
        if (!$t) throw AppException::notFound('Target');
        $period = (string)$t['period'];
        $toPeriodRaw = trim((string)$request->query('to_period', ''));
        $toPeriod = $toPeriodRaw !== '' ? $this->period($toPeriodRaw, 'to_period') : $period;
        if ($toPeriod < $period) throw AppException::validation(['to_period' => 'End month must be on or after the start month']);
        $from = $period . '-01';
        $toExcl = date('Y-m-d', strtotime($toPeriod . '-01 +1 month'));
        $dim = (string)$t['dimension'];
        $key = (string)$t['ref_key'];
        $docs = self::contributingDocs($from, $toExcl, $dim, $key);
        $totalAmount = round(array_sum(array_map(fn($d) => (float)$d['amount'], $docs)), 2);
        $totalQty = round(array_sum(array_map(fn($d) => (float)$d['qty'], $docs)), 3);
        Response::success([
            'target' => self::row($t, ['amount' => $totalAmount, 'qty' => $totalQty]),
            'period' => $period,
            'to_period' => $toPeriod,
            'basis' => self::BASIS_NOTE,
            'documents' => $docs,
            'totals' => ['amount' => $totalAmount, 'qty' => $totalQty, 'count' => count($docs)],
        ]);
    }

    // GET /targets/subjects?dimension= — what a target can be set for
    public function subjects(Request $request): void
    {
        $dim = (string)$request->query('dimension', 'salesperson');
        $out = match ($dim) {
            'salesperson' => Database::fetchAll("SELECT id, name AS label FROM staff WHERE is_salesperson = 1 AND is_active = 1 ORDER BY name"),
            'school' => Database::fetchAll('SELECT id, name AS label FROM schools WHERE is_active = 1 ORDER BY name'),
            'location' => Database::fetchAll("SELECT id, name AS label FROM locations WHERE tracks_stock = 1 AND is_active = 1 ORDER BY name"),
            'channel' => array_map(fn($k, $v) => ['value' => $k, 'label' => $v], array_keys(self::CHANNELS), array_values(self::CHANNELS)),
            default => throw AppException::validation(['dimension' => 'Choose salesperson, school, channel or location']),
        };
        Response::success($out);
    }

    // POST /targets { period, dimension, ref_id | ref_value, target_amount, target_qty?, notes? }
    public function store(Request $request): void
    {
        $d = $this->read($request, true);
        $id = Database::transaction(function () use ($request, $d) {
            if (Database::value('SELECT 1 FROM sales_targets WHERE period = ? AND dimension = ? AND ref_key = ?', [$d['period'], $d['dimension'], $d['ref_key']])) {
                throw AppException::conflict('A target for ' . $d['label'] . ' in ' . $d['period'] . ' already exists — edit it instead.');
            }
            unset($d['label']);
            $id = Database::insert('sales_targets', $d + ['created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'target_set', 'sales_targets', $id, null, $d);
            return $id;
        });
        Response::success(self::one($id), 'Target saved', 201);
    }

    // PUT /targets/{id} { target_amount, target_qty?, notes? }
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $d = ['target_amount' => $in->money('target_amount', true, true, 999999999.99, 'Target amount'), 'target_qty' => $in->qty('target_qty', false, false, 'Target quantity'), 'notes' => $in->str('notes', false, 255)];
        $in->done();
        Database::transaction(function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM sales_targets WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Target');
            EditVersion::claim('sales_targets', $id, EditVersion::from($request->body()), 'This target');
            Database::update('sales_targets', $d, ['id' => $id]);
            Audit::log($request, 'target_changed', 'sales_targets', $id, ['target_amount' => $old['target_amount']], $d);
        });
        Response::success(self::one($id), 'Target saved');
    }

    // DELETE /targets/{id}
    public function destroy(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $old = Database::fetch('SELECT * FROM sales_targets WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Target');
            Database::execute('DELETE FROM sales_targets WHERE id = ?', [$id]);
            Audit::log($request, 'target_removed', 'sales_targets', $id, $old, null);
        });
        Response::success(null, 'Target removed');
    }

    /**
     * POST /targets/copy { from_period, to_period, dimension?, overwrite? } — last month's targets as this month's start.
     * Existing targets of the month are kept unless overwrite is set.
     */
    public function copy(Request $request): void
    {
        $in = new Input($request->body());
        $from = $this->period((string)$in->str('from_period', true, 7, 'Copy from'));
        $to = $this->period((string)$in->str('to_period', true, 7, 'Copy to'));
        $dim = $in->enum('dimension', self::DIMENSIONS, false);
        $over = $in->bool('overwrite');
        $in->done();
        if ($from === $to) throw AppException::validation(['to_period' => 'Choose a different month to copy into']);
        $res = Database::transaction(function () use ($request, $from, $to, $dim, $over) {
            $src = Database::fetchAll('SELECT * FROM sales_targets WHERE period = ?' . ($dim ? ' AND dimension = ?' : ''), $dim ? [$from, $dim] : [$from]);
            if (!$src) throw AppException::businessRule('There are no targets in ' . $from . ' to copy.');
            $added = 0;
            $updated = 0;
            foreach ($src as $t) {
                $ex = Database::fetch('SELECT id FROM sales_targets WHERE period = ? AND dimension = ? AND ref_key = ?', [$to, $t['dimension'], $t['ref_key']]);
                if ($ex) {
                    if (!$over) continue;
                    Database::update('sales_targets', ['target_amount' => $t['target_amount'], 'target_qty' => $t['target_qty'], 'notes' => $t['notes']], ['id' => (int)$ex['id']]);
                    $updated++;
                } else {
                    Database::insert('sales_targets', ['period' => $to, 'dimension' => $t['dimension'], 'ref_id' => $t['ref_id'], 'ref_value' => $t['ref_value'], 'ref_key' => $t['ref_key'],
                        'target_amount' => $t['target_amount'], 'target_qty' => $t['target_qty'], 'notes' => $t['notes'], 'created_by' => (int)$request->user['user_id']]);
                    $added++;
                }
            }
            Audit::log($request, 'targets_copied', 'sales_targets', null, ['from' => $from], ['to' => $to, 'added' => $added, 'updated' => $updated]);
            return ['added' => $added, 'updated' => $updated, 'skipped' => count($src) - $added - $updated];
        });
        Response::success($res, "Copied: {$res['added']} added" . ($res['updated'] ? ", {$res['updated']} replaced" : '') . ($res['skipped'] ? ", {$res['skipped']} already set" : ''));
    }

    // ── Achievement ─────────────────────────────────────────────────────────────────────────────

    /**
     * Sales and pieces of one month, by the dimension's key (GA3-31, D-15):
     * - Orders: sales invoices + customer debit notes (excluding POS on-account mirrors source_type='pos_bill')
     *   less all credit notes (both dispatch-return and standalone manual credit notes).
     * - POS: per-line salesperson (falling back to bill header) with prorated bill discount (matching Payroll::commissionLineSubquery),
     *   less FULL returned value across all return types (cash refund, credit voucher, exchange, account offset).
     * - Channels: keeps retail_pos (shops) and stall (school stalls) distinct while still populating legacy 'counter' (all POS).
     * @return array<string,array{amount:float,qty:float}> ref_key => figures
     */
    public static function achievement(string $period, string $dimension): array
    {
        $from = $period . '-01';
        $to = date('Y-m-d', strtotime("$from +1 month"));   // exclusive
        $invKey = [
            'salesperson' => 'so.salesperson_id',
            'school' => 'COALESCE(so.school_id, d.school_id)',
            'channel' => 'so.channel',
            'location' => 'i.location_id',
        ][$dimension];
        $out = [];
        $add = function (array $rows, int $sign) use (&$out) {
            foreach ($rows as $r) {
                if ($r['k'] === null || $r['k'] === '') continue;
                $k = (string)$r['k'];
                $out[$k] ??= ['amount' => 0.0, 'qty' => 0.0];
                $out[$k]['amount'] += $sign * (float)$r['amount'];
                $out[$k]['qty'] += $sign * (float)$r['qty'];
            }
        };

        // 1. Order sales invoices & customer debit notes (GA3-10: exclude source_type = 'pos_bill').
        $add(Database::fetchAll(
            "SELECT $invKey AS k, SUM(i.total) AS amount,
                    COALESCE(SUM(IF(i.source_type = 'dispatch', (SELECT SUM(dl.qty) FROM dispatch_lines dl WHERE dl.dispatch_id = i.source_id), 0)), 0) AS qty
               FROM invoices i
               LEFT JOIN invoices orig ON orig.id = i.ref_invoice_id
               LEFT JOIN sales_orders so ON so.id = COALESCE(i.so_id, orig.so_id)
               LEFT JOIN dispatches d ON i.source_type = 'dispatch' AND d.id = i.source_id
              WHERE i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                AND i.invoice_date >= ? AND i.invoice_date < ?
              GROUP BY k", [$from, $to]), 1);

        // 2. Credit notes (dispatch returns + standalone manual credit notes; excluding POS on-account return offsets counted in step 4).
        $add(Database::fetchAll(
            "SELECT $invKey AS k, SUM(i.total) AS amount,
                    COALESCE(SUM(IF(i.source_type = 'sales_return', (SELECT SUM(x.qty) FROM sales_return_lines x WHERE x.return_id = i.source_id), 0)), 0) AS qty
               FROM invoices i
               LEFT JOIN invoices orig ON orig.id = i.ref_invoice_id
               LEFT JOIN sales_orders so ON so.id = COALESCE(i.so_id, orig.so_id)
               LEFT JOIN dispatches d ON orig.source_type = 'dispatch' AND d.id = orig.source_id
               LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
              WHERE i.doc_type = 'credit_note' AND i.status <> 'cancelled'
                AND (sr.id IS NULL OR sr.source_type <> 'pos_bill')
                AND i.invoice_date >= ? AND i.invoice_date < ?
              GROUP BY k", [$from, $to]), -1);

        // 3. Counter and stall bills (per-line salesperson + prorated bill discount, matching Payroll::commissionLineSubquery).
        $posNet = ReportController::posLineNetExpr('pl', 'b');
        $posLineKey = [
            'salesperson' => 'COALESCE(pl.salesperson_id, b.salesperson_id)',
            'school' => 'COALESCE(b.school_id, it.school_id)',
            'channel' => "IF(l.type = 'stall', 'stall', 'retail_pos')",
            'location' => 'b.location_id',
        ][$dimension];
        $posSalesRows = Database::fetchAll(
            "SELECT $posLineKey AS k,
                    ROUND(SUM(CASE WHEN pl.id IS NULL THEN b.net_amount ELSE $posNet END), 2) AS amount,
                    COALESCE(SUM(pl.qty), 0) AS qty
               FROM pos_bills b
               JOIN locations l ON l.id = b.location_id
               LEFT JOIN pos_bill_lines pl ON pl.bill_id = b.id
               LEFT JOIN item_variants v ON v.id = pl.variant_id
               LEFT JOIN items it ON it.id = v.item_id
              WHERE b.status <> 'void' AND b.billed_at >= ? AND b.billed_at < ?
              GROUP BY k", [$from, $to]);
        $add($posSalesRows, 1);
        if ($dimension === 'channel') {
            $totAmt = array_sum(array_map(fn($r) => (float)$r['amount'], $posSalesRows));
            $totQty = array_sum(array_map(fn($r) => (float)$r['qty'], $posSalesRows));
            if ($totAmt != 0.0 || $totQty != 0.0) {
                $add([['k' => 'counter', 'amount' => $totAmt, 'qty' => $totQty]], 1);
            }
        }

        // 4. Counter and stall returns (FULL net returned value across cash refund, credit voucher, exchange and account offset).
        $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
        $retLineKey = [
            'salesperson' => 'COALESCE(pl.salesperson_id, b.salesperson_id)',
            'school' => 'COALESCE(b.school_id, it.school_id)',
            'channel' => "IF(l.type = 'stall', 'stall', 'retail_pos')",
            'location' => 'r.location_id',
        ][$dimension];
        $posRetRows = Database::fetchAll(
            "SELECT $retLineKey AS k,
                    ROUND(SUM($retNet), 2) AS amount,
                    COALESCE(SUM(x.qty), 0) AS qty
               FROM sales_returns r
               JOIN sales_return_lines x ON x.return_id = r.id
               JOIN pos_bills b ON b.id = r.source_id
               JOIN locations l ON l.id = r.location_id
               LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
               LEFT JOIN item_variants v ON v.id = x.variant_id
               LEFT JOIN items it ON it.id = v.item_id
              WHERE r.source_type = 'pos_bill' AND r.return_date >= ? AND r.return_date < ?
              GROUP BY k", [$from, $to]);
        $add($posRetRows, -1);
        if ($dimension === 'channel') {
            $totAmt = array_sum(array_map(fn($r) => (float)$r['amount'], $posRetRows));
            $totQty = array_sum(array_map(fn($r) => (float)$r['qty'], $posRetRows));
            if ($totAmt != 0.0 || $totQty != 0.0) {
                $add([['k' => 'counter', 'amount' => $totAmt, 'qty' => $totQty]], -1);
            }
        }

        foreach ($out as &$v) { $v['amount'] = round($v['amount'], 2); $v['qty'] = round($v['qty'], 3); }
        return $out;
    }

    /** Sales in a month with NULL attribution for a dimension (e.g. bills/orders missing salesperson or school). */
    public static function unattributed(string $period, string $dimension): array
    {
        if (!in_array($dimension, ['salesperson', 'school'], true)) {
            return ['amount' => 0.0, 'qty' => 0.0, 'docs' => 0];
        }
        $from = $period . '-01';
        $to = date('Y-m-d', strtotime("$from +1 month"));
        $posNet = ReportController::posLineNetExpr('pl', 'b');
        $invCond = $dimension === 'salesperson' ? 'so.salesperson_id IS NULL' : 'COALESCE(so.school_id, d.school_id) IS NULL';
        $posCond = $dimension === 'salesperson' ? 'COALESCE(pl.salesperson_id, b.salesperson_id) IS NULL' : 'COALESCE(b.school_id, it.school_id) IS NULL';
        $o = Database::fetch(
            "SELECT COUNT(DISTINCT i.id) AS docs, COALESCE(SUM(i.total),0) AS amount,
                    COALESCE(SUM(IF(i.source_type = 'dispatch', (SELECT SUM(dl.qty) FROM dispatch_lines dl WHERE dl.dispatch_id = i.source_id), 0)), 0) AS qty
               FROM invoices i
               LEFT JOIN sales_orders so ON so.id = i.so_id
               LEFT JOIN dispatches d ON i.source_type = 'dispatch' AND d.id = i.source_id
              WHERE i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                AND i.invoice_date >= ? AND i.invoice_date < ? AND $invCond", [$from, $to]
        );
        $p = Database::fetch(
            "SELECT COUNT(DISTINCT b.id) AS docs,
                    ROUND(COALESCE(SUM(CASE WHEN pl.id IS NULL THEN b.net_amount ELSE $posNet END), 0), 2) AS amount,
                    COALESCE(SUM(pl.qty), 0) AS qty
               FROM pos_bills b
               LEFT JOIN pos_bill_lines pl ON pl.bill_id = b.id
               LEFT JOIN item_variants v ON v.id = pl.variant_id
               LEFT JOIN items it ON it.id = v.item_id
              WHERE b.status <> 'void' AND b.billed_at >= ? AND b.billed_at < ? AND $posCond", [$from, $to]
        );
        return [
            'docs' => (int)($o['docs'] ?? 0) + (int)($p['docs'] ?? 0),
            'amount' => round((float)($o['amount'] ?? 0) + (float)($p['amount'] ?? 0), 2),
            'qty' => round((float)($o['qty'] ?? 0) + (float)($p['qty'] ?? 0), 3),
        ];
    }

    /** Contributing documents behind one target for drill-down. */
    public static function contributingDocs(string $from, string $toExcl, string $dimension, string $key): array
    {
        $docs = [];
        $invKey = [
            'salesperson' => 'so.salesperson_id',
            'school' => 'COALESCE(so.school_id, d.school_id)',
            'channel' => 'so.channel',
            'location' => 'i.location_id',
        ][$dimension];
        // Invoices & debit notes + credit notes
        if ($dimension !== 'channel' || !in_array($key, ['counter', 'retail_pos', 'stall'], true)) {
            $invs = Database::fetchAll(
                "SELECT i.id, i.invoice_no AS doc_no, i.invoice_date AS doc_date, i.doc_type,
                        COALESCE(pt.name, 'Walk-in') AS party, l.name AS location,
                        IF(i.doc_type = 'credit_note', -i.total, i.total) AS amount,
                        IF(i.doc_type = 'credit_note',
                           -COALESCE(IF(i.source_type = 'sales_return', (SELECT SUM(x.qty) FROM sales_return_lines x WHERE x.return_id = i.source_id), 0), 0),
                           COALESCE(IF(i.source_type = 'dispatch', (SELECT SUM(dl.qty) FROM dispatch_lines dl WHERE dl.dispatch_id = i.source_id), 0), 0)) AS qty
                   FROM invoices i
                   LEFT JOIN parties pt ON pt.id = i.party_id
                   LEFT JOIN locations l ON l.id = i.location_id
                   LEFT JOIN invoices orig ON orig.id = i.ref_invoice_id
                   LEFT JOIN sales_orders so ON so.id = COALESCE(i.so_id, orig.so_id)
                   LEFT JOIN dispatches d ON COALESCE(i.source_type, orig.source_type) = 'dispatch' AND d.id = IF(i.source_type = 'dispatch', i.source_id, orig.source_id)
                   LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
                  WHERE i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                    AND (i.doc_type <> 'credit_note' OR sr.id IS NULL OR sr.source_type <> 'pos_bill')
                    AND i.invoice_date >= ? AND i.invoice_date < ? AND $invKey = ?
                  ORDER BY i.invoice_date DESC, i.id DESC LIMIT 300",
                [$from, $toExcl, $key]
            );
            foreach ($invs as $x) {
                $kind = $x['doc_type'] === 'credit_note' ? 'Credit note' : ($x['doc_type'] === 'debit_note' ? 'Debit note' : 'Invoice');
                $link = $x['doc_type'] === 'sales' ? '/accounts/invoices/' . (int)$x['id'] : '/accounts/notes/' . (int)$x['id'];
                $docs[] = ['doc_date' => $x['doc_date'], 'kind' => $kind, 'doc_no' => $x['doc_no'], 'party' => $x['party'], 'location' => $x['location'], 'qty' => round((float)$x['qty'], 3), 'amount' => round((float)$x['amount'], 2), 'url' => $link];
            }
        }
        // POS bills + POS returns
        if ($dimension !== 'channel' || in_array($key, ['counter', 'retail_pos', 'stall'], true)) {
            $posNet = ReportController::posLineNetExpr('pl', 'b');
            $posCond = match ($dimension) {
                'salesperson' => 'COALESCE(pl.salesperson_id, b.salesperson_id) = ?',
                'school' => 'COALESCE(b.school_id, it.school_id) = ?',
                'location' => 'b.location_id = ?',
                default => $key === 'stall' ? "l.type = 'stall'" : ($key === 'retail_pos' ? "l.type <> 'stall'" : '1 = 1'),
            };
            $p = [$from, $toExcl];
            if (str_contains($posCond, '?')) $p[] = $key;
            foreach (Database::fetchAll(
                "SELECT b.id, b.bill_no AS doc_no, DATE(b.billed_at) AS doc_date,
                        COALESCE(NULLIF(st.name,''), NULLIF(b.customer_name,''), pt.name, 'Walk-in') AS party, l.name AS location,
                        ROUND(SUM(CASE WHEN pl.id IS NULL THEN b.net_amount ELSE $posNet END), 2) AS amount,
                        COALESCE(SUM(pl.qty), 0) AS qty
                   FROM pos_bills b JOIN locations l ON l.id = b.location_id
                   LEFT JOIN pos_bill_lines pl ON pl.bill_id = b.id
                   LEFT JOIN item_variants v ON v.id = pl.variant_id LEFT JOIN items it ON it.id = v.item_id
                   LEFT JOIN students st ON st.id = b.student_id LEFT JOIN parties pt ON pt.id = b.party_id
                  WHERE b.status <> 'void' AND b.billed_at >= ? AND b.billed_at < ? AND $posCond
                  GROUP BY b.id, b.bill_no, doc_date, party, l.name ORDER BY doc_date DESC, b.id DESC LIMIT 300",
                $p
            ) as $x) {
                $docs[] = ['doc_date' => $x['doc_date'], 'kind' => 'POS bill', 'doc_no' => $x['doc_no'], 'party' => $x['party'], 'location' => $x['location'], 'qty' => round((float)$x['qty'], 3), 'amount' => round((float)$x['amount'], 2), 'url' => '/print/pos-bills/' . (int)$x['id']];
            }
            $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
            $retCond = match ($dimension) {
                'salesperson' => 'COALESCE(pl.salesperson_id, b.salesperson_id) = ?',
                'school' => 'COALESCE(b.school_id, it.school_id) = ?',
                'location' => 'r.location_id = ?',
                default => $key === 'stall' ? "l.type = 'stall'" : ($key === 'retail_pos' ? "l.type <> 'stall'" : '1 = 1'),
            };
            $pr = [$from, $toExcl];
            if (str_contains($retCond, '?')) $pr[] = $key;
            foreach (Database::fetchAll(
                "SELECT r.id, r.return_no AS doc_no, r.return_date AS doc_date,
                        CASE WHEN prm.voucher_id IS NOT NULL THEN 'voucher' ELSE r.refund_type END AS refund_type,
                        COALESCE(NULLIF(st.name,''), NULLIF(b.customer_name,''), pt.name, 'Walk-in') AS party, l.name AS location,
                        -ROUND(SUM($retNet), 2) AS amount, -COALESCE(SUM(x.qty), 0) AS qty
                   FROM sales_returns r JOIN sales_return_lines x ON x.return_id = r.id
                   JOIN pos_bills b ON b.id = r.source_id JOIN locations l ON l.id = r.location_id
                   LEFT JOIN pos_return_meta prm ON prm.return_id = r.id
                   LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                   LEFT JOIN item_variants v ON v.id = x.variant_id LEFT JOIN items it ON it.id = v.item_id
                   LEFT JOIN students st ON st.id = b.student_id LEFT JOIN parties pt ON pt.id = b.party_id
                  WHERE r.source_type = 'pos_bill' AND r.return_date >= ? AND r.return_date < ? AND $retCond
                  GROUP BY r.id, r.return_no, r.return_date, r.refund_type, prm.voucher_id, party, l.name ORDER BY r.return_date DESC, r.id DESC LIMIT 300",
                $pr
            ) as $x) {
                $docs[] = ['doc_date' => $x['doc_date'], 'kind' => 'POS return (' . $x['refund_type'] . ')', 'doc_no' => $x['doc_no'], 'party' => $x['party'], 'location' => $x['location'], 'qty' => round((float)$x['qty'], 3), 'amount' => round((float)$x['amount'], 2), 'url' => '/sales/dispatch?tab=returns&q=' . urlencode((string)$x['doc_no'])];
            }
        }
        usort($docs, fn($a, $b) => strcmp((string)$b['doc_date'], (string)$a['doc_date']) ?: strcmp((string)$b['doc_no'], (string)$a['doc_no']));
        return $docs;
    }

    /** Inclusive list of YYYY-MM strings between two valid months. */
    private static function monthRange(string $from, string $to): array
    {
        $months = [];
        for ($t = strtotime($from . '-01'), $end = strtotime($to . '-01'); $t <= $end && count($months) <= 13; $t = strtotime('+1 month', $t)) {
            $months[] = date('Y-m', $t);
        }
        return $months;
    }

    /** A target row for the screen and the report, with its subject's name and the achievement. */
    public static function row(array $t, array $ach): array
    {
        $achieved = round((float)$ach['amount'], 2);
        $target = (float)$t['target_amount'];
        $tq = $t['target_qty'] !== null ? (float)$t['target_qty'] : null;
        return [
            'id' => (int)$t['id'], 'version' => (int)($t['version'] ?? 1), 'period' => $t['period'], 'dimension' => $t['dimension'], 'ref_id' => $t['ref_id'] !== null ? (int)$t['ref_id'] : null, 'ref_value' => $t['ref_value'],
            'ref_name' => self::name($t['dimension'], $t['ref_id'] !== null ? (int)$t['ref_id'] : null, $t['ref_value']), 'target_amount' => $target, 'target_qty' => $tq, 'notes' => $t['notes'],
            'achieved_amount' => $achieved, 'achieved_qty' => round((float)$ach['qty'], 3), 'remaining' => round(max(0.0, $target - $achieved), 2),
            'pct' => $target > 0 ? round($achieved / $target * 100, 1) : null, 'qty_pct' => $tq ? round((float)$ach['qty'] / $tq * 100, 1) : null,
        ];
    }

    public static function name(string $dimension, ?int $id, ?string $value): string
    {
        return match ($dimension) {
            'salesperson' => (string)(Database::value('SELECT name FROM staff WHERE id = ?', [$id]) ?? ('Salesperson #' . $id)),
            'school' => (string)(Database::value('SELECT name FROM schools WHERE id = ?', [$id]) ?? ('School #' . $id)),
            'location' => (string)(Database::value('SELECT name FROM locations WHERE id = ?', [$id]) ?? ('Location #' . $id)),
            default => self::CHANNELS[$value] ?? (string)$value,
        };
    }

    private static function one(int $id): array
    {
        $t = Database::fetch('SELECT * FROM sales_targets WHERE id = ?', [$id]);
        if (!$t) throw AppException::notFound('Target');
        return self::row($t, self::achievement($t['period'], $t['dimension'])[$t['ref_key']] ?? ['amount' => 0, 'qty' => 0]);
    }

    private function period(string $p, string $field = 'period'): string
    {
        if (!preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $p)) throw AppException::validation([$field => 'Choose a month (YYYY-MM)']);
        if ($p < '2000-01' || $p > date('Y-m', strtotime('+36 months'))) throw AppException::validation([$field => 'That month is out of range']);
        return $p;
    }

    private function read(Request $request, bool $creating): array
    {
        $in = new Input($request->body());
        $period = (string)$in->str('period', true, 7, 'Month');
        $dim = $in->enum('dimension', self::DIMENSIONS, true, null, 'Target for');
        $refId = $in->int('ref_id', false, 1);
        $refVal = $in->str('ref_value', false, 20);
        $amount = $in->money('target_amount', true, true, 999999999.99, 'Target amount');
        $qty = $in->qty('target_qty', false, false, 'Target quantity');
        $notes = $in->str('notes', false, 255);
        $in->done();
        $period = $this->period($period);
        $errors = [];
        $label = '';
        if ($dim === 'channel') {
            if (!$refVal || !isset(self::CHANNELS[$refVal])) $errors['ref_value'] = 'Choose a channel';
            $refId = null;
            $key = (string)$refVal;
            $label = self::CHANNELS[$refVal] ?? '';
        } else {
            $refVal = null;
            $table = ['salesperson' => 'staff', 'school' => 'schools', 'location' => 'locations'][$dim];
            if (!$refId || !Database::value("SELECT 1 FROM `$table` WHERE id = ?", [$refId])) $errors['ref_id'] = 'Choose who the target is for';
            elseif ($dim === 'salesperson' && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_salesperson = 1', [$refId])) $errors['ref_id'] = 'This person is not marked as a salesperson in Staff';
            $key = (string)$refId;
            $label = $errors ? '' : self::name($dim, $refId, null);
        }
        if ($errors) throw AppException::validation($errors);
        return ['period' => $period, 'dimension' => $dim, 'ref_id' => $refId, 'ref_value' => $refVal, 'ref_key' => $key, 'target_amount' => $amount, 'target_qty' => $qty, 'notes' => $notes, 'label' => $label];
    }
}
