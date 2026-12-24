<?php
declare(strict_types=1);

/**
 * CRM C3 — WhatsApp / SMS Campaigns & Contact Preferences (brief v2 §7 C3, D12; COM-02–05; T13 outreach).
 *
 *   • contact_prefs: per-phone `marketing_opt_in` (default 0 — D12: must be recorded 1 to receive marketing)
 *                    and `service_opt_in` (default 1 — D12: service messages allowed unless explicitly 0).
 *   • campaigns:     name, template_body, filters (school, school_group, class_name, gender, bought_item_id,
 *                    season, last_bought_after/before), status draft → pending_approval → approved → sent.
 *                    Approver must differ from maker (`created_by ≠ approved_by`).
 *   • Preview & Send share the exact same resolver so preview recipients and rendered text equal what is sent.
 *   • Deduplication: at most one message per phone per campaign (`skipped_duplicate`).
 *   • No consent: numbers without `marketing_opt_in = 1` are skipped (`skipped_no_consent`).
 *   • Delivery goes through `message_outbox` (`Messenger::queueMarketing` + `sendRow`) and supports retry of failures.
 */
class CampaignController
{
    public const SOURCES = ['manual', 'import', 'counter', 'website', 'whatsapp', 'lead'];
    public const STATUSES = ['draft', 'pending_approval', 'approved', 'sending', 'sent', 'cancelled'];
    private const FILTER_KEYS = ['school_id', 'school_group_id', 'class_name', 'gender', 'bought_item_id', 'season', 'last_bought_after', 'last_bought_before'];

    // ── Contact preferences ──────────────────────────────────────────────────

    // GET /contact-prefs?marketing_opt_in=&service_opt_in=&school_id=&source=&search=
    public function prefs(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $mkt = $request->query('marketing_opt_in');
        if ($mkt === '1' || $mkt === '0') {
            $where .= ' AND cp.marketing_opt_in = ?';
            $params[] = (int)$mkt;
        }
        $svc = $request->query('service_opt_in');
        if ($svc === '1' || $svc === '0') {
            $where .= ' AND cp.service_opt_in = ?';
            $params[] = (int)$svc;
        }
        if ($sch = (int)$request->query('school_id', 0)) {
            $where .= ' AND cp.school_id = ?';
            $params[] = $sch;
        }
        $src = trim((string)$request->query('source', ''));
        if (in_array($src, self::SOURCES, true)) {
            $where .= ' AND cp.source = ?';
            $params[] = $src;
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $digits = Phone::digits($search);
            $where .= ' AND (cp.phone LIKE ? OR cp.person_name LIKE ? OR sc.name LIKE ?)';
            array_push($params, $digits !== '' ? "%$digits%" : "%$search%", "%$search%", "%$search%");
        }

        [$rows, $pg] = ListQuery::run(
            $request,
            'cp.*, sc.name AS school_name, st.name AS student_name, p.name AS party_name, u.name AS updated_by_name',
            'FROM contact_prefs cp
             LEFT JOIN schools sc ON sc.id = cp.school_id
             LEFT JOIN students st ON st.id = cp.student_id
             LEFT JOIN parties p ON p.id = cp.party_id
             LEFT JOIN users u ON u.user_id = cp.updated_by' . $where,
            $params,
            ['updated' => 'cp.updated_at', 'phone' => 'cp.phone', 'name' => 'cp.person_name'],
            'updated',
            'desc'
        );

        $counts = Database::fetch(
            'SELECT COUNT(*) AS all_cnt, SUM(marketing_opt_in = 1) AS mkt_in, SUM(service_opt_in = 0) AS svc_out FROM contact_prefs'
        );
        Response::paginated(
            Cast::rows($rows, [], ['marketing_opt_in', 'service_opt_in'], ['party_id', 'student_id', 'school_id', 'updated_by', 'version']),
            $pg,
            200,
            ['summary' => ['counts' => ['all' => (int)($counts['all_cnt'] ?? 0), 'marketing_opted_in' => (int)($counts['mkt_in'] ?? 0), 'service_opted_out' => (int)($counts['svc_out'] ?? 0)]]]
        );
    }

    // POST /contact-prefs | PUT /contact-prefs
    public function savePref(Request $request): void
    {
        $in = new Input($request->body());
        $rawPhone = $in->phone('phone', true, 'Phone');
        $personName = $in->str('person_name', false, 120, 'Name');
        $partyId = $in->int('party_id', false, 1);
        $studentId = $in->int('student_id', false, 1);
        $schoolId = $in->int('school_id', false, 1);
        $hasMkt = $in->has('marketing_opt_in');
        $mktIn = $in->bool('marketing_opt_in', false);
        $hasSvc = $in->has('service_opt_in');
        $svcIn = $in->bool('service_opt_in', true);
        $source = $in->enum('source', self::SOURCES, false, 'manual', 'Source');
        $note = $in->str('note', false, 255, 'Note');
        $in->done();

        $normPhone = Messenger::normaliseTo($rawPhone);
        if ($normPhone === null) {
            throw AppException::validation(['phone' => 'Enter a valid 10-digit mobile number']);
        }
        if ($schoolId !== null && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$schoolId])) {
            throw AppException::validation(['school_id' => 'School not found']);
        }
        if ($studentId !== null && !Database::value('SELECT 1 FROM students WHERE id = ?', [$studentId])) {
            throw AppException::validation(['student_id' => 'Student not found']);
        }
        if ($partyId !== null && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$partyId])) {
            throw AppException::validation(['party_id' => 'Contact not found']);
        }

        $row = Database::transaction(function () use ($request, $normPhone, $personName, $partyId, $studentId, $schoolId, $hasMkt, $mktIn, $hasSvc, $svcIn, $source, $note) {
            $old = Database::fetch('SELECT * FROM contact_prefs WHERE phone = ? FOR UPDATE', [$normPhone]);
            $uid = (int)$request->user['user_id'];
            $now = date('Y-m-d H:i:s');

            if ($old) {
                $newMkt = $hasMkt ? ($mktIn ? 1 : 0) : (int)$old['marketing_opt_in'];
                $newSvc = $hasSvc ? ($svcIn ? 1 : 0) : (int)$old['service_opt_in'];
                $mktAt = $hasMkt && $newMkt !== (int)$old['marketing_opt_in']
                    ? ($newMkt === 1 ? $now : null)
                    : $old['marketing_consented_at'];
                if ($hasMkt && $newMkt === 1 && $mktAt === null) $mktAt = $now;
                $svcAt = $hasSvc ? $now : $old['service_updated_at'];

                Database::update('contact_prefs', [
                    'person_name'            => $personName ?? $old['person_name'],
                    'party_id'               => $partyId ?? $old['party_id'],
                    'student_id'             => $studentId ?? $old['student_id'],
                    'school_id'              => $schoolId ?? $old['school_id'],
                    'marketing_opt_in'       => $newMkt,
                    'marketing_consented_at' => $mktAt,
                    'service_opt_in'         => $newSvc,
                    'service_updated_at'     => $svcAt,
                    'source'                 => $source,
                    'note'                   => $note ?? $old['note'],
                    'updated_by'             => $uid,
                    'version'                => (int)$old['version'] + 1,
                ], ['id' => (int)$old['id']]);
                $id = (int)$old['id'];
            } else {
                $newMkt = $hasMkt && $mktIn ? 1 : 0;
                $newSvc = $hasSvc ? ($svcIn ? 1 : 0) : 1;
                $id = Database::insert('contact_prefs', [
                    'phone'                  => $normPhone,
                    'person_name'            => $personName,
                    'party_id'               => $partyId,
                    'student_id'             => $studentId,
                    'school_id'              => $schoolId,
                    'marketing_opt_in'       => $newMkt,
                    'marketing_consented_at' => $newMkt === 1 ? $now : null,
                    'service_opt_in'         => $newSvc,
                    'service_updated_at'     => $now,
                    'source'                 => $source,
                    'note'                   => $note,
                    'updated_by'             => $uid,
                ]);
            }

            Audit::log($request, 'contact_pref_saved', 'contact_prefs', $id, null, [
                'phone' => $normPhone, 'marketing_opt_in' => $newMkt, 'service_opt_in' => $newSvc, 'source' => $source,
            ]);
            return Cast::row(Database::fetch('SELECT * FROM contact_prefs WHERE id = ?', [$id]), [], ['marketing_opt_in', 'service_opt_in'], ['party_id', 'student_id', 'school_id', 'updated_by', 'version']);
        });

        Response::success($row, 'Contact preferences saved');
    }

    // POST /contact-prefs/import { rows: [{ phone, person_name?, school_id?, marketing_opt_in?, service_opt_in?, source?, note? }] }
    public function importPrefs(Request $request): void
    {
        $in = new Input($request->body());
        $rawRows = $in->rows('rows', true, 1000, 'row');
        $in->done();

        $uid = (int)$request->user['user_id'];
        $now = date('Y-m-d H:i:s');
        $imported = 0;
        $updated = 0;
        $skipped = 0;
        $errors = [];

        Database::transaction(function () use ($request, $rawRows, $uid, $now, &$imported, &$updated, &$skipped, &$errors) {
            foreach ($rawRows as $idx => $raw) {
                $phoneRaw = trim((string)($raw['phone'] ?? ''));
                $normPhone = Messenger::normaliseTo($phoneRaw);
                if ($normPhone === null) {
                    $skipped++;
                    if (count($errors) < 20) $errors[] = 'Row ' . ($idx + 1) . ': invalid phone ' . $phoneRaw;
                    continue;
                }
                $personName = isset($raw['person_name']) && trim((string)$raw['person_name']) !== '' ? mb_substr(trim((string)$raw['person_name']), 0, 120) : null;
                $schoolId = isset($raw['school_id']) && (int)$raw['school_id'] > 0 ? (int)$raw['school_id'] : null;
                if ($schoolId !== null && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$schoolId])) $schoolId = null;
                $mktVal = $raw['marketing_opt_in'] ?? false;
                $mktIn = is_bool($mktVal) ? $mktVal : in_array(strtolower(trim((string)$mktVal)), ['1', 'true', 'yes', 'y', 'opt-in', 'opted in'], true);
                $svcVal = array_key_exists('service_opt_in', $raw) ? $raw['service_opt_in'] : true;
                $svcIn = is_bool($svcVal) ? $svcVal : !in_array(strtolower(trim((string)$svcVal)), ['0', 'false', 'no', 'n', 'opt-out', 'opted out'], true);
                $src = isset($raw['source']) && in_array((string)$raw['source'], self::SOURCES, true) ? (string)$raw['source'] : 'import';
                $note = isset($raw['note']) && trim((string)$raw['note']) !== '' ? mb_substr(trim((string)$raw['note']), 0, 255) : null;

                $old = Database::fetch('SELECT * FROM contact_prefs WHERE phone = ? FOR UPDATE', [$normPhone]);
                if ($old) {
                    $newMkt = $mktIn ? 1 : 0;
                    $newSvc = $svcIn ? 1 : 0;
                    $mktAt = $newMkt === 1 ? ($old['marketing_consented_at'] ?? $now) : null;
                    Database::update('contact_prefs', [
                        'person_name'            => $personName ?? $old['person_name'],
                        'school_id'              => $schoolId ?? $old['school_id'],
                        'marketing_opt_in'       => $newMkt,
                        'marketing_consented_at' => $mktAt,
                        'service_opt_in'         => $newSvc,
                        'service_updated_at'     => $now,
                        'source'                 => $src,
                        'note'                   => $note ?? $old['note'],
                        'updated_by'             => $uid,
                        'version'                => (int)$old['version'] + 1,
                    ], ['id' => (int)$old['id']]);
                    $updated++;
                } else {
                    Database::insert('contact_prefs', [
                        'phone'                  => $normPhone,
                        'person_name'            => $personName,
                        'school_id'              => $schoolId,
                        'marketing_opt_in'       => $mktIn ? 1 : 0,
                        'marketing_consented_at' => $mktIn ? $now : null,
                        'service_opt_in'         => $svcIn ? 1 : 0,
                        'service_updated_at'     => $now,
                        'source'                 => $src,
                        'note'                   => $note,
                        'updated_by'             => $uid,
                    ]);
                    $imported++;
                }
            }
            Audit::log($request, 'contact_prefs_imported', 'contact_prefs', null, null, ['imported' => $imported, 'updated' => $updated, 'skipped' => $skipped]);
        });

        Response::success([
            'imported' => $imported,
            'updated'  => $updated,
            'skipped'  => $skipped,
            'errors'   => $errors,
        ], "Imported $imported new, updated $updated" . ($skipped ? ", skipped $skipped" : ''));
    }

    // ── Campaigns ─────────────────────────────────────────────────────────────

    // GET /campaigns?status=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = trim((string)$request->query('status', ''));
        if (in_array($status, self::STATUSES, true)) {
            $where .= ' AND c.status = ?';
            $params[] = $status;
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (c.campaign_no LIKE ? OR c.name LIKE ? OR c.template_body LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%");
        }

        [$rows, $pg] = ListQuery::run(
            $request,
            'c.*, cu.name AS created_by_name, au.name AS approved_by_name, su.name AS sent_by_name',
            'FROM campaigns c
             LEFT JOIN users cu ON cu.user_id = c.created_by
             LEFT JOIN users au ON au.user_id = c.approved_by
             LEFT JOIN users su ON su.user_id = c.sent_by' . $where,
            $params,
            ['campaign_no' => 'c.campaign_no', 'created' => 'c.created_at', 'name' => 'c.name', 'status' => 'c.status', 'sent' => '(c.sent_at IS NULL) ASC, c.sent_at'],
            'created',
            'desc'
        );
        foreach ($rows as &$r) {
            $r['filters'] = is_string($r['filters'] ?? null) ? (json_decode($r['filters'], true) ?: []) : ($r['filters'] ?? []);
            $rc = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM campaign_recipients WHERE campaign_id = ? GROUP BY status', [(int)$r['id']]);
            $r['sent_count'] = (int)($rc['sent'] ?? 0) + (int)($rc['delivered'] ?? 0);
            $r['delivered_count'] = (int)($rc['delivered'] ?? 0);
            $r['failed_count'] = (int)($rc['failed'] ?? 0);
            $r['queued_count'] = (int)($rc['queued'] ?? 0);
            $r['matched_count'] = (int)($r['total_matched'] ?? 0);
            $r['eligible_count'] = (int)($r['total_queued'] ?? 0);
            $snc = (int)($r['skipped_no_consent'] ?? 0);
            $r['skipped_no_consent'] = $snc > 0 ? $snc : (int)($rc['skipped_no_consent'] ?? 0);
            $sdup = (int)($r['skipped_duplicate'] ?? 0);
            $r['skipped_duplicate'] = $sdup > 0 ? $sdup : (int)($rc['skipped_duplicate'] ?? 0);
        }
        unset($r);

        $c = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM campaigns GROUP BY status', []);
        Response::paginated(
            Cast::rows($rows, [], [], ['created_by', 'approved_by', 'sent_by', 'total_matched', 'total_queued', 'total_skipped', 'matched_count', 'eligible_count', 'skipped_no_consent', 'skipped_duplicate', 'sent_count', 'delivered_count', 'failed_count', 'queued_count', 'version']),
            $pg,
            200,
            ['summary' => ['counts' => ['all' => array_sum($c)] + array_map('intval', array_merge(array_fill_keys(self::STATUSES, 0), $c))]]
        );
    }

    // GET /campaigns/{id}
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    /**
     * POST /campaigns  (Idempotency-Key required)
     * { name, channel?, template_name?, template_body, filters?: {...}, notes? }
     */
    public function store(Request $request): void
    {
        $d = $this->read($request);
        Idempotency::run($request, 'campaigns.create', function () use ($request, $d) {
            $filters = json_decode((string)$d['filters'], true) ?: [];
            $resolved = self::resolveAudience($filters, (string)$d['template_body']);
            $sum = $resolved['summary'];
            $id = Database::insert('campaigns', $d + [
                'campaign_no'        => Sequence::next('campaign'),
                'status'             => 'draft',
                'created_by'         => (int)$request->user['user_id'],
                'total_matched'      => $sum['matched'],
                'total_queued'       => $sum['eligible'],
                'total_skipped'      => $sum['skipped_no_consent'] + $sum['skipped_duplicate'],
                'skipped_no_consent' => $sum['skipped_no_consent'],
                'skipped_duplicate'  => $sum['skipped_duplicate'],
            ]);
            Audit::log($request, 'campaign_created', 'campaigns', $id, null, ['name' => $d['name']]);
            return [self::load($id), 'Campaign draft created', 201];
        }, true);
    }

    // PUT /campaigns/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        $loaded = EditVersion::from($request->body());
        $camp = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = Database::fetch('SELECT * FROM campaigns WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Campaign');
            EditVersion::claim('campaigns', $id, $loaded, $row['campaign_no']);
            if (!in_array($row['status'], ['draft', 'pending_approval'], true)) {
                throw AppException::invalidState('Only a draft campaign can be edited.');
            }
            $filters = json_decode((string)$d['filters'], true) ?: [];
            $resolved = self::resolveAudience($filters, (string)$d['template_body']);
            $sum = $resolved['summary'];
            Database::update('campaigns', $d + [
                'status'             => 'draft',
                'approved_by'        => null,
                'approved_at'        => null,
                'rejected_reason'    => null,
                'total_matched'      => $sum['matched'],
                'total_queued'       => $sum['eligible'],
                'total_skipped'      => $sum['skipped_no_consent'] + $sum['skipped_duplicate'],
                'skipped_no_consent' => $sum['skipped_no_consent'],
                'skipped_duplicate'  => $sum['skipped_duplicate'],
                'version'            => (int)$row['version'] + 1,
            ], ['id' => $id]);
            Audit::log($request, 'campaign_updated', 'campaigns', $id, null, ['name' => $d['name']]);
            return self::load($id);
        });
        Response::success($camp, 'Campaign saved');
    }

    // GET /campaigns/{id}/preview
    public function preview(Request $request): void
    {
        $id = (int)$request->param('id');
        $c = Database::fetch('SELECT * FROM campaigns WHERE id = ?', [$id]);
        if (!$c) throw AppException::notFound('Campaign');
        $filters = is_string($c['filters'] ?? null) ? (json_decode($c['filters'], true) ?: []) : [];
        $resolved = self::resolveAudience($filters, (string)$c['template_body']);
        Response::success([
            'campaign_id' => $id,
            'campaign_no' => $c['campaign_no'],
            'channel'     => $c['channel'],
            'recipients'  => $resolved['recipients'],
            'summary'     => $resolved['summary'],
        ]);
    }

    // POST /campaigns/{id}/submit
    public function submit(Request $request): void
    {
        $id = (int)$request->param('id');
        $c = Database::transaction(function () use ($request, $id) {
            $row = Database::fetch('SELECT * FROM campaigns WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Campaign');
            if ($row['status'] !== 'draft') throw AppException::invalidState('Only a draft campaign can be submitted.');
            $filters = is_string($row['filters'] ?? null) ? (json_decode($row['filters'], true) ?: []) : [];
            $sum = self::resolveAudience($filters, (string)$row['template_body'])['summary'];
            Database::execute(
                "UPDATE campaigns
                    SET status = 'pending_approval', submitted_at = NOW(), rejected_reason = NULL,
                        total_matched = ?, total_queued = ?, total_skipped = ?,
                        skipped_no_consent = ?, skipped_duplicate = ?, version = version + 1
                  WHERE id = ?",
                [$sum['matched'], $sum['eligible'], $sum['skipped_no_consent'] + $sum['skipped_duplicate'], $sum['skipped_no_consent'], $sum['skipped_duplicate'], $id]
            );
            Audit::log($request, 'campaign_submitted', 'campaigns', $id);
            return self::load($id);
        });
        Response::success($c, 'Campaign submitted for approval');
    }

    // POST /campaigns/{id}/reject { reason } — return pending_approval campaign to draft with reason
    public function reject(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $c = Database::transaction(function () use ($request, $id, $reason) {
            $row = Database::fetch('SELECT * FROM campaigns WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Campaign');
            if ($row['status'] !== 'pending_approval') {
                throw AppException::invalidState('Only a campaign pending approval can be sent back.');
            }
            $uid = (int)$request->user['user_id'];
            $isSelf = (int)$row['created_by'] === $uid;
            if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                throw AppException::forbidden('You created this campaign, so another approver must review it.');
            }
            Database::execute(
                "UPDATE campaigns SET status = 'draft', rejected_reason = ?, approved_by = NULL, approved_at = NULL, version = version + 1 WHERE id = ?",
                [$reason, $id]
            );
            $auditNew = ['status' => 'draft', 'reason' => $reason];
            if ($isSelf && Approvals::ownerSelfApproves($request->user)) {
                $auditNew['self_approved'] = true;
            }
            Audit::log($request, 'campaign_rejected', 'campaigns', $id, ['status' => 'pending_approval'], $auditNew);
            return self::load($id);
        });
        Response::success($c, 'Campaign returned to draft');
    }

    // POST /campaigns/{id}/approve — approver must differ from maker (`created_by`) unless owner
    public function approve(Request $request): void
    {
        $id = (int)$request->param('id');
        $c = Database::transaction(function () use ($request, $id) {
            $row = Database::fetch('SELECT * FROM campaigns WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Campaign');
            if (!in_array($row['status'], ['draft', 'pending_approval'], true)) {
                throw AppException::invalidState('This campaign is already ' . str_replace('_', ' ', $row['status']) . '.');
            }
            $uid = (int)$request->user['user_id'];
            $isSelf = (int)$row['created_by'] === $uid;
            if ($isSelf && !Approvals::ownerSelfApproves($request->user)) {
                throw AppException::forbidden('You created this campaign, so someone else has to approve it.');
            }
            Database::execute(
                "UPDATE campaigns SET status = 'approved', approved_by = ?, approved_at = NOW(), version = version + 1 WHERE id = ?",
                [$uid, $id]
            );
            $auditNew = ($isSelf && Approvals::ownerSelfApproves($request->user)) ? ['self_approved' => true] : null;
            Audit::log($request, 'campaign_approved', 'campaigns', $id, null, $auditNew);
            return self::load($id);
        });
        Response::success($c, 'Campaign approved');
    }

    // POST /campaigns/{id}/cancel
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $c = Database::transaction(function () use ($request, $id) {
            $row = Database::fetch('SELECT * FROM campaigns WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Campaign');
            if ($row['status'] === 'sent') throw AppException::invalidState('Sent campaigns cannot be cancelled.');
            Database::execute("UPDATE campaigns SET status = 'cancelled', version = version + 1 WHERE id = ?", [$id]);
            Audit::log($request, 'campaign_cancelled', 'campaigns', $id);
            return self::load($id);
        });
        Response::success($c, 'Campaign cancelled');
    }

    /**
     * POST /campaigns/{id}/send  (Idempotency-Key required)
     * Sends only an `approved` campaign, persisting the exact preview recipients & rendered text,
     * queueing consented unique numbers through `message_outbox`, and flushing immediately unless `{ defer: true }`.
     */
    public function send(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $defer = $in->bool('defer', false);
        $in->done();

        // 1. Queue under the campaign's row lock: the status change and the outbox rows commit together, and a second
        //    click finds the campaign already sent.
        $outboxIds = Database::transaction(function () use ($request, $id) {
            $c = Database::fetch('SELECT * FROM campaigns WHERE id = ? FOR UPDATE', [$id]);
            if (!$c) throw AppException::notFound('Campaign');
            if ($c['status'] === 'sent') throw AppException::invalidState('This campaign was already sent.');
            if ($c['status'] !== 'approved') {
                throw AppException::invalidState('Approve the campaign first (approver must differ from creator).');
            }

            $filters = is_string($c['filters'] ?? null) ? (json_decode($c['filters'], true) ?: []) : [];
            $resolved = self::resolveAudience($filters, (string)$c['template_body']);

            Database::execute('DELETE FROM campaign_recipients WHERE campaign_id = ?', [$id]);

            $outboxIds = [];
            $uid = (int)$request->user['user_id'];
            $tplTokens = [];
            if (preg_match_all('/\{([A-Za-z0-9_]+)\}/', (string)$c['template_body'], $m)) {
                $tplTokens = array_values(array_unique($m[1]));
            }
            $waParams = $tplTokens ? implode(',', $tplTokens) : 'name,school,class,season';
            $business = Settings::get('business_name', 'RV Clothing') ?? 'RV Clothing';
            foreach ($resolved['recipients'] as $r) {
                $rid = Database::insert('campaign_recipients', [
                    'campaign_id'   => $id,
                    'phone'         => $r['phone'],
                    'student_id'    => $r['student_id'],
                    'party_id'      => $r['party_id'],
                    'school_id'     => $r['school_id'],
                    'person_name'   => $r['person_name'],
                    'rendered_body' => $r['rendered_body'],
                    'status'        => $r['status'],
                    'skip_reason'   => $r['skip_reason'],
                ]);
                if ($r['status'] === 'queued') {
                    $outboxId = Messenger::queueMarketing(
                        $r['phone'],
                        $r['rendered_body'],
                        $c['template_name'] !== null ? (string)$c['template_name'] : null,
                        [
                            'business'     => $business,
                            'name'         => $r['person_name'],
                            'person_name'  => $r['person_name'],
                            'student_name' => $r['student_name'] ?? $r['person_name'],
                            'school'       => $r['school_name'],
                            'class'        => $r['class_name'],
                            'season'       => $r['season'],
                            '_wa_params'   => $waParams,
                        ],
                        $rid,
                        null,
                        (string)$c['channel']
                    );
                    if ($outboxId !== null) {
                        Database::execute('UPDATE campaign_recipients SET outbox_id = ? WHERE id = ?', [$outboxId, $rid]);
                        $outboxIds[$rid] = $outboxId;
                    } else {
                        Database::execute("UPDATE campaign_recipients SET status = 'skipped_no_consent', skip_reason = 'No marketing consent' WHERE id = ?", [$rid]);
                    }
                }
            }

            Database::execute(
                "UPDATE campaigns
                    SET status = 'sent', sent_by = ?, sent_at = NOW(),
                        total_matched = ?, total_queued = ?, total_skipped = ?,
                        skipped_no_consent = ?, skipped_duplicate = ?, version = version + 1
                  WHERE id = ?",
                [
                    $uid,
                    $resolved['summary']['matched'],
                    count($outboxIds),
                    $resolved['summary']['skipped_no_consent'] + $resolved['summary']['skipped_duplicate'],
                    $resolved['summary']['skipped_no_consent'],
                    $resolved['summary']['skipped_duplicate'],
                    $id,
                ]
            );
            Audit::log($request, 'campaign_sent', 'campaigns', $id, null, ['queued' => count($outboxIds)]);
            return array_values($outboxIds);
        });

        // 2. Deliver after the commit, as the cron and the outbox's "send now" do, so a slow or failing gateway can never
        //    roll back what was queued (and send it twice on a retry). A long list is delivered in batches: the rest stays
        //    queued for the messages cron, "Send queued now" or this campaign's Retry.
        if (!$defer) {
            foreach (array_slice($outboxIds, 0, self::DELIVER_BATCH) as $oid) Messenger::sendRow((int)$oid);
            self::syncFromOutbox($id);
        }
        $left = max(0, count($outboxIds) - ($defer ? 0 : self::DELIVER_BATCH));
        Response::success(self::load($id), 'Campaign sent (' . count($outboxIds) . ' queued' . ($left > 0 ? ", $left left for the queue" : '') . ')');
    }

    /** Messages delivered by one request; the rest wait in the outbox (shared hosting stops a request after a minute or two). */
    private const DELIVER_BATCH = 40;

    // POST /campaigns/{id}/retry — retry the failed recipients of a sent campaign, and deliver any still queued
    public function retry(Request $request): void
    {
        $id = (int)$request->param('id');
        $c = Database::fetch('SELECT * FROM campaigns WHERE id = ?', [$id]);
        if (!$c) throw AppException::notFound('Campaign');
        if ($c['status'] !== 'sent') throw AppException::invalidState('Only a sent campaign has messages to retry.');

        self::syncFromOutbox($id);
        $failed = Database::fetchAll(
            "SELECT cr.id, cr.outbox_id
               FROM campaign_recipients cr
               LEFT JOIN message_outbox mo ON mo.id = cr.outbox_id
              WHERE cr.campaign_id = ? AND cr.outbox_id IS NOT NULL AND cr.status <> 'delivered'
                AND (cr.status = 'failed' OR mo.status IN ('failed', 'queued'))
              ORDER BY cr.id LIMIT " . self::DELIVER_BATCH,
            [$id]
        );

        $retried = 0;
        $sent = 0;
        $stillFailed = 0;
        foreach ($failed as $f) {
            $retried++;
            $res = Messenger::sendRow((int)$f['outbox_id']);
            if (($res['status'] ?? '') === 'sent') $sent++;
            else $stillFailed++;
        }
        self::syncFromOutbox($id);
        Audit::log($request, 'campaign_retried', 'campaigns', $id, null, ['retried' => $retried, 'sent' => $sent]);

        $loaded = self::load($id);
        Response::success([
            'retried'      => $retried,
            'sent'         => $sent,
            'failed'       => $stillFailed,
            'sent_count'   => $loaded['sent_count'],
            'failed_count' => $loaded['failed_count'],
            'campaign'     => $loaded,
        ], "Retried $retried failed message(s): $sent sent");
    }

    // POST /campaigns/{id}/recipients/{rid}/delivered
    public function markDelivered(Request $request): void
    {
        $id = (int)$request->param('id');
        $rid = (int)$request->param('rid');
        $row = Database::fetch('SELECT * FROM campaign_recipients WHERE id = ? AND campaign_id = ?', [$rid, $id]);
        if (!$row) throw AppException::notFound('Recipient');
        if (!in_array($row['status'], ['sent', 'delivered'], true)) {
            throw AppException::invalidState('Only a sent recipient can be marked delivered.');
        }
        Database::execute(
            "UPDATE campaign_recipients SET status = 'delivered', delivered_at = COALESCE(delivered_at, NOW()) WHERE id = ?",
            [$rid]
        );
        Response::success(self::load($id), 'Marked delivered');
    }

    // ── Audience Resolver (shared between Preview and Send!) ────────────────

    public static function resolveAudience(array $filters, string $templateBody): array
    {
        $schoolId = isset($filters['school_id']) && $filters['school_id'] ? (int)$filters['school_id'] : null;
        $groupId = isset($filters['school_group_id']) && $filters['school_group_id'] ? (int)$filters['school_group_id'] : null;
        $className = isset($filters['class_name']) && trim((string)$filters['class_name']) !== '' ? trim((string)$filters['class_name']) : null;
        $gender = self::normaliseGender($filters['gender'] ?? null);
        $boughtItemId = isset($filters['bought_item_id']) && $filters['bought_item_id'] ? (int)$filters['bought_item_id'] : null;
        $season = isset($filters['season']) && trim((string)$filters['season']) !== '' ? trim((string)$filters['season']) : null;
        $after = isset($filters['last_bought_after']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$filters['last_bought_after']) ? (string)$filters['last_bought_after'] : null;
        $before = isset($filters['last_bought_before']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$filters['last_bought_before']) ? (string)$filters['last_bought_before'] : null;

        $where = " WHERE st.is_active = 1 AND st.phone IS NOT NULL AND st.phone <> ''";
        $params = [];
        if ($schoolId !== null) {
            $where .= ' AND st.school_id = ?';
            $params[] = $schoolId;
        }
        if ($groupId !== null) {
            $where .= ' AND sc.group_id = ?';
            $params[] = $groupId;
        }
        if ($className !== null) {
            $normClass = ClassLabels::normalise($className);
            $matchClass = $normClass !== '' ? $normClass : $className;
            $where .= " AND (st.class_name = ? OR st.class_name LIKE CONCAT(?, ' %') OR st.class_name = ?)";
            array_push($params, $matchClass, $matchClass, $className);
        }
        if ($gender !== null) {
            $where .= ' AND st.gender = ?';
            $params[] = $gender;
        }
        if ($season !== null) {
            $where .= ' AND (st.class_season = ? OR (st.class_season IS NULL AND sc.season = ?))';
            array_push($params, $season, $season);
        }
        if ($boughtItemId !== null) {
            $where .= " AND (
                EXISTS (SELECT 1 FROM pos_bills pb JOIN pos_bill_lines pbl ON pbl.bill_id = pb.id JOIN item_variants iv ON iv.id = pbl.variant_id
                         WHERE pb.status <> 'void' AND iv.item_id = ? AND (pb.student_id = st.id OR pb.customer_phone = st.phone))
                OR (EXISTS (
                    SELECT 1 FROM sales_orders so JOIN sales_order_lines sol ON sol.so_id = so.id JOIN item_variants iv ON iv.id = sol.variant_id
                     WHERE (so.student_id = st.id OR (so.student_id IS NULL AND so.party_id = st.party_id)) AND so.status NOT IN ('draft','cancelled') AND iv.item_id = ?
                ))
            )";
            array_push($params, $boughtItemId, $boughtItemId);
        }

        $candidates = Database::fetchAll(
            "SELECT st.id AS student_id, st.party_id, st.school_id,
                    COALESCE(NULLIF(st.parent_name, ''), st.name) AS person_name,
                    st.name AS student_name,
                    st.phone AS raw_phone,
                    st.class_name,
                    st.gender,
                    COALESCE(st.class_season, sc.season, '') AS season,
                    COALESCE(sc.name, '') AS school_name,
                    (SELECT MAX(DATE(pb.billed_at)) FROM pos_bills pb
                      WHERE pb.status <> 'void' AND (pb.student_id = st.id OR pb.customer_phone = st.phone)) AS last_bill_date,
                    (SELECT MAX(so.order_date) FROM sales_orders so
                      WHERE (so.student_id = st.id OR (so.student_id IS NULL AND so.party_id = st.party_id)) AND so.status NOT IN ('draft','cancelled')) AS last_order_date
               FROM students st
               LEFT JOIN schools sc ON sc.id = st.school_id
              $where
              ORDER BY st.id ASC",
            $params
        );

        // Include parties / contact_prefs entries when student-specific class & gender filters are not active
        if ($className === null && $gender === null && $groupId === null) {
            // Buyers only: schools, customers and institutions — never a supplier or a job-work unit.
            $pWhere = " WHERE p.is_active = 1 AND p.mobile IS NOT NULL AND p.mobile <> '' AND (p.is_customer = 1 OR p.is_school = 1 OR p.is_institution = 1)";
            $pParams = [];
            if ($schoolId !== null) {
                $pWhere .= ' AND EXISTS (SELECT 1 FROM schools sc WHERE sc.id = ? AND sc.party_id = p.id)';
                $pParams[] = $schoolId;
            }
            if ($season !== null) {
                $pWhere .= ' AND EXISTS (SELECT 1 FROM schools sc WHERE sc.party_id = p.id AND sc.season = ?)';
                $pParams[] = $season;
            }
            if ($boughtItemId !== null) {
                $pWhere .= " AND (
                    EXISTS (SELECT 1 FROM sales_orders so JOIN sales_order_lines sol ON sol.so_id = so.id JOIN item_variants iv ON iv.id = sol.variant_id
                             WHERE so.party_id = p.id AND so.status NOT IN ('draft','cancelled') AND iv.item_id = ?)
                    OR EXISTS (SELECT 1 FROM pos_bills pb JOIN pos_bill_lines pbl ON pbl.bill_id = pb.id JOIN item_variants iv ON iv.id = pbl.variant_id
                                WHERE pb.status <> 'void' AND (pb.client_party_id = p.id OR pb.customer_phone = p.mobile) AND iv.item_id = ?)
                )";
                array_push($pParams, $boughtItemId, $boughtItemId);
            }
            $partyRows = Database::fetchAll(
                "SELECT NULL AS student_id, p.id AS party_id,
                        (SELECT sc.id FROM schools sc WHERE sc.party_id = p.id LIMIT 1) AS school_id,
                        COALESCE(NULLIF(p.contact_person, ''), p.name) AS person_name,
                        p.name AS student_name,
                        p.mobile AS raw_phone,
                        NULL AS class_name,
                        NULL AS gender,
                        COALESCE((SELECT sc.season FROM schools sc WHERE sc.party_id = p.id LIMIT 1), '') AS season,
                        COALESCE((SELECT sc.name FROM schools sc WHERE sc.party_id = p.id LIMIT 1), '') AS school_name,
                        (SELECT MAX(DATE(pb.billed_at)) FROM pos_bills pb WHERE pb.status <> 'void' AND (pb.client_party_id = p.id OR pb.customer_phone = p.mobile)) AS last_bill_date,
                        (SELECT MAX(so.order_date) FROM sales_orders so WHERE so.party_id = p.id AND so.status NOT IN ('draft','cancelled')) AS last_order_date
                   FROM parties p
                  $pWhere
                  ORDER BY p.id ASC",
                $pParams
            );
            $candidates = array_merge($candidates, $partyRows);

            // Include standalone opted-in contact_prefs and active leads when purchase-item filter is inactive,
            // skipping phones already represented by a student or buyer party row so they are not double-counted as dupes.
            if ($boughtItemId === null) {
                $presentPhones = [];
                foreach ($candidates as $cand) {
                    $np = Messenger::normaliseTo((string)$cand['raw_phone']);
                    if ($np !== null) $presentPhones[$np] = true;
                }

                $cpWhere = " WHERE cp.marketing_opt_in = 1 AND cp.phone IS NOT NULL AND cp.phone <> ''";
                $cpParams = [];
                if ($schoolId !== null) {
                    $cpWhere .= ' AND cp.school_id = ?';
                    $cpParams[] = $schoolId;
                }
                if ($season !== null) {
                    $cpWhere .= ' AND sc.season = ?';
                    $cpParams[] = $season;
                }
                $cpRows = Database::fetchAll(
                    "SELECT cp.student_id, cp.party_id, cp.school_id,
                            COALESCE(NULLIF(cp.person_name, ''), st.name, p.name, cp.phone) AS person_name,
                            COALESCE(st.name, cp.person_name, p.name, '') AS student_name,
                            cp.phone AS raw_phone,
                            st.class_name,
                            st.gender,
                            COALESCE(st.class_season, sc.season, '') AS season,
                            COALESCE(sc.name, '') AS school_name,
                            NULL AS last_bill_date,
                            NULL AS last_order_date
                       FROM contact_prefs cp
                       LEFT JOIN schools sc ON sc.id = cp.school_id
                       LEFT JOIN students st ON st.id = cp.student_id
                       LEFT JOIN parties p ON p.id = cp.party_id
                      $cpWhere
                      ORDER BY cp.id ASC",
                    $cpParams
                );
                foreach ($cpRows as $cpr) {
                    $np = Messenger::normaliseTo((string)$cpr['raw_phone']);
                    if ($np === null || isset($presentPhones[$np])) continue;
                    $presentPhones[$np] = true;
                    $candidates[] = $cpr;
                }

                $lWhere = " WHERE l.stage <> 'lost' AND l.phone IS NOT NULL AND l.phone <> ''";
                $lParams = [];
                if ($schoolId !== null) {
                    $lWhere .= ' AND EXISTS (SELECT 1 FROM schools sc WHERE sc.id = ? AND sc.party_id = l.party_id)';
                    $lParams[] = $schoolId;
                }
                if ($season !== null) {
                    $lWhere .= ' AND EXISTS (SELECT 1 FROM lead_opportunities lo WHERE lo.lead_id = l.id AND lo.season = ?)';
                    $lParams[] = $season;
                }
                $leadRows = Database::fetchAll(
                    "SELECT NULL AS student_id, l.party_id,
                            (SELECT sc.id FROM schools sc WHERE sc.party_id = l.party_id LIMIT 1) AS school_id,
                            COALESCE(NULLIF(l.contact_person, ''), l.name) AS person_name,
                            l.name AS student_name,
                            l.phone AS raw_phone,
                            NULL AS class_name,
                            NULL AS gender,
                            COALESCE((SELECT lo.season FROM lead_opportunities lo WHERE lo.lead_id = l.id ORDER BY lo.id DESC LIMIT 1), '') AS season,
                            COALESCE((SELECT sc.name FROM schools sc WHERE sc.party_id = l.party_id LIMIT 1), l.name) AS school_name,
                            NULL AS last_bill_date,
                            NULL AS last_order_date
                       FROM leads l
                      $lWhere
                      ORDER BY l.id ASC",
                    $lParams
                );
                foreach ($leadRows as $lr) {
                    $np = Messenger::normaliseTo((string)$lr['raw_phone']);
                    if ($np === null || isset($presentPhones[$np])) continue;
                    $presentPhones[$np] = true;
                    $candidates[] = $lr;
                }
            }
        }

        // Filter by last_bought date window
        if ($after !== null || $before !== null) {
            $candidates = array_values(array_filter($candidates, function ($c) use ($after, $before): bool {
                $d1 = $c['last_bill_date'] ?: '';
                $d2 = $c['last_order_date'] ?: '';
                $last = max($d1, $d2);
                if ($last === '') return false;
                if ($after !== null && $last < $after) return false;
                if ($before !== null && $last > $before) return false;
                return true;
            }));
        }

        // Prefetch contact_prefs by normalised phone
        $normPhones = [];
        foreach ($candidates as $c) {
            $p = Messenger::normaliseTo((string)$c['raw_phone']);
            if ($p !== null) $normPhones[] = $p;
        }
        $prefsByPhone = [];
        if ($normPhones) {
            $uniqPhones = array_values(array_unique($normPhones));
            $prefRows = Database::fetchAll(
                'SELECT phone, marketing_opt_in, service_opt_in FROM contact_prefs WHERE phone IN (' . Database::placeholders($uniqPhones) . ')',
                $uniqPhones
            );
            foreach ($prefRows as $pr) $prefsByPhone[$pr['phone']] = $pr;
        }

        $business = Settings::get('business_name', 'RV Clothing') ?? 'RV Clothing';
        $seen = [];
        $out = [];
        $counts = ['matched' => 0, 'eligible' => 0, 'skipped_no_consent' => 0, 'skipped_duplicate' => 0];

        foreach ($candidates as $c) {
            $phone = Messenger::normaliseTo((string)$c['raw_phone']);
            if ($phone === null) continue;

            $counts['matched']++;
            $pref = $prefsByPhone[$phone] ?? null;
            $hasConsent = $pref !== null && (int)$pref['marketing_opt_in'] === 1;

            $rendered = self::renderTemplate($templateBody, [
                'business'     => $business,
                'name'         => (string)($c['person_name'] ?? ''),
                'person_name'  => (string)($c['person_name'] ?? ''),
                'student_name' => (string)($c['student_name'] ?? ''),
                'school'       => (string)($c['school_name'] ?? ''),
                'class'        => (string)($c['class_name'] ?? ''),
                'season'       => (string)($c['season'] ?? ''),
            ]);

            if (isset($seen[$phone])) {
                $status = 'skipped_duplicate';
                $reason = 'Duplicate phone in campaign';
                $counts['skipped_duplicate']++;
            } elseif (!$hasConsent) {
                $status = 'skipped_no_consent';
                $reason = 'No marketing consent';
                $counts['skipped_no_consent']++;
                $seen[$phone] = true;
            } else {
                $status = 'queued';
                $reason = null;
                $counts['eligible']++;
                $seen[$phone] = true;
            }

            $out[] = [
                'phone'         => $phone,
                'person_name'   => (string)$c['person_name'],
                'student_name'  => (string)($c['student_name'] ?? $c['person_name'] ?? ''),
                'student_id'    => $c['student_id'] !== null ? (int)$c['student_id'] : null,
                'party_id'      => $c['party_id'] !== null ? (int)$c['party_id'] : null,
                'school_id'     => $c['school_id'] !== null ? (int)$c['school_id'] : null,
                'school_name'   => (string)($c['school_name'] ?? ''),
                'class_name'    => (string)($c['class_name'] ?? ''),
                'season'        => (string)($c['season'] ?? ''),
                'rendered_body' => $rendered,
                'status'        => $status,
                'skip_reason'   => $reason,
            ];
        }

        return ['recipients' => $out, 'summary' => $counts];
    }

    public static function renderTemplate(string $template, array $vars): string
    {
        return (string)preg_replace_callback('/\{([A-Za-z0-9_]+)\}/', function (array $m) use ($vars): string {
            $k = $m[1];
            return array_key_exists($k, $vars) && $vars[$k] !== null ? (string)$vars[$k] : '';
        }, $template);
    }

    private static function normaliseGender(mixed $g): ?string
    {
        if (!is_string($g)) return null;
        return match (strtolower(trim($g))) {
            'boys', 'boy', 'male', 'm'   => 'male',
            'girls', 'girl', 'female', 'f' => 'female',
            'other'                      => 'other',
            default                      => null,
        };
    }

    private static function syncFromOutbox(int $campaignId): void
    {
        $rows = Database::fetchAll(
            'SELECT cr.id, cr.status AS cr_status, mo.status AS mo_status, mo.error, mo.sent_at
               FROM campaign_recipients cr
               JOIN message_outbox mo ON mo.id = cr.outbox_id
              WHERE cr.campaign_id = ?',
            [$campaignId]
        );
        foreach ($rows as $r) {
            if ($r['cr_status'] === 'delivered') continue;
            $newStatus = match ($r['mo_status']) {
                'sent'   => 'sent',
                'failed' => 'failed',
                default  => $r['cr_status'],
            };
            Database::execute(
                'UPDATE campaign_recipients SET status = ?, error = ?, sent_at = COALESCE(?, sent_at) WHERE id = ?',
                [$newStatus, $r['mo_status'] === 'failed' ? $r['error'] : null, $r['sent_at'], (int)$r['id']]
            );
        }
    }

    public static function load(int $id): array
    {
        $c = Database::fetch(
            'SELECT c.*, cu.name AS created_by_name, au.name AS approved_by_name, su.name AS sent_by_name
               FROM campaigns c
               LEFT JOIN users cu ON cu.user_id = c.created_by
               LEFT JOIN users au ON au.user_id = c.approved_by
               LEFT JOIN users su ON su.user_id = c.sent_by
              WHERE c.id = ?',
            [$id]
        );
        if (!$c) throw AppException::notFound('Campaign');
        if ($c['status'] === 'sent') {
            self::syncFromOutbox($id);
        }
        $c['filters'] = is_string($c['filters'] ?? null) ? (json_decode($c['filters'], true) ?: []) : [];
        $c = Cast::row($c, [], [], ['created_by', 'approved_by', 'sent_by', 'total_matched', 'total_queued', 'total_skipped', 'skipped_no_consent', 'skipped_duplicate', 'version']);

        $c['recipients'] = Cast::rows(Database::fetchAll(
            'SELECT cr.*, sc.name AS school_name, mo.status AS outbox_status, mo.attempts AS outbox_attempts
               FROM campaign_recipients cr
               LEFT JOIN schools sc ON sc.id = cr.school_id
               LEFT JOIN message_outbox mo ON mo.id = cr.outbox_id
              WHERE cr.campaign_id = ?
              ORDER BY cr.id DESC',
            [$id]
        ), [], [], ['campaign_id', 'student_id', 'party_id', 'school_id', 'outbox_id', 'outbox_attempts']);

        $rc = [];
        foreach ($c['recipients'] as $r) $rc[$r['status']] = ($rc[$r['status']] ?? 0) + 1;
        $c['recipient_counts'] = $rc;
        $c['sent_count'] = (int)($rc['sent'] ?? 0) + (int)($rc['delivered'] ?? 0);
        $c['delivered_count'] = (int)($rc['delivered'] ?? 0);
        $c['failed_count'] = (int)($rc['failed'] ?? 0);
        $c['queued_count'] = (int)($rc['queued'] ?? 0);
        $c['matched_count'] = (int)($c['total_matched'] ?? 0);
        $c['eligible_count'] = (int)($c['total_queued'] ?? 0);
        if ((int)($c['skipped_no_consent'] ?? 0) === 0 && !empty($rc['skipped_no_consent'])) {
            $c['skipped_no_consent'] = (int)$rc['skipped_no_consent'];
        }
        if ((int)($c['skipped_duplicate'] ?? 0) === 0 && !empty($rc['skipped_duplicate'])) {
            $c['skipped_duplicate'] = (int)$rc['skipped_duplicate'];
        }

        return $c;
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $name = $in->str('name', true, 160, 'Campaign name');
        $channel = $in->enum('channel', ['whatsapp', 'sms'], false, 'whatsapp', 'Channel');
        $tplName = $in->str('template_name', false, 120, 'WhatsApp template name');
        $body = $in->str('template_body', true, 2000, 'Message template');
        $notes = $in->str('notes', false, 500, 'Notes');
        $rawFilters = $in->raw('filters');
        $in->done();

        $cleanFilters = [];
        if (is_array($rawFilters)) {
            $fi = new Input($rawFilters);
            if ($v = $fi->int('school_id', false, 1)) $cleanFilters['school_id'] = $v;
            if ($v = $fi->int('school_group_id', false, 1)) $cleanFilters['school_group_id'] = $v;
            if ($v = $fi->str('class_name', false, 20, 'Class')) $cleanFilters['class_name'] = $v;
            if ($v = $fi->enum('gender', ['boys', 'girls', 'male', 'female', 'other'], false, null, 'Gender')) $cleanFilters['gender'] = $v;
            if ($v = $fi->int('bought_item_id', false, 1)) $cleanFilters['bought_item_id'] = $v;
            if ($v = $fi->str('season', false, 20, 'Season')) $cleanFilters['season'] = $v;
            if ($v = $fi->date('last_bought_after', false, 'Bought from')) $cleanFilters['last_bought_after'] = $v;
            if ($v = $fi->date('last_bought_before', false, 'Bought to')) $cleanFilters['last_bought_before'] = $v;
            $fi->done();
        } elseif ($rawFilters !== null) {
            throw AppException::validation(['filters' => 'Filters must be an object']);
        }

        if (!empty($cleanFilters['school_id']) && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$cleanFilters['school_id']])) {
            throw AppException::validation(['filters.school_id' => 'School not found']);
        }
        if (!empty($cleanFilters['school_group_id']) && !Database::value('SELECT 1 FROM school_groups WHERE id = ?', [$cleanFilters['school_group_id']])) {
            throw AppException::validation(['filters.school_group_id' => 'School group not found']);
        }
        if (!empty($cleanFilters['bought_item_id']) && !Database::value('SELECT 1 FROM items WHERE id = ?', [$cleanFilters['bought_item_id']])) {
            throw AppException::validation(['filters.bought_item_id' => 'Item not found']);
        }

        return [
            'name'          => $name,
            'channel'       => $channel,
            'template_name' => $tplName,
            'template_body' => $body,
            'filters'       => json_encode(array_intersect_key($cleanFilters, array_flip(self::FILTER_KEYS)), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            'notes'         => $notes,
        ];
    }

    /** The customer said yes to offers at the counter. A number that cannot get messages is left alone; the sale never waits for this. */
    public static function consentAtCounter(Request $request, string $phone, ?string $name, ?int $studentId, ?int $schoolId): void
    {
        $to = Messenger::normaliseTo($phone);
        if ($to === null) return;
        $old = Database::fetch('SELECT id, marketing_opt_in FROM contact_prefs WHERE phone = ? FOR UPDATE', [$to]);
        if ($old && (int)$old['marketing_opt_in'] === 1) return;
        $now = date('Y-m-d H:i:s');
        $uid = (int)$request->user['user_id'];
        if ($old) {
            Database::execute('UPDATE contact_prefs SET marketing_opt_in = 1, marketing_consented_at = ?, updated_by = ?, version = version + 1 WHERE id = ?', [$now, $uid, (int)$old['id']]);
            $id = (int)$old['id'];
        } else {
            $id = Database::insert('contact_prefs', ['phone' => $to, 'person_name' => $name, 'student_id' => $studentId, 'school_id' => $schoolId, 'marketing_opt_in' => 1,
                'marketing_consented_at' => $now, 'service_updated_at' => $now, 'source' => 'counter', 'updated_by' => $uid]);
        }
        Audit::log($request, 'contact_pref_saved', 'contact_prefs', $id, null, ['phone' => $to, 'marketing_opt_in' => 1, 'source' => 'counter']);
    }
}
