<?php
declare(strict_types=1);

/**
 * AC-07 Cash & Bank (AC-f): money accounts, the cash / bank books and the day book (MoneyBook), contra
 * entries, the cheque register and bank reconciliation.
 *
 * A cheque is created by the payment that carries it. Deposited and cleared move its status and bank date;
 * un-clearing atomically removes the bank clearance and restores the cheque's prior state (GA4A-14);
 * a bounce voids the payment (reopening settled invoices), may raise a customer debit note for recovered
 * charges, and may optionally record a bank-charge expense on our bank account (GA4A-15 / D-26).
 * Bank reconciliation supports entered statement closing balances, live discrepancy, saved checkpoints,
 * and linked bank fee movements (D-26).
 */
class BankingController
{
    private const TYPES = ['cash', 'bank', 'upi', 'card'];

    // ── Accounts ────────────────────────────────────────────────────────────

    // GET /money-accounts?active=1
    public function accounts(Request $request): void
    {
        $rows = $this->accountRows($request, $request->query('active') === '1', null);
        // Expense recorders (supervisors, shop staff) only need the names to pick one: no balances or bank details.
        if (!Permission::can($request->user, 'banking.manage') && !Permission::can($request->user, 'accounts.view')) {
            $hidden = ['balance' => 1, 'opening_balance' => 1, 'opening_date' => 1, 'account_no' => 1, 'ifsc' => 1, 'bank_name' => 1];
            $rows = array_map(fn(array $a) => array_diff_key($a, $hidden), $rows);
        }
        Response::success($rows);
    }

    // GET /money-accounts/{id} — one account, as the list shows it (its edit page loads it).
    public function account(Request $request): void
    {
        $rows = $this->accountRows($request, false, (int)$request->param('id'));
        if (!$rows) throw AppException::notFound('Money account');
        Response::success($rows[0]);
    }

    private function accountRows(Request $request, bool $activeOnly, ?int $id): array
    {
        $bal = MoneyBook::balances(date('Y-m-d'));
        $scoped = Scope::locations($request->user);
        $rows = [];
        foreach (MoneyBook::accounts() as $a) {
            if ($activeOnly && !$a['is_active']) continue;
            if ($id !== null && (int)$a['id'] !== $id) continue;
            if ($scoped !== null) {
                if ($a['location_id'] === null || !in_array((int)$a['location_id'], $scoped, true)) {
                    if ($id !== null) AccountsController::assertLocation($request, $a['location_id']);
                    continue;
                }
            }
            $a['balance'] = $bal[$a['id']] ?? 0.0;
            $a['location_name'] = $a['location_id'] ? Database::value('SELECT name FROM locations WHERE id = ?', [$a['location_id']]) : null;
            $rows[] = $a;
        }
        return $rows;
    }

    private function accountInput(Input $in, bool $create): array
    {
        $d = [
            'name' => $in->str('name', $create, 120, 'Name'),
            'type' => $in->enum('type', self::TYPES, $create, null, 'Type'),
            'location_id' => $in->int('location_id', false, 1),
            'bank_name' => $in->str('bank_name', false, 80),
            'account_no' => $in->str('account_no', false, 30),
            'ifsc' => ($i = $in->str('ifsc', false, 11)) !== null ? strtoupper($i) : null,
            'opening_balance' => $in->has('opening_balance') ? $this->signedMoney($in, 'opening_balance') : null,
            'opening_date' => $in->date('opening_date', false, 'Opening date'),
        ];
        if ($d['ifsc'] !== null && !Gst::validIfsc($d['ifsc'])) $in->fail('ifsc', 'IFSC is 4 letters, 0 and 6 letters or digits');
        return $d;
    }

    private function signedMoney(Input $in, string $key): ?float
    {
        $v = $in->raw($key);
        if ($v === null || $v === '') return null;
        if (!is_numeric($v) || !preg_match('/^-?\d+(\.\d{1,2})?$/', (string)$v)) { $in->fail($key, 'Amount must be like 25000 or 25000.50'); return null; }
        return round((float)$v, 2);
    }

    // POST /money-accounts   PUT /money-accounts/{id} { name, type, location_id?, bank_name?, account_no?, ifsc?, opening_balance?, opening_date?, is_active? }
    public function saveAccount(Request $request): void
    {
        $id = (int)$request->param('id', 0);
        $in = new Input($request->body());
        $d = $this->accountInput($in, !$id);
        $active = $in->has('is_active') ? $in->bool('is_active') : null;
        $in->done();
        AccountsController::assertLocation($request, $d['location_id']);
        $newId = Database::transaction(function () use ($request, $id, $d, $active) {
            if (!$id) {
                $code = strtoupper($d['type']) . '-' . strtoupper(substr(preg_replace('/[^A-Za-z0-9]+/', '', (string)$d['name']), 0, 10));
                $base = $code;
                for ($n = 2; Database::value('SELECT 1 FROM money_accounts WHERE code = ?', [$code]); $n++) $code = $base . $n;
                $row = array_filter($d, fn($v) => $v !== null) + ['opening_balance' => 0];
                $row['code'] = $code;
                $new = Database::insert('money_accounts', $row);
                Audit::log($request, 'money_account_added', 'money_accounts', $new, null, $row);
                return $new;
            }
            $old = Database::fetch('SELECT * FROM money_accounts WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Account');
            AccountsController::assertLocation($request, $old['location_id']);
            $set = array_filter($d, fn($v) => $v !== null);
            if (isset($set['type']) && $set['type'] !== $old['type'] && Database::value('SELECT 1 FROM payments WHERE account_id = ? LIMIT 1', [$id])) throw AppException::businessRule('Money has already moved through this account — its type cannot change.');
            if ($active === false && $old['is_active']) {
                $bal = MoneyBook::balances(date('Y-m-d'))[$id] ?? 0.0;
                if (abs($bal) > 0.004) throw AppException::businessRule('This account still holds ' . number_format($bal, 2) . ' — move it out (a contra entry) before closing the account.');
            }
            if ($active !== null) $set['is_active'] = $active ? 1 : 0;
            EditVersion::claim('money_accounts', $id, EditVersion::from($request->body()), 'This account');
            if ($set) { Database::update('money_accounts', $set, ['id' => $id]); Audit::log($request, 'money_account_changed', 'money_accounts', $id, $old, $set); }
            return $id;
        });
        MoneyBook::forget();
        Response::success(['id' => $newId], 'Saved', $id ? 200 : 201);
    }

    // ── Books ───────────────────────────────────────────────────────────────

    // GET /money-book?account_id=&from=&to=
    public function book(Request $request): void
    {
        $acc = (int)$request->query('account_id', 0);
        if (!$acc) throw AppException::validation(['account_id' => 'Choose the account']);
        $a = MoneyBook::account($acc);
        if (!$a) throw AppException::notFound('Account');
        AccountsController::assertLocation($request, $a['location_id']);
        [$from, $to] = $this->period($request);
        Response::success(MoneyBook::book($acc, $from, $to));
    }

    private function period(Request $request): array
    {
        $to = (string)$request->query('to', date('Y-m-d'));
        $from = (string)$request->query('from', date('Y-m-01', strtotime($to)));
        foreach ([$from, $to] as $d) if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $d)) throw AppException::validation(['from' => 'Dates are YYYY-MM-DD']);
        if ($from > $to) throw AppException::validation(['from' => 'The start date is after the end date']);
        return [$from, $to];
    }

    // GET /day-book?date=
    public function dayBook(Request $request): void
    {
        AccountsController::assertLocation($request, null);
        $date = (string)$request->query('date', date('Y-m-d'));
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) throw AppException::validation(['date' => 'Date is YYYY-MM-DD']);
        Response::success(MoneyBook::dayBook($date));
    }

    // ── Contra ──────────────────────────────────────────────────────────────

    // GET /contra?status=&search=&from=&to=
    public function contra(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $where .= Scope::sqlEither($request->user, 'fa.location_id', 'ta.location_id', $params);
        if (in_array($st = (string)$request->query('status', ''), ['posted', 'cancelled'], true)) { $where .= ' AND c.status = ?'; $params[] = $st; }
        if ($f = (string)$request->query('from', '')) { $where .= ' AND c.contra_date >= ?'; $params[] = $f; }
        if ($t = (string)$request->query('to', '')) { $where .= ' AND c.contra_date <= ?'; $params[] = $t; }
        if ($s = trim((string)$request->query('search', ''))) { $where .= ' AND (c.contra_no LIKE ? OR c.reference LIKE ? OR fa.name LIKE ? OR ta.name LIKE ?)'; array_push($params, "%$s%", "%$s%", "%$s%", "%$s%"); }
        [$rows, $pg] = ListQuery::run($request, 'c.*, fa.name AS from_name, ta.name AS to_name, u.name AS created_by_name',
            'FROM contra_entries c JOIN money_accounts fa ON fa.id = c.from_account_id JOIN money_accounts ta ON ta.id = c.to_account_id LEFT JOIN users u ON u.user_id = c.created_by' . $where,
            $params, ['date' => 'c.contra_date', 'no' => 'c.contra_no', 'amount' => 'c.amount'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['amount'], [], ['from_account_id', 'to_account_id']), $pg);
    }

    // POST /contra { contra_date, from_account_id, to_account_id, amount, reference?, notes? }  (Idempotency-Key required)
    public function createContra(Request $request): void
    {
        $in = new Input($request->body());
        $d = [
            'contra_date' => $in->date('contra_date', true, 'Date'),
            'from_account_id' => $in->int('from_account_id', true, 1, PHP_INT_MAX, 'From account'),
            'to_account_id' => $in->int('to_account_id', true, 1, PHP_INT_MAX, 'To account'),
            'amount' => $in->money('amount', true, false, 99999999.99, 'Amount'),
            'reference' => $in->str('reference', false, 80),
            'notes' => $in->str('notes', false, 255),
        ];
        $in->done();
        if ($d['from_account_id'] === $d['to_account_id']) throw AppException::validation(['to_account_id' => 'Choose a different account to move the money to']);
        if ($d['contra_date'] > date('Y-m-d')) throw AppException::validation(['contra_date' => 'A transfer cannot be dated in the future']);
        Idempotency::run($request, 'contra.create', function () use ($request, $d) {
            foreach (['from_account_id', 'to_account_id'] as $k) {
                $a = MoneyBook::account($d[$k]);
                if (!$a || !$a['is_active']) throw AppException::validation([$k => 'Choose an active account']);
                AccountsController::assertLocation($request, $a['location_id']);
            }
            $no = Sequence::next('contra');
            $id = Database::insert('contra_entries', $d + ['contra_no' => $no, 'created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'contra_created', 'contra_entries', $id, null, $d + ['contra_no' => $no]);
            $from = MoneyBook::account($d['from_account_id']);
            $bal = MoneyBook::balances(date('Y-m-d'))[$d['from_account_id']] ?? 0.0;
            $row = Database::fetch('SELECT * FROM contra_entries WHERE id = ?', [$id]);
            return [Cast::row($row, ['amount']) + ['warning' => $bal < -0.004 ? $from['name'] . ' now shows a negative balance of ' . number_format($bal, 2) . ' — check the date and amount.' : null], "$no recorded", 201];
        }, true);
    }

    // POST /contra/{id}/cancel { reason }
    public function cancelContra(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason) {
            $c = Database::fetch('SELECT * FROM contra_entries WHERE id = ? FOR UPDATE', [$id]);
            if (!$c) throw AppException::notFound('Entry');
            foreach (['from_account_id', 'to_account_id'] as $k) {
                $a = MoneyBook::account((int)$c[$k]);
                if ($a) AccountsController::assertLocation($request, $a['location_id']);
            }
            if ($c['status'] === 'cancelled') throw AppException::invalidState('Already cancelled.');
            if (Database::value("SELECT 1 FROM bank_clearances WHERE doc_type IN ('contra_in', 'contra_out') AND doc_id = ?", [$id])) throw AppException::invalidState('The bank has already cleared this — undo the reconciliation first.');
            Database::execute("UPDATE contra_entries SET status = 'cancelled', cancel_reason = ? WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'contra_cancelled', 'contra_entries', $id, null, ['reason' => $reason]);
        });
        Response::success(null, 'Cancelled');
    }

    // ── Cheques ─────────────────────────────────────────────────────────────

    // GET /cheques?direction=in|out&status=&search=&post_dated=1
    public function cheques(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $where .= Scope::sql($request->user, 'COALESCE(a.location_id, pay.location_id)', $params);
        if (in_array($d = (string)$request->query('direction', ''), ['in', 'out'], true)) { $where .= ' AND c.direction = ?'; $params[] = $d; }
        if ($st = (string)$request->query('status', '')) {
            if ($st === 'open') $where .= " AND c.status IN ('received', 'deposited', 'issued')";
            elseif (in_array($st, ['received', 'deposited', 'cleared', 'bounced', 'issued', 'cancelled'], true)) { $where .= ' AND c.status = ?'; $params[] = $st; }
        }
        if ($request->query('post_dated') === '1') $where .= " AND c.cheque_date > CURDATE() AND c.status IN ('received', 'issued')";
        if ($s = trim((string)$request->query('search', ''))) { $where .= ' AND (c.cheque_no LIKE ? OR p.name LIKE ? OR c.bank_name LIKE ?)'; array_push($params, "%$s%", "%$s%", "%$s%"); }
        [$rows, $pg] = ListQuery::run($request, 'c.*, p.name AS party_name, pay.payment_no, pay.payment_date, a.name AS account_name, bn.invoice_no AS bounce_note_no, bce.exp_no AS bank_charge_exp_no',
            'FROM cheques c JOIN parties p ON p.id = c.party_id LEFT JOIN payments pay ON pay.id = c.payment_id LEFT JOIN money_accounts a ON a.id = c.account_id LEFT JOIN invoices bn ON bn.id = c.bounce_note_id LEFT JOIN expenses bce ON bce.id = c.bank_charge_expense_id' . $where,
            $params, ['date' => '(c.cheque_date IS NULL) ASC, c.cheque_date', 'amount' => 'c.amount', 'no' => 'c.cheque_no', 'party' => 'p.name'], 'date', 'desc');
        $cParams = [];
        $cScope = Scope::sql($request->user, 'COALESCE(a.location_id, pay.location_id)', $cParams);
        $counts = Cast::counts('SELECT c.status AS k, COUNT(*) AS c FROM cheques c LEFT JOIN payments pay ON pay.id = c.payment_id LEFT JOIN money_accounts a ON a.id = c.account_id WHERE 1 = 1' . $cScope . ' GROUP BY c.status', $cParams);
        $open = Database::fetch("SELECT COALESCE(SUM(IF(c.direction = 'in', c.amount, 0)),0) AS in_open, COALESCE(SUM(IF(c.direction = 'out', c.amount, 0)),0) AS out_open,
                                        COALESCE(SUM(IF(c.cheque_date > CURDATE(), c.amount, 0)),0) AS post_dated
                                   FROM cheques c LEFT JOIN payments pay ON pay.id = c.payment_id LEFT JOIN money_accounts a ON a.id = c.account_id
                                  WHERE c.status IN ('received', 'deposited', 'issued')" . $cScope, $cParams);
        Response::paginated(Cast::rows($rows, ['amount', 'bounce_charges'], [], ['party_id', 'payment_id', 'account_id', 'bounce_note_id', 'bank_charge_expense_id']), $pg, 200, [
            'summary' => ['counts' => $counts, 'in_open' => (float)$open['in_open'], 'out_open' => (float)$open['out_open'], 'post_dated' => (float)$open['post_dated']],
        ]);
    }

    /** Lock payment first then cheque (consistent lock order with AccountsController::voidPaymentRecord). */
    private function lockChequeWithPayment(Request $request, int $chequeId): array
    {
        $pid = Database::value('SELECT payment_id FROM cheques WHERE id = ?', [$chequeId]);
        $pay = $pid ? Database::fetch('SELECT * FROM payments WHERE id = ? FOR UPDATE', [(int)$pid]) : null;
        $c = Database::fetch('SELECT * FROM cheques WHERE id = ? FOR UPDATE', [$chequeId]);
        if (!$c) throw AppException::notFound('Cheque');
        $acc = $c['account_id'] ? MoneyBook::account((int)$c['account_id']) : ($pay && $pay['account_id'] ? MoneyBook::account((int)$pay['account_id']) : null);
        $loc = $acc['location_id'] ?? ($pay['location_id'] ?? null);
        AccountsController::assertLocation($request, $loc);
        return [$c, $pay];
    }

    /** Shared clearance date validation for direct cheque clear and bank reconciliation (GA4A-15). */
    private static function assertClearanceDate(array $c, array $pay, string $date, string $field = 'date'): void
    {
        if ($date < $pay['payment_date']) {
            throw AppException::validation([$field => 'The bank cannot clear cheque ' . $c['cheque_no'] . ' before its payment date (' . $pay['payment_date'] . ')']);
        }
        if (!empty($c['cheque_date']) && $date < $c['cheque_date']) {
            throw AppException::validation([$field => 'Post-dated cheque ' . $c['cheque_no'] . ' cannot clear before its cheque date (' . $c['cheque_date'] . ')']);
        }
        if ($c['status'] === 'deposited' && !empty($c['deposited_on']) && $date < $c['deposited_on']) {
            throw AppException::validation([$field => 'Cheque ' . $c['cheque_no'] . ' cannot clear before it was deposited (' . $c['deposited_on'] . ')']);
        }
        if ($c['status'] === 'cleared' && !(int)$c['auto_deposited'] && !empty($c['deposited_on']) && $date < $c['deposited_on']) {
            throw AppException::validation([$field => 'Cheque ' . $c['cheque_no'] . ' cannot clear before it was deposited (' . $c['deposited_on'] . ')']);
        }
    }

    /** Atomically clear a cheque and upsert its bank_clearances row. Caller must hold payment + cheque locks. */
    private static function applyChequeClear(Request $request, array $c, ?array $pay, string $date, ?int $accountOverride = null, bool $allowDateUpdate = false, string $field = 'date'): void
    {
        if (!$pay || $pay['status'] !== 'posted') throw AppException::invalidState('Its payment is void.');
        if ($c['status'] === 'cleared') {
            if (!$allowDateUpdate) throw AppException::invalidState('This cheque is already cleared.');
        } elseif (!in_array($c['status'], ['received', 'deposited', 'issued'], true)) {
            throw AppException::invalidState('This cheque is already ' . $c['status'] . '.');
        }
        self::assertClearanceDate($c, $pay, $date, $field);
        $account = (int)($accountOverride ?: $c['account_id'] ?: $pay['account_id']);
        $acc = MoneyBook::account($account);
        if (!$acc || !$acc['is_active'] || $acc['type'] === 'cash') {
            throw AppException::validation(['account_id' => 'Choose an active bank account for cheque clearance']);
        }
        if ($c['status'] === 'cleared') {
            Database::execute(
                'UPDATE cheques SET cleared_on = ?, deposited_on = IF(auto_deposited = 1, ?, deposited_on), account_id = ? WHERE id = ?',
                [$date, $date, $account, (int)$c['id']]
            );
        } else {
            $prior = (string)$c['status'];
            $autoDep = ($c['direction'] === 'in' && $prior === 'received' && empty($c['deposited_on'])) ? 1 : 0;
            $depOn = $autoDep ? $date : $c['deposited_on'];
            Database::execute(
                "UPDATE cheques SET status = 'cleared', pre_clear_status = ?, auto_deposited = ?, deposited_on = ?, cleared_on = ?, account_id = ? WHERE id = ?",
                [$prior, $autoDep, $depOn, $date, $account, (int)$c['id']]
            );
        }
        if ((int)$pay['account_id'] !== $account) {
            Database::execute('UPDATE payments SET account_id = ? WHERE id = ?', [$account, (int)$pay['id']]);
        }
        Database::execute(
            'INSERT INTO bank_clearances (account_id, doc_type, doc_id, bank_date, created_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE account_id = VALUES(account_id), bank_date = VALUES(bank_date)',
            [$account, 'payment', (int)$c['payment_id'], $date, (int)$request->user['user_id']]
        );
    }

    /** Atomically remove bank clearance and restore the cheque's valid prior state (GA4A-14). Caller holds locks. */
    private static function applyChequeUnclear(Request $request, array $c, ?string $reason = null): bool
    {
        Database::execute("DELETE FROM bank_clearances WHERE doc_type = 'payment' AND doc_id = ?", [(int)$c['payment_id']]);
        if ($c['status'] !== 'cleared') return false;
        $prior = $c['pre_clear_status'] ?: null;
        if ($c['direction'] === 'out') {
            $restored = 'issued';
        } elseif ($prior && in_array($prior, ['received', 'deposited'], true)) {
            $restored = $prior;
        } else {
            $restored = (!empty($c['deposited_on']) && !(int)$c['auto_deposited']) ? 'deposited' : 'received';
        }
        Database::execute(
            'UPDATE cheques SET status = ?, cleared_on = NULL, pre_clear_status = NULL, deposited_on = IF(auto_deposited = 1, NULL, deposited_on), auto_deposited = 0 WHERE id = ?',
            [$restored, (int)$c['id']]
        );
        Audit::log($request, 'cheque_uncleared', 'cheques', (int)$c['id'], ['status' => 'cleared', 'cleared_on' => $c['cleared_on']], ['status' => $restored, 'reason' => $reason]);
        return true;
    }

    // POST /cheques/{id}/deposit { date?, account_id? } — a received cheque goes to the bank
    public function deposit(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $date = $in->date('date', false, 'Deposit date') ?? date('Y-m-d');
        $acc = $in->int('account_id', false, 1);
        $in->done();
        if ($date > date('Y-m-d')) throw AppException::validation(['date' => 'Deposit date cannot be in the future']);
        Database::transaction(function () use ($request, $id, $date, $acc) {
            [$c, $pay] = $this->lockChequeWithPayment($request, $id);
            if ($c['direction'] !== 'in' || $c['status'] !== 'received') throw AppException::invalidState('Only a cheque received and not yet deposited can be deposited.');
            if (!$pay || $pay['status'] !== 'posted') throw AppException::invalidState('Its payment is void.');
            if ($date < $pay['payment_date']) throw AppException::validation(['date' => 'Deposit date cannot be before the payment was received (' . $pay['payment_date'] . ')']);
            if ($acc !== null) {
                $a = MoneyBook::account($acc);
                if (!$a || !$a['is_active'] || $a['type'] === 'cash') throw AppException::validation(['account_id' => 'Choose the bank account it is deposited to']);
                AccountsController::assertLocation($request, $a['location_id']);
            }
            Database::execute("UPDATE cheques SET status = 'deposited', deposited_on = ?, auto_deposited = 0, account_id = COALESCE(?, account_id) WHERE id = ?", [$date, $acc, $id]);
            if ($acc !== null) Database::execute('UPDATE payments SET account_id = ? WHERE id = ?', [$acc, $c['payment_id']]);
            Audit::log($request, 'cheque_deposited', 'cheques', $id, null, ['date' => $date, 'account_id' => $acc]);
        });
        Response::success(null, 'Cheque deposited');
    }

    // POST /cheques/{id}/clear { date?, account_id? } — the bank paid it (received / deposited, or issued by us)
    public function clear(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $date = $in->date('date', false, 'Clearance date') ?? date('Y-m-d');
        $acc = $in->int('account_id', false, 1);
        $in->done();
        Database::transaction(function () use ($request, $id, $date, $acc) {
            [$c, $pay] = $this->lockChequeWithPayment($request, $id);
            if ($acc !== null) {
                $a = MoneyBook::account($acc);
                if (!$a || !$a['is_active'] || $a['type'] === 'cash') throw AppException::validation(['account_id' => 'Choose an active bank account']);
                AccountsController::assertLocation($request, $a['location_id']);
            }
            self::applyChequeClear($request, $c, $pay, $date, $acc, false, 'date');
            Audit::log($request, 'cheque_cleared', 'cheques', $id, null, ['date' => $date, 'account_id' => $acc]);
        });
        Response::success(null, 'Cheque cleared');
    }

    // POST /cheques/{id}/unclear { reason } — undo an erroneous cheque clearance and restore its valid prior state (GA4A-14)
    public function unclear(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $restored = Database::transaction(function () use ($request, $id, $reason) {
            [$c, $pay] = $this->lockChequeWithPayment($request, $id);
            if ($c['status'] !== 'cleared') throw AppException::invalidState('Only a cleared cheque can be un-cleared.');
            if (!$pay || $pay['status'] !== 'posted') throw AppException::invalidState('Its payment is void.');
            self::applyChequeUnclear($request, $c, $reason);
            return Database::fetch('SELECT id, status, deposited_on, cleared_on FROM cheques WHERE id = ?', [$id]);
        });
        Response::success($restored, 'Cheque clearance undone');
    }

    // POST /cheques/{id}/bounce { date?, reason, charges?, bank_fee? } — returned unpaid: payment is voided, invoice reopened, optional customer debit note & bank-fee expense
    public function bounce(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $date = $in->date('date', false, 'Bounce date') ?? date('Y-m-d');
        $reason = $in->str('reason', true, 255, 'Reason');
        $charges = $in->money('charges', false, true) ?? 0.0;
        $bankFee = $in->money('bank_fee', false, true) ?? 0.0;
        $in->done();
        if ($bankFee > 0 && !Permission::canAny($request->user, ['expenses.record', 'accounts.manage'])) {
            throw AppException::forbidden('Recording bank fee expenses requires expenses.record or accounts.manage permission.');
        }
        $res = Database::transaction(function () use ($request, $id, $date, $reason, $charges, $bankFee) {
            [$c, $pay] = $this->lockChequeWithPayment($request, $id);
            if ($c['direction'] !== 'in') throw AppException::invalidState('Only a cheque received from a customer can bounce; cancel one we issued.');
            if (!in_array($c['status'], ['received', 'deposited'], true)) throw AppException::invalidState('This cheque is already ' . $c['status'] . '.');
            AccountsController::voidPaymentRecord($request, (int)$c['payment_id'], 'Cheque ' . $c['cheque_no'] . ' bounced: ' . $reason, true);
            $noteId = null;
            if ($charges > 0) {
                $noteId = NoteController::createCustomerNote($request, ['kind' => 'debit', 'party_id' => (int)$c['party_id'], 'invoice_id' => null, 'note_date' => $date, 'reason' => 'bounce_charges',
                    'taxable' => $charges, 'tax_rate' => 0.0, 'remarks' => 'Bank charges: cheque ' . $c['cheque_no'] . ' returned']);
            }
            $feeExpenseId = null;
            if ($bankFee > 0) {
                $accId = (int)($c['account_id'] ?: ($pay['account_id'] ?? 0));
                $feeExpenseId = self::createBankChargeExpense($request, $accId, $date, $bankFee, 'Bank return charges for bounced cheque ' . $c['cheque_no'], $c['cheque_no'], false)['id'];
            }
            Database::execute("UPDATE cheques SET status = 'bounced', bounced_on = ?, bounce_reason = ?, bounce_charges = ?, bounce_note_id = ?, bank_charge_expense_id = ? WHERE id = ?",
                [$date, $reason, $charges, $noteId, $feeExpenseId, $id]);
            Audit::log($request, 'cheque_bounced', 'cheques', $id, null, ['reason' => $reason, 'charges' => $charges, 'note_id' => $noteId, 'bank_fee' => $bankFee, 'bank_charge_expense_id' => $feeExpenseId]);
            return ['bounce_note_id' => $noteId, 'bank_charge_expense_id' => $feeExpenseId];
        });
        $msg = $res['bounce_note_id']
            ? 'Cheque bounced — a debit note was raised for the charges'
            : ($res['bank_charge_expense_id'] ? 'Cheque bounced — bank fee recorded and invoice reopened' : 'Cheque bounced — the invoice is open again');
        Response::success($res, $msg);
    }

    // POST /cheques/{id}/cancel { reason } — a cheque we issued is torn up, or one received is handed back
    public function cancelCheque(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason) {
            [$c] = $this->lockChequeWithPayment($request, $id);
            if (!in_array($c['status'], ['received', 'issued'], true)) throw AppException::invalidState('Only a cheque not yet deposited / cleared can be cancelled.');
            AccountsController::voidPaymentRecord($request, (int)$c['payment_id'], 'Cheque ' . $c['cheque_no'] . ' cancelled: ' . $reason, true);
            Database::execute("UPDATE cheques SET status = 'cancelled', notes = ? WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'cheque_cancelled', 'cheques', $id, null, ['reason' => $reason]);
        });
        Response::success(null, 'Cheque cancelled');
    }

    // ── Bank reconciliation ─────────────────────────────────────────────────

    private static function computeReconciliation(array $a, string $month): array
    {
        [$from, $to] = GstReturns::range($month);
        $acc = (int)$a['id'];
        $book = MoneyBook::book($acc, '2000-01-01', $to);
        $chequesByPayment = [];
        foreach (Database::fetchAll('SELECT id, payment_id, cheque_no, cheque_date, status, deposited_on, cleared_on FROM cheques WHERE payment_id IS NOT NULL') as $ch) {
            $chequesByPayment[(int)$ch['payment_id']] = $ch;
        }
        $lines = [];
        $unIn = $unOut = 0.0;
        foreach ($book['lines'] as $l) {
            $cleared = $l['bank_date'] !== null && $l['bank_date'] <= $to;
            $inMonth = $l['mv_date'] >= $from || ($l['bank_date'] !== null && $l['bank_date'] >= $from && $l['bank_date'] <= $to);
            if (!$cleared) { if ($l['direction'] === 'in') $unIn += $l['amount']; else $unOut += $l['amount']; }
            if (!$cleared || $inMonth) {
                $ch = $l['doc_type'] === 'payment' ? ($chequesByPayment[(int)$l['doc_id']] ?? null) : null;
                $lines[] = [
                    'doc_type' => $l['doc_type'], 'doc_id' => $l['doc_id'], 'doc_no' => $l['doc_no'], 'date' => $l['mv_date'],
                    'party_name' => $l['party_name'], 'narration' => $l['narration'], 'method' => $l['method'],
                    'direction' => $l['direction'], 'amount' => $l['amount'], 'bank_date' => $l['bank_date'], 'cleared' => $cleared,
                    'cheque_id' => $ch ? (int)$ch['id'] : null,
                    'cheque_date' => $ch ? $ch['cheque_date'] : null,
                    'cheque_status' => $ch ? $ch['status'] : null,
                ];
            }
        }
        $bookBalance = $book['closing'];
        $expectedBank = round($bookBalance - $unIn + $unOut, 2);
        $cp = Database::fetch(
            'SELECT r.*, u.name AS reconciled_by_name FROM bank_reconciliations r LEFT JOIN users u ON u.user_id = r.reconciled_by WHERE r.account_id = ? AND r.month = ?',
            [$acc, substr($from, 0, 7)]
        );
        $cp = $cp ? Cast::row($cp, ['statement_balance', 'book_balance', 'adjusted_bank_balance', 'discrepancy'], [], ['id', 'account_id', 'reconciled_by']) : null;
        $statementBalance = $cp ? (float)$cp['statement_balance'] : null;
        $discrepancy = $statementBalance !== null ? round($statementBalance - $expectedBank, 2) : null;
        $history = Cast::rows(Database::fetchAll(
            'SELECT r.id, r.month, r.statement_date, r.statement_balance, r.book_balance, r.adjusted_bank_balance, r.discrepancy, r.notes, r.reconciled_at, u.name AS reconciled_by_name
               FROM bank_reconciliations r LEFT JOIN users u ON u.user_id = r.reconciled_by
              WHERE r.account_id = ? ORDER BY r.month DESC LIMIT 12',
            [$acc]
        ), ['statement_balance', 'book_balance', 'adjusted_bank_balance', 'discrepancy'], [], ['id']);

        return [
            'account' => ['id' => $a['id'], 'name' => $a['name'], 'type' => $a['type']],
            'month' => substr($from, 0, 7), 'from' => $from, 'to' => $to,
            'book_balance' => $bookBalance, 'uncleared_in' => round($unIn, 2), 'uncleared_out' => round($unOut, 2),
            'bank_balance' => $expectedBank,
            'expected_bank_balance' => $expectedBank,
            'statement_balance' => $statementBalance,
            'discrepancy' => $discrepancy,
            'checkpoint' => $cp,
            'checkpoints' => $history,
            'lines' => $lines,
        ];
    }

    // GET /bank-reconciliation?account_id=&month=YYYY-MM
    public function reconciliation(Request $request): void
    {
        $acc = (int)$request->query('account_id', 0);
        $a = MoneyBook::account($acc);
        if (!$a) throw AppException::validation(['account_id' => 'Choose the bank account']);
        AccountsController::assertLocation($request, $a['location_id']);
        if ($a['type'] === 'cash') throw AppException::validation(['account_id' => 'Cash has no bank statement — choose a bank, UPI or card account']);
        $month = (string)$request->query('month', date('Y-m'));
        Response::success(self::computeReconciliation($a, $month));
    }

    // POST /bank-reconciliation { account_id?, month?, statement_date?, statement_balance?, notes?, lines?: [{ doc_type, doc_id, bank_date }] }
    public function reconcile(Request $request): void
    {
        $in = new Input($request->body());
        $acc = $in->int('account_id', false, 1);
        $hasCheckpoint = $in->has('statement_balance') && $in->raw('statement_balance') !== null && $in->raw('statement_balance') !== '';
        $statementBalance = $hasCheckpoint ? $this->signedMoney($in, 'statement_balance') : null;
        $month = $in->str('month', false, 7);
        $statementDate = $in->date('statement_date', false, 'Statement date');
        $notes = $in->str('notes', false, 255);
        $rows = $in->rows('lines', !$hasCheckpoint, 500, 'line');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = ['doc_type' => $li->str('doc_type', true, 30), 'doc_id' => $li->int('doc_id', true, 1), 'bank_date' => $li->date('bank_date', false, 'Bank date')];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        if ($hasCheckpoint && !$acc) throw AppException::validation(['account_id' => 'Choose the bank account to save a statement checkpoint']);
        if ($month !== null && !preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $month)) throw AppException::validation(['month' => 'Month must be YYYY-MM']);

        $result = Database::transaction(function () use ($request, $acc, $lines, $hasCheckpoint, $statementBalance, $month, $statementDate, $notes) {
            if ($acc !== null) {
                $targetAcc = MoneyBook::account($acc);
                if (!$targetAcc) throw AppException::validation(['account_id' => 'Choose a valid bank account']);
                AccountsController::assertLocation($request, $targetAcc['location_id']);
                if ($targetAcc['type'] === 'cash') throw AppException::validation(['account_id' => 'Cash has no bank statement — choose a bank, UPI or card account']);
            }
            $known = [];
            if ($lines) {
                foreach (MoneyBook::movements('2000-01-01', date('Y-m-d', strtotime('+365 days'))) as $m) $known[$m['doc_type'] . ':' . $m['doc_id']] = $m;
            }
            $n = 0;
            foreach ($lines as $l) {
                $m = $known[$l['doc_type'] . ':' . $l['doc_id']] ?? null;
                if (!$m) throw AppException::validation(['lines' => 'A line is not in any account\'s book']);
                if ($acc !== null && (int)$m['account_id'] !== $acc) throw AppException::validation(['lines' => $m['doc_no'] . ' is not in this account']);
                $account = MoneyBook::account((int)$m['account_id']);
                if (!$account || $account['type'] === 'cash') throw AppException::validation(['lines' => $m['doc_no'] . ' is a cash line — cash is not reconciled with a bank']);
                AccountsController::assertLocation($request, $account['location_id']);

                if ($l['doc_type'] === 'payment') {
                    // Consistent lock order: payment then cheque.
                    $pay = Database::fetch('SELECT * FROM payments WHERE id = ? FOR UPDATE', [$l['doc_id']]);
                    if (!$pay || $pay['status'] !== 'posted') throw AppException::invalidState($m['doc_no'] . ' is void and cannot be reconciled.');
                    $chq = Database::fetch('SELECT * FROM cheques WHERE payment_id = ? FOR UPDATE', [$l['doc_id']]);
                    if ($l['bank_date'] === null) {
                        if ($chq) {
                            self::applyChequeUnclear($request, $chq, 'Bank clearance removed in reconciliation');
                        } else {
                            Database::execute("DELETE FROM bank_clearances WHERE doc_type = 'payment' AND doc_id = ?", [$l['doc_id']]);
                        }
                    } else {
                        if ($chq) {
                            self::applyChequeClear($request, $chq, $pay, $l['bank_date'], (int)$m['account_id'], true, 'lines');
                        } else {
                            Database::execute(
                                'INSERT INTO bank_clearances (account_id, doc_type, doc_id, bank_date, created_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE account_id = VALUES(account_id), bank_date = VALUES(bank_date)',
                                [(int)$m['account_id'], $l['doc_type'], $l['doc_id'], $l['bank_date'], (int)$request->user['user_id']]
                            );
                        }
                    }
                } else {
                    if ($l['bank_date'] === null) {
                        Database::execute('DELETE FROM bank_clearances WHERE doc_type = ? AND doc_id = ?', [$l['doc_type'], $l['doc_id']]);
                    } else {
                        Database::execute(
                            'INSERT INTO bank_clearances (account_id, doc_type, doc_id, bank_date, created_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE account_id = VALUES(account_id), bank_date = VALUES(bank_date)',
                            [(int)$m['account_id'], $l['doc_type'], $l['doc_id'], $l['bank_date'], (int)$request->user['user_id']]
                        );
                    }
                }
                $n++;
            }
            $out = ['lines' => $n];
            if ($hasCheckpoint && $acc !== null) {
                $targetAcc = MoneyBook::account($acc);
                $cpMonth = $month ?? ($statementDate ? substr($statementDate, 0, 7) : date('Y-m'));
                [, $monthEnd] = GstReturns::range($cpMonth);
                $cpDate = $statementDate ?? $monthEnd;
                $snapshot = self::computeReconciliation($targetAcc, $cpMonth);
                $disc = round((float)$statementBalance - (float)$snapshot['expected_bank_balance'], 2);
                Database::execute(
                    'INSERT INTO bank_reconciliations (account_id, month, statement_date, statement_balance, book_balance, adjusted_bank_balance, discrepancy, notes, reconciled_by, reconciled_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
                     ON DUPLICATE KEY UPDATE statement_date = VALUES(statement_date), statement_balance = VALUES(statement_balance),
                       book_balance = VALUES(book_balance), adjusted_bank_balance = VALUES(adjusted_bank_balance),
                       discrepancy = VALUES(discrepancy), notes = VALUES(notes), reconciled_by = VALUES(reconciled_by), reconciled_at = NOW()',
                    [$acc, $cpMonth, $cpDate, $statementBalance, $snapshot['book_balance'], $snapshot['expected_bank_balance'], $disc, $notes, (int)$request->user['user_id']]
                );
                Audit::log($request, 'bank_reconciliation_checkpoint', 'bank_reconciliations', $acc, null, [
                    'month' => $cpMonth, 'statement_date' => $cpDate, 'statement_balance' => $statementBalance, 'discrepancy' => $disc,
                ]);
                $out += [
                    'month' => $cpMonth, 'statement_date' => $cpDate, 'statement_balance' => $statementBalance,
                    'book_balance' => $snapshot['book_balance'], 'bank_balance' => $snapshot['expected_bank_balance'],
                    'expected_bank_balance' => $snapshot['expected_bank_balance'], 'discrepancy' => $disc,
                ];
            }
            Audit::log($request, 'bank_reconciled', 'bank_clearances', null, null, ['lines' => $n, 'account_id' => $acc]);
            return $out;
        });
        Response::success($result, 'Saved');
    }

    /** Create a Bank charges expense linked to a bank account movement (D-26). Call inside a transaction. */
    private static function createBankChargeExpense(Request $request, int $accountId, string $date, float $amount, string $description, ?string $reference, bool $clear): array
    {
        $acc = MoneyBook::account($accountId);
        if (!$acc || !$acc['is_active'] || $acc['type'] === 'cash') {
            throw AppException::validation(['account_id' => 'Choose an active bank, UPI or card account']);
        }
        AccountsController::assertLocation($request, $acc['location_id']);
        $catId = (int)(Database::value("SELECT id FROM expense_categories WHERE name = 'Bank charges' AND is_active = 1 LIMIT 1")
            ?: Database::value('SELECT id FROM expense_categories WHERE is_active = 1 ORDER BY id LIMIT 1'));
        if (!$catId) throw AppException::businessRule('No active expense category is available for bank charges.');
        $limit = (float)Settings::get('expense_approval_amount', '0');
        $status = ($limit > 0 && $amount > $limit) ? 'pending_approval' : 'posted';
        $no = Sequence::next('expense');
        $expId = Database::insert('expenses', [
            'exp_no' => $no, 'expense_date' => $date, 'category_id' => $catId, 'location_id' => $acc['location_id'],
            'description' => $description, 'taxable' => $amount, 'tax_amount' => 0, 'total' => $amount,
            'vendor_name' => $acc['bank_name'] ?: $acc['name'], 'bill_no' => $reference, 'itc_eligible' => 0,
            'account_id' => $accountId, 'method' => $acc['type'] === 'upi' ? 'upi' : ($acc['type'] === 'card' ? 'card' : 'bank'),
            'status' => $status, 'created_by' => (int)$request->user['user_id'],
        ]);
        if ($status === 'pending_approval') {
            $aid = Approvals::request($request, 'expense', 'expense', $expId, $amount, "Expense $no: $description", ['expense_id' => $expId], $acc['location_id']);
            Database::execute('UPDATE expenses SET approval_id = ? WHERE id = ?', [$aid, $expId]);
        } elseif ($clear) {
            Database::execute(
                'INSERT INTO bank_clearances (account_id, doc_type, doc_id, bank_date, created_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE account_id = VALUES(account_id), bank_date = VALUES(bank_date)',
                [$accountId, 'expense', $expId, $date, (int)$request->user['user_id']]
            );
        }
        Audit::log($request, 'bank_fee_recorded', 'expenses', $expId, null, ['account_id' => $accountId, 'amount' => $amount, 'status' => $status, 'cleared' => $status === 'posted' && $clear]);
        return ['id' => $expId, 'exp_no' => $no, 'status' => $status, 'cleared' => $status === 'posted' && $clear];
    }

    // POST /bank-reconciliation/fee { account_id, date, amount, description, reference?, clear? } (Idempotency-Key required)
    public function recordFee(Request $request): void
    {
        if (!Permission::canAny($request->user, ['expenses.record', 'accounts.manage'])) {
            throw AppException::forbidden('Recording bank fee expenses requires expenses.record or accounts.manage permission.');
        }
        $in = new Input($request->body());
        $accountId = $in->int('account_id', true, 1, PHP_INT_MAX, 'Bank account');
        $date = $in->date('date', true, 'Date');
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $description = $in->str('description', true, 255, 'Description');
        $reference = $in->str('reference', false, 60, 'Reference');
        $clear = $in->bool('clear', true);
        $in->done();
        if ($date > date('Y-m-d')) throw AppException::validation(['date' => 'Bank fee date cannot be in the future']);
        Idempotency::run($request, 'bank_recon.fee', function () use ($request, $accountId, $date, $amount, $description, $reference, $clear) {
            $res = self::createBankChargeExpense($request, $accountId, $date, $amount, $description, $reference, $clear);
            $msg = $res['status'] === 'pending_approval' ? "{$res['exp_no']} sent for approval" : "{$res['exp_no']} recorded";
            return [$res, $msg, 201];
        }, true);
    }
}
