<?php
declare(strict_types=1);

/**
 * MP TV — Trunk Links (migration 166).
 *
 * A trunk link is a named fibre run between two hubs — "Nemili to Senthamangalam
 * Trunk". Backbone faults are raised against the link rather than by re-picking
 * the same two hubs from two dropdowns every time, and because the link is a row
 * it can be counted: how often has this trunk failed.
 *
 * GET    /admin/mptv-trunk-links        — list (filters: status, hub_id, search)
 * GET    /admin/mptv-trunk-links/{id}   — one link
 * POST   /admin/mptv-trunk-links        — create
 * PUT    /admin/mptv-trunk-links/{id}   — update
 * DELETE /admin/mptv-trunk-links/{id}   — delete, or 409 when tickets reference it
 */
class AdminTrunkLinkController
{
    private const SORTABLE = [
        'name'   => 't.name',
        'code'   => 't.link_code',
        'from'   => 'fh.name',
        'to'     => 'th.name',
        'status' => 't.status',
    ];

    public const STATUSES = ['active', 'inactive'];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $sql = 'FROM mptv_trunk_links t
                LEFT JOIN hubs fh ON fh.id = t.from_hub_id AND fh.tenant_id = t.tenant_id
                LEFT JOIN hubs th ON th.id = t.to_hub_id   AND th.tenant_id = t.tenant_id
                WHERE t.tenant_id = ?';
        $params = [$tenantId];

        if ($status = $request->query('status')) {
            $sql .= ' AND t.status = ?';
            $params[] = (string)$status;
        }
        // Either end — "which trunks touch this hub" is the question asked when a
        // hub goes dark, and it does not care which end it was named from.
        if ($hubId = (int)$request->query('hub_id', 0)) {
            $sql .= ' AND (t.from_hub_id = ? OR t.to_hub_id = ?)';
            $params[] = $hubId;
            $params[] = $hubId;
        }
        // Free text on the record, so the picker offers what is actually on
        // file (see facets below) rather than a fixed list that goes stale.
        if ($fibre = $request->query('fibre_type')) {
            $sql .= ' AND t.fibre_type = ?';
            $params[] = (string)$fibre;
        }
        if ($q = $request->query('search')) {
            $sql .= ' AND (t.name LIKE ? OR t.link_code LIKE ? OR fh.name LIKE ? OR th.name LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 4; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            // The two hub joins are already here for the names; the area and
            // district ride along on them. The Trunk links report offers both
            // and this list did not, so "every run in Ranipet" was a question
            // only Reports could answer.
            't.*, fh.name AS from_hub_name, fh.hub_code AS from_hub_code,
                  fh.area AS from_hub_area, fh.district AS hub_district,
                  th.name AS to_hub_name,   th.hub_code AS to_hub_code,
                  th.area AS to_hub_area,
                  (SELECT COUNT(*) FROM tickets tk
                    WHERE tk.trunk_link_id = t.id AND tk.tenant_id = t.tenant_id) AS ticket_count',
            $sql, $params, self::SORTABLE, 'code', 'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    /**
     * The distinct values behind the list's dropdowns.
     *
     * Fibre type is typed by hand, so the only honest list of choices is the
     * one the data already contains. Blank rows are excluded — "no fibre type
     * recorded" is not something anybody filters FOR.
     */
    public function facets(Request $request): void
    {
        $tenantId = Database::tenantId();
        $rows = Database::fetchAll(
            "SELECT DISTINCT fibre_type FROM mptv_trunk_links
              WHERE tenant_id = ? AND fibre_type <> ''
              ORDER BY fibre_type",
            [$tenantId]
        );

        Response::success([
            'fibre_types' => array_values(array_map(static fn(array $r): string => (string)$r['fibre_type'], $rows)),
        ]);
    }

    public function show(Request $request): void
    {
        $tenantId = Database::tenantId();
        $id  = (int)$request->param('id');
        $row = $this->find($id, $tenantId);
        if (!$row) Response::error('Trunk link not found', 404);

        // The detail page exists to answer "how has this run behaved", and a
        // count alone cannot answer it — two trunks with nine faults each are
        // different problems if one of them stopped failing a year ago. The
        // faults themselves ship with the record so the page needs one call.
        $link = $this->format($row);
        $link['tickets']     = $this->faults($id, $tenantId);
        $link['fault_stats'] = $this->faultStats($id, $tenantId);

        Response::success($link);
    }

    public function store(Request $request): void
    {
        $tenantId = Database::tenantId();
        $data = $this->validated($request, $tenantId, null);

        [$id] = Mptv::insertWithCode('mptv_trunk_links', 'link_code', 'TRK', $tenantId, [
            'tenant_id'   => $tenantId,
            'name'        => $data['name'],
            'from_hub_id' => $data['from_hub_id'],
            'to_hub_id'   => $data['to_hub_id'],
            'fibre_type'  => $data['fibre_type'],
            'length_km'   => $data['length_km'],
            'status'      => $data['status'],
            'notes'       => $data['notes'],
            'created_by'  => (int)($request->user['user_id'] ?? 0) ?: null,
        ]);

        Response::success($this->format($this->find($id, $tenantId)), 'Trunk link created', 201);
    }

    public function update(Request $request): void
    {
        $tenantId = Database::tenantId();
        $id = (int)$request->param('id');
        $existing = $this->find($id, $tenantId);
        if (!$existing) Response::error('Trunk link not found', 404);

        // The row is passed in so a PARTIAL update works. "Make inactive" on the
        // list sends { status } and nothing else; validated() used to read every
        // field from the request alone, so an absent name came back as '' and
        // the trunk was refused for having no name — a 422 listing three fields
        // the caller never meant to change. Absent now means "leave it", which
        // is what a PUT carrying one key has always meant here.
        $data = $this->validated($request, $tenantId, $id, $existing);
        Database::execute(
            'UPDATE mptv_trunk_links
                SET name = ?, from_hub_id = ?, to_hub_id = ?, fibre_type = ?,
                    length_km = ?, status = ?, notes = ?
              WHERE id = ? AND tenant_id = ?',
            [
                $data['name'], $data['from_hub_id'], $data['to_hub_id'], $data['fibre_type'],
                $data['length_km'], $data['status'], $data['notes'], $id, $tenantId,
            ]
        );

        Response::success($this->format($this->find($id, $tenantId)), 'Trunk link updated');
    }

    public function destroy(Request $request): void
    {
        $tenantId = Database::tenantId();
        $id = (int)$request->param('id');
        if (!$this->find($id, $tenantId)) Response::error('Trunk link not found', 404);

        // A ticket names the trunk it was raised against. Deleting the link would
        // leave those tickets pointing at nothing, so the link is kept and the
        // caller is told to retire it instead — the same outcome, without
        // rewriting what past faults say they were about.
        $used = Database::count(
            'SELECT COUNT(*) AS cnt FROM tickets WHERE trunk_link_id = ? AND tenant_id = ?',
            [$id, $tenantId]
        );
        if ($used > 0) {
            Response::error(
                "This trunk link is named on $used ticket(s), so it cannot be deleted. "
                . 'Set it to inactive instead — it will stop being offered on new tickets.',
                409
            );
        }

        Database::execute('DELETE FROM mptv_trunk_links WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Trunk link deleted');
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    /**
     * The faults raised on this trunk, newest first.
     *
     * Capped at 50. A trunk that has failed more than fifty times is a trunk
     * being replaced, not read down a list, and the full history is a ticket
     * search away — the cap keeps one bad run from making the page slow for
     * everybody else.
     */
    private function faults(int $id, int $tenantId): array
    {
        $rows = Database::fetchAll(
            'SELECT t.id, t.ticket_number, t.title, t.priority, t.status,
                    t.created_at, t.resolved_at, t.line_category,
                    o.name AS operator_name
               FROM tickets t
               LEFT JOIN operators o ON o.id = t.operator_id AND o.tenant_id = t.tenant_id
              WHERE t.trunk_link_id = ? AND t.tenant_id = ?
              ORDER BY t.created_at DESC
              LIMIT 50',
            [$id, $tenantId]
        );

        return array_map(static fn(array $r): array => [
            'id'            => (int)$r['id'],
            'ticket_number' => (string)($r['ticket_number'] ?? ''),
            'title'         => (string)($r['title'] ?? ''),
            'priority'      => (string)($r['priority'] ?? ''),
            'status'        => (string)($r['status'] ?? ''),
            'line_category' => $r['line_category'] ?? null,
            'operator_name' => $r['operator_name'] ?? null,
            'created_at'    => $r['created_at'] ?? null,
            'resolved_at'   => $r['resolved_at'] ?? null,
        ], $rows);
    }

    /**
     * Counted over ALL faults, not the fifty above, so a capped list cannot
     * quietly turn into a wrong total on the cards beside it.
     */
    private function faultStats(int $id, int $tenantId): array
    {
        $row = Database::fetch(
            "SELECT COUNT(*) AS total,
                    SUM(CASE WHEN status IN ('resolved', 'closed') THEN 1 ELSE 0 END) AS resolved,
                    MAX(created_at)  AS last_raised,
                    MAX(resolved_at) AS last_resolved
               FROM tickets
              WHERE trunk_link_id = ? AND tenant_id = ?",
            [$id, $tenantId]
        ) ?? [];

        $total    = (int)($row['total'] ?? 0);
        $resolved = (int)($row['resolved'] ?? 0);

        return [
            'total'         => $total,
            'resolved'      => $resolved,
            // Derived rather than counted separately, so open + resolved can
            // never fail to add up to the total shown next to them.
            'open'          => max(0, $total - $resolved),
            'last_raised'   => $row['last_raised']   ?? null,
            'last_resolved' => $row['last_resolved'] ?? null,
        ];
    }

    private function find(int $id, int $tenantId): ?array
    {
        return Database::fetch(
            'SELECT t.*, fh.name AS from_hub_name, fh.hub_code AS from_hub_code,
                    fh.area AS from_hub_area, fh.district AS hub_district,
                    th.name AS to_hub_name, th.hub_code AS to_hub_code,
                    th.area AS to_hub_area,
                    (SELECT COUNT(*) FROM tickets tk
                      WHERE tk.trunk_link_id = t.id AND tk.tenant_id = t.tenant_id) AS ticket_count
               FROM mptv_trunk_links t
               LEFT JOIN hubs fh ON fh.id = t.from_hub_id AND fh.tenant_id = t.tenant_id
               LEFT JOIN hubs th ON th.id = t.to_hub_id   AND th.tenant_id = t.tenant_id
              WHERE t.id = ? AND t.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
    }

    /**
     * @param int|null   $exceptId the row being updated, so it does not clash with itself
     * @param array|null $existing the row as it stands, for a partial update. Every
     *                             field the request leaves out falls back to what is
     *                             already stored; on a create there is nothing to fall
     *                             back to, so the defaults are the empty ones and the
     *                             required checks below bite exactly as before.
     */
    private function validated(Request $request, int $tenantId, ?int $exceptId, ?array $existing = null): array
    {
        $name   = trim((string)$request->input('name',        $existing['name']        ?? ''));
        $from   = (int)     $request->input('from_hub_id',    $existing['from_hub_id'] ?? 0);
        $to     = (int)     $request->input('to_hub_id',      $existing['to_hub_id']   ?? 0);
        $status = (string)  $request->input('status',         $existing['status']      ?? 'active');

        $errors = [];
        if ($name === '') {
            $errors['name'] = 'Name the trunk, e.g. "Nemili to Senthamangalam Trunk"';
        }
        if ($from <= 0) $errors['from_hub_id'] = 'Choose the hub this trunk runs from';
        if ($to   <= 0) $errors['to_hub_id']   = 'Choose the hub this trunk runs to';
        // A trunk connects two hubs. One hub to itself is not a run, and it would
        // produce a ticket whose From and To are the same place.
        if ($from > 0 && $from === $to) {
            $errors['to_hub_id'] = 'A trunk must run between two different hubs';
        }
        foreach (['from_hub_id' => $from, 'to_hub_id' => $to] as $field => $hubId) {
            if ($hubId > 0 && !Database::fetch('SELECT id FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1', [$hubId, $tenantId])) {
                $errors[$field] = 'That hub does not exist';
            }
        }
        if (!in_array($status, self::STATUSES, true)) {
            $errors['status'] = 'Status must be active or inactive';
        }
        // Names are what the desk picks from a list, so two the same would be a
        // coin toss. Checked here as well as by the unique index so the message
        // says which name clashed rather than surfacing a driver error.
        if ($name !== '') {
            $sql = 'SELECT id FROM mptv_trunk_links WHERE tenant_id = ? AND name = ?';
            $params = [$tenantId, $name];
            if ($exceptId !== null) { $sql .= ' AND id <> ?'; $params[] = $exceptId; }
            if (Database::fetch($sql . ' LIMIT 1', $params)) {
                $errors['name'] = "A trunk link called \"$name\" already exists";
            }
        }
        if ($errors) Response::validationError($errors);

        $length = $request->input('length_km', $existing['length_km'] ?? null);
        $notes  = trim((string)$request->input('notes', $existing['notes'] ?? ''));

        return [
            'name'        => $name,
            'from_hub_id' => $from,
            'to_hub_id'   => $to,
            'fibre_type'  => trim((string)$request->input('fibre_type', $existing['fibre_type'] ?? '')),
            'length_km'   => ($length === null || $length === '') ? null : max(0.0, (float)$length),
            'status'      => $status,
            'notes'       => $notes !== '' ? $notes : null,
        ];
    }

    private function format(array $r): array
    {
        return [
            'id'            => (int)$r['id'],
            'link_code'     => (string)$r['link_code'],
            'name'          => (string)$r['name'],
            'from_hub_id'   => (int)$r['from_hub_id'],
            'to_hub_id'     => (int)$r['to_hub_id'],
            'from_hub_name' => $r['from_hub_name'] ?? null,
            'to_hub_name'   => $r['to_hub_name'] ?? null,
            'from_hub_code' => $r['from_hub_code'] ?? null,
            'to_hub_code'   => $r['to_hub_code'] ?? null,
            // Where the run actually is. The district is taken from the FROM
            // hub: a trunk between two districts has to be filed under one of
            // them, and the end it leaves is the one that owns it.
            'from_hub_area' => $r['from_hub_area'] ?? null,
            'to_hub_area'   => $r['to_hub_area'] ?? null,
            'hub_district'  => $r['hub_district'] ?? null,
            'fibre_type'    => (string)($r['fibre_type'] ?? ''),
            'length_km'     => $r['length_km'] === null ? null : (float)$r['length_km'],
            'status'        => (string)$r['status'],
            'notes'         => $r['notes'],
            'ticket_count'  => (int)($r['ticket_count'] ?? 0),
            'created_at'    => $r['created_at'] ?? null,
            'updated_at'    => $r['updated_at'] ?? null,
        ];
    }
}
