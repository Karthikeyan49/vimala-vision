<?php
declare(strict_types=1);

/** Provider share: our part of each recharge, what is to be paid to each provider, and what was paid. The sums are in helpers/Shares.php. */
class AdminProviderShareController
{
    /** GET /admin/provider-share?month=YYYY-MM */
    public function index(Request $r): void
    {
        [$from, $to] = self::month($r);
        $totals = Shares::totals($from, $to); $paid = Shares::payments($from, $to); $owed = Shares::owed($to); $rows = [];
        foreach (Vv::SERVICES as $s) {
            $t = $totals[$s] ?? ['collected' => 0.0, 'collected_ours' => 0.0, 'collected_unset' => 0.0, 'bills' => 0, 'online' => 0.0, 'online_ours' => 0.0, 'online_unset' => 0.0, 'online_count' => 0, 'own' => 0.0];
            $now = Shares::current($s, min($to, date('Y-m-d'))); $unset = $t['collected_unset'] > 0 || $t['online_unset'] > 0;
            $rows[] = ['service' => $s, 'percent' => $now ? (float)$now['percent'] : null, 'percent_from' => $now['starts_on'] ?? null, 'share_missing' => $unset || !$now,
                'collected' => $t['collected'], 'bills' => $t['bills'], 'ours' => $unset ? null : $t['collected_ours'], 'theirs' => $unset ? null : round($t['collected'] - $t['collected_ours'], 2),
                'online' => $t['online'], 'online_count' => $t['online_count'], 'online_ours' => $unset ? null : $t['online_ours'], 'paid' => $paid[$s]['out'] ?? 0.0, 'received' => $paid[$s]['in'] ?? 0.0, 'owed' => $owed[$s]];
        }
        Response::success(['month' => substr($from, 0, 7), 'from' => $from, 'to' => $to, 'rows' => $rows, 'no_service' => ($totals['']['collected'] ?? 0.0), 'not_set' => Shares::notSet(), 'shares' => $this->shares()]);
    }

    /** The first and last day of ?month=YYYY-MM; left out: this month. */
    public static function month(Request $r): array
    {
        $m = (string)$r->query('month', '');
        $first = preg_match('/^\d{4}-\d{2}$/', $m) && Vv::isDate("$m-01") ? "$m-01" : date('Y-m-01');
        return [$first, date('Y-m-t', strtotime($first))];
    }

    private function shares(): array
    {
        $rows = Database::fetchAll('SELECT h.*, u.name AS made_by FROM provider_shares h LEFT JOIN users u ON u.user_id = h.created_by WHERE h.tenant_id = ? ORDER BY h.service, h.starts_on DESC, h.id DESC', [Vv::tenant()]);
        return array_map(static fn($h) => ['id' => (int)$h['id'], 'service' => $h['service'], 'percent' => (float)$h['percent'], 'starts_on' => $h['starts_on'], 'note' => $h['note'], 'status' => $h['status'], 'cancel_reason' => $h['cancel_reason'], 'made_by' => $h['made_by'], 'made_at' => $h['created_at']], $rows);
    }

    /** A share from a day on. The days before it keep the share they had. */
    public function storeShare(Request $r): void
    {
        $b = $r->body(); $service = Vv::oneOf($b, 'service', 'the service', Vv::SERVICES); $percent = round((float)Vv::number($b, 'percent', 'Our share', 0, 100), 2); $from = Vv::date($b, 'starts_on', 'From', true);
        if ($percent <= 0) Vv::fail('percent', 'Our share must be more than 0');
        $t = Vv::tenant(); $have = Database::fetchAll("SELECT starts_on, percent FROM provider_shares WHERE tenant_id = ? AND service = ? AND status = 'posted' ORDER BY starts_on DESC", [$t, $service]);
        foreach ($have as $h) if ($h['starts_on'] === $from) Vv::fail('starts_on', "$service has a share from this day already. Cancel that one first");
        if ($have && ($from < date('Y-m-01') || $from < $have[0]['starts_on'])) {
            $next = null; foreach ($have as $h) if ($h['starts_on'] > $from) $next = $h['starts_on'];
            Vv::warn($b, "This changes the figures of $service from " . Vv::show($from) . ($next ? ' to ' . Vv::show(Vv::addDays($next, -1)) : ' on') . ', also in months that are over.');
        }
        $row = ['tenant_id' => $t, 'service' => $service, 'percent' => $percent, 'starts_on' => $from, 'note' => Vv::text($b, 'note', 'Note'), 'created_by' => Vv::userId($r)];
        $id = Vv::save(static function () use ($r, $row): int { $id = Database::insert('provider_shares', $row); Vv::audit($r, 'add', 'provider_shares', $id, null, $row); return $id; });
        Response::success(['id' => $id], 'Share saved', 201);
    }

    public function cancelShare(Request $r): void
    {
        Books::cancel($r, 'provider_shares', 'share');
        Response::success(null, 'Share cancelled');
    }

    // ── Payments ──────────────────────────────────────────────────────────────

    public function payments(Request $r): void
    {
        $w = 'p.tenant_id = ?'; $p = [Vv::tenant()];
        Vv::byService($r, 'p.service', $w, $p);
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND p.paid_on $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (p.reference LIKE ? OR p.note LIKE ? OR p.service LIKE ?)'; array_push($p, $l, $l, $l); }
        $sum = Database::fetch("SELECT SUM(p.status = 'posted') AS posted, SUM(p.status = 'cancelled') AS cancelled FROM provider_payments p WHERE $w", $p) ?? [];
        $status = (string)$r->query('status', 'posted');
        if (in_array($status, ['posted', 'cancelled'], true)) { $w .= ' AND p.status = ?'; $p[] = $status; }
        [$rows, $page] = ListQuery::run($r, 'p.*, a.name AS account_name, u.name AS made_by', "FROM provider_payments p JOIN money_accounts a ON a.id = p.account_id LEFT JOIN users u ON u.user_id = p.created_by WHERE $w", $p, ['date' => 'p.paid_on', 'service' => 'p.service', 'amount' => 'p.amount'], 'date', 'desc');
        Response::paginated(array_map(static fn($x) => ['id' => (int)$x['id'], 'service' => $x['service'], 'direction' => $x['direction'], 'amount' => (float)$x['amount'], 'paid_on' => $x['paid_on'], 'account_name' => $x['account_name'], 'reference' => $x['reference'], 'note' => $x['note'], 'status' => $x['status'], 'cancel_reason' => $x['cancel_reason'], 'made_by' => $x['made_by']], $rows), $page, 200,
            ['posted' => (int)($sum['posted'] ?? 0), 'cancelled' => (int)($sum['cancelled'] ?? 0)]);
    }

    public function storePayment(Request $r): void
    {
        $b = $r->body(); $service = Vv::oneOf($b, 'service', 'the provider', Vv::SERVICES); $way = Vv::oneOf($b, 'direction', 'Paid or Received', ['out', 'in'], 'out');
        $amount = Vv::money($b, 'amount', 'Amount', true); $date = Vv::pastDate($b, 'paid_on', 'Date');
        $account = Books::readAccount($b, 'account_id', $way === 'out' ? 'what it was paid from' : 'where it was received', $date, 'paid_on');
        $owed = Shares::owed(date('Y-m-d'))[$service];
        if ($owed === null) Vv::warn($b, "Our share for $service is not set, so what is to be paid is not known.");
        elseif ($way === 'out' && $amount > max(0, $owed) + 0.004) Vv::warn($b, $owed > 0 ? 'Only ' . Vv::inr($owed) . " is to be paid to $service." : "Nothing is to be paid to $service now.");
        elseif ($way === 'in' && $amount > max(0, -$owed) + 0.004) Vv::warn($b, $owed < 0 ? "$service owes us only " . Vv::inr(-$owed) . '.' : "$service does not owe us anything now.");
        $row = ['tenant_id' => Vv::tenant(), 'service' => $service, 'direction' => $way, 'amount' => $amount, 'paid_on' => $date, 'account_id' => (int)$account['id'], 'reference' => Vv::text($b, 'reference', 'Reference', 80), 'note' => Vv::text($b, 'note', 'Note'), 'created_by' => Vv::userId($r)];
        $id = Vv::save(static function () use ($r, $row): int { $id = Database::insert('provider_payments', $row); Vv::audit($r, 'add', 'provider_payments', $id, null, $row); return $id; });
        Response::success(['id' => $id], 'Payment saved', 201);
    }

    public function cancelPayment(Request $r): void
    {
        Books::cancel($r, 'provider_payments', 'payment');
        Response::success(null, 'Payment cancelled');
    }
}
