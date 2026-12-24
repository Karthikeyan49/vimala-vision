<?php
declare(strict_types=1);

/**
 * One query across everything a person might type into the header search.
 *
 * GET /admin/search?q=...&limit=5
 *
 * Deliberately one endpoint rather than the browser fanning out to seven list
 * endpoints per keystroke: on shared hosting that is seven round trips
 * competing with each other, and whichever ones lose the race would leave the
 * results looking complete while silently missing rows.
 *
 * Every branch is a separate small query with its own LIMIT. A UNION would let
 * one busy table starve the others out — and MP TV's tables are lopsided
 * (~700 customers against a handful of hubs), so the small ones would vanish.
 *
 * What MP TV staff actually type, and what has to find it:
 *   a customer code (CUS-0007) · a phone number · an operator's name
 *   a ticket number (TKT-0042) · a machine serial off the box · an area
 */
class AdminGlobalSearchController
{
    /** Rows returned per entity. Enough to recognise the right one, few enough to scan. */
    private const PER_TYPE = 5;

    public function index(Request $request): void
    {
        $q = trim((string)$request->query('q', ''));

        // One or two characters match most of the database, which is not a
        // search result — it is the whole table with the useful part hidden.
        if (mb_strlen($q) < 2) {
            Response::success(['query' => $q, 'groups' => [], 'total' => 0]);
        }

        $limit    = max(1, min(20, (int)$request->query('limit', self::PER_TYPE)));
        $like     = '%' . $q . '%';
        $tenantId = Database::tenantId();

        // Ordered by how often each is searched for, not alphabetically —
        // customers and tickets are the daily work, hubs are set up once.
        $groups = array_values(array_filter([
            $this->group('Customers', 'customer', $this->customers($like, $limit, $tenantId)),
            $this->group('Tickets',   'ticket',   $this->tickets($like, $limit, $tenantId)),
            $this->group('Operators', 'operator', $this->operators($like, $limit, $tenantId)),
            $this->group('Inventory', 'machine',  $this->machines($like, $limit, $tenantId)),
            $this->group('Recharge',  'recharge', $this->recharges($like, $limit, $tenantId)),
            $this->group('Staff',     'employee', $this->employees($like, $limit, $tenantId)),
            $this->group('Hubs',      'hub',      $this->hubs($like, $limit, $tenantId)),
        ], static fn(array $g): bool => $g['items'] !== []));

        Response::success([
            'query'  => $q,
            'groups' => $groups,
            'total'  => array_sum(array_map(static fn($g) => count($g['items']), $groups)),
        ]);
    }

    private function group(string $label, string $type, array $items): array
    {
        return ['label' => $label, 'type' => $type, 'items' => $items];
    }

    /**
     * Where selecting a result lands.
     *
     * Entities with a real detail route get it. The rest are a table with a
     * search box, so the result links to the list carrying the term in ?q= and
     * the page filters itself down on arrival (see useSearchParamQuery) — a
     * real landing spot rather than dumping someone on an unfiltered list.
     */
    private static function listUrl(string $path, string $q): string
    {
        return $path . '?q=' . rawurlencode($q);
    }

    // ── Customers (req.md §1) ────────────────────────────────────────────────

    private function customers(string $like, int $limit, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT c.id, c.customer_code, c.code, c.name, c.phone, c.area, c.customer_type,
                    c.status
               FROM customers c
              WHERE c.tenant_id = ?
                AND (c.name LIKE ? OR c.customer_code LIKE ? OR c.code LIKE ?
                     OR c.phone LIKE ? OR c.area LIKE ?)
              ORDER BY c.name ASC LIMIT $limit",
            [$tenantId, $like, $like, $like, $like, $like]
        );
        $q = trim($like, '%');
        return array_map(static fn(array $r): array => [
            'id'       => (int)$r['id'],
            'title'    => ($r['code'] ?: $r['customer_code']) . ' · ' . $r['name'],
            'subtitle' => implode(' · ', array_filter([
                // The office code. This query has always MATCHED on it and
                // never shown it, so searching a code returned a row with no
                // visible reason for having matched.
                $r['phone'] ?: null,
                $r['area'] ?: null,
                // Whose customer this is decides who gets billed (§8.1), so it
                // belongs on the result rather than one click further in.
                'MP TV Direct',
            ])),
            'meta'     => $r['status'] === 'active' ? (string)$r['customer_type'] : 'Inactive',
            'url'      => '/customers/' . (int)$r['id'],
        ], $rows);
    }

    // ── Tickets (req.md §2) ──────────────────────────────────────────────────

    private function tickets(string $like, int $limit, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT t.id, t.ticket_number, t.title, t.status, t.priority, t.escalation_level,
                    c.name AS customer_name
               FROM tickets t
               LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
              WHERE t.tenant_id = ?
                AND (t.ticket_number LIKE ? OR t.title LIKE ? OR t.description LIKE ?
                     OR c.name LIKE ?)
              ORDER BY t.created_at DESC LIMIT $limit",
            [$tenantId, $like, $like, $like, $like]
        );
        return array_map(static fn(array $r): array => [
            'id'       => (int)$r['id'],
            'title'    => $r['ticket_number'] . ' · ' . $r['title'],
            'subtitle' => implode(' · ', array_filter([
                $r['customer_name'] ?: null,
                str_replace('_', ' ', (string)$r['status']),
            ])),
            // An escalated ticket says so here — it is the one thing that would
            // make someone open this result before the others.
            'meta'     => (int)$r['escalation_level'] > 0
                ? 'Escalated L' . (int)$r['escalation_level']
                : ucfirst((string)$r['priority']),
            'url'      => '/tickets/' . (int)$r['id'],
        ], $rows);
    }

    // ── Operators (req.md §1) ────────────────────────────────────────────────

    private function operators(string $like, int $limit, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT o.id, o.operator_code, o.name, o.phone, o.area, o.code, o.status
               FROM operators o
              WHERE o.tenant_id = ?
                AND (o.name LIKE ? OR o.operator_code LIKE ? OR o.code LIKE ?
                     OR o.phone LIKE ? OR o.area LIKE ?)
              ORDER BY o.name ASC LIMIT $limit",
            [$tenantId, $like, $like, $like, $like, $like]
        );
        return array_map(static fn(array $r): array => [
            'id'       => (int)$r['id'],
            'title'    => $r['operator_code'] . ' · ' . $r['name'],
            'subtitle' => implode(' · ', array_filter([$r['phone'] ?: null, $r['area'] ?: null])),
            'meta'     => $r['area'] ?: 'Operator',
            'url'      => '/operators/' . (int)$r['id'],
        ], $rows);
    }

    // ── Assets (req.md §6) ─────────────────────────────────────────────────

    private function machines(string $like, int $limit, int $tenantId): array
    {
        // Searchable by what is actually printed on the box: the asset code,
        // the serial, the make — a technician holding the unit reads those.
        $rows = Database::fetchAll(
            "SELECT m.id, m.machine_id, m.make, m.serial_no, m.model, m.status,
                    m.inventory_class, c.name AS customer_name
               FROM machines m
               LEFT JOIN customers c ON c.id = m.customer_id AND c.tenant_id = m.tenant_id
              WHERE m.tenant_id = ?
                AND (m.machine_id LIKE ? OR m.serial_no LIKE ? OR m.make LIKE ?
                     OR m.model LIKE ? OR m.category LIKE ?)
              ORDER BY m.machine_id ASC LIMIT $limit",
            [$tenantId, $like, $like, $like, $like, $like]
        );
        $q = trim($like, '%');
        return array_map(static fn(array $r): array => [
            'id'       => (int)$r['id'],
            'title'    => $r['machine_id'] . ' · ' . trim($r['make'] . ' ' . $r['model']),
            'subtitle' => implode(' · ', array_filter([
                // The class, first. This searches the whole `machines` register
                // on purpose — a technician reads a serial off a set-top box and
                // must find it — so each hit says what it is rather than letting
                // one heading claim they are all assets.
                ucfirst((string)($r['inventory_class'] ?? '')) ?: null,
                $r['serial_no'] ? 'SN ' . $r['serial_no'] : null,
                $r['customer_name'] ?: null,
            ])),
            'meta'     => str_replace('_', ' ', (string)$r['status']),
            'url'      => self::listUrl('/machines', $q),
        ], $rows);
    }

    // ── Recharge (req.md §8) ─────────────────────────────────────────────────

    private function recharges(string $like, int $limit, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT r.id, r.period_month, r.amount, r.status, r.reference_no,
                    c.name AS customer_name
               FROM recharges r
               LEFT JOIN customers c ON c.id = r.customer_id AND c.tenant_id = r.tenant_id
              WHERE r.tenant_id = ?
                AND (r.reference_no LIKE ? OR r.period_month LIKE ? OR c.name LIKE ?)
              ORDER BY r.period_month DESC, r.id DESC LIMIT $limit",
            [$tenantId, $like, $like, $like]
        );
        $q = trim($like, '%');
        return array_map(static fn(array $r): array => [
            'id'       => (int)$r['id'],
            // Every recharge is a customer's since migration 128 — there is no
            // longer a payer type to branch on.
            'title'    => ($r['customer_name'] ?: 'Customer') . ' · ' . $r['period_month'],
            'subtitle' => implode(' · ', array_filter([
                'Customer',
                $r['reference_no'] ?: null,
            ])),
            'meta'     => $r['status'] === 'paid'
                ? number_format((float)$r['amount'], 2)
                : 'Pending',
            'url'      => self::listUrl('/recharges', $q),
        ], $rows);
    }

    // ── Staff (req.md §2 roles, §9.2) ────────────────────────────────────────

    private function employees(string $like, int $limit, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT e.id, e.name, e.phone, e.email, e.staff_role, e.status,
                    h.name AS hub_name
               FROM employees e
               LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
              WHERE e.tenant_id = ?
                AND (e.name LIKE ? OR e.phone LIKE ? OR e.email LIKE ?
                     OR e.designation LIKE ?)
              ORDER BY e.name ASC LIMIT $limit",
            [$tenantId, $like, $like, $like, $like]
        );
        $q = trim($like, '%');
        return array_map(static fn(array $r): array => [
            'id'       => (int)$r['id'],
            'title'    => (string)$r['name'],
            'subtitle' => implode(' · ', array_filter([
                str_replace('_', ' ', (string)$r['staff_role']),
                $r['hub_name'] ?: null,
                $r['phone'] ?: null,
            ])),
            'meta'     => $r['status'] === 'active' ? '' : 'Inactive',
            'url'      => self::listUrl('/employees', $q),
        ], $rows);
    }

    // ── Hubs (req.md §9) ─────────────────────────────────────────────────────

    private function hubs(string $like, int $limit, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT h.id, h.hub_code, h.name, h.area, h.radius_km, h.status,
                    (SELECT COUNT(*) FROM customers c
                      WHERE c.hub_id = h.id AND c.tenant_id = h.tenant_id) AS customer_count
               FROM hubs h
              WHERE h.tenant_id = ?
                AND (h.name LIKE ? OR h.hub_code LIKE ? OR h.area LIKE ?)
              ORDER BY h.name ASC LIMIT $limit",
            [$tenantId, $like, $like, $like]
        );
        $q = trim($like, '%');
        return array_map(static fn(array $r): array => [
            'id'       => (int)$r['id'],
            'title'    => $r['hub_code'] . ' · ' . $r['name'],
            'subtitle' => implode(' · ', array_filter([
                $r['area'] ?: null,
                $r['radius_km'] . ' km radius',
            ])),
            'meta'     => (int)$r['customer_count'] . ' customers',
            'url'      => self::listUrl('/areas', $q),
        ], $rows);
    }
}
