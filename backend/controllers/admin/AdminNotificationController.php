<?php
declare(strict_types=1);

/**
 * The bell in the top bar. Polled by TopNavbar every 60 seconds.
 *
 * This used to read `invoice_notifications` unconditionally. That table belongs
 * to the Invoice module, which MP TV does not have, so on this deployment every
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
 *   - Where it does not, the bell falls back to what MP TV actually needs to be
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

        if (self::hasInvoiceNotifications()) {
            $rows = Database::fetchAll(
                'SELECT notification_id AS id, type, title, message, is_read, created_at
                 FROM invoice_notifications
                 WHERE tenant_id = ? AND is_read = 0
                 ORDER BY created_at DESC LIMIT ?',
                [$tid, $limit]
            );
            foreach ($rows as &$r) {
                $r['is_read'] = (bool)$r['is_read'];
                // That module keeps its notifications on one page; there is no
                // per-notification destination to send anyone to.
                $r['link']    = '/invoice-notifications';
            }
            Response::success($rows);
        }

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

        if (self::hasInvoiceNotifications()) {
            Database::execute(
                'UPDATE invoice_notifications SET is_read = 1 WHERE tenant_id = ? AND is_read = 0',
                [$tid]
            );
            Response::success(null, 'All notifications marked as read');
        }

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

    /**
     * Does this database have the Invoice module's notification table?
     *
     * Cached for the request. The check is one information_schema lookup, and
     * this endpoint is polled on a timer by every open tab — worth not repeating.
     */
    private static function hasInvoiceNotifications(): bool
    {
        static $exists = null;
        if ($exists === null) {
            $exists = (int)(Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_notifications'"
            )['c'] ?? 0) > 0;
        }
        return $exists;
    }

    /**
     * MP TV's own alerts, shaped like the notifications the bell already renders.
     *
     * Escalated first — an escalation is the thing somebody is supposed to act
     * on — then tickets still waiting to be looked at. Both are derived on read
     * rather than stored, so nothing has to be written or cleaned up, and the
     * bell cannot disagree with the ticket board.
     *
     * `is_read` is always false: these are live conditions, not messages. One
     * stops appearing when the ticket is picked up, which is the correct way for
     * this kind of alert to clear.
     */
    private function ticketAlerts(int $tid, int $limit): array
    {
        // A WIDER window than the caller asked for, because the dismissed ones
        // are filtered out below in PHP. Taking exactly $limit rows first would
        // mean that acknowledging the top ten showed an empty bell while twenty
        // live escalations sat behind them.
        $window = min(60, max($limit * 3, $limit));

        // LIMIT is interpolated as a cast int, not bound. The connection runs with
        // ATTR_EMULATE_PREPARES => false and MariaDB rejects a string placeholder
        // in LIMIT; $window is derived from $limit, itself clamped to 1..20 by the
        // caller, so the cast is the guard that makes this safe.
        $rows = Database::fetchAll(
            "SELECT t.id,
                    t.ticket_number,
                    t.title,
                    t.escalation_level,
                    t.first_viewed_at,
                    t.created_at,
                    COALESCE(c.name, o.name) AS subject_name,
                    h.name AS hub_name
               FROM tickets t
               LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
               LEFT JOIN operators o ON o.id = t.operator_id AND o.tenant_id = t.tenant_id
               LEFT JOIN hubs      h ON h.id = t.hub_id      AND h.tenant_id = t.tenant_id
              WHERE t.tenant_id = ?
                AND t.status NOT IN ('resolved', 'closed')
                AND (t.escalation_level > 0 OR t.first_viewed_at IS NULL)
              ORDER BY t.escalation_level DESC, t.created_at ASC
              LIMIT " . (int)$window,
            [$tid]
        );

        $alerts = array_map(static function (array $r): array {
            $level     = (int)$r['escalation_level'];
            $escalated = $level > 0;
            $who = $r['subject_name'] ?: 'a customer';

            return [
                'id'         => (int)$r['id'],
                'type'       => $escalated ? 'escalation' : 'ticket',
                // Identifies the CONDITION. The level is in the key so that
                // dismissing a level 2 does not also dismiss the level 3 that
                // comes after it — see migration 167.
                'key'        => $escalated ? 'escalation:' . (int)$r['id'] . ':' . $level
                                           : 'ticket:' . (int)$r['id'],
                'title'      => $escalated
                    ? $r['ticket_number'] . ' escalated to level ' . $level
                    : $r['ticket_number'] . ' is waiting to be picked up',
                'message'    => trim((string)$r['title']) . ' — ' . $who
                                . ($r['hub_name'] ? ' · ' . $r['hub_name'] : ''),
                // Where clicking it should land. The alert is ABOUT a ticket,
                // so the bell is a way into the ticket and not a dead end.
                'link'       => '/tickets/' . (int)$r['id'],
                'is_read'    => false,
                'created_at' => $r['created_at'],
            ];
        }, $rows);

        return $alerts;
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
        if (AdminTicketMaterialController::mayApprove($request)) $alerts = array_merge($alerts, $this->materialAlerts($tid, $me));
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
                        t.ticket_number, e.name AS recorded_by_name
                   FROM ticket_materials m
                   JOIN tickets t ON t.id = m.ticket_id AND t.tenant_id = m.tenant_id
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
                                . ' — recorded by ' . ($r['recorded_by_name'] ?: 'a technician'),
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
