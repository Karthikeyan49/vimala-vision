<?php
declare(strict_types=1);

/**
 * MP TV's single company wallet (migration 201).
 *
 * One balance per tenant. Staff top it up; every recharge draws it down. The
 * running balance is a cached figure on `mptv_wallet`, kept in step with the
 * `mptv_wallet_transactions` ledger by moving both in the same call.
 *
 * Every method degrades to a no-op / zero when migration 201 has not run, so a
 * build can reach a server ahead of its schema without 500ing a recharge.
 */
class Wallet
{
    private static ?bool $present = null;

    public static function isReady(): bool
    {
        if (self::$present !== null) return self::$present;
        try {
            self::$present = (int)(Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_wallet'"
            )['c'] ?? 0) > 0;
        } catch (\Throwable $e) {
            self::$present = false;
        }
        return self::$present;
    }

    /** Make sure the single wallet row exists for this tenant. */
    public static function ensureRow(int $tenantId): void
    {
        if (!self::isReady()) return;
        Database::execute(
            'INSERT IGNORE INTO mptv_wallet (tenant_id, balance) VALUES (?, 0.00)',
            [$tenantId]
        );
    }

    /** The current balance, or 0.0 when the wallet is not set up. */
    public static function balance(int $tenantId): float
    {
        if (!self::isReady()) return 0.0;
        $row = Database::fetch('SELECT balance FROM mptv_wallet WHERE tenant_id = ? LIMIT 1', [$tenantId]);
        return (float)($row['balance'] ?? 0);
    }

    /**
     * Move money in (+) or out (-) and record why.
     *
     * The balance UPDATE is additive so concurrent posts cannot lose each
     * other's change; balance_after is read straight after for the ledger line.
     * Returns the new balance, or null when the wallet is not set up (the caller
     * carries on — a recharge still records even if the float is not in place).
     */
    public static function post(
        int $tenantId,
        float $amount,
        string $kind,
        ?string $reference = null,
        ?int $rechargeId = null,
        ?int $actor = null,
        ?string $notes = null
    ): ?float {
        if (!self::isReady()) return null;
        if (!is_finite($amount) || $amount == 0.0) {
            return self::balance($tenantId);
        }
        self::ensureRow($tenantId);

        /*
         * The wallet row is locked from the read to the ledger insert.
         *
         * The update alone was atomic, so the balance itself was always right,
         * but balance_after was read back separately: five top-ups landing
         * together all read the balance after the others had run, and four of
         * them recorded the same running total. The statement then disagreed
         * with itself line by line. Joins a caller's transaction when there is
         * one (a recharge saving its own row), and opens one otherwise.
         */
        $pdo = Database::getInstance();
        $own = !$pdo->inTransaction();
        if ($own) Database::beginTransaction();
        try {
            $current = (float)(Database::fetch(
                'SELECT balance FROM mptv_wallet WHERE tenant_id = ? LIMIT 1 FOR UPDATE',
                [$tenantId]
            )['balance'] ?? 0);
            $balance = round($current + round($amount, 2), 2);
            Database::execute(
                'UPDATE mptv_wallet SET balance = ? WHERE tenant_id = ?',
                [$balance, $tenantId]
            );
            Database::insert('mptv_wallet_transactions', [
                'tenant_id'     => $tenantId,
                'amount'        => round($amount, 2),
                'kind'          => $kind,
                'reference'     => $reference,
                'recharge_id'   => $rechargeId,
                'balance_after' => $balance,
                'notes'         => $notes,
                'created_by'    => $actor,
            ]);
            if ($own) Database::commit();
        } catch (\Throwable $e) {
            if ($own) Database::rollBack();
            throw $e;
        }
        return $balance;
    }

    /** Reverse whatever a recharge did to the wallet — used on delete/edit. */
    public static function reverseRecharge(int $tenantId, int $rechargeId, ?int $actor = null): void
    {
        if (!self::isReady()) return;
        $rows = Database::fetchAll(
            'SELECT COALESCE(SUM(amount), 0) AS net FROM mptv_wallet_transactions
              WHERE tenant_id = ? AND recharge_id = ?',
            [$tenantId, $rechargeId]
        );
        $net = (float)($rows[0]['net'] ?? 0);
        if ($net == 0.0) return;
        // Post the opposite so the ledger keeps both the charge and its reversal.
        self::post($tenantId, -$net, 'adjustment', 'recharge#' . $rechargeId . ' reversed', $rechargeId, $actor);
    }
}
