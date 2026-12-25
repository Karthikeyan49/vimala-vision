<?php
declare(strict_types=1);

/**
 * The search box in the header (Ctrl+K): customers by user ID, landline, mobile or name, and tickets, MAC numbers,
 * items, suppliers, bills, staff and areas. Each kind is searched only for a login that may open it.
 */
class AdminGlobalSearchController
{
    private const EACH = 5;

    public function index(Request $r): void
    {
        $q = trim((string)$r->query('q', ''));
        if (mb_strlen($q) < 2) Response::success(['query' => $q, 'groups' => [], 'total' => 0]);
        if (StaffAccess::isPhoneOnlyRole(AdminMiddleware::mptvRole($r))) Response::error('Your role does not have access to this.', 403);

        $t = Vv::tenant(); $l = Vv::like($q); $ref = Vv::like(Connections::ref($q)); $lim = ' LIMIT ' . self::EACH;
        $mac = Vv::like(implode(':', str_split(strtoupper(preg_replace('/[^0-9A-Fa-f]/', '', $q) ?? ''), 2)));
        $macToo = strlen(preg_replace('/[^0-9A-Fa-f]/', '', $q) ?? '') >= 4;
        $groups = [];
        $find = function (string $module, string $label, string $type, string $sql, array $p) use ($r, &$groups): void {
            if ($module !== '' && !Vv::may($r, $module)) return;
            $rows = Database::fetchAll($sql, $p);
            if ($rows) $groups[] = ['label' => $label, 'type' => $type, 'items' => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'title' => $x['title'], 'code' => $x['code'], 'subtitle' => $x['subtitle'], 'url' => $x['url']], $rows)];
        };
        $find('customers', 'Customers', 'customer',
            "SELECT c.id, c.name AS title, CONCAT_WS(' ', MIN(k.service), MIN(k.user_ref)) AS code, CONCAT_WS(' · ', NULLIF(c.phone, ''), MIN(h.name)) AS subtitle, CONCAT('/customers/', c.id) AS url
               FROM customers c LEFT JOIN customer_connections k ON k.customer_id = c.id AND k.status IN " . Connections::REAL . " LEFT JOIN hubs h ON h.id = k.hub_id
              WHERE c.tenant_id = ? AND c.status <> 'removed' AND (c.name LIKE ? OR c.phone LIKE ? OR c.phone2 LIKE ? OR c.customer_code LIKE ? OR k.user_ref LIKE ?" . ($macToo ? ' OR k.mac LIKE ?' : '') . ") GROUP BY c.id, c.name, c.phone ORDER BY c.name$lim",
            $macToo ? [$t, $l, $l, $l, $l, $ref, $mac] : [$t, $l, $l, $l, $l, $ref]);
        $find('tickets', 'Tickets', 'ticket',
            "SELECT t.id, t.title, t.ticket_number AS code, CONCAT_WS(' · ', c.name, t.status) AS subtitle, CONCAT('/tickets/', t.id) AS url FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id WHERE t.tenant_id = ? AND (t.ticket_number LIKE ? OR t.title LIKE ?) ORDER BY t.id DESC$lim", [$t, $l, $l]);
        $find('machines', 'ONTs and routers', 'machine',
            "SELECT m.id, COALESCE(NULLIF(m.name, ''), m.model) AS title, COALESCE(NULLIF(m.mac_address, ''), m.serial_no) AS code, CONCAT_WS(' · ', NULLIF(m.make, ''), m.serial_no) AS subtitle, CONCAT('/machines/', m.id) AS url FROM machines m WHERE m.tenant_id = ? AND (m.serial_no LIKE ? OR m.machine_id LIKE ? OR m.model LIKE ?" . ($macToo ? ' OR m.mac_address LIKE ?' : '') . ") ORDER BY m.id DESC$lim",
            $macToo ? [$t, $l, $l, $l, $mac] : [$t, $l, $l, $l]);
        $find('products', 'Items', 'product', "SELECT p.id, p.name AS title, p.sku AS code, p.category AS subtitle, CONCAT('/inventory/items/stock/', p.id) AS url FROM products p WHERE p.tenant_id = ? AND (p.name LIKE ? OR p.sku LIKE ?) ORDER BY p.name$lim", [$t, $l, $l]);
        $find('vendors', 'Suppliers', 'vendor', "SELECT v.id, v.name AS title, v.vendor_code AS code, NULLIF(v.phone, '') AS subtitle, CONCAT('/vendors/', v.id) AS url FROM mptv_vendors v WHERE v.tenant_id = ? AND (v.name LIKE ? OR v.phone LIKE ? OR v.vendor_code LIKE ?) ORDER BY v.name$lim", [$t, $l, $l, $l]);
        $find('collections', 'Bills', 'bill', "SELECT b.id, c.name AS title, b.receipt_no AS code, DATE_FORMAT(b.collected_on, '%d-%m-%Y') AS subtitle, CONCAT('/collections/', b.id) AS url FROM collections b JOIN customers c ON c.id = b.customer_id WHERE b.tenant_id = ? AND (b.receipt_no LIKE ? OR b.reference LIKE ?) ORDER BY b.id DESC$lim", [$t, $l, $l]);
        $find('employees', 'Staff', 'employee', "SELECT e.id, e.name AS title, NULL AS code, NULLIF(e.phone, '') AS subtitle, CONCAT('/employees/', e.id) AS url FROM employees e WHERE e.tenant_id = ? AND (e.name LIKE ? OR e.phone LIKE ?) ORDER BY e.name$lim", [$t, $l, $l]);
        $find('hubs', 'Areas', 'hub', "SELECT h.id, h.name AS title, h.hub_code AS code, NULL AS subtitle, CONCAT('/areas/', h.id) AS url FROM hubs h WHERE h.tenant_id = ? AND (h.name LIKE ? OR h.hub_code LIKE ?) ORDER BY h.name$lim", [$t, $l, $l]);

        Response::success(['query' => $q, 'groups' => $groups, 'total' => array_sum(array_map(static fn($g) => count($g['items']), $groups))]);
    }
}
