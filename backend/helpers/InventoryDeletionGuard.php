<?php
declare(strict_types=1);

/**
 * Protect permanent inventory deletion.
 *
 * Inactive/retired records deliberately keep their links and history. A hard
 * delete is the narrower operation: it is allowed only for a record that was
 * created by mistake and has never participated in another workflow.
 *
 * Several older installations do not have every optional history table yet,
 * so each probe is schema-guarded. A foreign-key failure is still caught by the
 * calling controller as the final race-safe boundary.
 */
final class InventoryDeletionGuard
{
    /** @var array<string,bool> */
    private static array $columns = [];

    public static function assertProductUnused(int $id, int $tenantId): void
    {
        $product = Database::fetch(
            'SELECT id, sku, name, stock_qty FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$product) throw new AppException('Stock item not found', 404);

        if ((float)($product['stock_qty'] ?? 0) !== 0.0) {
            self::blocked('stock item', 'recorded stock quantity');
        }

        $references = [
            ['purchase_request_items', 'product_id', 'purchase request history'],
            ['purchase_order_items',   'product_id', 'purchase order history'],
            ['mptv_sale_items',        'product_id', 'sales history'],
            ['order_items',            'product_id', 'order history'],
            ['stock_issues',           'product_id', 'stock issue history'],
            ['ticket_materials',       'product_id', 'ticket material history'],
            ['stock_items',            'product_id', 'stock records'],
            ['stock_movements',        'product_id', 'stock movement history'],
            ['vendor_bill_items',      'product_id', 'vendor bill history'],
        ];
        foreach ($references as [$table, $column, $label]) {
            if (self::hasReference($table, $column, $id, $tenantId)) self::blocked('stock item', $label);
        }

        // Serial-numbered stock is held as machine rows linked to the item. The
        // legacy name fallback covers units created before item_code existed.
        if (self::hasColumn('machines', 'item_code')) {
            $linkedUnits = Database::count(
                "SELECT COUNT(*) AS cnt FROM machines
                  WHERE tenant_id = ? AND inventory_class = 'stock'
                    AND (item_code = ? OR ((item_code IS NULL OR item_code = '')
                         AND (LOWER(TRIM(name)) = ? OR LOWER(TRIM(item_type)) = ?)))",
                [
                    $tenantId,
                    (string)($product['sku'] ?? ''),
                    mb_strtolower(trim((string)($product['name'] ?? ''))),
                    mb_strtolower(trim((string)($product['name'] ?? ''))),
                ]
            );
            if ($linkedUnits > 0) self::blocked('stock item', 'serial-numbered units');
        }
    }

    public static function assertMachineUnused(int $id, int $tenantId): void
    {
        $machine = Database::fetch(
            'SELECT * FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$machine) throw new AppException('Inventory unit not found', 404);

        if (!empty($machine['purchase_request_id']) || !empty($machine['goods_receipt_id'])) {
            self::blocked('inventory unit', 'purchase or receipt history');
        }
        if (!empty($machine['customer_id'])) self::blocked('inventory unit', 'a customer assignment');
        if (!empty($machine['hub_id'])) self::blocked('inventory unit', 'a hub assignment');

        $references = [
            ['machine_movements',       'machine_id', 'movement history'],
            ['mptv_machine_maintenance','machine_id', 'maintenance history'],
            ['tickets',                 'machine_id', 'ticket history'],
            ['purchase_request_items',  'machine_id', 'purchase request history'],
            ['mptv_sale_items',         'unit_id',    'sales history'],
            ['mptv_box_replacements',   'old_unit_id','box replacement history'],
            ['mptv_box_replacements',   'new_unit_id','box replacement history'],
            ['mptv_service_cases',      'unit_id',    'returns & service history'],
            ['mptv_service_cases',      'replacement_unit_id', 'returns & service history'],
            ['mptv_service_case_events','unit_id',    'returns & service history'],
        ];
        foreach ($references as [$table, $column, $label]) {
            if (self::hasReference($table, $column, $id, $tenantId)) self::blocked('inventory unit', $label);
        }

        // Approved asset consumption stores the unit ids as JSON rather than a
        // foreign key. Match numeric boundaries so id 12 cannot match 112.
        if (self::hasColumn('ticket_materials', 'consumed_machine_ids')) {
            $used = Database::count(
                "SELECT COUNT(*) AS cnt FROM ticket_materials
                  WHERE tenant_id = ? AND consumed_machine_ids IS NOT NULL
                    AND consumed_machine_ids REGEXP CONCAT('(^|[^0-9])', ?, '([^0-9]|$)')",
                [$tenantId, $id]
            );
            if ($used > 0) self::blocked('inventory unit', 'ticket consumption history');
        }
    }

    public static function assertVehicleUnused(int $id, int $tenantId): void
    {
        $vehicle = Database::fetch(
            'SELECT * FROM vehicles WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$vehicle) throw new AppException('Vehicle not found', 404);

        if (!empty($vehicle['purchase_request_id'])) self::blocked('vehicle', 'purchase history');
        if (!empty($vehicle['hub_id'])) self::blocked('vehicle', 'a hub assignment');

        $references = [
            ['vehicle_movements',        'vehicle_id', 'trip history'],
            ['mptv_vehicle_maintenance', 'vehicle_id', 'service history'],
            ['purchase_request_items',   'vehicle_id', 'purchase request history'],
        ];
        foreach ($references as [$table, $column, $label]) {
            if (self::hasReference($table, $column, $id, $tenantId)) self::blocked('vehicle', $label);
        }

        if (self::hasColumn('attachments', 'entity_id') && self::hasColumn('attachments', 'entity_type')) {
            $tenantScoped = self::hasColumn('attachments', 'tenant_id');
            $documents = Database::count(
                "SELECT COUNT(*) AS cnt FROM attachments
                  WHERE entity_type = 'vehicle' AND entity_id = ?"
                    . ($tenantScoped ? ' AND tenant_id = ?' : ''),
                $tenantScoped ? [$id, $tenantId] : [$id]
            );
            if ($documents > 0) self::blocked('vehicle', 'uploaded documents');
        }
    }

    private static function blocked(string $kind, string $reason): never
    {
        throw new AppException(
            'Cannot permanently delete this ' . $kind . ' because it has ' . $reason
            . '. Make it inactive instead so its history remains available.',
            409
        );
    }

    private static function hasReference(string $table, string $column, int $id, int $tenantId): bool
    {
        if (!self::hasColumn($table, $column)) return false;

        $tenantScoped = self::hasColumn($table, 'tenant_id');
        $sql = 'SELECT COUNT(*) AS cnt FROM `' . $table . '` WHERE `' . $column . '` = ?';
        $params = [$id];
        if ($tenantScoped) {
            $sql .= ' AND tenant_id = ?';
            $params[] = $tenantId;
        }
        return Database::count($sql, $params) > 0;
    }

    private static function hasColumn(string $table, string $column): bool
    {
        $key = $table . '.' . $column;
        if (array_key_exists($key, self::$columns)) return self::$columns[$key];

        $row = Database::fetch(
            'SELECT COUNT(*) AS cnt FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
            [$table, $column]
        );
        return self::$columns[$key] = ((int)($row['cnt'] ?? 0)) > 0;
    }
}
