<?php
declare(strict_types=1);

/** Cash and bank: every account with its opening balance, money in, money out and closing balance, and each line behind them. */
class AdminCashBankController
{
    /** GET /admin/cash-bank?from=&to=&account_id=&kind=&search= */
    public function index(Request $r): void
    {
        [$from, $to] = Vv::range($r);
        if (Vv::days($from, $to) > 366) Response::error('Choose at most one year', 422);
        $lines = Books::lines($from, $to); $accounts = Books::summary($from, $to, $lines);
        $only = (int)$r->query('account_id', 0); $kind = (string)$r->query('kind', ''); $q = mb_strtolower(trim((string)$r->query('search', '')));
        $names = array_column($accounts, 'name', 'id');
        $shown = array_values(array_filter($accounts, static fn($a) => !$only || $a['id'] === $only));
        // The balance after each line runs over the chosen account, whatever else is searched for.
        $balance = array_sum(array_column($shown, 'opening')); $rows = [];
        foreach ($lines as $i => $l) {
            if ($only && $l['account_id'] !== $only) continue;
            $balance = round($balance + $l['amount'], 2);
            if (isset(Books::KINDS[$kind]) && $l['src'] !== $kind) continue;
            if ($q !== '' && !str_contains(mb_strtolower("{$l['ref']} {$l['party']} {$l['note']} " . Books::KINDS[$l['src']]), $q)) continue;
            $rows[] = ['id' => $i + 1, 'account' => $names[$l['account_id']] ?? 'No account', 'kind_name' => Books::KINDS[$l['src']], 'money_in' => $l['amount'] > 0 ? $l['amount'] : null, 'money_out' => $l['amount'] < 0 ? -$l['amount'] : null, 'balance' => $balance] + $l;
        }
        $dir = $r->query('dir') === 'asc' ? 'asc' : 'desc';
        if ($dir === 'desc') $rows = array_reverse($rows);
        [$page, $per, $all] = ListQuery::paging($r); $total = count($rows);
        $sum = static fn(string $k): float => round(array_sum(array_column($shown, $k)), 2);
        Response::paginated($all ? $rows : array_slice($rows, ($page - 1) * $per, $per), ['page' => $page, 'per_page' => $per, 'total' => $total, 'total_pages' => $all ? 1 : max(1, (int)ceil($total / $per)), 'sort' => 'date', 'dir' => $dir], 200, [
            'from' => $from, 'to' => $to, 'accounts' => $accounts, 'total' => ['opening' => $sum('opening'), 'money_in' => $sum('money_in'), 'money_out' => $sum('money_out'), 'closing' => $sum('closing')], 'with_staff' => Books::withStaff(),
        ]);
    }

    /** The accounts, and which one each way of payment goes to. */
    public function setup(Request $r): void
    {
        $rules = Books::methodRules(); $today = date('Y-m-d'); $names = array_column(Books::accounts(), 'name', 'id'); $methods = [];
        foreach (Books::METHODS as $m => $name) {
            $id = Books::accountOf($rules, $m === 'other' ? '' : $m, $today);
            $methods[] = ['method' => $m, 'name' => $name, 'account_id' => $id ?: null, 'account' => $names[$id] ?? null, 'history' => array_map(static fn($x) => ['starts_on' => $x[0], 'account' => $names[$x[1]] ?? ''], $rules[$m] ?? [])];
        }
        Response::success(['accounts' => Books::accounts(), 'methods' => $methods]);
    }

    /** What the forms offer under "Paid from" and "Received in". */
    public function options(Request $r): void { Response::success(array_map(static fn($a) => ['id' => $a['id'], 'name' => $a['name'], 'kind' => $a['kind'], 'opening_on' => $a['opening_on']], Books::accounts(false))); }

    private function readAccount(array $b, int $id): array
    {
        $row = ['name' => Vv::text($b, 'name', 'Name', 80, true), 'opening_on' => Vv::date($b, 'opening_on', 'Date')];
        $v = trim((string)(is_scalar($b['opening_balance'] ?? '') ? ($b['opening_balance'] ?? '') : 'x'));
        if ($v !== '' && !preg_match('/^-?\d{1,10}(\.\d{1,2})?$/', $v)) Vv::fail('opening_balance', 'Opening balance must be an amount like 4500 or -4500.50');
        $row['opening'] = $v === '' ? 0 : round((float)$v, 2);
        if ((float)$row['opening'] !== 0.0 && $row['opening_on'] === null) Vv::fail('opening_on', 'Say from which day this balance is');
        if ($row['opening_on'] !== null && $row['opening_on'] > date('Y-m-d')) Vv::fail('opening_on', 'Date cannot be after today');
        if (Database::fetch('SELECT id FROM money_accounts WHERE tenant_id = ? AND name = ? AND id <> ?', [Vv::tenant(), $row['name'], $id])) Vv::fail('name', 'There is an account with this name');
        return $row;
    }

    public function storeAccount(Request $r): void
    {
        $b = $r->body(); $row = $this->readAccount($b, 0) + ['kind' => Vv::oneOf($b, 'kind', 'Cash or Bank', ['cash', 'bank']), 'tenant_id' => Vv::tenant(), 'sort' => 1 + (int)(Database::fetch('SELECT MAX(sort) AS m FROM money_accounts WHERE tenant_id = ?', [Vv::tenant()])['m'] ?? 0)];
        $id = Vv::save(static function () use ($r, $row): int { $id = Database::insert('money_accounts', $row); Vv::audit($r, 'add', 'money_accounts', $id, null, $row); return $id; });
        Response::success(['id' => $id], 'Account saved', 201);
    }

    public function updateAccount(Request $r): void
    {
        $id = (int)$r->param('id'); $b = $r->body(); $row = $this->readAccount($b, $id) + ['is_active' => ($b['is_active'] ?? true) ? 1 : 0];
        if (!$row['is_active']) {
            foreach (Books::METHODS as $m => $name) if (Books::accountOf(Books::methodRules(), $m === 'other' ? '' : $m, date('Y-m-d')) === $id) Vv::fail('is_active', "$name money goes to this account. Choose another account for it first");
            if (abs(Books::balance($id)) > 0.004) Vv::fail('is_active', 'There is money in this account. Move it first');
        }
        Vv::save(static function () use ($r, $id, $row): void {
            $old = Vv::lock('money_accounts', $id, 'Account');
            Database::update('money_accounts', $row, ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Vv::audit($r, 'edit', 'money_accounts', $id, array_intersect_key($old, $row), $row);
        });
        Response::success(['id' => $id], 'Account saved');
    }

    /** Which account each way of payment goes to from a day on. The days before it stay as they were. */
    public function saveMethods(Request $r): void
    {
        $b = $r->body(); $from = Vv::date($b, 'starts_on', 'From', true); $rules = Books::methodRules(); $active = array_column(Books::accounts(false), 'id'); $new = [];
        foreach (Books::METHODS as $m => $name) {
            if (!array_key_exists($m, $b)) continue;
            $id = Vv::id($b, $m, "an account for $name", true);
            if (!in_array($id, $active, true)) Vv::fail($m, "Choose an account for $name");
            if (Books::accountOf($rules, $m === 'other' ? '' : $m, $from) !== $id) $new[$m] = $id;
        }
        foreach (array_keys($new) as $m) if (($rules[$m][0][0] ?? '') > $from) Vv::fail('starts_on', Books::METHODS[$m] . ' was changed on ' . Vv::show($rules[$m][0][0]) . '. Choose that day or a later one');
        if ($new && $from < date('Y-m-01')) Vv::warn($b, 'The money since ' . Vv::show($from) . ' moves to the new account, so balances of past months change.');
        Vv::save(static function () use ($r, $new, $from): void {
            foreach ($new as $m => $id) {
                Database::execute('INSERT INTO money_method_accounts (tenant_id, method, account_id, starts_on, created_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE account_id = VALUES(account_id)', [Vv::tenant(), $m, $id, $from, Vv::userId($r)]);
                Vv::audit($r, 'method_account', 'money_method_accounts', null, null, ['method' => $m, 'account_id' => $id, 'starts_on' => $from]);
            }
        });
        Response::success(null, 'Saved');
    }

    public function storeTransfer(Request $r): void
    {
        $b = $r->body(); $date = Vv::pastDate($b, 'moved_on', 'Date');
        $from = Books::readAccount($b, 'from_account_id', 'where the money leaves', $date, 'moved_on'); $to = Books::readAccount($b, 'to_account_id', 'where the money goes', $date, 'moved_on');
        if ($from['id'] === $to['id']) Vv::fail('to_account_id', 'Choose two different accounts');
        $row = ['tenant_id' => Vv::tenant(), 'from_account_id' => (int)$from['id'], 'to_account_id' => (int)$to['id'], 'amount' => Vv::money($b, 'amount', 'Amount', true), 'moved_on' => $date, 'note' => Vv::text($b, 'note', 'Note'), 'created_by' => Vv::userId($r)];
        $id = Vv::save(static function () use ($r, $row): int { $id = Database::insert('money_transfers', $row); Vv::audit($r, 'add', 'money_transfers', $id, null, $row); return $id; });
        Response::success(['id' => $id], 'Money moved', 201);
    }

    public function cancelTransfer(Request $r): void
    {
        Books::cancel($r, 'money_transfers', 'entry');
        Response::success(null, 'Entry cancelled');
    }
}
