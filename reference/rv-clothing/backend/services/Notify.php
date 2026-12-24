<?php
declare(strict_types=1);

/**
 * The one place other modules ask for a customer / parent message (ST-03 Messages). It only puts the
 * message in the outbox (services/Messenger.php) inside the caller's transaction — the send happens
 * later (cron or "Send queued now"), so a slow provider never holds up a bill. Without a phone, or
 * with messaging off, nothing happens; nothing here can fail the caller.
 */
final class Notify
{
    /**
     * status is queued, duplicate, uncertain, opted_out, disabled, invalid_phone, invalid_event or error.
     * An explicit resend uses the same reference and is limited to one per day per recipient.
     */
    public static function send(
        string $event, ?string $phone, array $vars, string $refType, int $refId, ?int $locationId = null, bool $resend = false
    ): array
    {
        try {
            return Messenger::queueOutcome($event, $phone,
                $vars + ['business' => Settings::get('business_name') ?? 'RV Clothing', 'date' => date('d-m-Y')],
                $refType, $refId, $locationId, $resend);
        } catch (Throwable $e) {
            error_log('[Notify] ' . $event . ' ' . $e->getMessage());
            return ['status' => 'error', 'id' => null];
        }
    }

    /** "2 × Green Park shirt · 30, 1 × Belt" — at most four, then "+ n more". */
    public static function itemsText(array $lines): string
    {
        $out = [];
        foreach (array_slice($lines, 0, 4) as $l) $out[] = rtrim(rtrim(number_format((float)$l['qty'], 3, '.', ''), '0'), '.') . ' × ' . $l['label'];
        return implode(', ', $out) . (count($lines) > 4 ? ' + ' . (count($lines) - 4) . ' more' : '');
    }

    /** Nightly operations reminders, one record per finding and document per business date. */
    public static function registerDailyOperationsAlerts(): int
    {
        return Database::execute(
            "INSERT IGNORE INTO daily_operation_alerts (alert_date, kind, ref_id, ref_no, location_id, days)
             SELECT CURDATE(), 'work_card_overdue', id, wo_no, unit_location_id, DATEDIFF(CURDATE(), expected_return_date)
               FROM work_orders
              WHERE status IN ('released','fabric_issued','in_progress','part_received') AND expected_return_date < CURDATE()
             UNION ALL
             SELECT CURDATE(), 'job_work_ageing', id, wo_no, unit_location_id, DATEDIFF(CURDATE(), COALESCE(first_issued_on, start_date))
               FROM work_orders
              WHERE status IN ('released','fabric_issued','in_progress','part_received') AND work_type = 'job_work'
                AND COALESCE(first_issued_on, start_date) <= CURDATE() - INTERVAL 60 DAY
             UNION ALL
             SELECT CURDATE(), IF(issue_date <= CURDATE() - INTERVAL ? DAY, 'challan_limit', 'challan_warning'),
                    id, challan_no, unit_location_id, DATEDIFF(CURDATE(), issue_date)
               FROM jobwork_challans WHERE status <> 'returned' AND issue_date <= CURDATE() - INTERVAL ? DAY
             UNION ALL
             SELECT CURDATE(), 'agreement_expiring', id, agreement_no, NULL, DATEDIFF(end_date, CURDATE())
               FROM school_agreements WHERE status = 'active' AND end_date BETWEEN CURDATE() AND CURDATE() + INTERVAL 90 DAY
             UNION ALL
             SELECT CURDATE(), 'stall_overdue', id, event_no, location_id, DATEDIFF(CURDATE(), close_date)
               FROM stall_events WHERE status IN ('open','closing') AND close_date < CURDATE()",
            [JobworkChallan::LIMIT_DAYS, JobworkChallan::WARN_DAYS]
        );
    }

    /** Shared read contract for the job health panel and any in-app reminder consumer. */
    public static function dailyOperationsAlerts(array $user, int $limit = 50): array
    {
        $kinds = [
            'work_card_overdue' => ['production.view', 'Work Card overdue', '/production/work-orders'],
            'job_work_ageing' => ['production.view', 'Job work open for 60 days or more', '/production/work-orders'],
            'challan_warning' => ['production.view', 'Job-work challan nearing 365 days', '/production/challans'],
            'challan_limit' => ['production.view', 'Job-work challan at or past 365 days', '/production/challans'],
            'agreement_expiring' => ['schools.view', 'School agreement expiring', '/schools/agreements'],
            'stall_overdue' => [['schools.view', 'stalls.manage'], 'Stall open past its close date', '/schools/stalls'],
        ];
        $kinds = array_filter($kinds, fn(array $kind) => Permission::canAny($user, (array)$kind[0]));
        if (!$kinds) return [];
        $params = array_keys($kinds);
        $where = 'kind IN (' . Database::placeholders($params) . ')';
        $locations = Scope::locations($user);
        if ($locations !== null) {
            $where .= $locations ? ' AND location_id IN (' . Database::placeholders($locations) . ')' : ' AND 1 = 0';
            array_push($params, ...$locations);
        }
        $rows = Database::fetchAll(
            "SELECT alert_date, kind, ref_id, ref_no, location_id, days, created_at FROM daily_operation_alerts
              WHERE alert_date = (SELECT DATE(MAX(last_success_at)) FROM system_job_receipts WHERE job = 'nightly')
                AND alert_date >= CURDATE() - INTERVAL 1 DAY AND $where
              ORDER BY FIELD(kind, 'challan_limit','work_card_overdue','stall_overdue','challan_warning','job_work_ageing','agreement_expiring'), ref_id
              LIMIT " . max(1, min(200, $limit)), $params
        );
        return array_map(function (array $row) use ($kinds): array {
            [, $title, $path] = $kinds[$row['kind']];
            return Cast::row($row, [], [], ['ref_id', 'location_id', 'days']) + [
                'key' => 'ops:' . $row['alert_date'] . ':' . $row['kind'] . ':' . $row['ref_id'],
                'title' => $title,
                'link' => $path . '/' . $row['ref_id'],
            ];
        }, $rows);
    }
}
