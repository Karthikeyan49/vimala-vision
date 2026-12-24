<?php
declare(strict_types=1);

/**
 * ST-03 Messages — WhatsApp & SMS outbox and provider settings.
 *
 * All endpoints require `perm:settings.manage`:
 *   GET  /messages              outbox list with status/event/date filters, phone search, and summary counts
 *   POST /messages/{id}/retry   retry a failed, skipped, or queued message
 *   POST /messages/{id}/cancel cancel a message awaiting delivery or retry
 *   POST /messages/{id}/review record an uncertain outcome using provider evidence
 *   POST /messages/flush        send queued messages now (up to limit)
 *   GET  /messages/settings     current provider, masked secret hints (last 4 chars), and event templates
 *   PUT  /messages/settings     save provider, encrypted secrets, and per-event templates
 *   POST /messages/test         { to, text? } queue a 'test' message and flush it immediately
 *   POST /messages/preview      { event, vars?, to? } rendered body + exact HTTP request with secret masked
 */
class MessageController
{
    // GET /messages
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';

        $status = trim((string)$request->query('status', ''));
        if (in_array($status, Messenger::STATUSES, true)) {
            $where .= ' AND m.status = ?';
            $params[] = $status;
        }

        $event = trim((string)$request->query('event', ''));
        if ($event !== '' && (isset(Messenger::EVENTS[$event]) || $event === 'campaign')) {
            $where .= ' AND m.event = ?';
            $params[] = $event;
        }

        $date = trim((string)$request->query('date', ''));
        if ($date !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
            $where .= ' AND DATE(m.created_at) = ?';
            $params[] = $date;
        }

        $from = trim((string)$request->query('from', ''));
        if ($from !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $from)) {
            $where .= ' AND DATE(m.created_at) >= ?';
            $params[] = $from;
        }

        $to = trim((string)$request->query('to', ''));
        if ($to !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) {
            $where .= ' AND DATE(m.created_at) <= ?';
            $params[] = $to;
        }

        $search = trim((string)($request->query('search', $request->query('q', ''))));
        if ($search !== '') {
            $like = '%' . $search . '%';
            $digits = Phone::digits($search);
            if ($digits !== '') {
                $where .= ' AND (m.to_phone LIKE ? OR m.body LIKE ? OR m.ref_type LIKE ? OR m.provider_ref LIKE ?)';
                array_push($params, '%' . $digits . '%', $like, $like, $like);
            } else {
                $where .= ' AND (m.to_phone LIKE ? OR m.body LIKE ? OR m.ref_type LIKE ? OR m.provider_ref LIKE ?)';
                array_push($params, $like, $like, $like, $like);
            }
        }

        [$rows, $pg] = ListQuery::run(
            $request,
            'm.*, l.name AS location_name',
            'FROM message_outbox m LEFT JOIN locations l ON l.id = m.location_id' . $where,
            $params,
            [
                'date'       => 'm.created_at',
                'created_at' => 'm.created_at',
                'sent_at'    => '(m.sent_at IS NULL) ASC, m.sent_at',
                'attempts'   => 'm.attempts',
                'status'     => 'm.status',
                'event'      => 'm.event',
                'phone'      => 'm.to_phone',
            ],
            'date',
            'desc'
        );

        $byStatus = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM message_outbox GROUP BY status', []);
        $counts = ['all' => array_sum($byStatus)] + $byStatus + array_fill_keys(Messenger::STATUSES, 0);

        Response::paginated(
            array_map(fn(array $r) => Messenger::formatOutboxRow($r), $rows),
            $pg,
            200,
            ['summary' => ['counts' => $counts, 'events' => Messenger::outboxEvents()]]
        );
    }

    // POST /messages/{id}/retry
    public function retry(Request $request): void
    {
        $id = (int)$request->param('id');
        $updated = Messenger::sendRow($id, true);
        Audit::log($request, 'message_retried', 'message_outbox', $id, null, [
            'status'   => $updated['status'],
            'attempts' => $updated['attempts'],
        ]);

        Response::success(
            $updated,
            match ($updated['status']) {
                'sent' => 'Message sent',
                'failed' => 'Delivery failed: ' . ($updated['error'] ?? 'Unknown error'),
                default => $updated['error'] ?? 'Delivery pending',
            }
        );
    }

    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $updated = Database::transaction(function () use ($request, $id) {
            $row = Messenger::cancel($id);
            Audit::log($request, 'message_cancelled', 'message_outbox', $id);
            return $row;
        });
        Response::success($updated, 'Message cancelled');
    }

    public function review(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $decision = $in->enum('decision', ['accepted', 'not_accepted'], true, null, 'Provider outcome');
        $reason = $in->str('reason', true, 255, 'Review note');
        $ref = $in->str('provider_ref', false, 190, 'Provider reference');
        $in->done();
        $updated = Database::transaction(function () use ($request, $id, $decision, $reason, $ref) {
            $row = Messenger::resolveUncertain($id, $decision === 'accepted', $ref);
            Audit::log($request, 'message_reviewed', 'message_outbox', $id, ['status' => 'uncertain'], [
                'status' => $row['status'], 'reason' => $reason, 'provider_ref' => $row['provider_ref'],
            ]);
            return $row;
        });
        Response::success($updated, 'Provider outcome recorded');
    }

    // POST /messages/flush
    public function flush(Request $request): void
    {
        $in = new Input($request->body());
        $limit = $in->int('limit', false, 1, 200, 'Limit') ?? 20;
        $in->done();

        $res = array_intersect_key(HealthController::runJob('message_sender', 'manual', $limit), ['sent' => true, 'failed' => true]);
        Audit::log($request, 'messages_flushed', 'message_outbox', null, null, $res);

        Response::success($res, "Sent {$res['sent']}, failed {$res['failed']}");
    }

    // GET /messages/settings
    public function settings(Request $request): void
    {
        Response::success(Messenger::publicSettings());
    }

    // PUT /messages/settings
    public function saveSettings(Request $request): void
    {
        $body = $request->body();
        // Normalise top-level alias keys into canonical column names
        if (!array_key_exists('wa_phone_number_id', $body) && array_key_exists('phone_number_id', $body)) {
            $body['wa_phone_number_id'] = $body['phone_number_id'];
        }
        if (!array_key_exists('wa_access_token', $body) && array_key_exists('access_token', $body)) {
            $body['wa_access_token'] = $body['access_token'];
        }
        if (!array_key_exists('sms_url_template', $body) && array_key_exists('url_template', $body)) {
            $body['sms_url_template'] = $body['url_template'];
        }
        if (!array_key_exists('sms_http_method', $body) && array_key_exists('http_method', $body)) {
            $body['sms_http_method'] = $body['http_method'];
        }
        if (!array_key_exists('sms_api_key_header', $body) && array_key_exists('api_key_header', $body)) {
            $body['sms_api_key_header'] = $body['api_key_header'];
        }
        if (!array_key_exists('sms_api_key', $body) && array_key_exists('api_key', $body)) {
            $body['sms_api_key'] = $body['api_key'];
        }
        if (!array_key_exists('sms_sender_id', $body) && array_key_exists('sender_id', $body)) {
            $body['sms_sender_id'] = $body['sender_id'];
        }
        if (isset($body['sms_http_method']) && is_string($body['sms_http_method'])) {
            $body['sms_http_method'] = strtoupper(trim($body['sms_http_method']));
        }

        $current = Messenger::rawSettings();
        $in = new Input($body);

        $provider = $in->has('provider')
            ? $in->enum('provider', Messenger::PROVIDERS, true, null, 'Provider')
            : $current['provider'];
        $dryRun = $in->has('dry_run')
            ? ($in->bool('dry_run') ? 1 : 0)
            : ($current['dry_run'] ? 1 : 0);
        $waPhoneId = $in->has('wa_phone_number_id')
            ? ($in->str('wa_phone_number_id', false, 80, 'WhatsApp phone number ID') ?? '')
            : $current['wa_phone_number_id'];
        $waTokenPlain = $in->str('wa_access_token', false, 500, 'WhatsApp access token');

        $smsUrl = $in->has('sms_url_template')
            ? ($in->str('sms_url_template', false, 500, 'SMS gateway URL template') ?? '')
            : $current['sms_url_template'];
        $smsMethod = $in->has('sms_http_method')
            ? ($in->enum('sms_http_method', Messenger::SMS_METHODS, false, 'GET', 'HTTP method') ?? 'GET')
            : $current['sms_http_method'];
        $smsHeader = $in->has('sms_api_key_header')
            ? ($in->str('sms_api_key_header', false, 80, 'API key header name') ?? '')
            : $current['sms_api_key_header'];
        $smsKeyPlain = $in->str('sms_api_key', false, 500, 'SMS API key');
        $smsSender = $in->has('sms_sender_id')
            ? ($in->str('sms_sender_id', false, 30, 'Sender ID') ?? '')
            : $current['sms_sender_id'];
        $idempotencyHeader = $in->has('sms_idempotency_header')
            ? ($in->str('sms_idempotency_header', false, 80, 'SMS idempotency header') ?? '')
            : $current['sms_idempotency_header'];
        if ($idempotencyHeader !== '' && (!preg_match('/^[A-Za-z0-9][A-Za-z0-9-]*$/D', $idempotencyHeader)
            || strcasecmp($idempotencyHeader, $smsHeader) === 0
            || in_array(strtolower($idempotencyHeader), ['authorization','content-type','content-length','host','transfer-encoding'], true))) {
            $in->fail('sms_idempotency_header', 'Use a separate SMS gateway idempotency header');
        }

        $eventsMap = $current['events'];
        if ($in->has('events')) {
            $rawEvents = $body['events'];
            if (!is_array($rawEvents)) {
                $in->fail('events', 'Events configuration must be an object');
            } else {
                // Support both associative map { pos_bill: {...} } and list [{ event: 'pos_bill', ... }]
                if (array_is_list($rawEvents)) {
                    $assoc = [];
                    foreach ($rawEvents as $item) {
                        if (is_array($item) && isset($item['event']) && is_string($item['event'])) {
                            $assoc[$item['event']] = $item;
                        }
                    }
                    $rawEvents = $assoc;
                }
                foreach ($rawEvents as $evKey => $evVal) {
                    if (!isset(Messenger::EVENTS[$evKey])) {
                        $in->fail("events.$evKey", "Unknown event $evKey");
                        continue;
                    }
                    if (!is_array($evVal)) {
                        $in->fail("events.$evKey", "Event configuration for $evKey must be an object");
                        continue;
                    }
                    $curEv = $eventsMap[$evKey] ?? Messenger::defaultEventConfig($evKey);
                    $evIn = new Input($evVal);
                    $enabled = $evIn->has('enabled') ? $evIn->bool('enabled', true) : (bool)$curEv['enabled'];
                    $tplText = $evIn->has('template')
                        ? ($evIn->str('template', true, 1000, 'Template text') ?? $curEv['template'])
                        : ($evIn->has('body') ? ($evIn->str('body', true, 1000, 'Template text') ?? $curEv['template']) : $curEv['template']);
                    $waTpl = $evIn->has('wa_template_name')
                        ? ($evIn->str('wa_template_name', false, 120, 'WhatsApp template name') ?? '')
                        : ($evIn->has('template_name') ? ($evIn->str('template_name', false, 120, 'WhatsApp template name') ?? '') : $curEv['wa_template_name']);
                    $waLang = $evIn->has('wa_language')
                        ? ($evIn->str('wa_language', false, 20, 'Template language') ?? 'en')
                        : ($evIn->has('language') ? ($evIn->str('language', false, 20, 'Template language') ?? 'en') : $curEv['wa_language']);

                    $waParams = $curEv['wa_params'];
                    foreach (['wa_params', 'param_order', 'template_params'] as $pk) {
                        if (array_key_exists($pk, $evVal)) {
                            $pv = $evVal[$pk];
                            if (is_array($pv)) {
                                $waParams = implode(',', array_map(fn($x) => trim((string)$x), $pv));
                            } else {
                                $waParams = $evIn->str($pk, false, 255, 'Template parameters') ?? '';
                            }
                            break;
                        }
                    }

                    $in->absorb($evIn, "events.$evKey");
                    $eventsMap[$evKey] = [
                        'enabled'          => $enabled,
                        'template'         => $tplText,
                        'wa_template_name' => $waTpl,
                        'wa_language'      => $waLang !== '' ? $waLang : 'en',
                        'wa_params'        => $waParams,
                    ];
                }
            }
        }

        $in->done();

        $waEnc = $current['wa_access_token_enc'];
        $waHint = $current['wa_access_token_hint'];
        if (!empty($body['clear_wa_access_token'])) {
            $waEnc = null;
            $waHint = '';
        } elseif ($waTokenPlain !== null && $waTokenPlain !== '' && !str_starts_with($waTokenPlain, '••••') && !str_starts_with($waTokenPlain, '…')) {
            $waEnc = Messenger::seal($waTokenPlain);
            $waHint = substr($waTokenPlain, -4);
        }

        $smsEnc = $current['sms_api_key_enc'];
        $smsHint = $current['sms_api_key_hint'];
        if (!empty($body['clear_sms_api_key'])) {
            $smsEnc = null;
            $smsHint = '';
        } elseif ($smsKeyPlain !== null && $smsKeyPlain !== '' && !str_starts_with($smsKeyPlain, '••••') && !str_starts_with($smsKeyPlain, '…')) {
            $smsEnc = Messenger::seal($smsKeyPlain);
            $smsHint = substr($smsKeyPlain, -4);
        }

        Database::transaction(function () use (
            $request, $provider, $dryRun, $waPhoneId, $waEnc, $waHint,
            $smsUrl, $smsMethod, $smsHeader, $smsEnc, $smsHint, $smsSender, $eventsMap, $idempotencyHeader
        ) {
            if (Database::value('SELECT 1 FROM message_settings WHERE id = 1')) EditVersion::claim('message_settings', 1, EditVersion::from($request->body()), 'The message settings');
            Database::execute(
                'INSERT INTO message_settings
                    (id, provider, dry_run, wa_phone_number_id, wa_access_token_enc, wa_access_token_hint,
                     sms_url_template, sms_http_method, sms_api_key_header, sms_api_key_enc, sms_api_key_hint,
                     sms_sender_id, events, updated_by, sms_idempotency_header)
                 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                    provider             = VALUES(provider),
                    dry_run              = VALUES(dry_run),
                    wa_phone_number_id   = VALUES(wa_phone_number_id),
                    wa_access_token_enc  = VALUES(wa_access_token_enc),
                    wa_access_token_hint = VALUES(wa_access_token_hint),
                    sms_url_template     = VALUES(sms_url_template),
                    sms_http_method      = VALUES(sms_http_method),
                    sms_api_key_header   = VALUES(sms_api_key_header),
                    sms_api_key_enc      = VALUES(sms_api_key_enc),
                    sms_api_key_hint     = VALUES(sms_api_key_hint),
                    sms_sender_id        = VALUES(sms_sender_id),
                    sms_idempotency_header = VALUES(sms_idempotency_header),
                    events               = VALUES(events),
                    updated_by           = VALUES(updated_by)',
                [
                    $provider,
                    $dryRun,
                    $waPhoneId,
                    $waEnc,
                    $waHint,
                    $smsUrl,
                    $smsMethod,
                    $smsHeader,
                    $smsEnc,
                    $smsHint,
                    $smsSender,
                    json_encode($eventsMap, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    (int)($request->user['user_id'] ?? 0) ?: null,
                    $idempotencyHeader,
                ]
            );

            Audit::log($request, 'message_settings_saved', 'message_settings', 1, null, [
                'provider'           => $provider,
                'dry_run'            => (bool)$dryRun,
                'wa_phone_number_id' => $waPhoneId,
                'wa_token_hint'      => $waHint,
                'sms_url_template'   => $smsUrl,
                'sms_http_method'    => $smsMethod,
                'sms_key_hint'       => $smsHint,
            ]);
        });

        Response::success(Messenger::publicSettings(), 'Message settings saved');
    }

    // POST /messages/test { to, text? }
    public function test(Request $request): void
    {
        $body = $request->body();
        if (!array_key_exists('to', $body) && array_key_exists('phone', $body)) {
            $body['to'] = $body['phone'];
        }
        $in = new Input($body);
        $to = $in->phone('to', true, 'Phone number');
        $text = $in->str('text', false, 500, 'Test message')
            ?? ('Test message from ' . (Settings::get('business_name', 'RV Clothing') ?? 'RV Clothing') . ' at ' . date('d M Y H:i'));
        $in->done();

        $settings = Messenger::rawSettings();
        if (($settings['provider'] ?? 'off') === 'off') {
            throw AppException::businessRule('Messaging is switched off. Choose Log only, WhatsApp Cloud or SMS gateway first.');
        }

        $refId = random_int(100000, 2000000000);
        $id = Messenger::queue(
            'test',
            $to,
            [
                'business' => Settings::get('business_name', 'RV Clothing') ?? 'RV Clothing',
                'text'     => $text,
            ],
            'manual_test',
            $refId
        );

        if ($id === null) {
            throw AppException::businessRule('Could not queue test message.');
        }

        $sentRow = Messenger::sendRow($id);
        Audit::log($request, 'message_test_sent', 'message_outbox', $id, null, [
            'to'     => $sentRow['to_phone'],
            'status' => $sentRow['status'],
        ]);

        Response::success(
            $sentRow,
            $sentRow['status'] === 'sent'
                ? 'Test message sent'
                : 'Test message failed: ' . ($sentRow['error'] ?? 'Unknown error')
        );
    }

    // POST /messages/preview { event, vars?, to? }
    public function preview(Request $request): void
    {
        $body = $request->body();
        $in = new Input($body);
        $event = $in->enum('event', array_keys(Messenger::EVENTS), true, null, 'Event');
        $to = $in->str('to', false, 20, 'Recipient phone');
        $in->done();

        $vars = null;
        if (array_key_exists('vars', $body)) {
            if (!is_array($body['vars'])) {
                throw AppException::validation(['vars' => 'Vars must be an object']);
            }
            $vars = $body['vars'];
        }

        Response::success(Messenger::preview((string)$event, $vars, $to));
    }
}
