<?php
declare(strict_types=1);

/**
 * What a school earned: sales before GST, less the cost of the pieces sold (made or bought), less the school's own expenses.
 * Pieces made and not sold yet are stock, not a cost of the season; what was spent on making them is shown apart.
 */
final class SchoolProfit
{
    /** @return array<int, array{counter: float, orders: float, returns: float, counter_back: float, net: float, taxable: float, cost: float, no_cost: float, expenses: float}> by school id */
    public static function between(string $from, string $to, ?int $schoolId, ?array $user, array $f = [], bool $returns = true): array
    {
        $out = [];
        $add = function (array $rows, int $sign, string $as) use (&$out): void {
            foreach ($rows as $x) {
                $s = &$out[(int)$x['sid']];
                $s ??= ['counter' => 0.0, 'orders' => 0.0, 'returns' => 0.0, 'counter_back' => 0.0, 'net' => 0.0, 'taxable' => 0.0, 'cost' => 0.0, 'no_cost' => 0.0, 'expenses' => 0.0];
                $s[$sign > 0 ? $as : 'returns'] += (float)$x['total'];
                if ($as === 'counter_back') $s['counter_back'] += (float)$x['total'];
                $s['net'] += $sign * (float)$x['total'];
                $s['taxable'] += $sign * (float)$x['taxable'];
                [$unit] = SalesReports::unitCost((int)$x['variant_id']);
                if ($unit === null) $s['no_cost'] += $sign * (float)$x['qty'];
                else $s['cost'] += $sign * $unit * (float)$x['qty'];
                unset($s);
            }
        };
        $where = function (string $date, string $loc, string $school) use ($from, $to, $schoolId, $user, $f): array {
            $p = [$from, $to];
            $sql = " AND $school IS NOT NULL AND $date BETWEEN ? AND ?" . ($user ? Scope::sql($user, $loc, $p) : '') . ($f ? ReportController::loc($f, $loc, $p) : '');
            if ($schoolId) { $sql .= " AND $school = ?"; $p[] = $schoolId; }
            return [$sql, $p];
        };
        $school = PosSchool::SCHOOL;
        $event = PosSchool::eventJoin();
        $net = ReportController::posLineNetExpr('pl', 'b');
        [$w, $p] = $where('DATE(b.billed_at)', 'b.location_id', $school);
        $add(Database::fetchAll("SELECT $school AS sid, pl.variant_id, SUM(pl.qty) AS qty, SUM($net) AS total, SUM(($net) / (1 + pl.tax_rate / 100)) AS taxable
            FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id $event
            WHERE b.status <> 'void'$w GROUP BY sid, pl.variant_id", $p), 1, 'counter');
        $orderSchool = 'COALESCE(so.school_id, d.school_id)';
        [$tot, $tax] = [ReportController::dispatchLineInvoiceExpr('total', 'dl', 'sl', 'i'), ReportController::dispatchLineInvoiceExpr('taxable', 'dl', 'sl', 'i')];
        [$w, $p] = $where('i.invoice_date', 'i.location_id', $orderSchool);
        $add(Database::fetchAll("SELECT $orderSchool AS sid, dl.variant_id, SUM(dl.qty) AS qty, SUM($tot) AS total, SUM($tax) AS taxable
            FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id JOIN invoices i ON i.id = d.invoice_id AND i.doc_type = 'sales' AND i.status <> 'cancelled'
            JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN sales_orders so ON so.id = d.so_id WHERE 1 = 1$w GROUP BY sid, dl.variant_id", $p), 1, 'orders');
        if ($returns) {
            $back = ReportController::posRetLineNetExpr('x', 'pl', 'b');
            [$w, $p] = $where('r.return_date', 'r.location_id', $school);
            $add(Database::fetchAll("SELECT $school AS sid, x.variant_id, SUM(x.qty) AS qty, SUM($back) AS total, SUM(($back) / (1 + COALESCE(pl.tax_rate, 0) / 100)) AS taxable
                FROM sales_return_lines x JOIN sales_returns r ON r.id = x.return_id AND r.source_type = 'pos_bill' JOIN pos_bills b ON b.id = r.source_id AND b.status <> 'void'
                LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id $event
                WHERE (r.notes IS NULL OR r.notes NOT LIKE 'Undone:%')$w GROUP BY sid, x.variant_id", $p), -1, 'counter_back');
            [$w, $p] = $where('r.return_date', 'r.location_id', 'so.school_id');
            $add(Database::fetchAll("SELECT so.school_id AS sid, x.variant_id, SUM(x.qty) AS qty, SUM(JSON_VALUE(COALESCE(x.credit_money_snapshot, x.money_snapshot), '$.total')) AS total,
                    SUM(JSON_VALUE(COALESCE(x.credit_money_snapshot, x.money_snapshot), '$.taxable')) AS taxable
                FROM sales_return_lines x JOIN sales_returns r ON r.id = x.return_id AND r.source_type = 'dispatch' AND r.credit_note_id IS NOT NULL JOIN sales_orders so ON so.id = r.so_id
                WHERE 1 = 1$w GROUP BY so.school_id, x.variant_id", $p), -1, 'returns');
        }
        [$w, $p] = $where('e.expense_date', 'e.location_id', 'e.ref_id');
        foreach (Database::fetchAll("SELECT e.ref_id AS sid, SUM(e.taxable) AS v FROM expenses e WHERE e.ref_type = 'school' AND e.status = 'posted'$w GROUP BY e.ref_id", $p) as $x) {
            $out[(int)$x['sid']] ??= ['counter' => 0.0, 'orders' => 0.0, 'returns' => 0.0, 'counter_back' => 0.0, 'net' => 0.0, 'taxable' => 0.0, 'cost' => 0.0, 'no_cost' => 0.0, 'expenses' => 0.0];
            $out[(int)$x['sid']]['expenses'] += (float)$x['v'];
        }
        foreach ($out as &$s) $s = array_map(fn($v) => round($v, 2), $s) + ['margin' => round($s['taxable'] - $s['cost'] - $s['expenses'], 2)];
        return $out;
    }

    /** What making pieces cost on a set of work cards; a shirt sent on to a second unit (logo) is not counted again there. */
    public static function making(array $workOrderIds): float
    {
        $cost = 0.0;
        foreach ($workOrderIds as $id) {
            $c = Costing::workOrderCost((int)$id);
            $cost += (float)($c['actual_total_cost'] ?? 0) - (float)($c['own_goods_cost'] ?? 0);
        }
        return round($cost, 2);
    }
}
