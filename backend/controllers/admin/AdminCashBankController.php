<?php
declare(strict_types=1);

/** Accounts: Cash and bank. One book that every bill, handover, expense and payment writes into by itself. */
class AdminCashBankController
{
    private const FROM = 'FROM money_entries e JOIN money_accounts a ON a.id = e.account_id LEFT JOIN users u ON u.user_id = e.created_by WHERE e.tenant_id = ?';
    /** Where a row came from => the page that shows it, and whose it is. */
    public const SOURCES = ['collection' => 'Collection', 'handover' => 'Cash handover', 'expense' => 'Expense', 'income' => 'Other income', 'provider' => 'Provider share', 'supplier_payment' => 'Supplier payment', 'sale_payment' => 'Sale', 'dues' => 'Customer dues', 'transfer' => 'Transfer'];

    public function index(Request $r): void
    {
        $w = self::FROM; $p = [Vv::tenant()]; [$from, $to] = Vv::range($r); $acc = (int)$r->query('account_id', 0); if ($acc) Vv::find('money_accounts', $acc, 'Account');
        if ($acc) { $w .= ' AND e.account_id = ?'; $p[] = $acc; }
        $w .= ' AND e.entry_on BETWEEN ? AND ?'; array_push($p, $from, $to);
        if (isset(self::SOURCES[$s = (string)$r->query('source', '')])) { $w .= ' AND e.source = ?'; $p[] = $s; }
        if (in_array($d = (string)$r->query('direction', ''), ['in', 'out'], true)) { $w .= ' AND e.direction = ?'; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (e.party LIKE ? OR e.ref LIKE ? OR e.note LIKE ?)'; array_push($p, $l, $l, $l); }
        [$rows, $page] = ListQuery::run($r, "e.*, a.name AS account, u.name AS by_name, EXISTS (SELECT 1 FROM money_entries x WHERE x.reversal_of = e.id) AS reversed", $w, $p, ['date' => 'e.entry_on', 'party' => 'e.party', 'amount' => 'e.amount'], 'date', 'desc');
        $sum = ['from' => $from, 'to' => $to, 'opening' => 0.0, 'in' => 0.0, 'out' => 0.0, 'closing' => 0.0]; $accounts = [];
        foreach (Money::accounts(true) as $a) {
            $id = (int)$a['id']; $accounts[] = ['id' => $id, 'name' => $a['name'], 'kind' => $a['kind'], 'opening' => (float)$a['opening'], 'opening_on' => $a['opening_on'], 'is_active' => (bool)$a['is_active'], 'balance' => Money::balance($id)];
            if ($acc && $acc !== $id) continue;
            // The day before; an account that starts later starts with its opening balance.
            $start = $a['opening_on'] ? max($from, $a['opening_on']) : $from;
            $x = Database::fetch("SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount END), 0) AS i, COALESCE(SUM(CASE WHEN direction = 'out' THEN amount END), 0) AS o FROM money_entries WHERE tenant_id = ? AND account_id = ? AND entry_on BETWEEN ? AND ?", [Vv::tenant(), $id, $start, $to]);
            $sum['opening'] += Money::balance($id, Vv::addDays($start, -1)); $sum['in'] += (float)$x['i']; $sum['out'] += (float)$x['o'];
        }
        $sum['closing'] = $sum['opening'] + $sum['in'] - $sum['out'];
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['accounts' => $accounts, 'book' => array_map(static fn($v) => is_float($v) ? round($v, 2) : $v, $sum),
            'with_staff' => (float)Database::fetch("SELECT COALESCE(SUM(amount), 0) AS v FROM collections WHERE tenant_id = ? AND with_staff = 1 AND status = 'posted'", [Vv::tenant()])['v']]);
    }

    private static function format(array $x): array
    {
        return ['id' => (int)$x['id'], 'entry_on' => $x['entry_on'], 'account' => $x['account'], 'direction' => $x['direction'], 'amount' => (float)$x['amount'], 'source' => $x['source'], 'source_word' => self::SOURCES[$x['source']] ?? $x['source'], 'source_id' => $x['source_id'] === null ? null : (int)$x['source_id'], 'ref' => $x['ref'], 'party' => $x['party'], 'note' => $x['note'], 'is_reversal' => $x['reversal_of'] !== null, 'reversed' => (bool)$x['reversed'], 'by_name' => $x['by_name'], 'created_at' => $x['created_at']];
    }

    public function saveAccount(Request $r): void
    {
        $b = $r->body(); $id = (int)$r->param('id'); $old = $id ? Vv::find('money_accounts', $id, 'Account') : null;
        $neg = is_string($b['opening'] ?? null) && str_starts_with(trim($b['opening']), '-'); $x = $b; if ($neg) $x['opening'] = substr(trim($b['opening']), 1);
        $new = ['name' => Vv::text($b, 'name', 'Name', 80, true), 'opening' => ($neg ? -1 : 1) * Vv::money($x, 'opening', 'Opening balance'), 'opening_on' => Vv::date($b, 'opening_on', 'Opening date'), 'is_active' => array_key_exists('is_active', $b) ? (int)Vv::flag($b, 'is_active') : 1];
        if (!$old) $new['kind'] = Vv::oneOf($b, 'kind', 'cash or bank', ['cash', 'bank']);
        $kind = $old['kind'] ?? $new['kind'];
        if ($kind === 'cash' && $neg) Vv::fail('opening', 'Cash cannot be less than nothing');
        if ($new['opening'] != 0 && !$new['opening_on']) Vv::fail('opening_on', 'On which day was this counted?');
        if (Database::fetch('SELECT id FROM money_accounts WHERE tenant_id = ? AND name = ? AND id <> ?', [Vv::tenant(), $new['name'], $id])) Vv::fail('name', 'This name is used already');
        if ($old && $old['is_active'] && !$new['is_active'] && !Database::fetch('SELECT id FROM money_accounts WHERE tenant_id = ? AND kind = ? AND is_active = 1 AND id <> ? LIMIT 1', [Vv::tenant(), $kind, $id])) Vv::fail('is_active', "This is the only $kind account: bills are paid into it");
        Vv::save(function () use ($r, $id, $old, $new): void {
            if ($old) Database::update('money_accounts', $new, ['id' => $id]);
            else $id = Database::insert('money_accounts', ['tenant_id' => Vv::tenant(), 'sort' => 1 + (int)Database::fetch('SELECT COALESCE(MAX(sort), 0) AS s FROM money_accounts WHERE tenant_id = ?', [Vv::tenant()])['s']] + $new);
            Vv::audit($r, $old ? 'update' : 'create', 'money_accounts', $id, $old, $new);
        });
        Response::success(null, 'Account saved', $old ? 200 : 201);
    }

    /** Cash taken to the bank, or money moved between banks: out of one and into the other. */
    public function transfer(Request $r): void
    {
        $b = $r->body(); $from = Money::readAccount($b, 'from_id', 'where it leaves'); $to = Money::readAccount($b, 'to_id', 'where it goes'); if ($from === $to) Vv::fail('to_id', 'Choose another account');
        $amount = Vv::money($b, 'amount', 'Amount', true); $on = Vv::pastDate($b, 'entry_on', 'Date'); $note = Vv::text($b, 'note', 'Note', 200); Money::enough($b, $from, $amount);
        Vv::save(function () use ($r, $from, $to, $amount, $on, $note): void {
            $names = [$from => Vv::find('money_accounts', $from, 'Account')['name'], $to => Vv::find('money_accounts', $to, 'Account')['name']];
            Money::post($r, $from, $on, 'out', $amount, 'transfer', null, '', "To {$names[$to]}", $note); $id = (int)Database::getInstance()->lastInsertId();
            Database::update('money_entries', ['source_id' => $id], ['id' => $id]);
            Money::post($r, $to, $on, 'in', $amount, 'transfer', $id, '', "From {$names[$from]}", $note);
            Vv::audit($r, 'transfer', 'money_entries', $id, null, ['from' => $from, 'to' => $to, 'amount' => $amount, 'on' => $on]);
        });
        Response::success(null, 'Transfer saved', 201);
    }

    public function cancelTransfer(Request $r): void
    {
        $id = (int)$r->param('id'); $why = Vv::text($r->body(), 'reason', 'Reason', 200, true);
        Vv::save(function () use ($r, $id, $why): void {
            $e = Vv::lock('money_entries', $id, 'Transfer'); if ($e['source'] !== 'transfer' || (int)$e['source_id'] !== $id) Response::error('Only a transfer is cancelled here. Cancel the bill or the expense itself.', 409);
            if (Database::fetch('SELECT id FROM money_entries WHERE reversal_of = ?', [$id])) Response::error('This transfer is cancelled already', 409);
            Money::reverse($r, 'transfer', $id, $why); Vv::audit($r, 'cancel', 'money_entries', $id, null, ['reason' => $why]);
        });
        Response::success(null, 'Transfer cancelled');
    }
}
