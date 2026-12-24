<?php
declare(strict_types=1);

/**
 * Cash and bank books (AC-07), built from what every module says it moved.
 *
 * Each `backend/finance/*.php` file describes the money its module moves (contract in
 * backend/finance/README.md). Nothing is ever written to a book: this service runs every provider's
 * SELECT, resolves the account of a movement that names none (cash → the counter's cash account, else the
 * office box; UPI → UPI-MAIN; bank / cheque / card → BANK-MAIN), and adds the lines up with a running
 * balance. A movement dated before an account's opening date is already inside its opening balance.
 */
final class MoneyBook
{
    /** A POS receivable records balance due on an existing sale; the POS bill owns the sale. */
    public const POS_INVOICE_SOURCE = 'pos_bill';

    /** Paid at the return counter, on the return date. Only older returns without metadata default to cash. */
    public const POS_REFUNDS_SQL = "SELECT r.id, r.return_no, r.return_date, r.created_at, r.location_id,
            COALESCE(m.device_id, b.device_id) AS device_id, b.bill_no, b.customer_name,
            COALESCE(m.cash_refund, IF(r.refund_type = 'refund', r.refund_amount, 0)) AS cash_refund,
            COALESCE(m.upi_refund, 0) AS upi_refund
        FROM sales_returns r JOIN pos_bills b ON b.id = r.source_id LEFT JOIN pos_return_meta m ON m.return_id = r.id
        WHERE r.source_type = 'pos_bill' AND b.status <> 'void' AND (r.notes IS NULL OR r.notes NOT LIKE 'Undone:%')";

    private const COLUMNS = ['mv_date', 'mv_at', 'account_id', 'location_id', 'method', 'direction', 'amount', 'doc_type', 'doc_id', 'doc_no', 'party_name', 'narration', 'link'];

    /** @var ?array<int, array> */
    private static ?array $accounts = null;
    /** @var ?array<string, callable> */
    private static ?array $providers = null;

    /** Call after money accounts change. */
    public static function forget(): void
    {
        self::$accounts = null;
    }

    /** @return array<int, array> money_accounts by id */
    public static function accounts(): array
    {
        if (self::$accounts === null) {
            self::$accounts = [];
            foreach (Database::fetchAll('SELECT * FROM money_accounts ORDER BY type, name') as $a) {
                $a['id'] = (int)$a['id'];
                $a['location_id'] = $a['location_id'] !== null ? (int)$a['location_id'] : null;
                $a['opening_balance'] = (float)$a['opening_balance'];
                $a['is_active'] = (bool)(int)$a['is_active'];
                self::$accounts[$a['id']] = $a;
            }
        }
        return self::$accounts;
    }

    public static function account(int $id): ?array
    {
        return self::accounts()[$id] ?? null;
    }

    /** The account a movement lands in when its module names none. */
    public static function defaultAccountId(string $method, ?int $locationId = null): ?int
    {
        $accounts = self::accounts();
        $byCode = fn(string $code) => (function () use ($accounts, $code) { foreach ($accounts as $a) if ($a['code'] === $code) return $a['id']; return null; })();
        $firstOf = function (string $type) use ($accounts) { foreach ($accounts as $a) if ($a['type'] === $type && $a['is_active']) return $a['id']; return null; };
        if ($method === 'cash') {
            if ($locationId !== null) {
                foreach ($accounts as $a) if ($a['type'] === 'cash' && $a['location_id'] === $locationId && $a['is_active']) return $a['id'];
            }
            return $byCode('CASH-OFFICE') ?? $firstOf('cash');
        }
        if ($method === 'upi') return $byCode('UPI-MAIN') ?? $firstOf('upi');
        return $byCode('BANK-MAIN') ?? $firstOf('bank');
    }

    /** @return array<string, callable> provider key => callable(array $f): array{sql:string, params:array} */
    public static function providers(): array
    {
        if (self::$providers === null) {
            self::$providers = [];
            $files = glob(__DIR__ . '/../finance/*.php') ?: [];
            sort($files, SORT_STRING);
            foreach ($files as $file) {
                $defs = require $file;
                if (!is_array($defs)) continue;
                foreach ($defs as $key => $fn) {
                    if (isset(self::$providers[$key])) throw new AppException("Money provider $key is defined twice", 500, 'server_error');
                    self::$providers[$key] = $fn;
                }
            }
        }
        return self::$providers;
    }

    /**
     * Every movement in the period from every provider, the account resolved, oldest first.
     * @return array<int, array>
     */
    public static function movements(string $from, string $to): array
    {
        $rows = [];
        foreach (self::providers() as $key => $provider) {
            $q = $provider(['from' => $from, 'to' => $to]);
            foreach (Database::fetchAll($q['sql'], $q['params'] ?? []) as $r) {
                $r['amount'] = round((float)$r['amount'], 2);
                if ($r['amount'] <= 0) continue;
                $r['doc_id'] = (int)$r['doc_id'];
                $r['location_id'] = $r['location_id'] !== null ? (int)$r['location_id'] : null;
                $aid = $r['account_id'] !== null ? (int)$r['account_id'] : null;
                if ($aid === null || !isset(self::accounts()[$aid])) $aid = self::defaultAccountId((string)$r['method'], $r['location_id']);
                $r['account_id'] = $aid;
                $r['provider'] = $key;
                $rows[] = $r;
            }
        }
        usort($rows, fn($a, $b) => [$a['mv_date'], $a['mv_at'], $a['doc_type'], $a['doc_id']] <=> [$b['mv_date'], $b['mv_at'], $b['doc_type'], $b['doc_id']]);
        return $rows;
    }

    public static function movementTotals(array $rows): array
    {
        $in = $out = $internal = 0.0;
        $methods = ['in' => [], 'out' => []];
        foreach ($rows as $r) {
            $side = $r['direction'];
            $method = $r['method'];
            $methods[$side][$method] = ($methods[$side][$method] ?? 0.0) + $r['amount'];
            if ($side === 'in') {
                $in += $r['amount'];
                if (in_array($r['provider'], ['contra_in', 'pos_drop_in'], true)) $internal += $r['amount'];
            } else {
                $out += $r['amount'];
            }
        }
        foreach ($methods as &$byMethod) $byMethod = array_map(fn($amount) => round($amount, 2), $byMethod);
        unset($byMethod);
        return ['money_in' => round($in, 2), 'money_out' => round($out, 2), 'net' => round($in - $out, 2),
            'internal_transfers' => round($internal, 2), 'by_method' => $methods];
    }

    public static function customerCollections(array $rows): float
    {
        return round(array_sum(array_map(fn($r) => $r['direction'] === 'in' && (
            in_array($r['provider'], ['pos_cash_in', 'pos_upi_in', 'pos_card_in', 'student_advance'], true)
            || ($r['provider'] === 'payment' && !$r['refund_of_id'])
        ) ? $r['amount'] : 0, $rows)), 2);
    }

    /**
     * The book of one account: opening, lines with a running balance, closing.
     * @return array{account:array, from:string, to:string, opening:float, lines:array, total_in:float, total_out:float, closing:float}
     */
    public static function book(int $accountId, string $from, string $to, ?array $locationScope = null): array
    {
        $acc = self::account($accountId);
        if (!$acc) throw AppException::notFound('Account');
        $since = $acc['opening_date'] ?: '2000-01-01';
        $opening = $acc['opening_balance'];
        $lines = [];
        $in = $out = 0.0;
        $clear = self::clearances($accountId);
        foreach (self::movements($since, $to) as $m) {
            if ($m['account_id'] !== $accountId) continue;
            $signed = $m['direction'] === 'in' ? $m['amount'] : -$m['amount'];
            if ($m['mv_date'] < $from) { $opening += $signed; continue; }
            if ($locationScope !== null && ($m['location_id'] === null || !in_array($m['location_id'], $locationScope, true))) continue;
            $m['bank_date'] = $clear[$m['doc_type'] . ':' . $m['doc_id']] ?? null;
            $lines[] = $m;
            if ($signed > 0) $in += $signed; else $out -= $signed;
        }
        $running = round($opening, 2);
        foreach ($lines as &$l) {
            $running = round($running + ($l['direction'] === 'in' ? $l['amount'] : -$l['amount']), 2);
            $l['balance'] = $running;
        }
        unset($l);
        return ['account' => $acc, 'from' => $from, 'to' => $to, 'opening' => round($opening, 2), 'lines' => $lines,
                'total_in' => round($in, 2), 'total_out' => round($out, 2), 'closing' => $running];
    }

    /** Closing balance of every account as on a date. @return array<int, float> */
    public static function balances(string $asOf): array
    {
        $bal = [];
        foreach (self::accounts() as $a) $bal[$a['id']] = $a['opening_balance'];
        foreach (self::movements('2000-01-01', $asOf) as $m) {
            $a = self::account((int)$m['account_id']);
            if (!$a || ($a['opening_date'] && $m['mv_date'] < $a['opening_date'])) continue;
            $bal[$a['id']] += $m['direction'] === 'in' ? $m['amount'] : -$m['amount'];
        }
        return array_map(fn($v) => round($v, 2), $bal);
    }

    /** doc_type:doc_id => bank date, for the lines of one account. */
    public static function clearances(int $accountId): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT doc_type, doc_id, bank_date FROM bank_clearances WHERE account_id = ?', [$accountId]) as $r) {
            $out[$r['doc_type'] . ':' . $r['doc_id']] = $r['bank_date'];
        }
        return $out;
    }

    /**
     * The day book: every document written that day and every movement of money, all accounts.
     * @return array{date:string, documents:array, money:array, totals:array}
     */
    public static function dayBook(string $date): array
    {
        $docs = [];
        foreach (Database::fetchAll("SELECT i.id, i.invoice_no AS doc_no, i.doc_type, i.source_type, i.source_id, p.name AS party_name, i.total FROM invoices i LEFT JOIN parties p ON p.id = i.party_id WHERE i.invoice_date = ? AND i.status <> 'cancelled' ORDER BY i.id", [$date]) as $r) {
            $pos = $r['source_type'] === self::POS_INVOICE_SOURCE;
            $kind = $pos ? 'POS receivable' : (['sales' => 'Sales invoice', 'credit_note' => 'Credit note', 'debit_note' => 'Debit note'][$r['doc_type']] ?? $r['doc_type']);
            $docs[] = ['kind' => $kind, 'doc_type' => 'invoice', 'doc_id' => (int)$r['id'], 'doc_no' => $r['doc_no'], 'party_name' => $r['party_name'], 'amount' => (float)$r['total'],
                       'effect' => $r['doc_type'] === 'credit_note' ? 'credit' : 'debit', 'counts_as_sale' => !$pos && $r['doc_type'] === 'sales',
                       'pos_bill_id' => $pos ? (int)$r['source_id'] : null, 'link' => '/accounts/invoices?open=' . $r['id']];
        }
        foreach (Database::fetchAll("SELECT b.id, b.bill_no, b.bill_type, p.name AS party_name, b.total FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id WHERE b.bill_date = ? AND b.status <> 'cancelled' ORDER BY b.id", [$date]) as $r) {
            $docs[] = ['kind' => $r['bill_type'] === 'job_work' ? 'Job-work bill' : 'Supplier bill', 'doc_type' => 'supplier_bill', 'doc_id' => (int)$r['id'], 'doc_no' => $r['bill_no'], 'party_name' => $r['party_name'], 'amount' => (float)$r['total'], 'effect' => 'credit', 'link' => '/accounts/invoices?tab=bills&open=' . $r['id']];
        }
        foreach (Database::fetchAll("SELECT d.id, d.dn_no, p.name AS party_name, d.total FROM debit_notes d JOIN parties p ON p.id = d.supplier_id WHERE d.dn_date = ? AND d.status <> 'cancelled' ORDER BY d.id", [$date]) as $r) {
            $docs[] = ['kind' => 'Supplier debit note', 'doc_type' => 'debit_note', 'doc_id' => (int)$r['id'], 'doc_no' => $r['dn_no'], 'party_name' => $r['party_name'], 'amount' => (float)$r['total'], 'effect' => 'debit', 'link' => '/accounts/notes?tab=vendor'];
        }
        foreach (Database::fetchAll("SELECT l.id, l.name, COUNT(*) AS bills, SUM(b.net_amount) AS net FROM pos_bills b JOIN locations l ON l.id = b.location_id WHERE DATE(b.billed_at) = ? AND b.status <> 'void' GROUP BY l.id, l.name", [$date]) as $r) {
            $docs[] = ['kind' => 'Counter sales', 'doc_type' => 'pos_day', 'doc_id' => (int)$r['id'], 'doc_no' => Stock::many((float)$r['bills'], 'bill'), 'party_name' => $r['name'], 'amount' => (float)$r['net'], 'effect' => 'debit', 'link' => '/sales/pos'];
        }
        $money = array_values(array_filter(self::movements($date, $date), fn($m) => $m['mv_date'] === $date));
        $accounts = self::accounts();
        foreach ($money as &$m) $m['account_name'] = $accounts[$m['account_id']]['name'] ?? '—';
        unset($m);
        return ['date' => $date, 'documents' => $docs, 'money' => $money, 'totals' => self::movementTotals($money)];
    }
}
