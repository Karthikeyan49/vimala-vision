<?php
declare(strict_types=1);

/**
 * AC-10 Tally Export (AC-i): ledger-name mapping, a preview of what a period would export, the Tally XML file
 * itself, and the log of files exported — with a warning when a period was exported before (importing the same
 * vouchers twice would double them in Tally).
 */
class TallyController
{
    private function assertCompanyScope(Request $request): void
    {
        if (Scope::locations($request->user) !== null) throw AppException::forbidden('Tally export requires access to all locations.');
    }

    private function period(Request $request): array
    {
        $this->assertCompanyScope($request);
        $to = (string)$request->query('to', date('Y-m-d'));
        $from = (string)$request->query('from', date('Y-m-01', strtotime($to)));
        foreach ([$from, $to] as $d) if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) || !checkdate((int)substr($d, 5, 2), (int)substr($d, 8, 2), (int)substr($d, 0, 4))) throw AppException::validation(['from' => 'Dates are YYYY-MM-DD']);
        if ($from > $to) throw AppException::validation(['from' => 'The start date is after the end date']);
        $types = array_values(array_filter(array_map('trim', explode(',', (string)$request->query('types', implode(',', array_keys(TallyExport::TYPES))))), fn($t) => $t !== ''));
        foreach ($types as $t) if (!isset(TallyExport::TYPES[$t])) throw AppException::validation(['types' => "Unknown voucher type $t"]);
        if (!$types) throw AppException::validation(['types' => 'Choose at least one voucher type']);
        return [$from, $to, $types];
    }

    private function previous(string $from, string $to, array $types): array
    {
        $rows = Database::fetchAll('SELECT e.*, u.name AS created_by_name FROM tally_exports e LEFT JOIN users u ON u.user_id = e.created_by WHERE e.from_date <= ? AND e.to_date >= ? ORDER BY e.id DESC LIMIT 20', [$to, $from]);
        return array_values(array_filter(array_map(fn($r) => Cast::row($r, ['total_amount'], ['with_masters'], ['voucher_count']), $rows), fn($r) => array_intersect($types, explode(',', $r['types']))));
    }

    // GET /tally/preview?from=&to=&types=sales,purchase,…
    public function preview(Request $request): void
    {
        [$from, $to, $types] = $this->period($request);
        $b = TallyExport::build($from, $to, $types);
        $prev = $this->previous($from, $to, $types);
        $warnings = [];
        if ($prev) $warnings[] = 'This period was exported before (' . count($prev) . ' time' . (count($prev) > 1 ? 's' : '') . ', last on ' . substr($prev[0]['created_at'], 0, 10) . '). Importing the file again would double those vouchers in Tally.';
        foreach ($b['skipped'] as $s) $warnings[] = "{$s['number']} is left out: {$s['reason']}.";
        foreach ($b['vouchers'] as $v) if (!empty($v['review'])) $warnings[] = "{$v['number']}: {$v['review']}";
        foreach ($b['money_reconciliation']['unmapped_sources'] as $source => $count) $warnings[] = "$source: $count money movement(s) need an export account or source mapping.";
        $sample = array_map(fn($v) => ['type' => $v['type'], 'vch' => $v['vch'], 'date' => $v['date'], 'number' => $v['number'],
            'party' => $v['party'], 'amount' => $v['amount'], 'narration' => $v['narration'],
            'bill_references' => array_values(array_unique(array_filter(array_column(array_merge(...array_column($v['entries'], 'allocations')), 'name'))))],
            array_slice($b['vouchers'], 0, 200));
        Response::success(['from' => $from, 'to' => $to, 'types' => $types, 'count' => $b['count'], 'amount' => $b['amount'], 'by_type' => $b['by_type'], 'skipped' => $b['skipped'], 'warnings' => $warnings, 'previous_exports' => $prev, 'sample' => $sample,
            'money_reconciliation' => $b['money_reconciliation'], 'party_reconciliation' => $b['party_reconciliation']]);
    }

    // GET /tally/export?from=&to=&types=&masters=1 — the Tally import file (XML). Logged.
    public function export(Request $request): void
    {
        [$from, $to, $types] = $this->period($request);
        $masters = $request->query('masters') === '1';
        $b = Database::transaction(function () use ($request, $from, $to, $types, $masters) {
            $b = TallyExport::build($from, $to, $types);
            if (!$b['count']) throw AppException::businessRule('There is nothing to export for this period and these voucher types.');
            Database::insert('tally_exports', ['from_date' => $from, 'to_date' => $to, 'types' => implode(',', $types), 'voucher_count' => $b['count'], 'total_amount' => $b['amount'],
                'with_masters' => $masters ? 1 : 0, 'skipped' => count($b['skipped']), 'created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'tally_exported', 'tally_exports', null, null, ['from' => $from, 'to' => $to, 'types' => $types, 'vouchers' => $b['count']]);
            return $b;
        });
        $xml = TallyExport::xml($b['vouchers'], $masters);
        header('Content-Type: application/xml; charset=UTF-8');
        header('Content-Disposition: attachment; filename="tally-' . $from . '-to-' . $to . '.xml"');
        header('Cache-Control: no-store');
        echo $xml;
        exit;
    }

    // GET /tally/exports
    public function exports(Request $request): void
    {
        $this->assertCompanyScope($request);
        [$rows, $pg] = ListQuery::run($request, 'e.*, u.name AS created_by_name', 'FROM tally_exports e LEFT JOIN users u ON u.user_id = e.created_by', [], ['id' => 'e.id', 'period' => 'e.from_date', 'exported' => 'e.created_at'], 'exported', 'desc');
        Response::paginated(Cast::rows($rows, ['total_amount'], ['with_masters'], ['voucher_count', 'skipped']), $pg);
    }

    // GET /tally/ledgers — every ledger name Tally will see, mapped or default
    public function ledgers(Request $request): void
    {
        $this->assertCompanyScope($request);
        Response::success($this->ledgerData($request));
    }

    private function ledgerData(Request $request): array
    {
        $map = TallyExport::ledgerMap();
        $rows = [];
        foreach (TallyExport::KEYS as $k => [$label, $def, $group]) $rows[] = ['key' => $k, 'label' => $label, 'ledger_name' => $map[$k], 'default' => $def, 'group' => $group];
        $accounts = [];
        foreach (MoneyBook::accounts() as $a) $accounts[] = ['key' => 'account:' . $a['id'], 'label' => $a['name'] . ' (' . $a['type'] . ')', 'ledger_name' => $map['account:' . $a['id']] ?? $a['name'], 'default' => $a['name'], 'group' => $a['type'] === 'cash' ? 'Cash-in-Hand' : 'Bank Accounts', 'is_active' => $a['is_active']];
        $cats = Cast::rows(Database::fetchAll('SELECT id, name, tally_ledger, is_active, version FROM expense_categories ORDER BY name'), [], ['is_active'], ['id', 'version']);
        // The version of each saved name, sent back on save (EditVersion::fromSet).
        $versions = array_map('intval', array_column(Database::fetchAll('SELECT map_key, version FROM tally_ledger_map'), 'version', 'map_key'));
        return ['ledgers' => $rows, 'accounts' => $accounts, 'categories' => $cats, 'company' => $map['company'] ?? '', 'versions' => (object)$versions,
            'can_manage' => Permission::can($request->user, 'accounts.manage')];
    }

    // PUT /tally/ledgers { map: { key: ledger_name }, categories: { id: ledger_name }, company? }
    public function saveLedgers(Request $request): void
    {
        $this->assertCompanyScope($request);
        Permission::assert($request, 'accounts.manage');
        $map = $request->input('map', []);
        $cats = $request->input('categories', []);
        $company = $request->input('company');
        if (!is_array($map) || !is_array($cats)) throw AppException::validation(['map' => 'Send the ledger names as an object']);
        $errors = [];
        foreach ($map as $k => $v) {
            if (!isset(TallyExport::KEYS[$k]) && (!preg_match('/^account:([1-9]\d*)$/', (string)$k, $match) || !MoneyBook::account((int)$match[1]))) {
                $errors["map.$k"] = 'Unknown ledger';
            } elseif (!is_string($v) || mb_strlen(trim($v)) > 120) $errors["map.$k"] = 'Enter a ledger name of at most 120 characters';
        }
        foreach ($cats as $id => $v) {
            if (!ctype_digit((string)$id) || !Database::value('SELECT 1 FROM expense_categories WHERE id = ?', [(int)$id])) $errors["categories.$id"] = 'Unknown expense category';
            elseif (!is_string($v) || mb_strlen(trim($v)) > 120) $errors["categories.$id"] = 'Enter a ledger name of at most 120 characters';
        }
        if ($company !== null && (!is_string($company) || mb_strlen(trim($company)) > 120)) $errors['company'] = 'Enter a company name of at most 120 characters';
        if ($errors) throw AppException::validation($errors);
        Database::transaction(function () use ($request, $map, $cats, $company) {
            // Each ledger name and category carries the version the form loaded (`versions`, `category_versions`).
            $versions = $request->input('versions', []);
            $catVersions = $request->input('category_versions', []);
            if ($company !== null) $map['company'] = $company;
            ksort($map);
            ksort($cats);
            foreach (array_keys($cats) as $cid) EditVersion::claim('expense_categories', (int)$cid, EditVersion::fromSet($catVersions, $cid), 'This expense category');
            foreach ($map as $k => $v) {
                $loaded = is_array($versions) && ($versions[$k] ?? null) === 0 ? 0 : EditVersion::fromSet($versions, $k);
                Database::execute("INSERT IGNORE INTO tally_ledger_map (map_key, ledger_name, updated_by, version) VALUES (?, '', ?, 0)", [$k, (int)$request->user['user_id']]);
                EditVersion::claim('tally_ledger_map', ['map_key' => $k], $loaded, 'The ledger name for ' . $k);
                Database::update('tally_ledger_map', ['ledger_name' => trim($v), 'updated_by' => (int)$request->user['user_id']], ['map_key' => $k]);
            }
            foreach ($cats as $id => $v) Database::execute('UPDATE expense_categories SET tally_ledger = ? WHERE id = ?', [trim((string)$v) ?: null, (int)$id]);
            Audit::log($request, 'tally_ledgers_saved', 'tally_ledger_map', null, null, ['map' => $map, 'categories' => $cats]);
        });
        Response::success($this->ledgerData($request), 'Ledger names saved');
    }
}
