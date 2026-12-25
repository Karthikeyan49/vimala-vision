<?php
declare(strict_types=1);

/** Reports: ready-made ones and lists of any subject this login may read. What a report can show is written in ReportCatalog. */
class AdminReportController
{
    /** Everything the page needs: the subjects with their columns, and the ready-made reports. */
    public function index(Request $r): void
    {
        $subjects = array_values(array_filter(ReportCatalog::publicCatalogue(), static fn(array $d): bool => Vv::may($r, $d['module'])));
        $presets = array_values(array_filter(ReportCatalog::presetIndex(), static fn(array $p): bool => Vv::may($r, $p['module'])));
        Response::success(['categories' => ReportCatalog::CATEGORIES, 'subjects' => $subjects, 'presets' => $presets]);
    }

    public function run(Request $r): void
    {
        $d = $r->body();
        $ds = ReportCatalog::dataset((string)($d['dataset'] ?? ''));
        if (!$ds) Response::error('Report not found', 404);
        if (!Vv::may($r, $ds['module'])) Response::error('You do not have access to this report', 403);
        $d = array_intersect_key($d, array_flip(['dataset', 'columns', 'group_by', 'measures', 'filters', 'date_field', 'range', 'from', 'to', 'sort', 'dir', 'page', 'per_page']));
        // The header's service button counts here too, where the subject has a service.
        if (($s = Vv::service($r)) && isset($ds['fields']['service'])) $d['filters'] = [...array_filter((array)($d['filters'] ?? []), static fn($f) => ($f['field'] ?? '') !== 'service'), ['field' => 'service', 'op' => 'eq', 'value' => $s]];
        $out = ReportEngine::run($d);
        $out['columns'] = array_map(static fn(array $c): array => array_diff_key($c, ['sql' => 1]), $out['columns']);
        Response::success($out);
    }
}
