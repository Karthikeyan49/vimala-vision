<?php
declare(strict_types=1);

/**
 * The stale-edit guard of the master edit screens (ADR-87): the optimistic lock
 * orders have had since migration 003, for customers, measurements, purchase
 * the masters and the main documents.
 *
 * An edit form loads the record with its `version` and sends it back on save.
 * The save reads the row FOR UPDATE, refuses with 409 `conflict` when the version
 * has moved on (someone else saved in between), and writes with
 * `UPDATE … SET …, version = version + 1 WHERE id = ? AND version = ?`.
 * A save without a version — a tab opened before this update — is not checked
 * and saves as before. Business rules and validation are untouched.
 *
 *   $loaded = EditVersion::from($body);                       // null when not sent
 *   $row = Database::fetch('SELECT … , version FROM t WHERE id = ? FOR UPDATE', [$id]);
 *   EditVersion::assert($row, $loaded, 'Supplier ' . $row['name']);
 *   if ($changed) EditVersion::update('t', $data, $id, (int)$row['version'], 'Supplier …');
 */
final class EditVersion
{
    /** The version the form loaded, or null when the request has none. 422 when it is not a whole number ≥ 1. */
    public static function from(array $body): ?int
    {
        $in = new Input($body);
        $version = $in->int('version', false, 1, PHP_INT_MAX, 'Version');
        $in->done();
        return $version;
    }

    /** 409 when the locked row is no longer at the version the form loaded (no check without one). */
    public static function assert(array $row, ?int $loaded, string $what): void
    {
        if ($loaded !== null && (int)$row['version'] !== $loaded) {
            throw self::conflict($what);
        }
    }

    /**
     * Write $data and move the version on — only while the row is still at $version
     * (UPDATE … WHERE id = ? AND version = ?). Nothing written → 409, as for orders.
     */
    public static function update(string $table, array $data, int $id, int $version, string $what): void
    {
        if (!in_array($table, self::TABLES, true)) throw new LogicException("No version on $table");
        unset($data['version'], $data['id']);
        if (Database::update($table, $data + ['version' => $version + 1], ['id' => $id, 'version' => $version]) === 0) {
            throw self::conflict($what);
        }
    }

    /** Another command changed the record (status, terms): an edit form opened before it must reload. */
    public static function bump(string $table, int $id): void
    {
        if (!in_array($table, self::TABLES, true)) throw new LogicException("No version on $table");
        Database::execute("UPDATE `$table` SET `version` = `version` + 1 WHERE `id` = ?", [$id]);
    }

    /** The tables with a `version` column (settings is keyed by setting_key, see Settings::update). 022_edit_versions.sql added the second line; 023 the school production planning tables; 024 measurements (students had a version from 005). */
    private const TABLES = ['users', 'locations', 'parties', 'schools', 'items', 'price_rules', 'purchase_orders', 'stock_transfers', 'work_orders', 'sales_orders', 'staff', 'cost_sheets',
        'item_variants', 'vendor_items', 'party_contacts', 'stock_reason_codes', 'bom_trims', 'jobwork_challans', 'dispatches', 'transporters', 'invoices', 'sales_targets',
        'expense_categories', 'recurring_expenses', 'money_accounts', 'website_connectors', 'pos_devices', 'holidays', 'leave_types', 'payroll_lines',
        'document_sequences', 'message_settings', 'tally_ledger_map', 'item_bins',
        'patterns', 'school_strength', 'planning_formulas', 'school_production_plans', 'students', 'measurement_records', 'school_groups', 'bundles', 'promotions', 'tasks', 'work_shifts',
        'lead_opportunities', 'sample_kits', 'contact_prefs', 'campaigns'];

    /** A table whose `version` means something else (a cost sheet's revision number) keeps its edit lock in another column. */
    private const COLUMN = ['cost_sheets' => 'lock_version'];

    /**
     * Claim the next version of a record just before writing it, inside the write's transaction (the row is locked
     * from here to the commit). With the version the form loaded, a record someone else saved in between is refused
     * with 409; without one (a tab opened before this update, a save that has no form) the version only moves on, so
     * the next out-of-date form is still caught. $key is the id, or [column => value] for a record keyed otherwise.
     */
    public static function claim(string $table, int|string|array $key, ?int $loaded, string $what): void
    {
        if (!in_array($table, self::TABLES, true)) throw new LogicException("No version on $table");
        $where = [];
        $params = [];
        foreach (is_array($key) ? $key : ['id' => $key] as $col => $val) { $where[] = "`$col` = ?"; $params[] = $val; }
        $col = self::COLUMN[$table] ?? 'version';
        $sql = "UPDATE `$table` SET `$col` = `$col` + 1 WHERE " . implode(' AND ', $where);
        if ($loaded !== null) { $sql .= " AND `$col` = ?"; $params[] = $loaded; }
        if (Database::execute($sql, $params) === 0 && $loaded !== null) throw self::conflict($what);
    }

    /** The version a form loaded for one key of a keyed set (["map_key" => version, …] in `versions`), or null. */
    public static function fromSet(mixed $versions, string|int $key): ?int
    {
        if (!is_array($versions) || !isset($versions[$key])) return null;
        $v = filter_var($versions[$key], FILTER_VALIDATE_INT);
        if ($v === false || $v < 1) throw AppException::validation(["versions.$key" => 'Version must be a whole number']);
        return $v;
    }

    /** The order's own wording (OrderEditService::updateHeader). */
    public static function conflict(string $what): AppException
    {
        return AppException::conflict($what . ' was changed by someone else. Reload to see the latest before saving.');
    }
}
