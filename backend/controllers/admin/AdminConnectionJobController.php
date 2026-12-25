<?php
declare(strict_types=1);

/** New connections and Shifting: two pages over the same steps. The address says which one is meant. */
class AdminConnectionJobController
{
    private static function kind(Request $r): string { return str_contains((string)parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH), '/shifting') ? 'shifting' : 'new'; }

    /** The number belongs to the other page: not found here, whatever its number. */
    private function id(Request $r): int
    {
        $j = Vv::find('connection_jobs', (int)$r->param('id'), 'Job');
        if ($j['kind'] !== self::kind($r)) Response::error('Not found', 404);
        return (int)$j['id'];
    }

    private function done(int $id, string $message, int $code = 200): void { Response::success(Jobs::detail($id), $message, $code); }

    public function index(Request $r): void { [$rows, $page, $counts] = Jobs::list($r, self::kind($r)); Response::paginated($rows, $page, 200, ['counts' => $counts]); }
    public function show(Request $r): void { Response::success(Jobs::detail($this->id($r))); }

    public function store(Request $r): void
    {
        $new = self::kind($r) === 'new';
        $this->done($new ? Jobs::newConnection($r, $r->body()) : Jobs::shifting($r, $r->body()), $new ? 'Application saved' : 'Shifting saved', 201);
    }

    public function allot(Request $r): void { $id = $this->id($r); Jobs::allot($r, $id, $r->body()); $this->done($id, 'Given to staff'); }

    public function askMaterials(Request $r): void
    {
        $id = $this->id($r); $b = $r->body(); $lines = Materials::readLines($b);
        $in = Jobs::askMaterials($r, $id, $lines, Vv::text($b, 'note', 'Note', 500));
        // The owner, or a store login that works here too, gives them out in the same step when every MAC is chosen.
        if (Vv::flag($b, 'issue')) { if (!Vv::may($r, 'indents', 'edit')) Response::error('Only the store can give out items', 403); Materials::issue($r, $in, Materials::readLines($b, 'items', true)); $this->done($id, 'Items given out'); }
        $this->done($id, 'Items asked from the store');
    }

    public function haveMaterials(Request $r): void
    {
        $id = $this->id($r);
        $j = Vv::find('connection_jobs', $id, 'Job');
        if ($j['status'] !== 'allotted') Response::error($j['status'] === 'application' ? 'Choose the staff first' : 'This step is done already', 409);
        Vv::save(fn() => Jobs::materialsGiven($r, $id, ''));
        $this->done($id, 'Saved');
    }

    public function install(Request $r): void { $id = $this->id($r); Jobs::install($r, $id, $r->body(), null); $this->done($id, self::kind($r) === 'new' ? 'Installation saved' : 'Shifting finished'); }
    public function activate(Request $r): void { $id = $this->id($r); Jobs::activate($r, $id, $r->body()); $this->done($id, 'The connection is active'); }
    public function cancel(Request $r): void { $id = $this->id($r); Jobs::cancel($r, $id, Vv::text($r->body(), 'reason', 'Reason', 255, true)); $this->done($id, 'Cancelled'); }

    /** What the staff on this job have with them, for the installation record. */
    public function held(Request $r): void
    {
        $j = Vv::find('connection_jobs', $this->id($r), 'Job'); $out = [];
        foreach (array_filter([(int)$j['employee_id'], (int)$j['employee2_id']]) as $e) $out = [...$out, ...Materials::held($e)];
        Response::success($out);
    }
}
