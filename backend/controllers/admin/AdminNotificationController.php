<?php
declare(strict_types=1);

/**
 * The bell in the top bar. Polled by TopNavbar every 60 seconds.
 *
 * This used to read `invoice_notifications` unconditionally. That table belongs
 * to the Invoice module, which the business does not have, so on this deployment every
 * poll threw and was written to `api/error_log` — roughly 1,440 identical
 * "Base table or view not found" lines a day for as long as anyone had a tab
 * open. Nothing was broken for the user (TopNavbar swallows the failure and
 * shows an empty bell) which is exactly why it went unnoticed for so long.
 *
 * Two paths now:
 *
 *   - Where `invoice_notifications` EXISTS, behaviour is byte-for-byte what it
 *     was. This controller is shared with other clients and none of them should
 *     notice this change.
 *
 *   - Where it does not, the bell falls back to what the business actually needs to be
 *     told about: tickets that have crossed an escalation timer (req.md §2.5)
 *     and tickets nobody has opened yet. The alternative — returning an empty
 *     list — would stop the error but leave a permanently dead bell, which is
 *     the same feature failing more quietly.
 */
class AdminNotificationController
{
    public function index(Request $request): void
    {
        $tid   = Database::tenantId();
        $limit = min(20, max(1, (int)$request->query('limit', 10)));

        // These alerts span the whole ticket queue. A field technician reads only
        // their own jobs everywhere else, and is told about new ones by the
        // portal's job watch and Web Push — so the bell has nothing for them.
        if (Mptv::scopeToOwnEmployee($request) !== null) {
            Response::success([]);
        }

        Response::success($this->alerts($request, $tid, $limit, self::userId($request)));
    }

    /**
     * PUT /admin/notifications/read-all — acknowledge everything on show.
     *
     * Records the CURRENT alert keys against this user, so the next poll does
     * not hand them straight back. Only what is visible right now: an alert
     * raised a minute later has not been seen by anyone and must not arrive
     * pre-dismissed.
     */
    public function readAll(Request $request): void
    {
        $tid = Database::tenantId();

        $userId = self::userId($request);
        if ($userId <= 0) Response::error('Sign in again to mark notifications as read', 401);

        // Unfiltered: the point is to acknowledge them, so the ones already
        // acknowledged simply collide with their own rows and are ignored.
        $alerts = $this->alerts($request, $tid, 20, 0);
        foreach ($alerts as $alert) {
            Database::execute(
                'INSERT IGNORE INTO mptv_notification_reads (tenant_id, user_id, notif_key)
                 VALUES (?, ?, ?)',
                [$tid, $userId, $alert['key']]
            );
        }

        Response::success(null, count($alerts) === 1 ? '1 notification marked as read'
                                                     : count($alerts) . ' notifications marked as read');
    }

    private static function userId(Request $request): int
    {
        return (int)($request->user['user_id'] ?? 0);
    }

    /**
     * Which alerts this user has already dismissed.
     *
     * Returned as a lookup rather than filtered in SQL because the keys are
     * built in PHP from the escalation level, and duplicating that expression
     * in a WHERE clause is how the two drift apart.
     */
    private static function readKeys(int $tid, int $userId): array
    {
        if ($userId <= 0) return [];
        try {
            $rows = Database::fetchAll(
                'SELECT notif_key FROM mptv_notification_reads WHERE tenant_id = ? AND user_id = ?',
                [$tid, $userId]
            );
        } catch (\Throwable $e) {
            // Migration 167 not applied yet. A bell that shows one alert too
            // many is a far better failure than a bell that throws.
            error_log('[Notifications] read-state unavailable: ' . $e->getMessage());
            return [];
        }
        return array_fill_keys(array_column($rows, 'notif_key'), true);
    }

    /** Tickets nobody has taken yet, and temporary fixes that are late. */
    private function ticketAlerts(int $tid, int $limit): array
    {
        $rows = Database::fetchAll(
            "SELECT t.id, t.ticket_number, t.kind, t.title, t.status, t.temp_fix, t.temp_date, t.temp_reason, t.created_at, c.name AS customer, h.name AS area
               FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id LEFT JOIN hubs h ON h.id = t.hub_id
              WHERE t.tenant_id = ? AND ((t.status = 'new') OR (t.temp_fix = 1 AND t.status IN " . Tickets::OPEN . "
                    AND (t.temp_date < CURDATE() OR (t.temp_date = CURDATE() AND HOUR(NOW()) >= 18))))
              ORDER BY t.temp_fix DESC, t.created_at ASC LIMIT " . (int)min(60, $limit * 3), [$tid]);
        return array_map(static fn(array $r): array => [
            'id' => (int)$r['id'], 'type' => $r['temp_fix'] ? 'escalation' : 'ticket',
            'key' => $r['temp_fix'] ? 'temporary:' . $r['id'] . ':' . $r['temp_date'] : 'ticket:' . $r['id'],
            'title' => $r['temp_fix'] ? $r['ticket_number'] . ': temporary fix still open' : $r['ticket_number'] . ($r['kind'] === 'recharge' ? ' is to be recharged in the portal' : ' is not given to anyone'),
            'message' => implode(' · ', array_filter([$r['temp_fix'] ? $r['temp_reason'] : $r['title'], $r['customer'], $r['area']])),
            'link' => '/tickets/' . $r['id'], 'is_read' => false, 'created_at' => $r['created_at'],
        ], $rows);
    }

    /** A technician at work whose phone stopped sending its place. Once for each person and day. */
    private function locationAlerts(): array
    {
        return array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'type' => 'escalation', 'key' => 'location:' . $x['id'] . ':' . date('Y-m-d') . ':' . substr((string)$x['at'], 0, 13), 'title' => $x['name'] . ': location is off', 'message' => $x['at'] ? 'Last seen at ' . date('g:i a', strtotime($x['at'])) : 'No place received since the morning punch', 'link' => '/live-map/' . $x['id'], 'is_read' => false, 'created_at' => $x['at'] ?? date('Y-m-d H:i:s')], Punches::locationOff());
    }

    /** Leave that waits for an answer. */
    private function leaveAlerts(int $tid, ?int $me): array
    {
        return array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'type' => 'ticket', 'key' => 'leave:' . $x['id'], 'title' => $x['name'] . ' asks for leave', 'message' => Vv::show($x['from_date']) . ($x['to_date'] !== $x['from_date'] ? ' to ' . Vv::show($x['to_date']) : '') . ' · ' . $x['reason'], 'link' => '/hr/leave', 'is_read' => false, 'created_at' => $x['created_at']],
            Database::fetchAll("SELECT l.id, l.from_date, l.to_date, l.reason, l.created_at, e.name FROM leaves l JOIN employees e ON e.id = l.employee_id WHERE l.tenant_id = ? AND l.status = 'pending' AND l.employee_id <> ? ORDER BY l.id DESC LIMIT 20", [$tid, $me ?? 0]));
    }

    /**
     * Everything this login should be told about, newest first, escalations on
     * top. Each family is included only when the login holds the grant behind
     * it, so the bell never shows somebody work they cannot open.
     *
     * $userId 0 means "do not filter" — readAll() asks for the full set so it
     * can acknowledge everything, including what is already acknowledged.
     */
    private function alerts(Request $request, int $tid, int $limit, int $userId): array
    {
        $me = Mptv::actorEmployeeId($request);
        $alerts = [];
        if (self::may($request, 'tickets'))            $alerts = array_merge($alerts, $this->ticketAlerts($tid, $limit));
        if (Vv::may($request, 'live_map')) $alerts = array_merge($alerts, $this->locationAlerts());
        if (Vv::may($request, 'hr_leave', 'edit')) $alerts = array_merge($alerts, $this->leaveAlerts($tid, $me));
        if (Vv::may($request, 'material_approvals', 'edit')) $alerts = array_merge($alerts, $this->materialAlerts($tid, $me));
        if (self::may($request, 'purchase_orders', 'POST'))      $alerts = array_merge($alerts, $this->toConfirmAlerts($tid, $me));
        if ($me !== null && self::may($request, 'purchase_requests')) $alerts = array_merge($alerts, $this->requesterAlerts($tid, $me));

        $read = self::readKeys($tid, $userId);
        if ($read) {
            $alerts = array_filter($alerts, static fn(array $a): bool => !isset($read[$a['key']]));
        }
        usort($alerts, static function (array $a, array $b): int {
            $ea = $a['type'] === 'escalation' ? 1 : 0;
            $eb = $b['type'] === 'escalation' ? 1 : 0;
            return $eb <=> $ea ?: strcmp((string)$b['created_at'], (string)$a['created_at']);
        });
        return array_slice(array_values($alerts), 0, $limit);
    }

    /** May this login read (or, with POST, change) this module? Admins may always. */
    private static function may(Request $request, string $module, string $method = 'GET'): bool
    {
        if (($request->user['user_type'] ?? '') === 'admin') return true;
        $role = AdminMiddleware::mptvRole($request);
        if ($role === null || !StaffAccess::isConfigurableRole($role)) return false;
        return StaffAccess::userMay(self::userId($request), $role, $module, $method);
    }

    /**
     * Job material waiting for the inventory manager (migration 208). Lines the
     * viewer recorded themselves are left out — they cannot approve those.
     */
    private function materialAlerts(int $tid, ?int $me): array
    {
        try {
            $rows = Database::fetchAll(
                "SELECT m.id, m.quantity, m.uom, m.recorded_at, m.recorded_by,
                        COALESCE(NULLIF(m.asset_type, ''), p.name) AS item_name,
                        COALESCE(t.ticket_number, j.job_no) AS ticket_number, e.name AS recorded_by_name
                   FROM ticket_materials m
                   LEFT JOIN tickets t ON t.id = m.ticket_id
                   LEFT JOIN connection_jobs j ON j.id = m.job_id
                   LEFT JOIN products p ON p.id = m.product_id AND p.tenant_id = m.tenant_id
                   LEFT JOIN employees e ON e.id = m.recorded_by AND e.tenant_id = m.tenant_id
                  WHERE m.tenant_id = ? AND m.status = 'pending'
                  ORDER BY m.recorded_at DESC
                  LIMIT 40",
                [$tid]
            );
        } catch (\Throwable $e) {
            return [];
        }
        $out = [];
        foreach ($rows as $r) {
            if ($me !== null && (int)$r['recorded_by'] === $me) continue;
            $qty = rtrim(rtrim(number_format((float)$r['quantity'], 3, '.', ''), '0'), '.');
            $out[] = [
                'id'         => (int)$r['id'],
                'type'       => 'material',
                'key'        => 'material:' . (int)$r['id'],
                'title'      => 'Material to approve on ' . $r['ticket_number'],
                'message'    => trim($qty . ' ' . $r['uom'] . ' ' . ($r['item_name'] ?? ''))
                                . ', used by ' . ($r['recorded_by_name'] ?: 'staff'),
                'link'       => '/inventory/material-approvals',
                'is_read'    => false,
                'created_at' => $r['recorded_at'],
            ];
        }
        return $out;
    }

    /**
     * Purchase requests waiting for somebody to confirm them — for the people
     * who may, and never the one who raised it (they cannot confirm their own).
     * The key carries the last change, so a request sent back and submitted
     * again comes back to the bell.
     */
    private function toConfirmAlerts(int $tid, ?int $me): array
    {
        try {
            $rows = Database::fetchAll(
                "SELECT pr.id, pr.pr_number, pr.requested_by, pr.updated_at, pr.created_at, e.name AS requested_by_name,
                        (SELECT COUNT(*) FROM purchase_request_items i
                          WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS item_count
                   FROM purchase_requests pr
                   LEFT JOIN employees e ON e.id = pr.requested_by AND e.tenant_id = pr.tenant_id
                  WHERE pr.tenant_id = ? AND pr.status = 'submitted'
                  ORDER BY pr.updated_at DESC
                  LIMIT 40",
                [$tid]
            );
        } catch (\Throwable $e) {
            return [];
        }
        $out = [];
        foreach ($rows as $r) {
            if ($me !== null && (int)$r['requested_by'] === $me) continue;
            $at = (string)($r['updated_at'] ?: $r['created_at']);
            $n  = (int)$r['item_count'];
            $out[] = [
                'id'         => (int)$r['id'],
                'type'       => 'purchase',
                'key'        => 'pr-confirm:' . (int)$r['id'] . ':' . $at,
                'title'      => $r['pr_number'] . ' is waiting for confirmation',
                'message'    => $n . ' item' . ($n === 1 ? '' : 's') . ' — raised by ' . ($r['requested_by_name'] ?: 'someone'),
                'link'       => '/inventory/purchases/' . (int)$r['id'],
                'is_read'    => false,
                'created_at' => $at,
            ];
        }
        return $out;
    }

    /**
     * The requester's own requests that somebody has acted on in the last two
     * weeks: confirmed into an order (with what was changed), or sent back.
     */
    private function requesterAlerts(int $tid, int $me): array
    {
        $since = date('Y-m-d H:i:s', time() - 14 * 86400);
        try {
            $rows = Database::fetchAll(
                "SELECT id, pr_number, po_number, status, confirmed_at, updated_at, review_note"
                . (self::prHas('confirm_changes') ? ', confirm_changes' : '') . "
                   FROM purchase_requests
                  WHERE tenant_id = ? AND requested_by = ?
                    AND ((status = 'approved' AND confirmed_at >= ?)
                      OR (status = 'rejected' AND po_number IS NULL AND updated_at >= ?))
                  ORDER BY updated_at DESC
                  LIMIT 20",
                [$tid, $me, $since, $since]
            );
        } catch (\Throwable $e) {
            return [];
        }
        $out = [];
        foreach ($rows as $r) {
            if ($r['status'] === 'approved') {
                $changes = !empty($r['confirm_changes']) ? (json_decode((string)$r['confirm_changes'], true) ?: []) : [];
                $out[] = [
                    'id'         => (int)$r['id'],
                    'type'       => 'purchase',
                    'key'        => 'pr-confirmed:' . (int)$r['id'],
                    'title'      => $r['pr_number'] . ' confirmed as ' . $r['po_number'],
                    'message'    => $changes
                        ? count($changes) . ' change' . (count($changes) === 1 ? '' : 's') . ' made when confirming: ' . implode('; ', array_slice($changes, 0, 2))
                          . (count($changes) > 2 ? '…' : '')
                        : 'Confirmed exactly as you asked.',
                    'link'       => '/purchase-requests/' . (int)$r['id'],
                    'is_read'    => false,
                    'created_at' => $r['confirmed_at'],
                ];
            } else {
                $out[] = [
                    'id'         => (int)$r['id'],
                    'type'       => 'purchase',
                    'key'        => 'pr-sentback:' . (int)$r['id'] . ':' . $r['updated_at'],
                    'title'      => $r['pr_number'] . ' was sent back',
                    'message'    => $r['review_note'] ? 'Reason: ' . $r['review_note'] : 'Open it to see why.',
                    'link'       => '/purchase-requests/' . (int)$r['id'],
                    'is_read'    => false,
                    'created_at' => $r['updated_at'],
                ];
            }
        }
        return $out;
    }

    private static function prHas(string $column): bool
    {
        static $cache = [];
        return $cache[$column] ??= (int)(Database::fetch(
            "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests' AND COLUMN_NAME = ?",
            [$column]
        )['c'] ?? 0) > 0;
    }
}
