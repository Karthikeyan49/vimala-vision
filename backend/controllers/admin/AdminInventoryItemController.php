<?php
declare(strict_types=1);

/** Atomic item-level lifecycle actions for the unified Items page. */
final class AdminInventoryItemController
{
    private const KINDS = ['stock', 'asset', 'vehicle'];

    /** PUT /admin/inventory/items/status — activate/inactivate the whole item. */
    public function setActive(Request $request): void
    {
        [$kind, $ids] = $this->input($request);
        $active   = !empty($request->body()['active']);
        $tenantId = Database::tenantId();
        $rows     = $this->requireRows($kind, $ids, $tenantId);

        if ($kind === 'asset' && !$active) {
            foreach ($rows as $row) {
                if (($row['status'] ?? '') === 'issued') {
                    Response::error('Return the checked-out asset before making this item inactive.', 409);
                }
                if (($row['status'] ?? '') === 'on_order') {
                    Response::error('This asset is still on a purchase request. Receive or cancel it before making the item inactive.', 409);
                }
            }
        }

        if ($kind === 'vehicle' && !$active) {
            foreach ($rows as $row) {
                if (($row['status'] ?? '') === 'on_order') {
                    Response::error('This vehicle is still on a purchase request. Receive or cancel it before making the item inactive.', 409);
                }
            }
            $marks = implode(',', array_fill(0, count($ids), '?'));
            $open = Database::count(
                'SELECT COUNT(*) AS cnt FROM vehicle_movements
                  WHERE tenant_id = ? AND returned_at IS NULL AND vehicle_id IN (' . $marks . ')',
                [$tenantId, ...$ids]
            );
            if ($open > 0) Response::error('Return every vehicle in this item before making it inactive.', 409);
        }

        $marks = implode(',', array_fill(0, count($ids), '?'));
        Database::beginTransaction();
        try {
            if ($kind === 'stock') {
                Database::execute(
                    'UPDATE products SET is_active = ? WHERE tenant_id = ? AND id IN (' . $marks . ')',
                    [$active ? 1 : 0, $tenantId, ...$ids]
                );
            } elseif ($kind === 'asset') {
                Database::execute(
                    'UPDATE machines SET status = ? WHERE tenant_id = ? AND inventory_class = ? AND id IN (' . $marks . ')',
                    [$active ? 'in_stock' : 'scrapped', $tenantId, 'asset', ...$ids]
                );
            } else {
                Database::execute(
                    'UPDATE vehicles SET status = ? WHERE tenant_id = ? AND id IN (' . $marks . ')',
                    [$active ? 'active' : 'retired', $tenantId, ...$ids]
                );
            }
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            error_log('[Inventory item status] ' . $e->getMessage());
            Response::error('Could not change the item status', 500);
        }

        Response::success(['kind' => $kind, 'ids' => $ids, 'active' => $active], $active ? 'Item activated' : 'Item made inactive');
    }

    /** DELETE /admin/inventory/items — delete a whole never-used item atomically. */
    public function destroy(Request $request): void
    {
        [$kind, $ids] = $this->input($request);
        $tenantId = Database::tenantId();
        $this->requireRows($kind, $ids, $tenantId);

        // Check every unit before deleting any, so one linked sibling cannot
        // leave a grouped item half-deleted.
        try {
            foreach ($ids as $id) {
                if ($kind === 'stock') InventoryDeletionGuard::assertProductUnused($id, $tenantId);
                elseif ($kind === 'asset') InventoryDeletionGuard::assertMachineUnused($id, $tenantId);
                else InventoryDeletionGuard::assertVehicleUnused($id, $tenantId);
            }
        } catch (AppException $e) {
            Response::error($e->getMessage(), $e->getCode());
        }

        $table = $kind === 'stock' ? 'products' : ($kind === 'asset' ? 'machines' : 'vehicles');
        $marks = implode(',', array_fill(0, count($ids), '?'));
        Database::beginTransaction();
        try {
            $deleted = Database::execute(
                'DELETE FROM `' . $table . '` WHERE tenant_id = ? AND id IN (' . $marks . ')',
                [$tenantId, ...$ids]
            );
            if ($deleted !== count($ids)) throw new RuntimeException('The item changed while it was being deleted');
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            error_log('[Inventory item delete] ' . $e->getMessage());
            Response::error('This item became linked while deletion was in progress. Make it inactive instead.', 409);
        }

        Response::success(null, 'Unused item permanently deleted');
    }

    /** @return array{0:string,1:list<int>} */
    private function input(Request $request): array
    {
        $body = $request->body();
        $kind = strtolower(trim((string)($body['kind'] ?? '')));
        if (!in_array($kind, self::KINDS, true)) Response::error('Item type must be stock, asset or vehicle', 422);

        $raw = $body['ids'] ?? [];
        if (!is_array($raw)) Response::error('Item ids must be a list', 422);
        $ids = [];
        foreach ($raw as $value) {
            if (filter_var($value, FILTER_VALIDATE_INT) === false) Response::error('Every item id must be a positive integer', 422);
            $id = (int)$value;
            if ($id <= 0 || $id > 2_147_483_647) Response::error('Every item id must be a positive integer', 422);
            $ids[$id] = $id;
        }
        $ids = array_values($ids);
        if ($ids === []) Response::error('Choose at least one item', 422);
        if (count($ids) > 500) Response::error('Too many units in one item action', 422);
        return [$kind, $ids];
    }

    /** @return list<array<string,mixed>> */
    private function requireRows(string $kind, array $ids, int $tenantId): array
    {
        $marks = implode(',', array_fill(0, count($ids), '?'));
        if ($kind === 'stock') {
            $rows = Database::fetchAll(
                'SELECT id, is_active FROM products WHERE tenant_id = ? AND id IN (' . $marks . ')',
                [$tenantId, ...$ids]
            );
        } elseif ($kind === 'asset') {
            $rows = Database::fetchAll(
                "SELECT id, status FROM machines WHERE tenant_id = ? AND inventory_class = 'asset' AND id IN (" . $marks . ')',
                [$tenantId, ...$ids]
            );
        } else {
            $rows = Database::fetchAll(
                'SELECT id, status FROM vehicles WHERE tenant_id = ? AND id IN (' . $marks . ')',
                [$tenantId, ...$ids]
            );
        }
        if (count($rows) !== count($ids)) Response::error('One or more item records no longer exist', 404);
        return $rows;
    }
}
