<?php
declare(strict_types=1);

/**
 * the business single company wallet (migration 201).
 *
 * GET  /admin/wallet               — the balance plus recent movements
 * POST /admin/wallet/topup         — add funds { amount, notes?, reference? }
 * GET  /admin/wallet/transactions  — the ledger (limit)
 *
 * The wallet is drawn down automatically by every recharge (see
 * AdminRechargeController); this controller is the top-up and the read side.
 */
class AdminWalletController
{
    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        if (!Wallet::isReady()) {
            Response::success(['balance' => 0, 'transactions' => [], 'ready' => false]);
        }
        Wallet::ensureRow($tenantId);
        Response::success([
            'balance'      => Wallet::balance($tenantId),
            'transactions' => array_map([$this, 'format'], $this->recent($tenantId, 20)),
            'ready'        => true,
        ]);
    }

    public function topup(Request $request): void
    {
        if (!Wallet::isReady()) Response::error('The wallet is not set up yet — run migration 201', 503);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        if (!is_numeric($body['amount'] ?? null)) Response::error('Amount must be numeric', 422);
        $amount = round((float)$body['amount'], 2);
        if ($amount <= 0) Response::error('Top-up amount must be greater than 0', 422);
        if ($amount > 99_999_999_999.99) Response::error('Amount exceeds the supported limit', 422);

        $actor     = (int)($request->user['user_id'] ?? 0) ?: null;
        $reference = trim((string)($body['reference'] ?? '')) ?: null;
        $notes     = trim((string)($body['notes'] ?? '')) ?: null;

        $balance = Wallet::post($tenantId, $amount, 'topup', $reference, null, $actor, $notes);

        Response::success([
            'balance'      => $balance,
            'transactions' => array_map([$this, 'format'], $this->recent($tenantId, 20)),
        ], 'Wallet topped up', 201);
    }

    public function transactions(Request $request): void
    {
        $tenantId = Database::tenantId();
        if (!Wallet::isReady()) { Response::success([]); }
        $limit = (int)$request->query('limit', '200');
        if ($limit < 1) $limit = 200;
        if ($limit > 1000) $limit = 1000;
        Response::success(array_map([$this, 'format'], $this->recent($tenantId, $limit)));
    }

    private function recent(int $tenantId, int $limit): array
    {
        return Database::fetchAll(
            'SELECT t.id, t.amount, t.kind, t.reference, t.recharge_id, t.balance_after,
                    t.notes, t.created_at, e.name AS created_by_name
               FROM mptv_wallet_transactions t
               LEFT JOIN users u    ON u.user_id = t.created_by
               LEFT JOIN employees e ON e.user_id = u.user_id AND e.tenant_id = t.tenant_id
              WHERE t.tenant_id = ?
              ORDER BY t.id DESC
              LIMIT ' . (int)$limit,
            [$tenantId]
        );
    }

    private function format(array $row): array
    {
        return [
            'id'              => (int)$row['id'],
            'amount'          => (float)$row['amount'],
            'kind'            => (string)$row['kind'],
            'reference'       => $row['reference'] ?? null,
            'recharge_id'     => $row['recharge_id'] !== null ? (int)$row['recharge_id'] : null,
            'balance_after'   => (float)$row['balance_after'],
            'notes'           => $row['notes'] ?? null,
            'created_by_name' => $row['created_by_name'] ?? null,
            'created_at'      => $row['created_at'],
        ];
    }
}
