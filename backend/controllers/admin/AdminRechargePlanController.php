<?php
declare(strict_types=1);

/**
 * the business recharge plans — a name and a monthly amount a customer subscribes to.
 *
 * The plan drives the customer's recharge_amount (see AdminCustomerController),
 * so recording a recharge becomes "renew this customer's plan" rather than
 * typing a rupee figure each time. Plans are managed here and added inline from
 * the customer form.
 *
 * GET    /admin/recharge-plans        — list (active_only)
 * POST   /admin/recharge-plans        — create { name, amount }
 * PUT    /admin/recharge-plans/{id}   — rename / reprice / (de)activate
 * DELETE /admin/recharge-plans/{id}   — delete when no customer uses it
 */
class AdminRechargePlanController
{
    private static function tableExists(): bool
    {
        try {
            return (int)(Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_recharge_plans'"
            )['c'] ?? 0) > 0;
        } catch (\Throwable $e) {
            return false;
        }
    }

    public function index(Request $request): void
    {
        if (!self::tableExists()) { Response::success([]); }
        $tenantId = Database::tenantId();
        $sql = 'SELECT id, name, amount, is_active, created_at, updated_at
                  FROM mptv_recharge_plans WHERE tenant_id = ?';
        $params = [$tenantId];
        if ($request->query('active_only') === '1') {
            $sql .= ' AND is_active = 1';
        }
        $sql .= ' ORDER BY is_active DESC, name ASC';
        Response::success(array_map([$this, 'format'], Database::fetchAll($sql, $params)));
    }

    public function store(Request $request): void
    {
        if (!self::tableExists()) Response::error('Recharge plans are not set up yet — run migration 200', 503);
        $tenantId = Database::tenantId();
        $body     = $request->body();

        [$name, $amount] = $this->validate($body);

        $dup = Database::fetch(
            'SELECT id FROM mptv_recharge_plans WHERE tenant_id = ? AND name = ? LIMIT 1',
            [$tenantId, $name]
        );
        if ($dup) Response::error('A plan called "' . $name . '" already exists', 409);

        $id = Database::insert('mptv_recharge_plans', [
            'tenant_id'  => $tenantId,
            'name'       => $name,
            'amount'     => $amount,
            'is_active'  => 1,
            'created_by' => (int)($request->user['user_id'] ?? 0) ?: null,
        ]);

        Response::success($this->fetchOne($id, $tenantId), 'Plan created', 201);
    }

    public function update(Request $request): void
    {
        if (!self::tableExists()) Response::error('Recharge plans are not set up yet — run migration 200', 503);
        $tenantId = Database::tenantId();
        $id       = (int)$request->param('id');
        $body     = $request->body();

        $plan = Database::fetch('SELECT id FROM mptv_recharge_plans WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$plan) Response::error('Plan not found', 404);

        $updates = [];
        if (array_key_exists('name', $body)) {
            $name = trim((string)$body['name']);
            if ($name === '') Response::error('Plan name is required', 422);
            if (mb_strlen($name) > 120) Response::error('Plan name is too long', 422);
            $dup = Database::fetch(
                'SELECT id FROM mptv_recharge_plans WHERE tenant_id = ? AND name = ? AND id <> ? LIMIT 1',
                [$tenantId, $name, $id]
            );
            if ($dup) Response::error('A plan called "' . $name . '" already exists', 409);
            $updates['name'] = $name;
        }
        if (array_key_exists('amount', $body)) {
            if (!is_numeric($body['amount'])) Response::error('Amount must be numeric', 422);
            $amount = round((float)$body['amount'], 2);
            if ($amount < 0 || $amount > 9_999_999_999.99) Response::error('Amount is out of range', 422);
            $updates['amount'] = $amount;
        }
        if (array_key_exists('is_active', $body)) {
            $updates['is_active'] = !empty($body['is_active']) ? 1 : 0;
        }

        if ($updates) {
            Database::update('mptv_recharge_plans', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }
        Response::success($this->fetchOne($id, $tenantId), 'Plan updated');
    }

    public function destroy(Request $request): void
    {
        if (!self::tableExists()) Response::error('Recharge plans are not set up yet — run migration 200', 503);
        $tenantId = Database::tenantId();
        $id       = (int)$request->param('id');

        $plan = Database::fetch('SELECT id FROM mptv_recharge_plans WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$plan) Response::error('Plan not found', 404);

        // A plan a customer is on is not deleted from under them — the figure and
        // history stay meaningful. Deactivate it instead so it drops off new
        // pickers while existing subscribers keep it.
        $inUse = Database::fetch(
            'SELECT COUNT(*) AS c FROM customers WHERE tenant_id = ? AND plan_id = ?',
            [$tenantId, $id]
        );
        if ((int)($inUse['c'] ?? 0) > 0) {
            Response::error('This plan is in use by ' . (int)$inUse['c'] . ' customer(s). Deactivate it instead of deleting.', 409);
        }

        Database::execute('DELETE FROM mptv_recharge_plans WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Plan deleted');
    }

    /** @return array{0:string,1:float} */
    private function validate(array $body): array
    {
        $name = trim((string)($body['name'] ?? ''));
        if ($name === '') Response::error('Plan name is required', 422);
        if (mb_strlen($name) > 120) Response::error('Plan name is too long', 422);
        if (!is_numeric($body['amount'] ?? null)) Response::error('Amount must be numeric', 422);
        $amount = round((float)$body['amount'], 2);
        if ($amount < 0 || $amount > 9_999_999_999.99) Response::error('Amount is out of range', 422);
        return [$name, $amount];
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            'SELECT id, name, amount, is_active, created_at, updated_at
               FROM mptv_recharge_plans WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        return $row ? $this->format($row) : [];
    }

    private function format(array $row): array
    {
        return [
            'id'         => (int)$row['id'],
            'name'       => (string)$row['name'],
            'amount'     => (float)$row['amount'],
            'is_active'  => (bool)$row['is_active'],
            'created_at' => $row['created_at'] ?? null,
            'updated_at' => $row['updated_at'] ?? null,
        ];
    }
}
