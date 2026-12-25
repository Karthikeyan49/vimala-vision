<?php
declare(strict_types=1);

/** Accounts: Provider share. How much of a recharge is ours, what we owe each provider, and what was paid. */
class AdminProviderShareController
{
    public function index(Request $r): void
    {
        [$from, $to] = Vv::range($r); $t = Vv::tenant(); $out = []; $all = Books::recharges(null, null); $now = Books::recharges($from, $to);
        foreach (Vv::SERVICES as $s) {
            $rates = array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'percent' => (float)$x['percent'], 'from_date' => $x['from_date']], Database::fetchAll('SELECT id, percent, from_date FROM provider_shares WHERE tenant_id = ? AND service = ? ORDER BY from_date DESC', [$t, $s]));
            $today = array_values(array_filter($rates, static fn($x) => $x['from_date'] <= date('Y-m-d')))[0] ?? null;
            $m = Database::fetch("SELECT COALESCE(SUM(CASE WHEN direction = 'paid' THEN amount END), 0) AS paid, COALESCE(SUM(CASE WHEN direction = 'received' THEN amount END), 0) AS received FROM provider_payments WHERE tenant_id = ? AND service = ? AND status = 'posted'", [$t, $s]);
            $a = $all[$s] ?? ['full' => 0.0, 'ours' => 0.0, 'unset' => 0.0, 'bills' => 0]; $n = $now[$s] ?? ['full' => 0.0, 'ours' => 0.0, 'unset' => 0.0, 'bills' => 0];
            // BSNL customers pay BSNL. There is nothing to split, only what BSNL pays us.
            $self = $s === 'BSNL';
            $out[] = ['service' => $s, 'pays_us' => $self, 'percent' => $today['percent'] ?? null, 'since' => $today['from_date'] ?? null, 'rates' => $rates, 'collected' => $n['full'], 'bills' => $n['bills'], 'ours' => $n['unset'] > 0 ? null : $n['ours'], 'theirs' => $n['unset'] > 0 ? null : round($n['full'] - $n['ours'], 2), 'unset' => $a['unset'],
                'paid' => (float)$m['paid'], 'received' => (float)$m['received'], 'to_pay' => $self || $a['unset'] > 0 ? null : round($a['full'] - $a['ours'] - (float)$m['paid'] + (float)$m['received'], 2)];
        }
        Response::success(['from' => $from, 'to' => $to, 'services' => $out, 'payments' => array_map([self::class, 'format'], Database::fetchAll('SELECT x.*, a.name AS account, u.name AS by_name FROM provider_payments x JOIN money_accounts a ON a.id = x.account_id LEFT JOIN users u ON u.user_id = x.created_by WHERE x.tenant_id = ? ORDER BY x.paid_on DESC, x.id DESC LIMIT 200', [$t]))]);
    }

    private static function format(array $x): array { return ['id' => (int)$x['id'], 'service' => $x['service'], 'direction' => $x['direction'], 'amount' => (float)$x['amount'], 'paid_on' => $x['paid_on'], 'account' => $x['account'], 'reference' => $x['reference'], 'note' => $x['note'], 'status' => $x['status'], 'cancel_reason' => $x['cancel_reason'], 'by_name' => $x['by_name']]; }

    /** Our percent of a service's recharges, from a day on. It changes the profit of every bill from that day. */
    public function setShare(Request $r): void
    {
        $b = $r->body(); $s = Vv::oneOf($b, 'service', 'the service', array_diff(Vv::SERVICES, ['BSNL'])); $pct = round((float)Vv::number($b, 'percent', 'Our share', 0, 100), 2); $from = Vv::date($b, 'from_date', 'From', true);
        $old = Database::fetch('SELECT * FROM provider_shares WHERE tenant_id = ? AND service = ? AND from_date = ?', [Vv::tenant(), $s, $from]);
        $before = Database::fetch('SELECT percent FROM provider_shares WHERE tenant_id = ? AND service = ? AND from_date <= ? ORDER BY from_date DESC LIMIT 1', [Vv::tenant(), $s, $from]);
        if ($before && ($n = Database::count("SELECT COUNT(*) AS cnt FROM collections WHERE tenant_id = ? AND service = ? AND status = 'posted' AND collected_on >= ?", [Vv::tenant(), $s, $from]))) Vv::warn($b, "$n " . ($n === 1 ? 'bill' : 'bills') . ' since ' . Vv::show($from) . ' will be split again, so the profit shown for those days changes.');
        Vv::save(function () use ($r, $s, $pct, $from, $old): void {
            if ($old) Database::update('provider_shares', ['percent' => $pct, 'created_by' => Vv::userId($r)], ['id' => (int)$old['id']]);
            else Database::insert('provider_shares', ['tenant_id' => Vv::tenant(), 'service' => $s, 'percent' => $pct, 'from_date' => $from, 'created_by' => Vv::userId($r)]);
            Vv::audit($r, 'share', 'provider_shares', $old ? (int)$old['id'] : null, $old, ['service' => $s, 'percent' => $pct, 'from_date' => $from]);
        });
        Response::success(null, 'Share saved', 201);
    }

    public function removeShare(Request $r): void
    {
        $id = (int)$r->param('id'); $x = Vv::find('provider_shares', $id, 'Share');
        Vv::save(function () use ($r, $id, $x): void { Database::execute('DELETE FROM provider_shares WHERE id = ? AND tenant_id = ?', [$id, Vv::tenant()]); Vv::audit($r, 'delete', 'provider_shares', $id, $x); });
        Response::success(null, 'Share removed');
    }

    public function pay(Request $r): void
    {
        $b = $r->body(); $s = Vv::oneOf($b, 'service', 'the service', Vv::SERVICES); $way = Vv::oneOf($b, 'direction', 'paid or received', ['paid', 'received']);
        $new = ['tenant_id' => Vv::tenant(), 'service' => $s, 'direction' => $way, 'amount' => Vv::money($b, 'amount', 'Amount', true), 'paid_on' => Vv::pastDate($b, 'paid_on', 'Date'), 'account_id' => Money::readAccount($b), 'reference' => Vv::text($b, 'reference', 'Reference', 80), 'note' => Vv::text($b, 'note', 'Note', 255), 'created_by' => Vv::userId($r)];
        if ($way === 'paid') Money::enough($b, $new['account_id'], $new['amount']);
        Vv::save(function () use ($r, $new): void {
            $id = Database::insert('provider_payments', $new);
            Money::post($r, $new['account_id'], $new['paid_on'], $new['direction'] === 'paid' ? 'out' : 'in', $new['amount'], 'provider', $id, $new['reference'], $new['service'], $new['note']);
            Vv::audit($r, 'create', 'provider_payments', $id, null, $new);
        });
        Response::success(null, 'Payment saved', 201);
    }

    public function cancel(Request $r): void
    {
        $id = (int)$r->param('id'); $why = Vv::text($r->body(), 'reason', 'Reason', 200, true);
        Vv::save(function () use ($r, $id, $why): void {
            $x = Vv::lock('provider_payments', $id, 'Payment'); if ($x['status'] === 'cancelled') Response::error('This payment is cancelled already', 409);
            Database::update('provider_payments', ['status' => 'cancelled', 'cancel_reason' => $why], ['id' => $id]); Money::reverse($r, 'provider', $id, $why); Vv::audit($r, 'cancel', 'provider_payments', $id, null, ['reason' => $why]);
        });
        Response::success(null, 'Payment cancelled');
    }
}
