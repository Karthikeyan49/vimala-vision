<?php
declare(strict_types=1);

/**
 * One cash and bank book. Every bill, expense, handover and payment writes its own rows here in the same save, so the
 * book is never typed twice. A cancelled record is answered with an opposite row on the day it is cancelled: a day that
 * was already counted does not change.
 */
final class Money
{
    public const METHODS = ['cash' => 'Cash', 'gpay' => 'Google Pay', 'online' => 'Online'];

    public static function accounts(bool $all = false): array
    {
        return Database::fetchAll('SELECT id, name, kind, opening, opening_on, is_active FROM money_accounts WHERE tenant_id = ?' . ($all ? '' : ' AND is_active = 1') . ' ORDER BY sort, id', [Vv::tenant()]);
    }

    /** The account a form chose, or an error on the box itself. */
    public static function readAccount(array $b, string $key = 'account_id', string $label = 'the account'): int
    {
        $id = Vv::id($b, $key, $label, true);
        $a = Vv::find('money_accounts', $id, 'Account');
        if (!$a['is_active']) Vv::fail($key, "{$a['name']} is not in use");
        return $id;
    }

    /** Office cash goes to the first cash account; Google Pay and online money to the first bank account. */
    public static function accountFor(string $method): int
    {
        $kind = $method === 'cash' ? 'cash' : 'bank';
        $row = Database::fetch('SELECT id FROM money_accounts WHERE tenant_id = ? AND kind = ? AND is_active = 1 ORDER BY sort, id LIMIT 1', [Vv::tenant(), $kind]);
        if (!$row) Response::error('Add a ' . $kind . ' account under Accounts, Cash and bank first', 409);
        return (int)$row['id'];
    }

    public static function post(Request $r, int $account, string $on, string $direction, float $amount, string $source, ?int $sourceId, string $ref, string $party = '', string $note = ''): void
    {
        if ($amount <= 0) return;
        Database::insert('money_entries', ['tenant_id' => Vv::tenant(), 'account_id' => $account, 'entry_on' => $on, 'direction' => $direction, 'amount' => round($amount, 2), 'source' => $source, 'source_id' => $sourceId, 'ref' => $ref, 'party' => mb_substr($party, 0, 150), 'note' => mb_substr($note, 0, 255), 'created_by' => Vv::userId($r)]);
    }

    /** Takes back what a record wrote, once. */
    public static function reverse(Request $r, string $source, int $sourceId, string $note): void
    {
        foreach (Database::fetchAll('SELECT e.* FROM money_entries e WHERE e.tenant_id = ? AND e.source = ? AND e.source_id = ? AND e.reversal_of IS NULL AND NOT EXISTS (SELECT 1 FROM money_entries x WHERE x.reversal_of = e.id)', [Vv::tenant(), $source, $sourceId]) as $e) {
            Database::insert('money_entries', ['tenant_id' => Vv::tenant(), 'account_id' => $e['account_id'], 'entry_on' => date('Y-m-d'), 'direction' => $e['direction'] === 'in' ? 'out' : 'in', 'amount' => $e['amount'], 'source' => $source, 'source_id' => $sourceId, 'ref' => $e['ref'], 'party' => $e['party'], 'note' => mb_substr('Cancelled: ' . $note, 0, 255), 'reversal_of' => $e['id'], 'created_by' => Vv::userId($r)]);
        }
    }

    /** Money in an account at the end of a day. The opening balance already holds everything before its own date. */
    public static function balance(int $account, ?string $on = null): float
    {
        $a = Vv::find('money_accounts', $account, 'Account'); $w = ''; $p = [Vv::tenant(), $account];
        if ($on) { $w .= ' AND entry_on <= ?'; $p[] = $on; }
        if ($a['opening_on']) { $w .= ' AND entry_on >= ?'; $p[] = $a['opening_on']; }
        $row = Database::fetch("SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS v FROM money_entries WHERE tenant_id = ? AND account_id = ?$w", $p);
        return round((float)$a['opening'] + (float)$row['v'], 2);
    }

    /** More cash than there is cannot be paid out: asked about once more, because the opening balance may be missing. */
    public static function enough(array $b, int $account, float $amount): void
    {
        $a = Vv::find('money_accounts', $account, 'Account');
        if ($a['kind'] === 'cash' && $amount > ($have = self::balance($account)) + 0.004) Vv::warn($b, "{$a['name']} has only " . Vv::inr($have) . ' in the book.');
    }

    /** The account behind the words of the older forms: "Cash", "Google Pay", "Bank". */
    public static function accountForWords(string $method): int { return self::accountFor(strtolower(trim($method)) === 'cash' ? 'cash' : 'online'); }
}
