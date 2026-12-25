<?php
declare(strict_types=1);

/** Daily upload. The browser reads the Excel file and sends its rows; the rules are in helpers/Uploads.php. */
class AdminUploadController
{
    public function index(Request $r): void
    {
        $w = "FROM uploads u LEFT JOIN users a ON a.user_id = u.created_by LEFT JOIN users b ON b.user_id = u.applied_by LEFT JOIN users c ON c.user_id = u.undone_by WHERE u.tenant_id = ?"; $p = [Vv::tenant()];
        Vv::byService($r, 'u.service', $w, $p);
        if (in_array($s = (string)$r->query('status', ''), ['preview', 'applied', 'undone'], true)) { $w .= ' AND u.status = ?'; $p[] = $s; }
        [$rows, $page] = ListQuery::run($r, 'u.*, a.name AS maker, b.name AS applier, c.name AS undoer', $w, $p, ['number' => 'u.id', 'service' => 'u.service'], 'number', 'desc');
        $last = Database::fetchAll("SELECT service, MAX(applied_at) AS at FROM uploads WHERE tenant_id = ? AND status = 'applied' GROUP BY service", [Vv::tenant()]);
        Response::paginated(array_map([Uploads::class, 'format'], $rows), $page, 200, ['last' => array_column($last, 'at', 'service')]);
    }

    /** Which column is which, as it was saved for this service. */
    public function columns(Request $r): void
    {
        $s = (string)$r->param('service'); if (!in_array($s, Vv::SERVICES, true)) Response::error('Unknown service', 404);
        $row = Database::fetch('SELECT mapping FROM upload_columns WHERE tenant_id = ? AND service = ?', [Vv::tenant(), $s]);
        Response::success(['fields' => Uploads::FIELDS, 'saved' => $row ? json_decode($row['mapping'], true) : null]);
    }

    public function store(Request $r): void
    {
        $b = $r->body(); $service = Vv::oneOf($b, 'service', 'the service', Vv::SERVICES);
        $headers = array_values(array_map(static fn($h) => trim((string)$h), (array)($b['headers'] ?? []))); $rows = $b['rows'] ?? null;
        if (!is_array($rows) || !$rows) Response::error('The file has no rows', 422);
        if (count($rows) > Uploads::MAX_ROWS) Response::error('The file has more than ' . Uploads::MAX_ROWS . ' rows', 422);
        // Columns are chosen by their heading, so a file whose columns moved is still read right.
        $map = ['date_order' => ($b['mapping']['date_order'] ?? '') === 'mdy' ? 'mdy' : 'dmy']; $names = ['date_order' => $map['date_order']];
        foreach (array_keys(Uploads::FIELDS) as $f) {
            $h = trim((string)($b['mapping'][$f] ?? '')); if ($h === '') continue;
            $at = array_search($h, $headers, true); if ($at === false) Response::error("The file has no column \"$h\"", 422);
            $map[$f] = $at; $names[$f] = $h;
        }
        if (!isset($map['user_ref'])) Vv::fail('user_ref', 'Choose the column with the user ID');
        $id = Uploads::preview($r, $service, Vv::text($b, 'file_name', 'File', 255) ?: 'File', array_values($rows), $map);
        Database::execute('UPDATE upload_columns SET mapping = ? WHERE tenant_id = ? AND service = ?', [json_encode($names, JSON_UNESCAPED_UNICODE), Vv::tenant(), $service]);
        Response::success(Uploads::one($id), 'Preview ready. Nothing is changed yet.', 201);
    }

    public function show(Request $r): void { Response::success(Uploads::one((int)$r->param('id'))); }

    public function rows(Request $r): void
    {
        $id = (int)$r->param('id'); Vv::find('uploads', $id, 'Upload');
        $w = 'FROM upload_rows x WHERE x.upload_id = ?'; $p = [$id];
        if (in_array($k = (string)$r->query('kind', ''), Uploads::KINDS, true)) { $w .= ' AND x.kind = ?'; $p[] = $k; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (x.user_ref LIKE ? OR x.name LIKE ? OR x.note LIKE ?)'; array_push($p, $l, $l, $l); }
        [$rows, $page] = ListQuery::run($r, 'x.*', $w, $p, ['row' => 'x.id', 'name' => 'x.name', 'user_ref' => 'x.user_ref'], 'row', 'asc');
        Response::paginated(array_map(static function (array $x): array {
            $v = json_decode((string)$x['data'], true) ?: [];
            return ['id' => (int)$x['id'], 'row_no' => (int)$x['row_no'], 'kind' => $x['kind'], 'user_ref' => $x['user_ref'], 'name' => $x['name'], 'note' => $x['note'], 'paid_before' => $x['kind'] === 'recharged' && !isset($v['set']['recharge']), 'customer_id' => $x['customer_id'] === null ? null : (int)$x['customer_id'], 'skip' => (bool)$x['left_out'], 'unpaid' => (bool)$x['unpaid'] || (isset($v['set']['recharge']) && !$v['set']['recharge']['paid']), 'phone' => $v['phone'] ?? '', 'plan' => $v['plan'] ?? '', 'amount' => $v['amount'] ?? null, 'plan_end' => $v['plan_end'] ?? null, 'address' => $v['address'] ?? ''];
        }, $rows), $page);
    }

    /** Leaves one row out, or says that a recharge still has to be collected. */
    public function updateRow(Request $r): void
    {
        $u = Vv::find('uploads', (int)$r->param('id'), 'Upload'); if ($u['status'] !== 'preview') Response::error('This upload is ' . $u['status'] . ' already', 409);
        $x = Database::fetch('SELECT * FROM upload_rows WHERE id = ? AND upload_id = ?', [(int)$r->param('row_id'), (int)$u['id']]); if (!$x) Response::error('Row not found', 404);
        $b = $r->body(); $new = array_key_exists('skip', $b) ? ['left_out' => Vv::flag($b, 'skip') ? 1 : 0] : [];
        if (array_key_exists('unpaid', $b)) {
            $v = json_decode((string)$x['data'], true) ?: [];
            if ($x['kind'] !== 'recharged') Response::error('This row is not a recharge', 409);
            if (!isset($v['set']['recharge'])) Response::error('This recharge is paid already, with a bill', 409);
            $unpaid = Vv::flag($b, 'unpaid'); $v['set']['recharge']['paid'] = !$unpaid;
            $new += ['unpaid' => $unpaid ? 1 : 0, 'data' => json_encode($v, JSON_UNESCAPED_UNICODE), 'note' => str_replace(['Paid online', 'To be collected'], $unpaid ? 'To be collected' : 'Paid online', $x['note'])];
        }
        if ($new) Database::update('upload_rows', $new, ['id' => (int)$x['id']]);
        Response::success(null, 'Saved');
    }

    public function apply(Request $r): void
    {
        $id = (int)$r->param('id'); $n = Uploads::apply($r, $id);
        Response::success(Uploads::one($id), "Applied: {$n['new']} new, {$n['recharged']} recharged, {$n['changed']} changed");
    }

    public function undo(Request $r): void
    {
        $id = (int)$r->param('id'); $n = Uploads::undo($r, $id);
        Response::success(Uploads::one($id), "Undone: {$n['undone']} rows put back" . ($n['kept'] ? ", {$n['kept']} kept because they were used since" : ''));
    }
}
