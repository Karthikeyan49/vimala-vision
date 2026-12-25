<?php
declare(strict_types=1);

/** GST: the registers for one month, and the totals of each month of the financial year. The rules are in helpers/Gst.php. */
class AdminGstController
{
    /** GET /admin/gst?month=YYYY-MM */
    public function index(Request $r): void
    {
        [$from, $to] = AdminProviderShareController::month($r); $covers = Gst::covers(); $sales = $covers === '' ? null : Gst::sales($from, $to); $buy = Gst::purchases($from, $to);
        $ready = $sales !== null && $sales['no_share'] <= 0;
        $online = $covers === 'share' ? array_sum(array_map(static fn($t) => $t['online_ours'], Shares::totals($from, $to))) : 0.0;
        Response::success([
            'month' => substr($from, 0, 7), 'covers' => $covers, 'rate' => Gst::rate(), 'state' => Gst::state(), 'gstin' => Vv::setting('gstin'), 'sac' => Vv::setting('recharge_sac'),
            'no_share' => $sales['no_share'] ?? 0.0, 'online_ours' => round($online, 2),
            'sales' => $ready ? $sales['rows'] : null, 'sales_total' => $ready ? Gst::sum($sales['rows']) : null, 'hsn' => $ready ? Gst::hsn($sales['rows']) : null, 'purchases' => $buy, 'purchases_total' => Gst::sum($buy),
        ]);
    }

    /** GET /admin/gst/months?month=YYYY-MM: every month of that financial year up to now. */
    public function months(Request $r): void
    {
        [$from] = AdminProviderShareController::month($r); $covers = Gst::covers(); $out = [];
        foreach (self::yearMonths($from) as $m) {
            $end = date('Y-m-t', strtotime($m)); $s = $covers === '' ? null : Gst::sales($m, $end); $known = $s !== null && $s['no_share'] <= 0;
            $sold = $known ? Gst::sum($s['rows']) : null; $bought = Gst::sum(Gst::purchases($m, $end));
            $out[] = ['month' => substr($m, 0, 7), 'sales' => $sold, 'purchases' => $bought, 'to_pay' => $sold ? round($sold['tax'] - $bought['tax'], 2) : null];
        }
        Response::success(['covers' => $covers, 'rows' => $out]);
    }

    /** First days of the months from April to March around this day; none after this month. */
    public static function yearMonths(string $day): array
    {
        $y = (int)substr($day, 0, 4) - ((int)substr($day, 5, 2) < 4 ? 1 : 0); $out = [];
        for ($i = 0, $m = "$y-04-01"; $i < 12 && $m <= date('Y-m-d'); $i++, $m = Vv::addMonths($m, 1)) $out[] = $m;
        return $out;
    }
}
