<?php
declare(strict_types=1);

/**
 * Profit & Loss by month. Income is only our share of each recharge, never the full collection. A month with a recharge
 * whose share is not set has no profit figure at all.
 *
 * It counts what was earned and bought in the month, not what was paid: a recharge on the day the customer paid (also
 * when a technician still holds the cash), an item sale on its day, goods on the day of the order. Paying a supplier or
 * a provider, and moving money, change no profit. All amounts have their GST inside; GST paid to the government is an
 * expense on the day it is paid.
 */
class AdminProfitLossController
{
    public function index(Request $r): void
    {
        [$from, $to] = AdminProviderShareController::month($r); $before = Vv::addMonths($from, -1);
        $now = self::month($from, $to); $year = [];
        foreach (AdminGstController::yearMonths($from) as $m) { $x = $m === $from ? $now : self::month($m, date('Y-m-t', strtotime($m))); $year[] = ['month' => substr($m, 0, 7), 'income' => $x['income'], 'costs' => $x['costs'], 'profit' => $x['profit']]; }
        Response::success($now + ['month' => substr($from, 0, 7), 'from' => $from, 'to' => $to, 'before' => ['month' => substr($before, 0, 7)] + self::month($before, date('Y-m-t', strtotime($before))), 'year' => $year, 'not_set' => Shares::notSet(min($to, date('Y-m-d'))),
            'with_staff' => round(array_sum(array_column(Books::withStaff(), 'amount')), 2)]);
    }

    /** @return array{lines:array,income:?float,costs:float,profit:?float,missing:array,collected:float,online:float} */
    public static function month(string $from, string $to): array
    {
        $t = Vv::tenant(); $p = [$t, $from, $to]; $shares = Shares::totals($from, $to); $missing = Shares::missing($shares); $lines = [];
        $sum = static fn(string $k): float => round(array_sum(array_column($shares, $k)), 2);
        $add = static function (string $side, string $key, string $label, ?float $amount, ?string $url = null) use (&$lines): void { if ($amount === null || abs($amount) > 0.004) $lines[] = ['side' => $side, 'key' => $key, 'label' => $label, 'amount' => $amount, 'url' => $url]; };
        foreach ($shares as $s => $x) {
            $name = $s === '' ? 'Bills with no service' : $s;
            if ($x['collected'] > 0) $add('income', "share-$s", "Our share, $name", $x['collected_unset'] > 0 ? null : $x['collected_ours'], '/provider-share');
            if ($x['online'] > 0) $add('income', "online-$s", "Our share, $name paid online", $x['online_unset'] > 0 ? null : $x['online_ours'], '/provider-share');
        }
        $add('income', 'own', 'Installation and items on customer bills', $sum('own'), '/collections');
        $add('income', 'sales', 'Items sold', (float)Database::fetch('SELECT COALESCE(SUM(' . AdminMptvSaleController::totalSql() . "), 0) AS a FROM mptv_sales s WHERE s.tenant_id = ? AND s.status IN ('confirmed','invoiced','closed') AND s.sold_on BETWEEN ? AND ?", $p)['a'], '/sales');
        foreach (Database::fetchAll("SELECT type, SUM(amount) AS a FROM other_incomes WHERE tenant_id = ? AND status = 'posted' AND income_on BETWEEN ? AND ? GROUP BY type ORDER BY a DESC", $p) as $i) $add('income', 'income-' . $i['type'], $i['type'], (float)$i['a'], '/other-income');
        $add('cost', 'purchases', 'Purchases from suppliers', (float)Database::fetch("SELECT COALESCE(SUM(amount), 0) AS a FROM mptv_vendor_ledger WHERE tenant_id = ? AND kind = 'purchase' AND entry_date BETWEEN ? AND ?", $p)['a'], '/inventory/purchases');
        // An old ONT exchanged with the supplier: we owe them less, so the purchases cost less.
        $add('cost', 'exchanged', 'Old items given back to suppliers', -(float)Database::fetch("SELECT COALESCE(SUM(amount), 0) AS a FROM item_returns WHERE tenant_id = ? AND status = 'exchanged' AND done_on BETWEEN ? AND ?", $p)['a'], '/returns');
        foreach (Database::fetchAll("SELECT type, SUM(amount) AS a FROM expenses WHERE tenant_id = ? AND status = 'posted' AND expense_on BETWEEN ? AND ? GROUP BY type ORDER BY a DESC", $p) as $e) $add('cost', 'expense-' . $e['type'], $e['type'], (float)$e['a'], '/expenses');
        $total = static fn(string $side): float => round(array_sum(array_map(static fn($l) => $l['side'] === $side ? (float)$l['amount'] : 0.0, $lines)), 2);
        $income = $missing ? null : $total('income'); $costs = $total('cost');
        return ['lines' => $lines, 'income' => $income, 'costs' => $costs, 'profit' => $income === null ? null : round($income - $costs, 2), 'missing' => $missing, 'collected' => $sum('collected'), 'online' => $sum('online')];
    }
}
