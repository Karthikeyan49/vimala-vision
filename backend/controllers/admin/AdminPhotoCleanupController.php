<?php
declare(strict_types=1);

/** Photo clean-up: how many old job photos there are, a download of them, and removing them. Only the owner. */
class AdminPhotoCleanupController
{
    /** The months in ?months= (or the form), 1 to 60. */
    private static function months(Request $r): int
    {
        return (int)Vv::number(['months' => $r->query('months') ?? $r->body()['months'] ?? 6], 'months', 'Months', 1, 60);
    }

    public function index(Request $r): void
    {
        AdminMiddleware::assertOwner($r);
        $before = PhotoCleanup::before(self::months($r)); $all = PhotoCleanup::count('2999-12-31');
        Response::success(['months' => self::months($r), 'before' => $before] + PhotoCleanup::count($before) + ['by_month' => PhotoCleanup::months($before), 'all_photos' => $all['photos'], 'all_bytes' => $all['bytes'],
            'history' => array_map(static fn($x) => ['id' => (int)$x['id'], 'before' => $x['before_date'], 'photos' => (int)$x['photos'], 'bytes' => (int)$x['bytes'], 'by' => $x['name'], 'at' => $x['created_at']], Database::fetchAll('SELECT p.*, u.name FROM photo_cleanups p LEFT JOIN users u ON u.user_id = p.done_by WHERE p.tenant_id = ? ORDER BY p.id DESC LIMIT 20', [Vv::tenant()]))]);
    }

    public function download(Request $r): void
    {
        AdminMiddleware::assertOwner($r);
        $m = (string)$r->query('month', '');
        if (!preg_match('/^\d{4}-\d{2}$/', $m)) Response::error('Choose a month', 422);
        PhotoCleanup::download(PhotoCleanup::before(self::months($r)), $m);
    }

    /** `photos` is the number the owner saw. When it is another one now, nothing is removed. */
    public function run(Request $r): void
    {
        AdminMiddleware::assertOwner($r);
        $b = $r->body(); $before = PhotoCleanup::before(self::months($r)); $n = PhotoCleanup::count($before)['photos'];
        if (!Vv::flag($b, 'sure')) Vv::fail('sure', 'Tick that the photos may be removed for good');
        if (!isset($b['photos']) || (int)$b['photos'] !== $n || ($b['before'] ?? '') !== $before) Response::error("There are $n photos now. Look at the numbers again.", 409);
        if (!$n) Response::error('There is nothing to remove', 409);
        $x = PhotoCleanup::run($r, $before);
        Response::success($x, $x['photos'] . ' photo' . ($x['photos'] === 1 ? '' : 's') . ' removed');
    }
}
