<?php
declare(strict_types=1);

/** The words offered in dropdowns. Everybody signed in may read them; Settings, Lists changes them. */
class AdminListOptionController
{
    public const KEYS = [
        'problem'       => 'Ticket problems',
        'recovery_item' => 'Items to recover',
        'item_type'     => 'Item types',
        'expense_type'  => 'Expense types',
        'income_type'   => 'Other income types',
        'offer'         => 'Offers',
    ];

    private function key(Request $r): string
    {
        $k = (string)$r->param('key');
        if (!isset(self::KEYS[$k])) Response::error('Unknown list', 404);
        return $k;
    }

    /** GET /admin/options/{key}: the words in use. */
    public function words(Request $r): void
    {
        $rows = Database::fetchAll('SELECT label FROM list_options WHERE tenant_id = ? AND list_key = ? AND is_active = 1 ORDER BY sort, id', [Vv::tenant(), $this->key($r)]);
        Response::success(array_column($rows, 'label'));
    }

    /** GET /admin/lists: every list with every word, for the Lists page. */
    public function index(Request $r): void
    {
        $rows = Database::fetchAll('SELECT id, list_key, label, sort, is_active FROM list_options WHERE tenant_id = ? ORDER BY list_key, sort, id', [Vv::tenant()]);
        $out = [];
        foreach (self::KEYS as $k => $title) {
            $out[] = ['key' => $k, 'title' => $title, 'words' => array_values(array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'label' => $x['label'], 'is_active' => (bool)$x['is_active']], array_filter($rows, static fn($x) => $x['list_key'] === $k)))];
        }
        Response::success($out);
    }

    public function store(Request $r): void
    {
        $k = $this->key($r); $label = Vv::text($r->body(), 'label', 'Name', 120, true);
        $old = Database::fetch('SELECT id FROM list_options WHERE tenant_id = ? AND list_key = ? AND label = ?', [Vv::tenant(), $k, $label]);
        if ($old) Database::update('list_options', ['is_active' => 1], ['id' => (int)$old['id']]);
        else Database::insert('list_options', ['tenant_id' => Vv::tenant(), 'list_key' => $k, 'label' => $label, 'sort' => 1 + (int)(Database::fetch('SELECT MAX(sort) AS m FROM list_options WHERE tenant_id = ? AND list_key = ?', [Vv::tenant(), $k])['m'] ?? 0)]);
        Response::success(null, 'Added', 201);
    }

    /** Rename, hide, show or move. Records keep the word they were saved with. */
    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); $row = Vv::find('list_options', $id, 'Word'); $b = $r->body(); $new = [];
        if (array_key_exists('label', $b)) {
            $new['label'] = Vv::text($b, 'label', 'Name', 120, true);
            if (Database::fetch('SELECT id FROM list_options WHERE tenant_id = ? AND list_key = ? AND label = ? AND id <> ?', [Vv::tenant(), $row['list_key'], $new['label'], $id])) Vv::fail('label', 'This word is in the list already');
        }
        if (array_key_exists('is_active', $b)) $new['is_active'] = Vv::flag($b, 'is_active') ? 1 : 0;
        if (in_array($b['move'] ?? '', ['up', 'down'], true)) {
            $all = Database::fetchAll('SELECT id FROM list_options WHERE tenant_id = ? AND list_key = ? ORDER BY sort, id', [Vv::tenant(), $row['list_key']]);
            $ids = array_map('intval', array_column($all, 'id')); $at = array_search($id, $ids, true); $to = $at + ($b['move'] === 'up' ? -1 : 1);
            if (isset($ids[$to])) { [$ids[$at], $ids[$to]] = [$ids[$to], $ids[$at]]; foreach ($ids as $i => $x) Database::update('list_options', ['sort' => $i + 1], ['id' => $x]); }
        }
        if ($new) Database::update('list_options', $new, ['id' => $id]);
        Response::success(null, 'Saved');
    }
}
