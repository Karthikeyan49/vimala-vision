<?php
declare(strict_types=1);

/**
 * AC-05 Statements and opening balances (AC-b).
 *   GET  /parties/{id}/statement?from=&to=     opening, lines with a running balance, closing, ageing, money on account
 *   GET  /statements/parties                    who has a balance (the picker)
 *   PUT  /parties/{id}/opening-balance          one party's opening balance
 *   POST /opening-balances/preview | import     many at once, from a file's rows
 * Sign: positive = they owe us.
 */
class StatementController
{
    /** First day of the financial year containing $date. */
    public static function fyStart(string $date): string
    {
        $m = max(1, min(12, (int)Settings::get('fy_start_month', '4')));
        $y = (int)substr($date, 0, 4);
        if ((int)substr($date, 5, 2) < $m) $y--;
        return sprintf('%04d-%02d-01', $y, $m);
    }

    // GET /parties/{id}/statement?from=&to=
    public function statement(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $id = (int)$request->param('id');
        $to = (string)$request->query('to', date('Y-m-d'));
        $from = (string)$request->query('from', self::fyStart($to));
        foreach ([$from, $to] as $d) if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) || !checkdate((int)substr($d, 5, 2), (int)substr($d, 8, 2), (int)substr($d, 0, 4))) throw AppException::validation(['from' => 'Dates are YYYY-MM-DD']);
        if ($from > $to) throw AppException::validation(['from' => 'The start date is after the end date']);
        $s = AccountsLedger::statement($id, $from, $to);
        $s['fy_start'] = self::fyStart(date('Y-m-d'));
        Response::success($s);
    }

    // GET /statements/parties?role=all|customer|school|supplier|job_worker|vendor&search=&open=1&only_open=1&sort=code|name|balance|opening_balance&dir=asc|desc
    public function parties(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $role = (string)$request->query('role', 'all');
        $search = trim((string)$request->query('search', ''));
        $where = ' WHERE 1 = 1';
        $params = [];
        if ($role === 'customer') $where .= ' AND (p.is_customer = 1 OR p.is_school = 1 OR p.is_institution = 1)';
        elseif ($role === 'school') $where .= ' AND p.is_school = 1';
        elseif ($role === 'supplier') $where .= ' AND p.is_supplier = 1';
        elseif ($role === 'job_worker') $where .= ' AND p.is_job_worker = 1';
        elseif ($role === 'vendor') $where .= ' AND (p.is_supplier = 1 OR p.is_job_worker = 1)';
        if ($search !== '') { $where .= ' AND (p.name LIKE ? OR p.code LIKE ? OR p.mobile LIKE ? OR p.gstin LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%"); }
        $rows = Database::fetchAll('SELECT p.id, p.code, p.name, p.mobile, p.city, p.is_supplier, p.is_customer, p.is_school, p.is_institution, p.is_job_worker, p.opening_balance, p.opening_as_of FROM parties p' . $where . ' ORDER BY p.name LIMIT 3000', $params);
        $bal = AccountsLedger::balances();
        $out = [];
        $onlyOpen = $request->query('open') === '1' || $request->query('only_open') === '1';
        foreach ($rows as $r) {
            $b = $bal[(int)$r['id']] ?? 0.0;
            if ($onlyOpen && abs($b) < 0.005) continue;
            $out[] = Cast::row($r, ['opening_balance'], ['is_supplier', 'is_customer', 'is_school', 'is_institution', 'is_job_worker'], ['id']) + ['balance' => $b];
        }
        $sort = (string)$request->query('sort', 'balance');
        if (!in_array($sort, ['code', 'name', 'balance', 'opening_balance'], true)) $sort = 'balance';
        $dir = strtolower((string)$request->query('dir', $sort === 'balance' ? 'desc' : 'asc')) === 'asc' ? 'asc' : 'desc';
        $mul = $dir === 'asc' ? 1 : -1;
        usort($out, function (array $a, array $b) use ($sort, $mul): int {
            $cmp = match ($sort) {
                'code'            => strcasecmp((string)$a['code'], (string)$b['code']),
                'name'            => strcasecmp((string)$a['name'], (string)$b['name']),
                'opening_balance' => (float)$a['opening_balance'] <=> (float)$b['opening_balance'],
                default           => abs((float)$a['balance']) <=> abs((float)$b['balance']),
            };
            return ($cmp * $mul) ?: strcasecmp((string)$a['name'], (string)$b['name']);
        });
        [$page, $per, $all] = ListQuery::paging($request);
        $total = count($out);
        $slice = $all ? $out : array_slice($out, ($page - 1) * $per, $per);
        $recv = array_sum(array_filter(array_column($out, 'balance'), fn($v) => $v > 0));
        $pay = array_sum(array_filter(array_column($out, 'balance'), fn($v) => $v < 0));
        Response::paginated($slice, ['page' => $all ? 1 : $page, 'per_page' => $all ? ListQuery::MAX_ALL : $per, 'total' => $total, 'total_pages' => $all ? 1 : max(1, (int)ceil($total / $per)), 'sort' => $sort, 'dir' => $dir], 200, [
            'summary' => [
                'receivable' => round($recv, 2),
                'payable' => round($pay, 2),
                'payable_abs' => round(abs($pay), 2),
                'fy_start_month' => (int)Settings::get('fy_start_month', '4'),
                'fy_start' => self::fyStart(date('Y-m-d')),
                'balance_basis' => 'net_party_ledger',
            ],
        ]);
    }

    // PUT /parties/{id}/opening-balance { amount, as_of }   amount: + they owe us, − we owe them
    public function setOpening(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $raw = $request->input('amount');
        if ($raw === null || $raw === '' || !is_numeric($raw) || !preg_match('/^-?\d+(\.\d{1,2})?$/', (string)$raw)) $in->fail('amount', 'Amount must be like 25000 or -1500.50 (minus: we owe them)');
        $asOf = $in->date('as_of', true, 'As on date');
        $in->done();
        $amount = round((float)$raw, 2);
        if (abs($amount) > 99999999.99) throw AppException::validation(['amount' => 'Amount is out of range']);
        Database::transaction(function () use ($request, $id, $amount, $asOf) {
            $p = Database::fetch('SELECT id, opening_balance, opening_as_of FROM parties WHERE id = ? FOR UPDATE', [$id]);
            if (!$p) throw AppException::notFound('Party');
            EditVersion::claim('parties', $id, EditVersion::from($request->body()), 'This party');
            Database::execute('UPDATE parties SET opening_balance = ?, opening_as_of = ? WHERE id = ?', [$amount, $asOf, $id]);
            Audit::log($request, 'opening_balance_set', 'parties', $id, ['opening_balance' => $p['opening_balance'], 'opening_as_of' => $p['opening_as_of']], ['opening_balance' => $amount, 'opening_as_of' => $asOf]);
        });
        Response::success(['id' => $id, 'opening_balance' => $amount, 'opening_as_of' => $asOf], 'Opening balance saved');
    }

    /** Parse and check file rows. @return array<int, array> */
    private static function check(array $rows): array
    {
        $out = [];
        $seen = [];
        foreach ($rows as $i => $r) {
            $e = [];
            $name = trim((string)($r['party'] ?? $r['party_code'] ?? $r['name'] ?? $r['code'] ?? ''));
            $p = null;
            if ($name === '') $e[] = 'Party code or name is missing';
            else {
                $found = Database::fetchAll('SELECT id, code, name, opening_balance FROM parties WHERE LOWER(code) = LOWER(?)', [$name]);
                if (!$found) $found = Database::fetchAll('SELECT id, code, name, opening_balance FROM parties WHERE LOWER(name) = LOWER(?)', [$name]);
                if (!$found) $e[] = "No party \"$name\"";
                elseif (count($found) > 1) $e[] = "More than one party is named \"$name\" — use the party code";
                else $p = $found[0];
            }
            $amtRaw = str_replace([',', '₹', ' '], '', (string)($r['amount'] ?? ''));
            $amount = null;
            if ($amtRaw === '' || !preg_match('/^\d+(\.\d{1,2})?$/', $amtRaw)) $e[] = 'Amount must be a positive number like 25000.50';
            else $amount = round((float)$amtRaw, 2);
            $drcr = strtolower(trim((string)($r['dr_cr'] ?? $r['type'] ?? 'dr')));
            $sign = in_array($drcr, ['', 'dr', 'debit', 'receivable', 'd'], true) ? 1 : (in_array($drcr, ['cr', 'credit', 'payable', 'c'], true) ? -1 : null);
            if ($sign === null) $e[] = 'Dr / Cr must be "dr" (they owe us) or "cr" (we owe them)';
            $asOfRaw = trim((string)($r['as_of'] ?? $r['date'] ?? ''));
            $asOf = null;
            if ($asOfRaw === '') $e[] = 'As on date is missing';
            else {
                foreach (['!Y-m-d', '!d/m/Y', '!d-m-Y'] as $fmt) {
                    $d = DateTimeImmutable::createFromFormat($fmt, $asOfRaw);
                    if ($d && $d->format(substr($fmt, 1)) === $asOfRaw) { $asOf = $d->format('Y-m-d'); break; }
                }
                if (!$asOf) $e[] = 'As on date must be like 31-03-2026 or 2026-03-31';
            }
            if ($p && isset($seen[$p['id']])) $e[] = 'This party is listed twice (row ' . $seen[$p['id']] . ')';
            if ($p) $seen[$p['id']] = $i + 1;
            $out[] = ['row' => $i + 1, 'input' => $name, 'ok' => !$e, 'errors' => $e, 'party_id' => $p ? (int)$p['id'] : null, 'party_code' => $p['code'] ?? null, 'party_name' => $p['name'] ?? null,
                      'current' => $p ? (float)$p['opening_balance'] : null, 'amount' => $amount !== null && $sign !== null ? round($amount * $sign, 2) : null, 'as_of' => $asOf];
        }
        return $out;
    }

    private static function rowsOf(Request $request): array
    {
        $in = new Input($request->body());
        $rows = $in->rows('rows', true, 2000, 'row');
        $in->done();
        return $rows;
    }

    // POST /opening-balances/preview { rows: [{ party, amount, dr_cr, as_of }] }
    public function preview(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $checked = self::check(self::rowsOf($request));
        $ok = count(array_filter($checked, fn($r) => $r['ok']));
        Response::success(['rows' => $checked, 'ok' => $ok, 'errors' => count($checked) - $ok,
                           'receivable' => round(array_sum(array_map(fn($r) => $r['ok'] && $r['amount'] > 0 ? $r['amount'] : 0, $checked)), 2),
                           'payable' => round(array_sum(array_map(fn($r) => $r['ok'] && $r['amount'] < 0 ? $r['amount'] : 0, $checked)), 2)]);
    }

    // POST /opening-balances/import { rows }  (Idempotency-Key required) — all or nothing
    public function import(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $rows = self::rowsOf($request);
        Idempotency::run($request, 'opening_balances.import', function () use ($request, $rows) {
            $checked = self::check($rows);
            $bad = array_values(array_filter($checked, fn($r) => !$r['ok']));
            if ($bad) throw new AppException(count($bad) . ' row(s) have errors — fix them or remove them, then import again. Row ' . $bad[0]['row'] . ': ' . $bad[0]['errors'][0], 422, 'business_rule', ['rows' => array_slice($bad, 0, 20)]);
            foreach ($checked as $r) {
                $old = Database::fetch('SELECT opening_balance, opening_as_of FROM parties WHERE id = ? FOR UPDATE', [$r['party_id']]);
                Database::execute('UPDATE parties SET opening_balance = ?, opening_as_of = ?, version = version + 1 WHERE id = ?', [$r['amount'], $r['as_of'], $r['party_id']]);
                Audit::log($request, 'opening_balance_set', 'parties', $r['party_id'], $old, ['opening_balance' => $r['amount'], 'opening_as_of' => $r['as_of'], 'source' => 'import']);
            }
            return [['imported' => count($checked)], count($checked) . ' opening balance(s) saved', 201];
        }, true);
    }
}
