<?php
declare(strict_types=1);

/**
 * the business — the report builder and the curated report library.
 *
 * The owner asked for two things that sound like alternatives and are not: a
 * builder they can drive themselves, and a set of reports that are already
 * useful on day one. Both are served here by ONE engine. A preset is a saved
 * definition, not a hand-written query, so "open this in the builder and change
 * it" always works and the two halves can never drift apart.
 *
 *   GET    /admin/reports/builder/catalog       what can be reported on
 *   GET    /admin/reports/builder/presets       the curated library
 *   GET    /admin/reports/builder/presets/{key} one preset's definition
 *   POST   /admin/reports/builder/run           run a definition
 *   POST   /admin/reports/builder/export        run one, unpaginated, for export
 *   GET    /admin/reports/builder/saved         saved reports
 *   POST   /admin/reports/builder/saved         save one
 *   GET    /admin/reports/builder/saved/{id}    one saved report
 *   PUT    /admin/reports/builder/saved/{id}    update
 *   DELETE /admin/reports/builder/saved/{id}    delete
 *   POST   /admin/reports/builder/saved/{id}/run
 *
 * Everything lives under /admin/reports so StaffAccess resolves it to the
 * `reports` module by prefix — a new endpoint here inherits the Reports
 * permission rather than landing outside all of them. On top of that, a report
 * is also gated on the module of the data it reads: giving somebody Reports
 * must not hand them the customer list they were denied on the Customers page.
 * That second check is moduleGuard() below and it is the important one.
 */
class AdminReportBuilderController
{
    /** Nobody can hold more saved reports than this. A runaway UI is not a plan. */
    private const MAX_SAVED = 300;

    // ── catalogue ────────────────────────────────────────────────────────────

    /**
     * What this login may report on.
     *
     * Datasets the caller's role cannot open are removed rather than listed and
     * refused: a builder that offers a subject and then 403s on Run is a builder
     * people stop trusting.
     */
    public function catalog(Request $request): void
    {
        $all      = ReportCatalog::publicCatalogue();
        $allowed  = array_values(array_filter(
            $all,
            fn(array $d): bool => $this->mayReadModule($request, $d['module'])
        ));

        // The catalogue is hand-written PHP, so a mistake in it is a developer
        // mistake, not a user one. Surfaced in development where somebody can
        // act on it, and logged rather than shown in production.
        $problems = ReportCatalog::selfCheck();
        if ($problems !== []) {
            error_log('[ReportCatalog] ' . implode(' | ', $problems));
        }

        Response::success([
            'datasets'   => $allowed,
            'categories' => ReportCatalog::CATEGORIES,
            'ranges'     => ReportEngine::RANGES,
            'page_sizes' => ReportEngine::PAGE_SIZES,
            'max_rows'   => ReportEngine::MAX_ROWS,
            'issues'     => (defined('APP_ENV') && APP_ENV === 'development') ? $problems : [],
        ]);
    }

    /** The curated library, filtered the same way. */
    public function presets(Request $request): void
    {
        $rows = array_values(array_filter(
            ReportCatalog::presetIndex(),
            fn(array $p): bool => $p['module'] === null || $this->mayReadModule($request, $p['module'])
        ));

        Response::success([
            'categories' => ReportCatalog::CATEGORIES,
            'presets'    => $rows,
        ]);
    }

    /** One preset's definition, so the builder can open and edit it. */
    public function preset(Request $request): void
    {
        [$key, $preset] = $this->requirePreset($request);
        Response::success([
            'key'        => $key,
            'name'       => $preset['name'],
            'category'   => $preset['category'],
            'why'        => $preset['why'],
            'definition' => $preset['definition'],
        ]);
    }

    // ── running ──────────────────────────────────────────────────────────────

    /**
     * Run a definition sent in the body.
     *
     * POST rather than GET because a definition with a dozen filters does not
     * survive a query string, and because a URL long enough to hold one gets
     * truncated by exactly the shared-hosting proxies this deploys behind.
     */
    public function run(Request $request): void
    {
        $definition = $this->definitionFrom($request);
        $this->guardDefinition($request, $definition);
        Response::success(ReportEngine::run($definition));
    }

    /**
     * Run a preset, optionally with the window and paging overridden.
     *
     * The overrides are the four things a person changes without wanting to open
     * the builder — dates, sort, and how many rows. Anything more and they are
     * building a report, which is what the builder is for.
     */
    public function runPreset(Request $request): void
    {
        [$key, $preset] = $this->requirePreset($request);

        $definition = $preset['definition'];
        foreach (['range', 'from', 'to', 'date_field', 'sort', 'dir', 'page', 'per_page'] as $k) {
            $v = $request->query($k);
            if ($v !== null && $v !== '') {
                $definition[$k] = $v;
            }
        }

        $this->guardDefinition($request, $definition);

        $result = ReportEngine::run($definition);
        $result['preset'] = ['key' => $key, 'name' => $preset['name'], 'why' => $preset['why'], 'category' => $preset['category']];
        Response::success($result);
    }

    /**
     * Every matching row in one call, for the Export dialog.
     *
     * Separate from run() only because paging is forced off. Exporting the 50
     * rows that happen to be on screen produces a file that looks complete and
     * is not — the worst kind of bug, because nothing fails. The engine's
     * MAX_ROWS still applies, and the response says when it bit.
     */
    public function export(Request $request): void
    {
        $definition = $this->definitionFrom($request);
        $this->guardDefinition($request, $definition);

        $definition['page']     = 1;
        $definition['per_page'] = 'all';

        $result = ReportEngine::run($definition);
        $result['truncated'] = $result['pagination']['total'] > count($result['rows']);
        Response::success($result);
    }

    // ── saved reports ────────────────────────────────────────────────────────

    /**
     * The saved list.
     *
     * Shared reports plus the caller's own private ones. A private report is a
     * working draft; hiding other people's drafts is what makes it safe to save
     * one without cluttering everybody else's library.
     */
    public function savedIndex(Request $request): void
    {
        $tenantId = Database::tenantId();
        $userId   = (int)($request->user['user_id'] ?? 0);

        $rows = Database::fetchAll(
            'SELECT id, name, description, dataset, preset_key, owner_user_id, owner_name,
                    is_shared, is_pinned, run_count, last_run_at, created_at, updated_at, definition
               FROM saved_reports
              WHERE tenant_id = ? AND (is_shared = 1 OR owner_user_id = ?)
              ORDER BY is_pinned DESC, id DESC',
            [$tenantId, $userId]
        );

        $out = [];
        foreach ($rows as $r) {
            $ds = ReportCatalog::dataset((string)$r['dataset']);
            // A saved report whose dataset the caller cannot read is withheld —
            // the same rule as the catalogue, applied to the saved list, so a
            // shared report cannot become a way around a revoked module.
            if ($ds === null || !$this->mayReadModule($request, $ds['module'])) {
                continue;
            }
            $out[] = $this->shapeSaved($r, $ds, $userId);
        }

        Response::success(['reports' => $out]);
    }

    public function savedShow(Request $request): void
    {
        $userId = (int)($request->user['user_id'] ?? 0);
        [$row, $ds] = $this->requireSaved($request);
        Response::success($this->shapeSaved($row, $ds, $userId, true));
    }

    public function savedStore(Request $request): void
    {
        $tenantId = Database::tenantId();
        $userId   = (int)($request->user['user_id'] ?? 0);

        $name = trim((string)$request->input('name', ''));
        if ($name === '')            Response::error('Give the report a name', 422);
        if (mb_strlen($name) > 150)  Response::error('That name is too long', 422);

        $definition = $this->definitionFrom($request);
        $this->guardDefinition($request, $definition);

        $count = Database::count('SELECT COUNT(*) AS cnt FROM saved_reports WHERE tenant_id = ?', [$tenantId]);
        if ($count >= self::MAX_SAVED) {
            Response::error('There are already ' . self::MAX_SAVED . ' saved reports. Delete one before saving another.', 422);
        }

        if ($this->nameTaken($tenantId, $name, null)) {
            Response::error('A report called "' . $name . '" already exists', 422);
        }

        $presetKey = trim((string)$request->input('preset_key', ''));
        if ($presetKey !== '' && ReportCatalog::preset($presetKey) === null) {
            $presetKey = '';
        }

        $id = Database::insert('saved_reports', [
            'tenant_id'     => $tenantId,
            'name'          => $name,
            'description'   => mb_substr(trim((string)$request->input('description', '')), 0, 500),
            'dataset'       => $definition['dataset'],
            // Stored as the CLEANED definition rather than the raw body, so a
            // saved report can never hold a key the engine would refuse or a
            // stray field somebody's browser sent along.
            'definition'    => $this->encode($this->cleanDefinition($definition)),
            'preset_key'    => $presetKey !== '' ? $presetKey : null,
            'owner_user_id' => $userId,
            'owner_name'    => mb_substr((string)($request->user['name'] ?? 'Unknown'), 0, 150),
            'is_shared'     => $this->boolInput($request, 'is_shared', true) ? 1 : 0,
            'is_pinned'     => $this->boolInput($request, 'is_pinned', false) ? 1 : 0,
        ]);

        $row = Database::fetch('SELECT * FROM saved_reports WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success($this->shapeSaved($row ?? [], ReportCatalog::dataset($definition['dataset']), $userId, true), 'Report saved', 201);
    }

    public function savedUpdate(Request $request): void
    {
        $tenantId = Database::tenantId();
        $userId   = (int)($request->user['user_id'] ?? 0);
        [$row]    = $this->requireSaved($request);
        $id       = (int)$row['id'];

        $this->requireOwnership($request, $row);

        $updates = [];

        if ($request->input('name') !== null) {
            $name = trim((string)$request->input('name'));
            if ($name === '')           Response::error('Give the report a name', 422);
            if (mb_strlen($name) > 150) Response::error('That name is too long', 422);
            if ($this->nameTaken($tenantId, $name, $id)) {
                Response::error('A report called "' . $name . '" already exists', 422);
            }
            $updates['name'] = $name;
        }

        if ($request->input('description') !== null) {
            $updates['description'] = mb_substr(trim((string)$request->input('description')), 0, 500);
        }

        // A definition is only rewritten when one is sent. Renaming a report must
        // not require resending the whole thing — and a PATCH-shaped call that
        // silently reset the definition to the default columns would be the
        // quietest possible way to lose somebody's work.
        if ($request->input('dataset') !== null || $request->input('definition') !== null) {
            $definition = $this->definitionFrom($request);
            $this->guardDefinition($request, $definition);
            $updates['dataset']    = $definition['dataset'];
            $updates['definition'] = $this->encode($this->cleanDefinition($definition));
        }

        if ($request->input('is_shared') !== null) $updates['is_shared'] = $this->boolInput($request, 'is_shared', true) ? 1 : 0;
        if ($request->input('is_pinned') !== null) $updates['is_pinned'] = $this->boolInput($request, 'is_pinned', false) ? 1 : 0;

        if ($updates === []) {
            Response::error('Nothing to update', 422);
        }

        Database::update('saved_reports', $updates, ['id' => $id, 'tenant_id' => $tenantId]);

        $fresh = Database::fetch('SELECT * FROM saved_reports WHERE id = ? AND tenant_id = ?', [$id, $tenantId]) ?? [];
        Response::success($this->shapeSaved($fresh, ReportCatalog::dataset((string)($fresh['dataset'] ?? '')), $userId, true), 'Report updated');
    }

    public function savedDestroy(Request $request): void
    {
        $tenantId = Database::tenantId();
        [$row]    = $this->requireSaved($request);
        $this->requireOwnership($request, $row);

        Database::execute('DELETE FROM saved_reports WHERE id = ? AND tenant_id = ?', [(int)$row['id'], $tenantId]);
        Response::success(null, 'Report deleted');
    }

    /**
     * Run a saved report.
     *
     * The stored definition is re-validated by the engine on every run, exactly
     * as a fresh one is — never trusted because it passed once on write. A row
     * edited directly in the database, or one naming a field that has since left
     * the catalogue, fails closed with a 422 rather than executing.
     */
    public function savedRun(Request $request): void
    {
        $tenantId = Database::tenantId();
        [$row]    = $this->requireSaved($request);

        $definition = json_decode((string)$row['definition'], true);
        if (!is_array($definition)) {
            Response::error('This saved report is damaged and cannot be run. Rebuild it in the builder.', 422);
        }
        $definition['dataset'] = (string)$row['dataset'];

        foreach (['range', 'from', 'to', 'date_field', 'sort', 'dir', 'page', 'per_page'] as $k) {
            $v = $request->query($k);
            if ($v !== null && $v !== '') $definition[$k] = $v;
        }

        $this->guardDefinition($request, $definition);
        $result = ReportEngine::run($definition);

        // Usage, so an unused report can be spotted and deleted rather than
        // accumulating. Written after the run so a failing report is not
        // recorded as having been used.
        Database::execute(
            'UPDATE saved_reports SET run_count = run_count + 1, last_run_at = NOW() WHERE id = ? AND tenant_id = ?',
            [(int)$row['id'], $tenantId]
        );

        $result['saved_report'] = ['id' => (int)$row['id'], 'name' => $row['name'], 'description' => $row['description']];
        Response::success($result);
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * The definition out of the request body.
     *
     * Accepts either a flat body or one wrapped in `definition`, because the
     * builder posts the whole thing and the save dialog posts it under a key.
     */
    private function definitionFrom(Request $request): array
    {
        $wrapped = $request->input('definition');
        $def     = is_array($wrapped) ? $wrapped : $request->body();

        if (!isset($def['dataset']) && $request->input('dataset') !== null) {
            $def['dataset'] = $request->input('dataset');
        }
        return is_array($def) ? $def : [];
    }

    /**
     * The permission check that matters.
     *
     * StaffAccess already gates this whole path on the `reports` module, which
     * answers "may this person open Reports". It does NOT answer "may this
     * person read customer rows", and without this second check the builder
     * would be a way to read every table in the app with one checkbox. So each
     * dataset carries its own module and is checked against it here.
     */
    private function guardDefinition(Request $request, array $definition): void
    {
        $key = is_scalar($definition['dataset'] ?? null) ? trim((string)$definition['dataset']) : '';
        $ds  = ReportCatalog::dataset($key);
        if ($ds === null) {
            Response::error('Unknown report subject: ' . ($key === '' ? '(none given)' : $key), 422);
        }
        if (!$this->mayReadModule($request, $ds['module'])) {
            Response::error('Your role does not have access to ' . $ds['label'] . ' data.', 403);
        }
    }

    /**
     * May this login read the module a dataset sits on?
     *
     * An `admin` user is unconstrained, which matches AdminMiddleware. A
     * module-governed staff role is checked against its granted modules. Any
     * other employee role reaching here has already passed the route guard, and
     * that guard is default-deny, so it is admitted — narrowing it further here
     * would be a second, invisible permission system disagreeing with the first.
     */
    private function mayReadModule(Request $request, ?string $module): bool
    {
        if ($module === null || $module === '') return true;
        if (($request->user['user_type'] ?? '') === 'admin') return true;

        $role = AdminMiddleware::mptvRole($request);
        if ($role === null) return false;
        if (!StaffAccess::isConfigurableRole($role)) return true;

        return StaffAccess::roleMay($role, $module);
    }

    /** @return array{0:string,1:array} */
    private function requirePreset(Request $request): array
    {
        $key    = trim((string)$request->param('key', ''));
        $preset = ReportCatalog::preset($key);
        if ($preset === null) {
            Response::error('No such report: ' . $key, 404);
        }
        $this->guardDefinition($request, $preset['definition']);
        return [$key, $preset];
    }

    /**
     * The saved row, checked for existence, visibility and module access.
     *
     * @return array{0:array<string,mixed>,1:array<string,mixed>}
     */
    private function requireSaved(Request $request): array
    {
        $tenantId = Database::tenantId();
        $userId   = (int)($request->user['user_id'] ?? 0);
        $id       = (int)$request->param('id', 0);
        if ($id <= 0) Response::error('Invalid report id', 422);

        $row = Database::fetch('SELECT * FROM saved_reports WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if ($row === null) Response::error('Report not found', 404);

        // A private report belongs to one person. Returning "not found" rather
        // than "forbidden" is deliberate: the existence of somebody else's draft
        // is itself not information this caller is entitled to.
        if ((int)$row['is_shared'] === 0 && (int)$row['owner_user_id'] !== $userId
            && ($request->user['user_type'] ?? '') !== 'admin') {
            Response::error('Report not found', 404);
        }

        $ds = ReportCatalog::dataset((string)$row['dataset']);
        if ($ds === null) {
            Response::error('This report points at a subject that no longer exists. Rebuild it in the builder.', 422);
        }
        if (!$this->mayReadModule($request, $ds['module'])) {
            Response::error('Your role does not have access to ' . $ds['label'] . ' data.', 403);
        }

        return [$row, $ds];
    }

    /** Only the owner or an admin may change or delete a saved report. */
    private function requireOwnership(Request $request, array $row): void
    {
        if (($request->user['user_type'] ?? '') === 'admin') return;
        if ((int)$row['owner_user_id'] === (int)($request->user['user_id'] ?? 0)) return;

        Response::error('Only ' . ($row['owner_name'] ?: 'the person who saved this') . ' or an administrator can change this report.', 403);
    }

    private function nameTaken(int $tenantId, string $name, ?int $exceptId): bool
    {
        $sql    = 'SELECT COUNT(*) AS cnt FROM saved_reports WHERE tenant_id = ? AND name = ?';
        $params = [$tenantId, $name];
        if ($exceptId !== null) {
            $sql .= ' AND id <> ?';
            $params[] = $exceptId;
        }
        return Database::count($sql, $params) > 0;
    }

    /**
     * The definition, reduced to the keys the engine understands.
     *
     * Storing the raw body would let a saved row accumulate whatever a browser
     * happened to send. The engine ignores extra keys, so this is not a security
     * boundary — it is what keeps a five-year-old saved report readable.
     */
    private function cleanDefinition(array $def): array
    {
        $keep = ['dataset', 'columns', 'group_by', 'measures', 'filters', 'date_field', 'range', 'from', 'to', 'sort', 'dir', 'per_page'];
        $out  = [];
        foreach ($keep as $k) {
            if (array_key_exists($k, $def)) $out[$k] = $def[$k];
        }
        return $out;
    }

    private function encode(array $definition): string
    {
        $json = json_encode($definition, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false) {
            Response::error('That report definition could not be saved', 422);
        }
        return $json;
    }

    private function boolInput(Request $request, string $key, bool $default): bool
    {
        $v = $request->input($key);
        if ($v === null) return $default;
        if (is_bool($v)) return $v;
        return in_array(strtolower(trim((string)$v)), ['1', 'true', 'yes', 'on'], true);
    }

    /** One saved row as the frontend reads it. */
    private function shapeSaved(array $r, ?array $ds, int $userId, bool $withDefinition = false): array
    {
        $out = [
            'id'            => (int)($r['id'] ?? 0),
            'name'          => (string)($r['name'] ?? ''),
            'description'   => (string)($r['description'] ?? ''),
            'dataset'       => (string)($r['dataset'] ?? ''),
            'dataset_label' => $ds['label'] ?? (string)($r['dataset'] ?? ''),
            'preset_key'    => $r['preset_key'] ?? null,
            'owner_user_id' => (int)($r['owner_user_id'] ?? 0),
            'owner_name'    => (string)($r['owner_name'] ?? ''),
            'is_shared'     => (int)($r['is_shared'] ?? 1) === 1,
            'is_pinned'     => (int)($r['is_pinned'] ?? 0) === 1,
            'is_mine'       => (int)($r['owner_user_id'] ?? 0) === $userId,
            'run_count'     => (int)($r['run_count'] ?? 0),
            'last_run_at'   => $r['last_run_at'] ?? null,
            'created_at'    => $r['created_at'] ?? null,
            'updated_at'    => $r['updated_at'] ?? null,
        ];

        if ($withDefinition) {
            $def = json_decode((string)($r['definition'] ?? ''), true);
            $out['definition'] = is_array($def) ? $def : null;
        }
        return $out;
    }
}
