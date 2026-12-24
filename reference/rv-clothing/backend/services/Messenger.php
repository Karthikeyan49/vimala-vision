<?php
declare(strict_types=1);

/**
 * ST-03 Transactional Outbox & Multi-provider Messenger (WhatsApp Cloud API / HTTP SMS / Log).
 *
 * Contract called inside other modules' database transactions:
 *   Messenger::queue($event, $phone, $vars, $refType, $refId, $locationId)
 *     - Inserts into `message_outbox` only (no outbound HTTP inside the caller's transaction).
 *     - Never throws: catches every Throwable, logs to error_log, and returns null.
 *     - Returns null when messaging is off, the event is disabled, or $phone is not a valid
 *       10-digit Indian mobile (normalised to 91XXXXXXXXXX via Phone).
 *     - Idempotent per (event, ref_type, ref_id): queuing the same event for the same record
 *       twice returns the first outbox id without duplicating the row.
 *
 *   Messenger::flush($limit = 20)
 *     - Drains up to $limit queued (or failed with attempts < 3) outbox rows.
 *     - Providers:
 *         'log'            marks sent with provider_ref = "log" (training & local testing)
 *         'whatsapp_cloud' Meta Graph API v21.0 (template or 24-hour window text message)
 *         'sms_http'       generic HTTP SMS gateway (MSG91 / Fast2SMS / Textlocal style)
 *     - Dry-run mode: env MESSAGES_DRY_RUN=1 or `message_settings.dry_run = 1` builds and
 *       validates the provider HTTP request without sending it, marking sent with
 *       provider_ref = "dry-run".
 */
final class Messenger
{
    public const MAX_ATTEMPTS = 3;
    public const STATUSES = ['queued', 'sending', 'sent', 'failed', 'skipped', 'uncertain', 'cancelled', 'reviewed'];

    public const PROVIDERS = ['off', 'log', 'whatsapp_cloud', 'sms_http'];

    public const SMS_METHODS = ['GET', 'POST', 'POST_JSON', 'POST_FORM'];

    /**
     * Event definitions: label, description, allowed placeholders, default template,
     * default WhatsApp parameter order, and sample variables for the Preview panel.
     */
    public const EVENTS = [
        'pos_bill' => [
            'label'             => 'Counter & stall bill',
            'description'       => 'Sent to the customer or parent when a POS bill is completed.',
            'placeholders'      => ['business', 'bill_no', 'total', 'advance_used', 'items', 'customer_name', 'location', 'date'],
            'default_template'  => '{business}: bill {bill_no} for ₹{total}{advance_used}. Thank you!',
            'default_wa_params' => 'customer_name,bill_no,total,date',
            'sample_vars'       => [
                'business'      => 'RV Clothing',
                'bill_no'       => 'KS1-000142',
                'total'         => '1,250',
                'advance_used'  => ' (₹500 advance applied)',
                'items'         => '3 pcs',
                'customer_name' => 'Karthik M',
                'location'      => 'Karur Retail Shop',
                'date'          => '05 Nov 2026',
            ],
        ],
        'advance_deposit' => [
            'label'             => 'Student advance receipt',
            'description'       => 'Sent to the parent when a student advance is collected.',
            'placeholders'      => ['business', 'student', 'school', 'amount', 'balance', 'entry_no', 'date'],
            'default_template'  => '{business}: received ₹{amount} advance for {student} ({school}), receipt {entry_no} on {date}. Balance: ₹{balance}.',
            'default_wa_params' => 'student,school,amount,balance,entry_no,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'student'  => 'Arun K',
                'school'   => 'Bharani Park Matric',
                'amount'   => '1,500',
                'balance'  => '1,500',
                'entry_no' => 'ADV-00024',
                'date'     => '05 Nov 2026',
            ],
        ],
        'order_ready' => [
            'label'             => 'Order ready to collect',
            'description'       => 'Sent from the collection desk when an order is ready (brief v2 D3); logged as a contact attempt.',
            'placeholders'      => ['business', 'so_no', 'customer_name', 'location', 'balance', 'date'],
            'default_template'  => '{business}: order {so_no} for {customer_name} is ready to collect at {location}. Balance to pay: ₹{balance}.',
            'default_wa_params' => 'customer_name,so_no,location,balance',
            'sample_vars'       => [
                'business'      => 'RV Clothing',
                'so_no'         => 'SO-00142',
                'customer_name' => 'Arun K',
                'location'      => 'Karur Shop',
                'balance'       => '7,000.00',
                'date'          => '12 Nov 2026',
            ],
        ],
        'refund_approved' => [
            'label'             => 'Advance refund approved',
            'description'       => 'Sent to the parent once an approver approves a student advance refund.',
            'placeholders'      => ['business', 'student', 'amount', 'method', 'request_no'],
            'default_template'  => '{business}: refund of ₹{amount} ({method}) for {student} (ref {request_no}) has been approved.',
            'default_wa_params' => 'student,amount,method,request_no',
            'sample_vars'       => [
                'business'   => 'RV Clothing',
                'student'    => 'Mohammed Irfan',
                'amount'     => '2,000',
                'method'     => 'cash',
                'request_no' => 'APR-00009',
            ],
        ],
        'delivery_checked' => [
            'label'             => 'School delivery checked',
            'description'       => 'Sent when a school delivery is counted and verified at the school.',
            'placeholders'      => ['business', 'school', 'dispatch_no', 'received', 'short', 'checked_by'],
            'default_template'  => '{business}: delivery {dispatch_no} for {school} checked by {checked_by} — {received} received, {short} short.',
            'default_wa_params' => 'school,dispatch_no,received,short,checked_by',
            'sample_vars'       => [
                'business'    => 'RV Clothing',
                'school'      => 'Cheran Matric Hr Sec School',
                'dispatch_no' => 'DSP-00018',
                'received'    => '120 pcs',
                'short'       => '0 pcs',
                'checked_by'  => 'S. Murugan',
            ],
        ],
        'order_confirmed' => [
            'label'             => 'Order booking confirmed',
            'description'       => 'Queued when a sales order is confirmed.',
            'opt_in'            => true,
            'placeholders'      => ['business', 'so_no', 'customer_name', 'total', 'date'],
            'default_template'  => '{business}: order {so_no} for {customer_name} is confirmed. Total: ₹{total}.',
            'default_wa_params' => 'so_no,customer_name,total,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'so_no' => 'SO-00142',
                'customer_name' => 'Arun K',
                'total' => '7,000.00',
                'date' => '12 Nov 2026',
            ],
        ],
        'hostel_booking_confirmed' => [
            'label'             => 'Hostel booking confirmed',
            'description'       => 'Queued when a hostel booking is confirmed.',
            'opt_in'            => true,
            'placeholders'      => ['business', 'booking_no', 'student', 'school', 'total', 'date'],
            'default_template'  => '{business}: booking {booking_no} for {student} ({school}) is confirmed. Total: ₹{total}.',
            'default_wa_params' => 'booking_no,student,school,total,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'booking_no' => 'HB-00024',
                'student' => 'Arun K',
                'school' => 'Bharani Park Matric',
                'total' => '1,500.00',
                'date' => '12 Nov 2026',
            ],
        ],
        'dispatch_shipped' => [
            'label'             => 'Dispatch shipped',
            'description'       => 'Queued when an order is shipped.',
            'opt_in'            => true,
            'placeholders'      => ['business', 'dispatch_no', 'so_no', 'customer_name', 'carrier', 'lr_no', 'tracking', 'date'],
            'default_template'  => '{business}: dispatch {dispatch_no} for order {so_no} shipped with {carrier}. LR {lr_no}. {tracking}',
            'default_wa_params' => 'dispatch_no,so_no,customer_name,carrier,lr_no,tracking,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'dispatch_no' => 'DSP-00018',
                'so_no' => 'SO-00142',
                'customer_name' => 'Arun K',
                'carrier' => 'RV Transport',
                'lr_no' => 'LR-134',
                'tracking' => 'Tracking RV142',
                'date' => '12 Nov 2026',
            ],
        ],
        'payment_received' => [
            'label'             => 'Payment receipt',
            'description'       => 'Queued when a customer payment is recorded.',
            'opt_in'            => true,
            'placeholders'      => ['business', 'payment_no', 'so_no', 'invoice_no', 'customer_name', 'amount', 'balance', 'date'],
            'default_template'  => '{business}: received ₹{amount}, receipt {payment_no}. Balance: ₹{balance}.',
            'default_wa_params' => 'payment_no,so_no,invoice_no,customer_name,amount,balance,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'payment_no' => 'RCP-00241',
                'so_no' => 'SO-00142',
                'invoice_no' => 'INV-00052',
                'customer_name' => 'Arun K',
                'amount' => '1,500.00',
                'balance' => '5,500.00',
                'date' => '12 Nov 2026',
            ],
        ],
        'voucher_issued' => [
            'label'             => 'Credit voucher issued',
            'description'       => 'Queued when a customer credit voucher is issued.',
            'opt_in'            => true,
            'placeholders'      => ['business', 'voucher_code', 'customer_name', 'amount', 'expires_on', 'date'],
            'default_template'  => '{business}: credit voucher {voucher_code} for ₹{amount} expires on {expires_on}.',
            'default_wa_params' => 'voucher_code,customer_name,amount,expires_on,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'voucher_code' => 'VCH-00042',
                'customer_name' => 'Arun K',
                'amount' => '500.00',
                'expires_on' => '12 Dec 2026',
                'date' => '12 Nov 2026',
            ],
        ],
        'return_issued' => [
            'label'             => 'Sales return or credit note',
            'description'       => 'Queued when a customer return or credit note is recorded.',
            'opt_in'            => true,
            'placeholders'      => ['business', 'return_no', 'credit_note_no', 'so_no', 'customer_name', 'amount', 'date'],
            'default_template'  => '{business}: return {return_no} was recorded for ₹{amount}. Credit note: {credit_note_no}.',
            'default_wa_params' => 'return_no,credit_note_no,so_no,customer_name,amount,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'return_no' => 'SR-00015',
                'credit_note_no' => 'CN-00015',
                'so_no' => 'SO-00142',
                'customer_name' => 'Arun K',
                'amount' => '500.00',
                'date' => '12 Nov 2026',
            ],
        ],
        'payment_overdue' => [
            'label'             => 'Overdue payment reminder',
            'description'       => 'Queued for an overdue customer payment.',
            'opt_in'            => true,
            'placeholders'      => ['business', 'invoice_no', 'customer_name', 'balance', 'due_date', 'date'],
            'default_template'  => '{business}: invoice {invoice_no} has a balance of ₹{balance}, due {due_date}.',
            'default_wa_params' => 'invoice_no,customer_name,balance,due_date,date',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'invoice_no' => 'INV-00052',
                'customer_name' => 'Arun K',
                'balance' => '5,500.00',
                'due_date' => '12 Nov 2026',
                'date' => '19 Nov 2026',
            ],
        ],
        'campaign' => [
            'internal'          => true,
            'label'             => 'Marketing campaign',
            'description'       => 'Promotional campaign message sent from TM-11 Campaigns.',
            'placeholders'      => ['business', 'name', 'person_name', 'student_name', 'school', 'class', 'season'],
            'default_template'  => 'Dear {name}, {school} {class} uniform sets for {season} are ready at {business}!',
            'default_wa_params' => 'name,school,class,season',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'name'     => 'Aarav Kumar',
                'school'   => 'Bharani Park Matric',
                'class'    => '6',
                'season'   => '2026-27',
            ],
        ],
        'test' => [
            'internal'          => true,
            'label'             => 'Test message',
            'description'       => 'Manual test triggered from Settings → Messages.',
            'placeholders'      => ['business', 'text'],
            'default_template'  => '{business}: {text}',
            'default_wa_params' => 'business,text',
            'sample_vars'       => [
                'business' => 'RV Clothing',
                'text'     => 'Test message from RV Clothing ERP.',
            ],
        ],
    ];

    /**
     * Queue an outbound message inside the caller's database transaction.
     * Never throws; returns the outbox id, or null when off / disabled / invalid phone.
     */
    public static function queue(
        string $event,
        ?string $phone,
        array $vars,
        string $refType,
        int $refId,
        ?int $locationId = null
    ): ?int {
        return self::queueOutcome($event, $phone, $vars, $refType, $refId, $locationId)['id'];
    }

    /** Queue a lifecycle event or an explicit resend. The outbox id is present for queued/duplicate outcomes. */
    public static function queueOutcome(
        string $event,
        ?string $phone,
        array $vars,
        string $refType,
        int $refId,
        ?int $locationId = null,
        bool $resend = false
    ): array {
        try {
            $refType = trim($refType);
            if (!isset(self::EVENTS[$event]) || $refType === '' || strlen($refType) > 40 || $refId <= 0) {
                return ['status' => 'invalid_event', 'id' => null];
            }
            $toPhone = self::normaliseTo($phone);
            if ($toPhone === null) {
                return ['status' => 'invalid_phone', 'id' => null];
            }

            if (!self::hasConsent($event, $toPhone)) {
                return ['status' => 'opted_out', 'id' => null];
            }

            $settings = self::rawSettings();
            $provider = (string)($settings['provider'] ?? 'off');
            if ($provider === 'off' || !in_array($provider, self::PROVIDERS, true)) {
                return ['status' => 'disabled', 'id' => null];
            }

            $evCfg = $settings['events'][$event] ?? self::defaultEventConfig($event);
            if ($event !== 'test' && empty($evCfg['enabled'])) {
                return ['status' => 'disabled', 'id' => null];
            }

            $key = $resend ? date('Y-m-d') . ':' . $toPhone : '';
            // An unsettled send needs a definite outcome before the operator can queue a replacement.
            if ($resend) {
                $pending = Database::fetch(
                    "SELECT id, status FROM message_outbox
                      WHERE event = ? AND ref_type = ? AND ref_id = ? AND to_phone = ?
                        AND (status IN ('queued','sending','uncertain') OR (status = 'failed' AND attempts < ?)
                          OR DATE(created_at) = CURDATE() OR DATE(sent_at) = CURDATE())
                      ORDER BY status = 'uncertain' DESC, id DESC LIMIT 1",
                    [$event, $refType, $refId, $toPhone, self::MAX_ATTEMPTS]
                );
                if ($pending !== null) {
                    return ['status' => $pending['status'] === 'uncertain' ? 'uncertain' : 'duplicate', 'id' => (int)$pending['id']];
                }
            }
            $existing = Database::value(
                'SELECT id FROM message_outbox WHERE event = ? AND ref_type = ? AND ref_id = ? AND dedupe_key = ?',
                [$event, $refType, $refId, $key]
            );
            if ($existing !== null) {
                return ['status' => 'duplicate', 'id' => (int)$existing];
            }

            $vars = self::prepareVars($event, $vars);
            $body = self::render($event, (string)($evCfg['template'] ?? self::EVENTS[$event]['default_template']), $vars);
            $tplName = trim((string)($evCfg['wa_template_name'] ?? ''));

            $inserted = Database::execute(
                "INSERT IGNORE INTO message_outbox
                    (event, channel, to_phone, body, template_name, vars, ref_type, ref_id, location_id, dedupe_key)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    $event,
                    $provider,
                    $toPhone,
                    $body,
                    $tplName !== '' ? $tplName : null,
                    json_encode($vars, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    $refType,
                    $refId,
                    $locationId,
                    $key,
                ]
            );

            if ($inserted) return ['status' => 'queued', 'id' => Database::lastInsertId()];
            // A locking read sees a concurrent winner even in an older transaction snapshot.
            $id = Database::value(
                'SELECT id FROM message_outbox WHERE event = ? AND ref_type = ? AND ref_id = ? AND dedupe_key = ? FOR UPDATE',
                [$event, $refType, $refId, $key]
            );
            return ['status' => $id === null ? 'error' : 'duplicate', 'id' => $id === null ? null : (int)$id];
        } catch (Throwable $e) {
            error_log('[Messenger::queue] ' . $e->getMessage());
            return ['status' => 'error', 'id' => null];
        }
    }

    private static function hasConsent(string $event, string $phone): bool
    {
        if ($event === 'test') return true;
        $prefs = Database::fetch('SELECT service_opt_in, marketing_opt_in FROM contact_prefs WHERE phone = ?', [$phone]);
        return $event === 'campaign' ? (int)($prefs['marketing_opt_in'] ?? 0) === 1 : (int)($prefs['service_opt_in'] ?? 1) === 1;
    }

    /**
     * Send up to $limit pending messages. Only count outcomes owned by this worker.
     *
     * @return array{sent: int, failed: int}
     */
    public static function flush(int $limit = 20): array
    {
        self::recoverExpiredClaims();
        $limit = max(1, min(200, $limit));
        $counts = ['sent' => 0, 'failed' => 0];
        $rows = Database::fetchAll(
            "SELECT id FROM message_outbox
              WHERE status = 'queued' OR (status = 'failed' AND attempts < ?)
              ORDER BY id ASC LIMIT " . $limit,
            [self::MAX_ATTEMPTS]
        );
        foreach ($rows as $row) {
            $result = self::deliver((int)$row['id'], false, true);
            $status = $result['status'] ?? '';
            if (isset($counts[$status])) $counts[$status]++;
        }
        return $counts;
    }

    /** Attempt delivery once, or return the standing status if another worker owns the row. */
    public static function sendRow(int $id, bool $manual = false): array
    {
        self::recoverExpiredClaims($id);
        $updated = self::deliver($id, $manual);
        if ($updated !== null) return $updated;

        $row = self::readOutbox($id);
        if ($manual) {
            throw AppException::invalidState(match ($row['status']) {
                'sent' => 'This message was already sent.',
                'uncertain' => 'Review the provider outcome before retrying this message.',
                'cancelled' => 'This message was cancelled.',
                default => 'This message is already being processed. Refresh the outbox.',
            });
        }
        return self::formatOutboxRow($row);
    }

    private static function deliver(int $id, bool $manual, bool $bounded = false): ?array
    {
        $token = bin2hex(random_bytes(16));
        $eligible = match (true) {
            $manual => "status IN ('queued','failed','skipped','reviewed')",
            $bounded => "(status = 'queued' OR (status = 'failed' AND attempts < " . self::MAX_ATTEMPTS . '))',
            default => "status IN ('queued','failed')",
        };
        $claimed = Database::execute(
            "UPDATE message_outbox
                SET status = 'sending', claim_token = ?, lease_until = NOW() + INTERVAL 60 SECOND,
                    submission_started_at = NULL, delivery_key = COALESCE(delivery_key, ?)
              WHERE id = ? AND $eligible",
            [$token, $token, $id]
        );
        if (!$claimed) return null;

        $row = self::readOutbox($id);
        $settings = self::rawSettings();
        $provider = $settings['provider'];
        $event = (string)$row['event'];
        $phone = $row['to_phone'];
        if ($provider === 'off') {
            return self::settle($id, $token, 'skipped', $row['channel'], null, 'Messaging is switched off');
        }
        if (isset(self::EVENTS[$event]) && !in_array($event, ['test', 'campaign'], true) && empty($settings['events'][$event]['enabled'])) {
            return self::settle($id, $token, 'skipped', $row['channel'], null, 'Message event is switched off');
        }
        if ($provider === 'log') {
            return self::hasConsent($event, $phone)
                ? self::settle($id, $token, 'sent', $provider, 'log', null, true)
                : self::settle($id, $token, 'skipped', $provider, null, self::consentError($event));
        }

        // Respect the campaign's chosen channel when both / selected gateway is configured.
        $effectiveProvider = $provider;
        if ($event === 'campaign' && in_array($row['channel'], ['whatsapp_cloud', 'sms_http'], true)) {
            $effectiveProvider = (string)$row['channel'];
        }
        $reqSettings = $effectiveProvider === $provider ? $settings : (['provider' => $effectiveProvider] + $settings);

        $req = self::buildRequest($reqSettings, $event, $phone, $row['body'], $row['vars'], $row['template_name']);
        if (!self::hasConsent($event, $phone)) {
            return self::settle($id, $token, 'skipped', $effectiveProvider, null, self::consentError($event));
        }
        if (!empty($req['config_error'])) {
            return self::settle($id, $token, 'failed', $effectiveProvider, null, $req['config_error'], true);
        }
        if (self::isDryRun($settings)) {
            return self::settle($id, $token, 'sent', $effectiveProvider, 'dry-run', null, true);
        }

        if ($effectiveProvider === 'sms_http' && $settings['sms_idempotency_header'] !== '') {
            $req['headers'][$settings['sms_idempotency_header']] = $row['delivery_key'];
        }
        // Record the submission boundary before provider I/O. An expired claim past this
        // point is uncertain even when the provider supports idempotency.
        $started = Database::execute(
            "UPDATE message_outbox
                SET submission_started_at = NOW(), channel = ?
              WHERE id = ? AND status = 'sending' AND claim_token = ? AND lease_until > NOW()",
            [$effectiveProvider, $id, $token]
        );
        if (!$started) return null;
        try {
            $http = self::executeHttp($req, $effectiveProvider);
        } catch (Throwable $e) {
            error_log('[Messenger::deliver] ' . $e->getMessage());
            return self::settle($id, $token, 'uncertain', $effectiveProvider, null, 'Could not confirm the provider outcome.', true);
        }
        $status = $http['ok'] ? 'sent' : (!empty($http['uncertain']) ? 'uncertain' : 'failed');
        return self::settle($id, $token, $status, $effectiveProvider, $http['provider_ref'], $http['error'], true);
    }

    private static function consentError(string $event): string
    {
        return $event === 'campaign' ? 'No current marketing consent' : 'Recipient opted out of service messages';
    }

    private static function readOutbox(int $id): array
    {
        $row = self::formatOutboxRow(Database::fetch('SELECT * FROM message_outbox WHERE id = ?', [$id]), true);
        if ($row === null) throw AppException::notFound('Message');
        return $row;
    }

    private static function recoverExpiredClaims(?int $id = null): void
    {
        $where = $id === null ? '' : ' AND id = ?';
        $rows = Database::fetchAll(
            "SELECT id, claim_token, submission_started_at, channel FROM message_outbox
              WHERE status = 'sending' AND lease_until <= NOW()$where ORDER BY id LIMIT 200",
            $id === null ? [] : [$id]
        );
        foreach ($rows as $row) {
            $submitted = $row['submission_started_at'] !== null;
            self::settle((int)$row['id'], $row['claim_token'], $submitted ? 'uncertain' : 'queued', $row['channel'], null,
                $submitted ? 'Sender stopped after starting submission. Verify with the provider before retrying.' : null, $submitted, true);
        }
    }

    private static function settle(
        int $id, string $token, string $status, string $channel, ?string $ref, ?string $error,
        bool $attempted = false, bool $expired = false
    ): ?array {
        return Database::transaction(function () use ($id, $token, $status, $channel, $ref, $error, $attempted, $expired) {
            $lease = $expired ? 'AND lease_until <= NOW()' : 'AND lease_until > NOW()';
            $updated = Database::execute(
                "UPDATE message_outbox
                    SET status = ?, channel = ?, provider_ref = ?, error = ?, attempts = attempts + ?,
                        sent_at = IF(? = 'sent', NOW(), NULL), claim_token = NULL, lease_until = NULL, submission_started_at = NULL
                  WHERE id = ? AND status = 'sending' AND claim_token = ? $lease",
                [$status, $channel, $ref === null ? null : mb_substr($ref, 0, 190),
                 $error === null ? null : mb_substr($error, 0, 500), (int)$attempted, $status, $id, $token]
            );
            if (!$updated) return null;
            self::syncContactAttempt($id, $status, $channel, $ref);
            return self::formatOutboxRow(self::readOutbox($id));
        });
    }

    public static function cancel(int $id): array
    {
        return Database::transaction(function () use ($id) {
            $row = self::readOutbox($id);
            $updated = Database::execute(
                "UPDATE message_outbox SET status = 'cancelled', error = 'Cancelled by operator'
                  WHERE id = ? AND status IN ('queued','failed','skipped','reviewed')", [$id]
            );
            if (!$updated) throw AppException::invalidState('Only messages awaiting delivery or retry can be cancelled.');
            self::syncContactAttempt($id, 'cancelled', $row['channel']);
            return self::formatOutboxRow(self::readOutbox($id));
        });
    }

    public static function resolveUncertain(int $id, bool $accepted, ?string $providerRef): array
    {
        self::recoverExpiredClaims($id);
        return Database::transaction(function () use ($id, $accepted, $providerRef) {
            $row = self::readOutbox($id);
            $status = $accepted ? 'sent' : 'reviewed';
            $updated = Database::execute(
                "UPDATE message_outbox SET status = ?, provider_ref = ?, error = ?, sent_at = IF(? = 'sent', NOW(), NULL)
                  WHERE id = ? AND status = 'uncertain'",
                [$status, $accepted ? $providerRef : null, $accepted ? null : 'Provider confirmed the message was not accepted', $status, $id]
            );
            if (!$updated) throw AppException::invalidState('Only uncertain messages can be reviewed.');
            self::syncContactAttempt($id, $status, $row['channel'], $providerRef);
            return self::formatOutboxRow(self::readOutbox($id));
        });
    }

    private static function syncContactAttempt(int $id, string $status, string $channel, ?string $ref = null): void
    {
        $result = match ($status) {
            'sent' => $channel === 'log' || $ref === 'dry-run' ? 'message_simulated' : 'message_sent',
            'reviewed' => 'message_failed',
            default => 'message_' . $status,
        };
        $note = match ($result) {
            'message_sent' => 'Ready message sent',
            'message_simulated' => 'Ready message simulated',
            'message_skipped' => 'Ready message skipped by sender',
            'message_failed' => 'Ready message delivery failed',
            'message_uncertain' => 'Ready message awaiting provider review',
            'message_cancelled' => 'Ready message cancelled',
            default => 'Ready message queued',
        };
        Database::execute('UPDATE contact_attempts SET result = ?, channel = ?, note = ? WHERE message_outbox_id = ?',
            [$result, $channel === 'sms_http' ? 'sms' : 'whatsapp', $note, $id]);
    }

    /**
     * Build a preview of the rendered body and outbound HTTP request (with secrets masked).
     */
    public static function preview(string $event, ?array $vars = null, ?string $toPhone = null): array
    {
        if (!isset(self::EVENTS[$event])) {
            throw AppException::validation(['event' => 'Unknown message event']);
        }
        $settings = self::rawSettings();
        $provider = (string)($settings['provider'] ?? 'off');
        $evCfg = $settings['events'][$event] ?? self::defaultEventConfig($event);

        $useVars = $vars !== null ? $vars : self::EVENTS[$event]['sample_vars'];
        $useVars = self::prepareVars($event, $useVars);

        $to = $toPhone !== null && trim($toPhone) !== ''
            ? (self::normaliseTo($toPhone) ?? '919876543210')
            : '919876543210';

        $body = self::render($event, (string)($evCfg['template'] ?? self::EVENTS[$event]['default_template']), $useVars);
        $tplName = trim((string)($evCfg['wa_template_name'] ?? ''));

        $req = self::buildRequest(
            $settings,
            $event,
            $to,
            $body,
            $useVars,
            $tplName !== '' ? $tplName : null,
            true
        );

        return [
            'event'         => $event,
            'provider'      => $provider,
            'to_phone'      => $to,
            'body'          => $body,
            'rendered_body' => $body,
            'template_name' => $tplName !== '' ? $tplName : null,
            'request'       => [
                'method'  => $req['method'],
                'url'     => $req['url'],
                'headers' => $req['headers'],
                'body'    => $req['body'],
                'json'    => $req['json'],
            ],
            'method'        => $req['method'],
            'url'           => $req['url'],
            'headers'       => $req['headers'],
            'json_body'     => $req['body'],
        ];
    }

    /**
     * Build the provider HTTP request for `whatsapp_cloud` or `sms_http`.
     * When $maskSecrets is true, tokens/keys are replaced with `••••<last4>` so secrets never leave the server.
     */
    public static function buildRequest(
        array $settings,
        string $event,
        string $toPhone,
        string $body,
        array $vars,
        ?string $templateName = null,
        bool $maskSecrets = false
    ): array {
        $provider = (string)($settings['provider'] ?? 'off');
        $evCfg = $settings['events'][$event] ?? self::defaultEventConfig($event);

        if ($provider === 'whatsapp_cloud') {
            $phoneId = trim((string)($settings['wa_phone_number_id'] ?? ''));
            $hint = (string)($settings['wa_access_token_hint'] ?? '');
            $token = $maskSecrets
                ? ('••••' . $hint)
                : (self::open($settings['wa_access_token_enc'] ?? null) ?? '');

            $urlPhoneId = $phoneId !== '' ? rawurlencode($phoneId) : '{phone_number_id}';
            $url = "https://graph.facebook.com/v21.0/{$urlPhoneId}/messages";
            $headers = [
                'Authorization' => 'Bearer ' . $token,
                'Content-Type'  => 'application/json',
            ];

            $tpl = $templateName !== null ? trim($templateName) : trim((string)($evCfg['wa_template_name'] ?? ''));
            if ($tpl !== '') {
                $lang = trim((string)($evCfg['wa_language'] ?? 'en')) ?: 'en';
                $rawOrder = trim((string)($evCfg['wa_params'] ?? ''));
                if ($event === 'campaign' && !empty($vars['_wa_params']) && is_string($vars['_wa_params'])) {
                    $rawOrder = trim($vars['_wa_params']);
                }
                if ($rawOrder === '') {
                    $rawOrder = self::EVENTS[$event]['default_wa_params'] ?? '';
                }
                $paramNames = array_values(array_filter(array_map('trim', explode(',', $rawOrder))));
                $parameters = array_map(fn(string $k) => [
                    'type' => 'text',
                    'text' => (string)($vars[$k] ?? ''),
                ], $paramNames);

                $payload = [
                    'messaging_product' => 'whatsapp',
                    'to'                => $toPhone,
                    'type'              => 'template',
                    'template'          => [
                        'name'       => $tpl,
                        'language'   => ['code' => $lang],
                        'components' => [
                            [
                                'type'       => 'body',
                                'parameters' => $parameters,
                            ],
                        ],
                    ],
                ];
            } else {
                $payload = [
                    'messaging_product' => 'whatsapp',
                    'to'                => $toPhone,
                    'type'              => 'text',
                    'text'              => [
                        'preview_url' => false,
                        'body'        => $body,
                    ],
                ];
            }

            $configError = null;
            if (!$maskSecrets) {
                if ($phoneId === '') {
                    $configError = 'WhatsApp phone_number_id is required';
                } elseif ($token === '') {
                    $configError = 'WhatsApp access token is required';
                }
            }

            $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            return [
                'method'       => 'POST',
                'url'          => $url,
                'headers'      => $headers,
                'body'         => $payload,
                'raw_body'     => $json,
                'json'         => $json,
                'config_error' => $configError,
            ];
        }

        if ($provider === 'sms_http') {
            $urlTpl = trim((string)($settings['sms_url_template'] ?? ''));
            $smsMethod = strtoupper(trim((string)($settings['sms_http_method'] ?? 'GET')));
            $headerName = trim((string)($settings['sms_api_key_header'] ?? ''));
            $sender = trim((string)($settings['sms_sender_id'] ?? 'RVCLTH'));
            $hint = (string)($settings['sms_api_key_hint'] ?? '');
            $apiKey = $maskSecrets
                ? ('••••' . $hint)
                : (self::open($settings['sms_api_key_enc'] ?? null) ?? '');

            $keySub = $maskSecrets ? $apiKey : rawurlencode($apiKey);
            $url = strtr($urlTpl, [
                '{to}'      => rawurlencode($toPhone),
                '{message}' => rawurlencode($body),
                '{sender}'  => rawurlencode($sender),
                '{key}'     => $keySub,
                '{api_key}' => $keySub,
            ]);

            $headers = [];
            if ($headerName !== '' && ($apiKey !== '' || $maskSecrets)) {
                $headers[$headerName] = $apiKey;
            }
            if ($maskSecrets && !empty($settings['sms_idempotency_header'])) {
                $headers[$settings['sms_idempotency_header']] = '{delivery_key}';
            }

            if ($smsMethod === 'GET') {
                $httpMethod = 'GET';
                $payload = null;
                $rawBody = null;
                $json = null;
            } elseif ($smsMethod === 'POST_FORM') {
                $httpMethod = 'POST';
                $headers['Content-Type'] = 'application/x-www-form-urlencoded';
                $payload = [
                    'to'      => $toPhone,
                    'message' => $body,
                    'sender'  => $sender,
                ];
                $rawBody = http_build_query($payload);
                $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            } else {
                $httpMethod = 'POST';
                $headers['Content-Type'] = 'application/json';
                $payload = [
                    'to'      => $toPhone,
                    'message' => $body,
                    'sender'  => $sender,
                ];
                $rawBody = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                $json = $rawBody;
            }

            $configError = (!$maskSecrets && $urlTpl === '') ? 'SMS gateway URL template is required' : null;
            return [
                'method'       => $httpMethod,
                'url'          => $url,
                'headers'      => $headers,
                'body'         => $payload,
                'raw_body'     => $rawBody,
                'json'         => $json,
                'config_error' => $configError,
            ];
        }

        // 'log' or 'off'
        $payload = [
            'provider' => $provider,
            'to'       => $toPhone,
            'body'     => $body,
        ];
        $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        return [
            'method'       => 'NONE',
            'url'          => '',
            'headers'      => [],
            'body'         => $payload,
            'raw_body'     => $json,
            'json'         => $json,
            'config_error' => null,
        ];
    }

    /**
     * Execute the outbound HTTP request via curl (10 s timeout).
     *
     * @return array{ok: bool, provider_ref: ?string, error: ?string, uncertain?: bool}
     */
    private static function executeHttp(array $req, string $provider): array
    {
        if (!function_exists('curl_init')) {
            return ['ok' => false, 'provider_ref' => null, 'error' => 'cURL extension is not available'];
        }

        $ch = curl_init((string)$req['url']);
        $headerLines = [];
        foreach ($req['headers'] ?? [] as $k => $v) {
            $headerLines[] = "$k: $v";
        }

        $opts = [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT        => 10,
            CURLOPT_HTTPHEADER     => $headerLines,
        ];
        if (($req['method'] ?? 'GET') === 'POST') {
            $opts[CURLOPT_POST] = true;
            $opts[CURLOPT_POSTFIELDS] = (string)($req['raw_body'] ?? '');
        }
        curl_setopt_array($ch, $opts);

        $raw = curl_exec($ch);
        $curlErr = curl_error($ch);
        $curlCode = curl_errno($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);

        if ($raw === false || $status === 0) {
            return [
                'ok'           => false,
                'provider_ref' => null,
                'uncertain'    => !in_array($curlCode, [CURLE_UNSUPPORTED_PROTOCOL, CURLE_URL_MALFORMAT,
                    CURLE_COULDNT_RESOLVE_PROXY, CURLE_COULDNT_RESOLVE_HOST, CURLE_COULDNT_CONNECT], true),
                'error'        => $curlErr !== '' ? $curlErr : 'Could not connect to messaging gateway',
            ];
        }

        $json = is_string($raw) ? json_decode($raw, true) : null;
        if ($status < 200 || $status >= 300) {
            $errMsg = is_array($json)
                ? (string)($json['error']['message'] ?? (is_string($json['error'] ?? null) ? $json['error'] : ($json['message'] ?? "HTTP $status")))
                : "HTTP $status: " . trim((string)$raw);
            return [
                'ok'           => false,
                'provider_ref' => null,
                'uncertain'    => $status < 400 || $status === 408 || $status >= 500,
                'error'        => $errMsg !== '' ? $errMsg : "HTTP $status",
            ];
        }

        // Check for provider error bodies even on 200 OK (common in SMS HTTP gateways)
        if (is_array($json)) {
            if (!empty($json['error'])) {
                $errMsg = is_array($json['error'])
                    ? (string)($json['error']['message'] ?? json_encode($json['error']))
                    : (string)$json['error'];
                return ['ok' => false, 'provider_ref' => null, 'error' => $errMsg];
            }
            if (in_array(strtolower((string)($json['status'] ?? '')), ['error', 'failed', 'failure'], true)
                || in_array(strtolower((string)($json['type'] ?? '')), ['error', 'failed'], true)
                || (isset($json['return']) && $json['return'] === false)
            ) {
                $errMsg = (string)($json['message'] ?? $json['reason'] ?? 'Gateway reported an error');
                return ['ok' => false, 'provider_ref' => null, 'error' => $errMsg];
            }
        }

        if ($provider === 'whatsapp_cloud' && empty($json['messages'][0]['id'])) {
            return ['ok' => false, 'provider_ref' => null, 'error' => 'WhatsApp returned no message reference.', 'uncertain' => true];
        }
        $ref = $provider;
        if (is_array($json)) {
            $ref = (string)($json['messages'][0]['id'] ?? $json['request_id'] ?? $json['message_id'] ?? $json['id'] ?? $provider);
        } elseif (is_string($raw) && trim($raw) !== '' && strlen(trim($raw)) <= 80) {
            $ref = trim($raw);
        }

        return ['ok' => true, 'provider_ref' => $ref, 'error' => null];
    }

    /**
     * Render an event template with `{placeholder}` substitution.
     */
    public static function render(string $event, string $template, array $vars): string
    {
        $vars = self::prepareVars($event, $vars);
        return (string)preg_replace_callback('/\{([A-Za-z0-9_]+)\}/', function (array $m) use ($vars): string {
            $key = $m[1];
            if (!array_key_exists($key, $vars) || $vars[$key] === null) {
                return '';
            }
            return (string)$vars[$key];
        }, $template);
    }

    /**
     * Fill defaults for `business` and normalise optional `advance_used` on `pos_bill`.
     */
    public static function prepareVars(string $event, array $vars): array
    {
        if (!isset($vars['business']) || trim((string)$vars['business']) === '') {
            try {
                $vars['business'] = Settings::get('business_name', 'RV Clothing') ?? 'RV Clothing';
            } catch (Throwable $e) {
                $vars['business'] = 'RV Clothing';
            }
        }
        if ($event === 'pos_bill') {
            $adv = $vars['advance_used'] ?? '';
            if ($adv === null || $adv === 0 || $adv === 0.0 || $adv === '0' || $adv === '0.00') {
                $vars['advance_used'] = '';
            } elseif (is_int($adv) || is_float($adv) || (is_string($adv) && is_numeric($adv) && (float)$adv > 0)) {
                $vars['advance_used'] = ' (₹' . $adv . ' from advance)';
            }
        }
        foreach (self::EVENTS[$event]['placeholders'] ?? [] as $p) {
            if (!array_key_exists($p, $vars) || $vars[$p] === null) {
                $vars[$p] = '';
            }
        }
        return $vars;
    }

    /**
     * Normalise an Indian mobile number to `91XXXXXXXXXX`, or return null if invalid.
     */
    public static function normaliseTo(?string $phone): ?string
    {
        if ($phone === null) return null;
        $trimmed = trim($phone);
        if ($trimmed === '' || !Phone::isValid($trimmed)) {
            return null;
        }
        return '91' . Phone::normalise($trimmed);
    }

    /**
     * Whether outbound messages for real providers should stop at building the request
     * and mark `provider_ref = "dry-run"`.
     * Enabled by env `MESSAGES_DRY_RUN=1` or `message_settings.dry_run = 1`.
     */
    public static function isDryRun(?array $settings = null): bool
    {
        $envVal = getenv('MESSAGES_DRY_RUN');
        if ($envVal !== false && in_array(strtolower(trim((string)$envVal)), ['1', 'true', 'yes', 'on'], true)) {
            return true;
        }
        if (function_exists('env_value')) {
            $ev = env_value('MESSAGES_DRY_RUN', '');
            if ($ev !== null && in_array(strtolower(trim($ev)), ['1', 'true', 'yes', 'on'], true)) {
                return true;
            }
        }
        $s = $settings ?? self::rawSettings();
        return !empty($s['dry_run']);
    }

    // ─── Encryption (AES-256-GCM keyed from JWT_SECRET, matching AiClient) ───

    private static function cipherKey(): ?string
    {
        $s = defined('JWT_SECRET') ? (string)JWT_SECRET : '';
        return strlen($s) >= 16 ? hash('sha256', 'rv-msg-keys|' . $s, true) : null;
    }

    public static function seal(string $plain): string
    {
        $k = self::cipherKey();
        if ($k === null) throw new RuntimeException('no server secret');
        $iv = random_bytes(12);
        $ct = openssl_encrypt($plain, 'aes-256-gcm', $k, OPENSSL_RAW_DATA, $iv, $tag);
        if ($ct === false) throw new RuntimeException('could not encrypt secret');
        return base64_encode($iv . $tag . $ct);
    }

    public static function open(?string $sealed): ?string
    {
        if ($sealed === null || $sealed === '') return null;
        $k = self::cipherKey();
        $raw = base64_decode($sealed, true);
        if ($k === null || $raw === false || strlen($raw) < 29) return null;
        $p = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', $k, OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16));
        return $p === false ? null : $p;
    }

    // ─── Settings persistence ────────────────────────────────────────────

    public static function defaultEventConfig(string $event): array
    {
        $meta = self::EVENTS[$event] ?? self::EVENTS['test'];
        return [
            'enabled'          => empty($meta['opt_in']),
            'template'         => $meta['default_template'],
            'wa_template_name' => '',
            'wa_language'      => 'en',
            'wa_params'        => $meta['default_wa_params'],
        ];
    }

    public static function defaultEventsMap(): array
    {
        $out = [];
        foreach (array_keys(self::EVENTS) as $ev) {
            $out[$ev] = self::defaultEventConfig($ev);
        }
        return $out;
    }

    public static function outboxEvents(): array
    {
        return array_map(fn($meta) => $meta['label'], self::EVENTS) + ['campaign' => 'Marketing campaign'];
    }

    /**
     * Full settings row (including `_enc` columns for internal server use only).
     */
    public static function rawSettings(): array
    {
        $row = Database::fetch('SELECT * FROM message_settings WHERE id = 1');
        if (!$row) {
            Database::execute("INSERT IGNORE INTO message_settings (id, provider, dry_run, sms_sender_id) VALUES (1, 'off', 0, 'RVCLTH')");
            $row = Database::fetch('SELECT * FROM message_settings WHERE id = 1') ?: [];
        }

        $savedEvents = isset($row['events']) && is_string($row['events'])
            ? (json_decode($row['events'], true) ?: [])
            : (is_array($row['events'] ?? null) ? $row['events'] : []);

        $events = [];
        foreach (self::EVENTS as $ev => $meta) {
            $cur = is_array($savedEvents[$ev] ?? null) ? $savedEvents[$ev] : [];
            $events[$ev] = [
                'enabled'          => array_key_exists('enabled', $cur) ? (bool)$cur['enabled'] : empty($meta['opt_in']),
                'template'         => isset($cur['template']) && trim((string)$cur['template']) !== ''
                    ? (string)$cur['template']
                    : $meta['default_template'],
                'wa_template_name' => trim((string)($cur['wa_template_name'] ?? $cur['template_name'] ?? '')),
                'wa_language'      => trim((string)($cur['wa_language'] ?? $cur['language'] ?? 'en')) ?: 'en',
                'wa_params'        => trim((string)($cur['wa_params'] ?? $cur['param_order'] ?? $meta['default_wa_params'])),
            ];
        }

        return [
            // The stored edit version (migration 022): the settings screen sends it back with a save (EditVersion::claim).
            'version'              => max(1, (int)($row['version'] ?? 1)),
            'provider'             => (string)($row['provider'] ?? 'off'),
            'dry_run'              => (bool)(int)($row['dry_run'] ?? 0),
            'wa_phone_number_id'   => (string)($row['wa_phone_number_id'] ?? ''),
            'wa_access_token_enc'  => $row['wa_access_token_enc'] ?? null,
            'wa_access_token_hint' => (string)($row['wa_access_token_hint'] ?? ''),
            'sms_url_template'     => (string)($row['sms_url_template'] ?? ''),
            'sms_http_method'      => (string)($row['sms_http_method'] ?? 'GET'),
            'sms_api_key_header'   => (string)($row['sms_api_key_header'] ?? ''),
            'sms_api_key_enc'      => $row['sms_api_key_enc'] ?? null,
            'sms_api_key_hint'     => (string)($row['sms_api_key_hint'] ?? ''),
            'sms_sender_id'        => (string)($row['sms_sender_id'] ?? 'RVCLTH'),
            'sms_idempotency_header' => (string)($row['sms_idempotency_header'] ?? ''),
            'events'               => $events,
        ];
    }

    /**
     * Settings safe to return to the browser: never includes `_enc` or full secrets,
     * only the last-4 character hints.
     */
    public static function publicSettings(): array
    {
        $raw = self::rawSettings();
        $waSet = !empty($raw['wa_access_token_enc']) && self::open((string)$raw['wa_access_token_enc']) !== null;
        $smsSet = !empty($raw['sms_api_key_enc']) && self::open((string)$raw['sms_api_key_enc']) !== null;

        $eventsOut = [];
        foreach (self::EVENTS as $ev => $meta) {
            $cfg = $raw['events'][$ev] ?? self::defaultEventConfig($ev);
            $eventsOut[$ev] = [
                'event'            => $ev,
                'label'            => $meta['label'],
                'description'      => $meta['description'],
                'configurable'     => empty($meta['internal']),
                'previewable'      => empty($meta['internal']),
                'enabled'          => (bool)$cfg['enabled'],
                'template'         => (string)$cfg['template'],
                'wa_template_name' => (string)$cfg['wa_template_name'],
                'template_name'    => (string)$cfg['wa_template_name'],
                'wa_language'      => (string)$cfg['wa_language'],
                'language'         => (string)$cfg['wa_language'],
                'wa_params'        => (string)$cfg['wa_params'],
                'param_order'      => (string)$cfg['wa_params'],
                'placeholders'     => $meta['placeholders'],
                'sample_vars'      => $meta['sample_vars'],
            ];
        }

        return [
            'version'              => (int)($raw['version'] ?? 1),
            'provider'             => $raw['provider'],
            'dry_run'              => $raw['dry_run'],
            'env_dry_run'          => self::isDryRun(['dry_run' => false]),
            'wa_phone_number_id'   => $raw['wa_phone_number_id'],
            'phone_number_id'      => $raw['wa_phone_number_id'],
            'wa_access_token_set'  => $waSet,
            'wa_access_token_hint' => $waSet ? $raw['wa_access_token_hint'] : '',
            'access_token_hint'    => $waSet ? $raw['wa_access_token_hint'] : '',
            'sms_url_template'     => $raw['sms_url_template'],
            'url_template'         => $raw['sms_url_template'],
            'sms_http_method'      => $raw['sms_http_method'],
            'http_method'          => $raw['sms_http_method'],
            'sms_api_key_header'   => $raw['sms_api_key_header'],
            'api_key_header'       => $raw['sms_api_key_header'],
            'sms_api_key_set'      => $smsSet,
            'sms_api_key_hint'     => $smsSet ? $raw['sms_api_key_hint'] : '',
            'api_key_hint'         => $smsSet ? $raw['sms_api_key_hint'] : '',
            'sms_sender_id'        => $raw['sms_sender_id'],
            'sms_idempotency_header' => $raw['sms_idempotency_header'],
            'sender_id'            => $raw['sms_sender_id'],
            'events'               => $eventsOut,
        ];
    }

    /**
     * Queue a marketing campaign message through the outbox (D12: requires recorded marketing_opt_in = 1).
     * Never throws; returns the message_outbox id, or null when unconsented / invalid phone.
     */
    public static function queueMarketing(
        ?string $phone,
        string $body,
        ?string $templateName,
        array $vars,
        int $recipientId,
        ?int $locationId = null,
        ?string $preferredChannel = null
    ): ?int {
        try {
            if ($recipientId <= 0) {
                return null;
            }
            $toPhone = self::normaliseTo($phone);
            if ($toPhone === null) {
                return null;
            }

            if (!self::hasConsent('campaign', $toPhone)) {
                return null;
            }

            $existing = Database::value(
                "SELECT id FROM message_outbox WHERE event = 'campaign' AND ref_type = 'campaign_recipient' AND ref_id = ?",
                [$recipientId]
            );
            if ($existing !== null) {
                return (int)$existing;
            }

            $settings = self::rawSettings();
            $provider = (string)($settings['provider'] ?? 'off');
            if ($provider === 'off' || $provider === 'log' || !in_array($provider, self::PROVIDERS, true)) {
                $channel = 'log';
            } elseif ($preferredChannel === 'sms' && trim((string)($settings['sms_url_template'] ?? '')) !== '') {
                $channel = 'sms_http';
            } elseif ($preferredChannel === 'whatsapp' && trim((string)($settings['wa_phone_number_id'] ?? '')) !== '') {
                $channel = 'whatsapp_cloud';
            } else {
                $channel = $provider;
            }

            Database::execute(
                "INSERT IGNORE INTO message_outbox
                    (event, channel, to_phone, body, template_name, vars, status, attempts, ref_type, ref_id, location_id, created_at)
                 VALUES ('campaign', ?, ?, ?, ?, ?, 'queued', 0, 'campaign_recipient', ?, ?, NOW())",
                [
                    $channel,
                    $toPhone,
                    $body,
                    $templateName !== null && trim($templateName) !== '' ? trim($templateName) : null,
                    json_encode($vars, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    $recipientId,
                    $locationId,
                ]
            );

            $id = Database::value(
                "SELECT id FROM message_outbox WHERE event = 'campaign' AND ref_type = 'campaign_recipient' AND ref_id = ?",
                [$recipientId]
            );
            return $id !== null ? (int)$id : null;
        } catch (Throwable $e) {
            error_log('[Messenger::queueMarketing] ' . $e->getMessage());
            return null;
        }
    }

    public static function formatOutboxRow(?array $row, bool $internal = false): ?array
    {
        if (!$row) return null;
        if (!$internal) unset($row['claim_token'], $row['delivery_key'], $row['dedupe_key']);
        $row['event_label'] = self::EVENTS[$row['event']]['label'] ?? ($row['event'] === 'campaign' ? 'Marketing campaign' : $row['event']);
        $row = Cast::row($row, [], [], ['id', 'attempts', 'ref_id', 'location_id']);
        $row['vars'] = isset($row['vars']) && is_string($row['vars'])
            ? (json_decode($row['vars'], true) ?: [])
            : (is_array($row['vars'] ?? null) ? $row['vars'] : []);
        return $row;
    }
}
