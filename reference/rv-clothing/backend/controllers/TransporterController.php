<?php
declare(strict_types=1);

/**
 * SL-c Transporters — the carriers a dispatch can name (with the GSTIN / TRANSIN the e-way bill needs).
 * A transporter that has carried a dispatch is deactivated rather than deleted, so old dispatches keep their name.
 */
class TransporterController
{
    private const SORT = ['name' => 't.name', 'phone' => 't.phone', 'used' => 'used'];

    // GET /transporters?active=1|0&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $active = (string)$request->query('active', '');
        if ($active === '1' || $active === '0') { $where .= ' AND t.is_active = ?'; $params[] = (int)$active; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (t.name LIKE ? OR t.gstin_or_transin LIKE ? OR t.phone LIKE ? OR t.default_vehicle LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            't.*, (SELECT COUNT(*) FROM dispatches d WHERE d.transporter_id = t.id) AS used',
            'FROM transporters t' . $where, $params, self::SORT, 'name');
        Response::paginated(Cast::rows($rows, [], ['is_active'], ['used']), $pg);
    }

    // GET /transporters/{id}
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    // POST /transporters
    public function store(Request $request): void
    {
        $d = $this->read($request);
        $id = Database::transaction(function () use ($request, $d) {
            $this->assertUnique($d['name'], null);
            $id = Database::insert('transporters', $d);
            Audit::log($request, 'transporter_created', 'transporters', $id, null, $d);
            return $id;
        });
        Response::success(self::load($id), 'Transporter added', 201);
    }

    // PUT /transporters/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        Database::transaction(function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM transporters WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Transporter');
            $this->assertUnique($d['name'], $id);
            EditVersion::claim('transporters', $id, EditVersion::from($request->body()), 'This transporter');
            Database::update('transporters', $d, ['id' => $id]);
            Audit::log($request, 'transporter_updated', 'transporters', $id, $old, $d);
        });
        Response::success(self::load($id), 'Transporter saved');
    }

    // DELETE /transporters/{id} — only when no dispatch used it.
    public function destroy(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $old = Database::fetch('SELECT * FROM transporters WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Transporter');
            if (Database::value('SELECT 1 FROM dispatches WHERE transporter_id = ? LIMIT 1', [$id])) {
                throw AppException::conflict($old['name'] . ' has carried dispatches, so it cannot be deleted. Mark it inactive instead.');
            }
            Database::execute('DELETE FROM transporters WHERE id = ?', [$id]);
            Audit::log($request, 'transporter_deleted', 'transporters', $id, $old, null);
        });
        Response::success(null, 'Transporter deleted');
    }

    public static function load(int $id): array
    {
        $t = Database::fetch('SELECT t.*, (SELECT COUNT(*) FROM dispatches d WHERE d.transporter_id = t.id) AS used FROM transporters t WHERE t.id = ?', [$id]);
        if (!$t) throw AppException::notFound('Transporter');
        return Cast::row($t, [], ['is_active'], ['used']);
    }

    private function assertUnique(string $name, ?int $exceptId): void
    {
        $p = [$name];
        $sql = 'SELECT 1 FROM transporters WHERE name = ?';
        if ($exceptId) { $sql .= ' AND id <> ?'; $p[] = $exceptId; }
        if (Database::value($sql, $p)) throw AppException::validation(['name' => 'A transporter with this name already exists']);
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'name'             => $in->str('name', true, 120, 'Name'),
            'gstin_or_transin' => $in->str('gstin_or_transin', false, 15, 'GSTIN / transporter ID'),
            'phone'            => $in->phone('phone', false, 'Phone'),
            'default_vehicle'  => $in->str('default_vehicle', false, 20, 'Default vehicle'),
            'is_active'        => $in->has('is_active') ? ($in->bool('is_active') ? 1 : 0) : 1,
        ];
        $in->done();
        $errors = [];
        if ($d['gstin_or_transin'] !== null) {
            $g = strtoupper(preg_replace('/\s+/', '', $d['gstin_or_transin']));
            if (!preg_match('/^[0-9A-Z]{15}$/', $g)) $errors['gstin_or_transin'] = 'A GSTIN or transporter ID is 15 letters and digits';
            elseif (preg_match('/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/', $g) && !Gst::validGstin($g)) $errors['gstin_or_transin'] = 'This GSTIN does not pass its check digit — please re-check it';
            $d['gstin_or_transin'] = $g;
        }
        if ($d['default_vehicle'] !== null) {
            $v = strtoupper(preg_replace('/[\s-]+/', '', $d['default_vehicle']));
            if (!preg_match('/^[A-Z0-9]{6,15}$/', $v)) $errors['default_vehicle'] = 'A vehicle number looks like TN47AB1234';
            $d['default_vehicle'] = $v;
        }
        if ($errors) throw AppException::validation($errors);
        return $d;
    }
}
