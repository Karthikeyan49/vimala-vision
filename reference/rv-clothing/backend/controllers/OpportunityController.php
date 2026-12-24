<?php
declare(strict_types=1);

/**
 * CRM C1 — Seasonal Opportunities (brief v2 §7 C1, D11; CRM-02–05; database/029_crm_v2.sql).
 *
 * A lead (school / institution / buyer) keeps one opportunity per season (`2026-27`, `2027-28`, …).
 * Opening a new season creates a new opportunity while preserving every prior season's outcome.
 *
 * D11 stages:
 *   new → contacted → meeting_planned → samples_presented → quotation → interested → won | lost
 *
 * Rule D11: "won" requires a confirmed sales order (`sales_orders.status NOT IN ('draft','cancelled')`)
 * OR an active school agreement (`school_agreements.status = 'active'`) linked to the opportunity.
 * "Interested" is NOT won. Stage transitions record `seconds_in_from` for stage-time reporting.
 */
class OpportunityController
{
    public const STAGES = [
        'new',
        'contacted',
        'meeting_planned',
        'samples_presented',
        'quotation',
        'interested',
        'won',
        'lost',
    ];

    public const STAGE_RANK = [
        'new'               => 1,
        'contacted'         => 2,
        'meeting_planned'   => 3,
        'samples_presented' => 4,
        'quotation'         => 5,
        'interested'        => 6,
        'won'               => 7,
        'lost'              => 8,
    ];

    public const EVENT_TYPES = ['stage', 'meeting', 'sample_shown', 'followup', 'note', 'won', 'lost'];

    private const SORTABLE = [
        'created'  => 'o.created_at',
        'updated'  => 'o.updated_at',
        'stage'    => 'o.stage',
        'season'   => 'o.season',
        'value'    => 'o.expected_value',
        'followup' => '(o.next_action_date IS NULL) ASC, o.next_action_date',
        'opp_no'   => 'o.opp_no',
        'lead'     => 'l.name',
    ];

    // GET /opportunities?season=&stage=&owner_id=&location_id=&lead_id=&mine=1&followup=due&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $season = trim((string)$request->query('season', ''));
        if ($season !== '' && $season !== 'all' && $season !== 'any') {
            $where .= ' AND o.season = ?';
            $params[] = $season;
        }
        $stage = trim((string)$request->query('stage', ''));
        if ($stage === 'open') {
            $where .= " AND o.stage NOT IN ('won','lost')";
        } elseif (in_array($stage, self::STAGES, true)) {
            $where .= ' AND o.stage = ?';
            $params[] = $stage;
        }
        if ((string)$request->query('mine', '') === '1') {
            $where .= ' AND o.owner_user_id = ?';
            $params[] = (int)$request->user['user_id'];
        } elseif ($owner = (int)$request->query('owner_id', 0)) {
            $where .= ' AND o.owner_user_id = ?';
            $params[] = $owner;
        }
        if ($loc = (int)$request->query('location_id', 0)) {
            $where .= ' AND o.location_id = ?';
            $params[] = $loc;
        }
        if ($leadId = (int)$request->query('lead_id', 0)) {
            $where .= ' AND o.lead_id = ?';
            $params[] = $leadId;
        }
        if ((string)$request->query('followup', '') === 'due') {
            $where .= " AND o.next_action_date IS NOT NULL AND o.next_action_date <= CURDATE() AND o.stage NOT IN ('won','lost')";
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (o.opp_no LIKE ? OR l.name LIKE ? OR l.lead_no LIKE ? OR l.phone LIKE ? OR l.city LIKE ? OR o.next_action LIKE ?)';
            array_push($params, ...array_fill(0, 6, "%$search%"));
        }

        [$rows, $pg] = ListQuery::run(
            $request,
            "o.*, l.lead_no, l.name AS lead_name, l.org_type, l.contact_person, l.phone, l.city, l.party_id,
             u.name AS owner_name, loc.name AS location_name, q.quote_no, q.status AS quote_status, q.total AS quote_total,
             so.so_no, sa.agreement_no,
             (SELECT COUNT(*) FROM quotations q2 WHERE q2.opportunity_id = o.id) AS quote_count,
             (SELECT COUNT(*) FROM field_visits fv WHERE fv.opportunity_id = o.id) AS visit_count,
             (SELECT COUNT(*) FROM product_dev_showings pds WHERE pds.opportunity_id = o.id) AS showing_count,
             TIMESTAMPDIFF(DAY, o.stage_changed_at, NOW()) AS days_in_stage,
             (o.next_action_date IS NOT NULL AND o.next_action_date < CURDATE() AND o.stage NOT IN ('won','lost')) AS overdue",
            'FROM lead_opportunities o
             JOIN leads l ON l.id = o.lead_id
             LEFT JOIN users u ON u.user_id = o.owner_user_id
             LEFT JOIN locations loc ON loc.id = o.location_id
             LEFT JOIN quotations q ON q.id = o.quotation_id
             LEFT JOIN sales_orders so ON so.id = o.sales_order_id
             LEFT JOIN school_agreements sa ON sa.id = o.school_agreement_id' . $where,
            $params,
            self::SORTABLE,
            'updated',
            'desc'
        );

        $countWhere = ' WHERE 1 = 1';
        $countParams = [];
        if ($season !== '' && $season !== 'all' && $season !== 'any') {
            $countWhere .= ' AND o.season = ?';
            $countParams[] = $season;
        }
        if ((string)$request->query('mine', '') === '1') {
            $countWhere .= ' AND o.owner_user_id = ?';
            $countParams[] = (int)$request->user['user_id'];
        } elseif ($owner = (int)$request->query('owner_id', 0)) {
            $countWhere .= ' AND o.owner_user_id = ?';
            $countParams[] = $owner;
        }
        if ($loc = (int)$request->query('location_id', 0)) {
            $countWhere .= ' AND o.location_id = ?';
            $countParams[] = $loc;
        }
        if ($leadId = (int)$request->query('lead_id', 0)) {
            $countWhere .= ' AND o.lead_id = ?';
            $countParams[] = $leadId;
        }
        $c = Cast::counts('SELECT o.stage AS k, COUNT(*) AS c FROM lead_opportunities o' . $countWhere . ' GROUP BY o.stage', $countParams);
        $due = (int)Database::value(
            "SELECT COUNT(*) FROM lead_opportunities o" . $countWhere . " AND o.next_action_date IS NOT NULL AND o.next_action_date <= CURDATE() AND o.stage NOT IN ('won','lost')",
            $countParams
        );
        $values = Database::fetchAll('SELECT o.stage, COALESCE(SUM(o.expected_value), 0) AS v FROM lead_opportunities o' . $countWhere . ' GROUP BY o.stage', $countParams);

        Response::paginated(self::cast($rows), $pg, 200, [
            'current_season' => self::currentSeason(),
            'summary'        => [
                'counts' => ['all' => array_sum($c), 'open' => array_sum($c) - ($c['won'] ?? 0) - ($c['lost'] ?? 0), 'followup_due' => $due]
                    + array_map('intval', array_merge(array_fill_keys(self::STAGES, 0), $c)),
                'value'  => array_column($values, 'v', 'stage'),
            ],
        ]);
    }

    // GET /opportunities/seasons
    public function seasons(Request $request): void
    {
        $cur = self::currentSeason();
        $list = Database::fetchColumn('SELECT DISTINCT season FROM lead_opportunities ORDER BY season DESC');
        if (!in_array($cur, $list, true)) array_unshift($list, $cur);
        Response::success(['current_season' => $cur, 'seasons' => array_values(array_unique($list))]);
    }

    // GET /opportunities/{id}
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    /** GET /opportunities/{id}/linkables — confirmed sales orders and active school agreements eligible for D11 won proof. */
    public function linkables(Request $request): void
    {
        $id = (int)$request->param('id');
        $opp = Database::fetch(
            'SELECT o.id, o.lead_id, l.party_id, l.name AS lead_name FROM lead_opportunities o JOIN leads l ON l.id = o.lead_id WHERE o.id = ?',
            [$id]
        );
        if (!$opp) throw AppException::notFound('Opportunity');

        $partyId = $opp['party_id'] !== null ? (int)$opp['party_id'] : null;
        if ($partyId === null) {
            Response::success(['sales_orders' => [], 'school_agreements' => [], 'needs_contact' => true]);
        }

        $orders = Cast::rows(Database::fetchAll(
            "SELECT so.id, so.so_no, so.order_date, so.status, so.total, p.name AS party_name, sc.name AS school_name
               FROM sales_orders so
               LEFT JOIN parties p ON p.id = so.party_id
               LEFT JOIN schools sc ON sc.id = so.school_id
              WHERE so.status NOT IN ('draft', 'cancelled') AND so.party_id = ?
              ORDER BY so.id DESC LIMIT 50",
            [$partyId]
        ), ['total'], [], ['id']);

        $agreements = Cast::rows(Database::fetchAll(
            "SELECT sa.id, sa.agreement_no, sa.school_id, sc.name AS school_name, sa.start_date, sa.end_date, sa.status
               FROM school_agreements sa
               JOIN schools sc ON sc.id = sa.school_id
              WHERE sa.status = 'active' AND sa.end_date >= CURDATE() AND (sa.party_id = ? OR sc.party_id = ?)
              ORDER BY sa.id DESC LIMIT 50",
            [$partyId, $partyId]
        ), [], [], ['id', 'school_id']);

        Response::success(['sales_orders' => $orders, 'school_agreements' => $agreements, 'needs_contact' => false]);
    }

    /**
     * POST /opportunities  (Idempotency-Key required)
     * Open a new season opportunity on an existing lead (keeping earlier seasons intact).
     * { lead_id, season?, expected_value?, expected_qty?, owner_user_id?, location_id?, next_action?, next_action_date?, notes? }
     */
    public function store(Request $request): void
    {
        $d = $this->read($request, null);
        Idempotency::run($request, 'opportunities.create', function () use ($request, $d) {
            $lead = Database::fetch('SELECT * FROM leads WHERE id = ? FOR UPDATE', [$d['lead_id']]);
            if (!$lead) throw AppException::validation(['lead_id' => 'Lead not found']);

            if (Database::value('SELECT 1 FROM lead_opportunities WHERE lead_id = ? AND season = ?', [$d['lead_id'], $d['season']])) {
                throw AppException::conflict('Lead ' . $lead['lead_no'] . ' already has an opportunity for season ' . $d['season'] . '.');
            }

            $ownerId = $d['owner_user_id'] ?? ($lead['owner_user_id'] !== null ? (int)$lead['owner_user_id'] : (int)$request->user['user_id']);
            $locId = $d['location_id'] ?? ($lead['location_id'] !== null ? (int)$lead['location_id'] : self::staffLocationForUser($ownerId));

            $oppId = Database::insert('lead_opportunities', [
                'opp_no'           => Sequence::next('opportunity'),
                'lead_id'          => $d['lead_id'],
                'season'           => $d['season'],
                'stage'            => 'new',
                'expected_value'   => $d['expected_value'] ?? ($lead['est_value'] !== null ? (float)$lead['est_value'] : null),
                'expected_qty'     => $d['expected_qty'] ?? ($lead['est_qty'] !== null ? (int)$lead['est_qty'] : null),
                'owner_user_id'    => $ownerId,
                'location_id'      => $locId,
                'next_action'      => $d['next_action'],
                'next_action_date' => $d['next_action_date'],
                'notes'            => $d['notes'],
                'stage_changed_at' => date('Y-m-d H:i:s'),
                'created_by'       => (int)$request->user['user_id'],
            ]);

            Database::insert('lead_opportunity_events', [
                'opportunity_id'  => $oppId,
                'event_type'      => 'stage',
                'from_stage'      => null,
                'to_stage'        => 'new',
                'seconds_in_from' => null,
                'note'            => 'Opened for season ' . $d['season'],
                'by_user_id'      => (int)$request->user['user_id'],
                'at'              => date('Y-m-d H:i:s'),
            ]);

            Database::execute('UPDATE leads SET current_opportunity_id = ?, version = version + 1 WHERE id = ?', [$oppId, $d['lead_id']]);
            Audit::log($request, 'opportunity_created', 'lead_opportunities', $oppId, null, [
                'lead_id' => $d['lead_id'], 'season' => $d['season'],
            ]);

            return [self::load($oppId), 'Opportunity opened for ' . $d['season'], 201];
        }, true);
    }

    // PUT /opportunities/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request, $id);
        $loaded = EditVersion::from($request->body());
        $opp = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Opportunity');
            EditVersion::claim('lead_opportunities', $id, $loaded, $row['opp_no']);

            unset($d['lead_id'], $d['season']);
            $d['owner_user_id'] ??= $row['owner_user_id'] !== null ? (int)$row['owner_user_id'] : null;
            $d['location_id'] ??= $row['location_id'] !== null ? (int)$row['location_id'] : null;
            [$old, $new] = Audit::diff($row, $d);
            if ($new) {
                Database::update('lead_opportunities', $d + ['version' => (int)$row['version'] + 1], ['id' => $id]);
                Audit::log($request, 'opportunity_updated', 'lead_opportunities', $id, $old, $new);
            }
            return self::load($id);
        });
        Response::success($opp, 'Opportunity saved');
    }

    /**
     * POST /opportunities/{id}/stage
     * { stage, lost_reason?, note?, sales_order_id?, school_agreement_id? }
     */
    public function stage(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $to = $in->enum('stage', self::STAGES, true, null, 'Stage');
        $reason = $in->str('lost_reason', false, 255, 'Lost reason');
        $note = $in->str('note', false, 500, 'Note');
        $soId = $in->int('sales_order_id', false, 1);
        $agrId = $in->int('school_agreement_id', false, 1);
        $in->done();

        if ($to === 'lost' && $reason === null) {
            throw AppException::validation(['lost_reason' => 'Say why the opportunity was lost']);
        }

        $opp = Database::transaction(function () use ($request, $id, $to, $reason, $note, $soId, $agrId) {
            $row = Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Opportunity');

            $finalSoId = $soId ?? ($row['sales_order_id'] !== null ? (int)$row['sales_order_id'] : null);
            $finalAgrId = $agrId ?? ($row['school_agreement_id'] !== null ? (int)$row['school_agreement_id'] : null);

            $leadPartyVal = Database::value('SELECT party_id FROM leads WHERE id = ?', [(int)$row['lead_id']]);
            $leadPartyId = $leadPartyVal !== null ? (int)$leadPartyVal : null;
            self::assertLinks($finalSoId, $finalAgrId, $leadPartyId);

            if ($to === 'won') {
                if ($finalSoId === null && $finalAgrId === null) {
                    throw AppException::businessRule(
                        'An opportunity is Won only when a confirmed sales order or active school agreement is linked to it (D11). "Interested" is not won.'
                    );
                }
            }

            if ($row['stage'] === $to && $soId === null && $agrId === null) {
                return self::load($id);
            }

            $now = date('Y-m-d H:i:s');
            $seconds = max(0, time() - strtotime((string)$row['stage_changed_at']));
            $closedAt = in_array($to, ['won', 'lost'], true) ? $now : null;

            Database::execute(
                'UPDATE lead_opportunities
                    SET stage = ?, lost_reason = ?, sales_order_id = ?, school_agreement_id = ?,
                        stage_changed_at = ?, closed_at = ?, version = version + 1
                  WHERE id = ?',
                [$to, $to === 'lost' ? $reason : null, $finalSoId, $finalAgrId, $now, $closedAt, $id]
            );

            $evType = $to === 'won' ? 'won' : ($to === 'lost' ? 'lost' : 'stage');
            $evRefType = $finalSoId !== null ? 'sales_order' : ($finalAgrId !== null ? 'school_agreement' : null);
            $evRefId = $finalSoId ?? $finalAgrId;
            Database::insert('lead_opportunity_events', [
                'opportunity_id'  => $id,
                'event_type'      => $evType,
                'from_stage'      => $row['stage'],
                'to_stage'        => $to,
                'seconds_in_from' => $seconds,
                'note'            => $note ?? ($to === 'lost' ? $reason : null),
                'ref_type'        => $evRefType,
                'ref_id'          => $evRefId,
                'by_user_id'      => (int)$request->user['user_id'],
                'at'              => $now,
            ]);

            if ($to === 'won' && (int)Database::value('SELECT current_opportunity_id FROM leads WHERE id = ?', [$row['lead_id']]) === $id) {
                Database::execute(
                    "UPDATE leads SET stage = 'won', lost_reason = NULL, stage_changed_at = ?, version = version + 1 WHERE id = ? AND stage <> 'won'",
                    [$now, (int)$row['lead_id']]
                );
            } elseif ($to === 'lost' && (int)Database::value('SELECT current_opportunity_id FROM leads WHERE id = ?', [$row['lead_id']]) === $id) {
                Database::execute(
                    "UPDATE leads SET stage = 'lost', lost_reason = ?, stage_changed_at = ?, version = version + 1 WHERE id = ? AND party_id IS NULL",
                    [$reason, $now, (int)$row['lead_id']]
                );
            }

            Audit::log($request, 'opportunity_stage', 'lead_opportunities', $id, ['stage' => $row['stage']], [
                'stage' => $to, 'lost_reason' => $reason, 'sales_order_id' => $finalSoId, 'school_agreement_id' => $finalAgrId,
            ]);

            return self::load($id);
        });

        Response::success($opp, 'Moved to ' . ucfirst(str_replace('_', ' ', $to)));
    }

    /**
     * POST /opportunities/{id}/activities
     * Log meeting / sample presentation / follow-up / note, optionally advancing stage.
     * { event_type: meeting|sample_shown|followup|note, note, next_action?, next_action_date?, advance_stage? }
     */
    public function addActivity(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $type = $in->enum('event_type', ['meeting', 'sample_shown', 'followup', 'note'], true, null, 'Activity type');
        $note = $in->str('note', true, 500, 'Note');
        $nextAction = $in->str('next_action', false, 255, 'Next action');
        $nextDate = $in->date('next_action_date', false, 'Next action date');
        $advance = $in->bool('advance_stage', true);
        $in->done();

        $opp = Database::transaction(function () use ($request, $id, $type, $note, $nextAction, $nextDate, $advance) {
            $row = Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Opportunity');

            $now = date('Y-m-d H:i:s');
            $from = $row['stage'];
            $to = null;
            $seconds = null;

            if ($advance && !in_array($from, ['won', 'lost'], true)) {
                $target = match ($type) {
                    'meeting'      => 'meeting_planned',
                    'sample_shown' => 'samples_presented',
                    'followup'     => ($from === 'new' ? 'contacted' : null),
                    default        => null,
                };
                if ($target !== null && (self::STAGE_RANK[$from] ?? 0) < self::STAGE_RANK[$target]) {
                    $to = $target;
                    $seconds = max(0, time() - strtotime((string)$row['stage_changed_at']));
                    Database::execute(
                        'UPDATE lead_opportunities SET stage = ?, stage_changed_at = ?, version = version + 1 WHERE id = ?',
                        [$to, $now, $id]
                    );
                }
            }

            if ($nextAction !== null || $nextDate !== null) {
                Database::execute(
                    'UPDATE lead_opportunities SET next_action = COALESCE(?, next_action), next_action_date = COALESCE(?, next_action_date), version = version + 1 WHERE id = ?',
                    [$nextAction, $nextDate, $id]
                );
                if ($nextDate !== null) {
                    Database::execute('UPDATE leads SET next_followup = ? WHERE id = ? AND current_opportunity_id = ?', [$nextDate, (int)$row['lead_id'], $id]);
                }
            }

            Database::insert('lead_opportunity_events', [
                'opportunity_id'  => $id,
                'event_type'      => $type,
                'from_stage'      => $to !== null ? $from : null,
                'to_stage'        => $to,
                'seconds_in_from' => $seconds,
                'note'            => $note,
                'by_user_id'      => (int)$request->user['user_id'],
                'at'              => $now,
            ]);

            Audit::log($request, 'opportunity_activity', 'lead_opportunities', $id, null, ['type' => $type, 'to' => $to]);
            return self::load($id);
        });

        Response::success($opp, 'Activity logged');
    }

    // ── Hooks called inside other controllers' transactions ─────────────────

    public static function currentSeason(): string
    {
        return (string)(Settings::get('current_season', '2026-27') ?: '2026-27');
    }

    public static function staffLocationForUser(?int $userId): ?int
    {
        if (!$userId) return null;
        $v = Database::value('SELECT location_id FROM staff WHERE user_id = ? LIMIT 1', [$userId]);
        return $v !== null ? (int)$v : null;
    }

    /** Create initial current-season opportunity when a lead is created. */
    public static function openForLead(int $leadId, array $leadData, int $userId, ?string $season = null): int
    {
        $season = trim((string)($season ?? '')) ?: self::currentSeason();
        $existing = Database::value('SELECT id FROM lead_opportunities WHERE lead_id = ? AND season = ?', [$leadId, $season]);
        if ($existing !== null) return (int)$existing;

        $ownerId = $leadData['owner_user_id'] ?? $userId;
        $locId = $leadData['location_id'] ?? self::staffLocationForUser($ownerId);
        $now = date('Y-m-d H:i:s');
        $oppId = Database::insert('lead_opportunities', [
            'opp_no'           => Sequence::next('opportunity'),
            'lead_id'          => $leadId,
            'season'           => $season,
            'stage'            => 'new',
            'expected_value'   => $leadData['est_value'] ?? null,
            'expected_qty'     => $leadData['est_qty'] ?? null,
            'owner_user_id'    => $ownerId,
            'location_id'      => $locId,
            'next_action_date' => $leadData['next_followup'] ?? null,
            'notes'            => $leadData['notes'] ?? null,
            'stage_changed_at' => $now,
            'created_by'       => $userId,
        ]);
        Database::insert('lead_opportunity_events', [
            'opportunity_id'  => $oppId,
            'event_type'      => 'stage',
            'from_stage'      => null,
            'to_stage'        => 'new',
            'seconds_in_from' => null,
            'note'            => 'Lead opened for season ' . $season,
            'by_user_id'      => $userId,
            'at'              => $now,
        ]);
        Database::execute('UPDATE leads SET current_opportunity_id = ? WHERE id = ?', [$oppId, $leadId]);
        return $oppId;
    }

    public static function onVisit(?int $opportunityId, int $visitId, ?string $purpose, ?string $outcome, int $userId, ?string $nextFollowup = null): void
    {
        if (!$opportunityId) return;
        $row = Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [$opportunityId]);
        if (!$row) return;
        $now = date('Y-m-d H:i:s');
        $from = $row['stage'];
        $to = null;
        $seconds = null;
        $isSamplePurpose = $purpose !== null && stripos($purpose, 'Show samples') !== false;
        if ($isSamplePurpose && in_array($from, ['new', 'contacted', 'meeting_planned'], true)) {
            $to = 'samples_presented';
        } elseif (in_array($from, ['new', 'contacted'], true)) {
            $to = 'meeting_planned';
        }
        if ($to !== null) {
            $seconds = max(0, time() - strtotime((string)$row['stage_changed_at']));
            Database::execute('UPDATE lead_opportunities SET stage = ?, stage_changed_at = ?, version = version + 1 WHERE id = ?', [$to, $now, $opportunityId]);
        }
        if ($nextFollowup !== null) {
            Database::execute('UPDATE lead_opportunities SET next_action_date = COALESCE(?, next_action_date), version = version + 1 WHERE id = ?', [$nextFollowup, $opportunityId]);
        }
        $summary = trim(implode(' — ', array_filter([$purpose, $outcome])));
        Database::insert('lead_opportunity_events', [
            'opportunity_id'  => $opportunityId,
            'event_type'      => $to === 'samples_presented' ? 'sample_shown' : 'meeting',
            'from_stage'      => $to !== null ? $from : null,
            'to_stage'        => $to,
            'seconds_in_from' => $seconds,
            'note'            => $summary !== '' ? $summary : 'Field visit logged',
            'ref_type'        => 'field_visit',
            'ref_id'          => $visitId,
            'by_user_id'      => $userId,
            'at'              => $now,
        ]);
    }

    public static function onQuotationSent(?int $opportunityId, int $quotationId, int $userId): void
    {
        if (!$opportunityId) return;
        $row = Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [$opportunityId]);
        if (!$row) return;
        $now = date('Y-m-d H:i:s');
        $from = $row['stage'];
        Database::execute('UPDATE lead_opportunities SET quotation_id = ?, version = version + 1 WHERE id = ?', [$quotationId, $opportunityId]);
        if ((self::STAGE_RANK[$from] ?? 0) < self::STAGE_RANK['quotation']) {
            $seconds = max(0, time() - strtotime((string)$row['stage_changed_at']));
            Database::execute("UPDATE lead_opportunities SET stage = 'quotation', stage_changed_at = ? WHERE id = ?", [$now, $opportunityId]);
            Database::insert('lead_opportunity_events', [
                'opportunity_id'  => $opportunityId,
                'event_type'      => 'stage',
                'from_stage'      => $from,
                'to_stage'        => 'quotation',
                'seconds_in_from' => $seconds,
                'note'            => 'Quotation sent',
                'ref_type'        => 'quotation',
                'ref_id'          => $quotationId,
                'by_user_id'      => $userId,
                'at'              => $now,
            ]);
        }
    }

    /**
     * D11: Winning a quotation moves the opportunity to "interested" (NOT "won"),
     * because "won" requires a linked confirmed sales order or school agreement.
     */
    public static function onQuotationWon(?int $opportunityId, int $quotationId, int $userId): void
    {
        if (!$opportunityId) return;
        $row = Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [$opportunityId]);
        if (!$row) return;
        $now = date('Y-m-d H:i:s');
        $from = $row['stage'];
        Database::execute('UPDATE lead_opportunities SET quotation_id = ?, version = version + 1 WHERE id = ?', [$quotationId, $opportunityId]);
        if (!in_array($from, ['interested', 'won', 'lost'], true)) {
            $seconds = max(0, time() - strtotime((string)$row['stage_changed_at']));
            Database::execute("UPDATE lead_opportunities SET stage = 'interested', stage_changed_at = ? WHERE id = ?", [$now, $opportunityId]);
            Database::insert('lead_opportunity_events', [
                'opportunity_id'  => $opportunityId,
                'event_type'      => 'stage',
                'from_stage'      => $from,
                'to_stage'        => 'interested',
                'seconds_in_from' => $seconds,
                'note'            => 'Quotation accepted — pending confirmed order / school agreement (D11)',
                'ref_type'        => 'quotation',
                'ref_id'          => $quotationId,
                'by_user_id'      => $userId,
                'at'              => $now,
            ]);
        }
    }

    public static function onSampleShown(?int $opportunityId, string $note, string $refType, int $refId, int $userId): void
    {
        if (!$opportunityId) return;
        $row = Database::fetch('SELECT * FROM lead_opportunities WHERE id = ? FOR UPDATE', [$opportunityId]);
        if (!$row) return;
        $now = date('Y-m-d H:i:s');
        $from = $row['stage'];
        $to = null;
        $seconds = null;
        if (!in_array($from, ['samples_presented', 'quotation', 'interested', 'won', 'lost'], true)) {
            $to = 'samples_presented';
            $seconds = max(0, time() - strtotime((string)$row['stage_changed_at']));
            Database::execute('UPDATE lead_opportunities SET stage = ?, stage_changed_at = ?, version = version + 1 WHERE id = ?', [$to, $now, $opportunityId]);
        }
        Database::insert('lead_opportunity_events', [
            'opportunity_id'  => $opportunityId,
            'event_type'      => 'sample_shown',
            'from_stage'      => $to !== null ? $from : null,
            'to_stage'        => $to,
            'seconds_in_from' => $seconds,
            'note'            => $note,
            'ref_type'        => $refType,
            'ref_id'          => $refId,
            'by_user_id'      => $userId,
            'at'              => $now,
        ]);
    }

    // ── Load & validation ───────────────────────────────────────────────────

    public static function load(int $id): array
    {
        $o = Database::fetch(
            "SELECT o.*, l.lead_no, l.name AS lead_name, l.org_type, l.contact_person, l.phone, l.city, l.party_id,
                    p.name AS party_name, p.code AS party_code,
                    (SELECT sc.id FROM schools sc WHERE sc.party_id = l.party_id ORDER BY sc.id LIMIT 1) AS school_id,
                    u.name AS owner_name, loc.name AS location_name, q.quote_no, q.status AS quote_status, q.total AS quote_total,
                    so.so_no, so.status AS so_status, so.total AS so_total,
                    sa.agreement_no, sa.status AS agreement_status,
                    cu.name AS created_by_name,
                    TIMESTAMPDIFF(DAY, o.stage_changed_at, NOW()) AS days_in_stage,
                    (o.next_action_date IS NOT NULL AND o.next_action_date < CURDATE() AND o.stage NOT IN ('won','lost')) AS overdue
               FROM lead_opportunities o
               JOIN leads l ON l.id = o.lead_id
               LEFT JOIN parties p ON p.id = l.party_id
               LEFT JOIN users u ON u.user_id = o.owner_user_id
               LEFT JOIN locations loc ON loc.id = o.location_id
               LEFT JOIN quotations q ON q.id = o.quotation_id
               LEFT JOIN sales_orders so ON so.id = o.sales_order_id
               LEFT JOIN school_agreements sa ON sa.id = o.school_agreement_id
               LEFT JOIN users cu ON cu.user_id = o.created_by
              WHERE o.id = ?",
            [$id]
        );
        if (!$o) throw AppException::notFound('Opportunity');
        $o = self::cast([$o])[0];

        $o['events'] = Cast::rows(Database::fetchAll(
            'SELECT e.*, u.name AS by_name
               FROM lead_opportunity_events e LEFT JOIN users u ON u.user_id = e.by_user_id
              WHERE e.opportunity_id = ? ORDER BY e.id DESC',
            [$id]
        ), [], [], ['opportunity_id', 'seconds_in_from', 'ref_id', 'by_user_id']);

        $o['quotations'] = Cast::rows(Database::fetchAll(
            'SELECT id, quote_no, quote_date, valid_until, status, total, revision_no, parent_quotation_id, declined_reason FROM quotations WHERE opportunity_id = ? OR (opportunity_id IS NULL AND lead_id = ?) ORDER BY id DESC',
            [$id, $o['lead_id']]
        ), ['total'], [], ['revision_no', 'parent_quotation_id']);

        $o['visits'] = Cast::rows(Database::fetchAll(
            'SELECT v.id, v.visited_at, v.place_name, v.purpose, v.outcome, v.notes, v.next_followup, v.lat, v.lng, s.name AS agent_name
               FROM field_visits v JOIN staff s ON s.id = v.staff_id WHERE v.opportunity_id = ? ORDER BY v.visited_at DESC LIMIT 30',
            [$id]
        ), ['lat', 'lng']);

        $o['showings'] = Cast::rows(Database::fetchAll(
            'SELECT pds.*, pdv.version_label, pd.dev_no, pd.title AS dev_title, s.name AS school_name, st.name AS shown_by_name
               FROM product_dev_showings pds
               JOIN product_dev_versions pdv ON pdv.id = pds.version_id
               JOIN product_dev_items pd ON pd.id = pds.dev_item_id
               LEFT JOIN schools s ON s.id = pds.school_id
               LEFT JOIN staff st ON st.id = pds.shown_by_staff_id
              WHERE pds.opportunity_id = ? ORDER BY pds.shown_on DESC, pds.id DESC',
            [$id]
        ), [], [], ['version_id', 'dev_item_id', 'school_id', 'lead_id', 'opportunity_id']);

        $o['sample_kits'] = Cast::rows(Database::fetchAll(
            'SELECT sk.id, sk.kit_no, sk.name, sk.status, sk.issued_at, sk.returned_at, st.name AS custodian_name
               FROM sample_kits sk LEFT JOIN staff st ON st.id = sk.custodian_staff_id
              WHERE sk.opportunity_id = ? ORDER BY sk.id DESC',
            [$id]
        ));

        $o['other_seasons'] = Cast::rows(Database::fetchAll(
            'SELECT id, opp_no, season, stage, expected_value, closed_at FROM lead_opportunities WHERE lead_id = ? ORDER BY season DESC, id DESC',
            [$o['lead_id']]
        ), ['expected_value'], [], ['id']);

        $o['contact_attempts'] = Cast::rows(Database::fetchAll(
            "SELECT c.id, c.channel, c.result, c.prefers, c.note, c.next_call_at, c.created_at, u.name AS by_name
               FROM contact_attempts c LEFT JOIN users u ON u.user_id = c.created_by
              WHERE c.ref_type = 'lead' AND c.ref_id = ? ORDER BY c.id DESC LIMIT 30",
            [$o['lead_id']]
        ), [], [], ['id']);

        return $o;
    }

    private static function cast(array $rows): array
    {
        return Cast::rows(
            $rows,
            ['expected_value', 'quote_total', 'so_total'],
            ['overdue'],
            ['lead_id', 'expected_qty', 'owner_user_id', 'location_id', 'quotation_id', 'sales_order_id', 'school_agreement_id', 'party_id', 'school_id', 'quote_count', 'visit_count', 'showing_count', 'days_in_stage', 'created_by', 'version']
        );
    }

    private function read(Request $request, ?int $id): array
    {
        $in = new Input($request->body());
        $d = [
            'lead_id'             => $id ? 0 : $in->int('lead_id', true, 1, PHP_INT_MAX, 'Lead'),
            'season'              => $id ? '' : ($in->str('season', false, 20, 'Season') ?? self::currentSeason()),
            'expected_value'      => $in->money('expected_value', false, true),
            'expected_qty'        => $in->int('expected_qty', false, 0, 10000000, 'Expected quantity'),
            'owner_user_id'       => $in->int('owner_user_id', false, 1),
            'location_id'         => $in->int('location_id', false, 1),
            'next_action'         => $in->str('next_action', false, 255, 'Next action'),
            'next_action_date'    => $in->date('next_action_date', false, 'Next action date'),
            'quotation_id'        => $id ? $in->int('quotation_id', false, 1) : null,
            'sales_order_id'      => $id ? $in->int('sales_order_id', false, 1) : null,
            'school_agreement_id' => $id ? $in->int('school_agreement_id', false, 1) : null,
            'notes'               => $in->str('notes', false, 1000, 'Notes'),
        ];
        $in->done();

        if ($d['owner_user_id'] !== null && !Database::value('SELECT 1 FROM users WHERE user_id = ? AND is_active = 1', [$d['owner_user_id']])) {
            throw AppException::validation(['owner_user_id' => 'Owner not found']);
        }
        if ($d['location_id'] !== null && !Database::value('SELECT 1 FROM locations WHERE id = ? AND is_active = 1', [$d['location_id']])) {
            throw AppException::validation(['location_id' => 'Office / location not found']);
        }
        if ($d['quotation_id'] !== null && !Database::value('SELECT 1 FROM quotations WHERE id = ?', [$d['quotation_id']])) {
            throw AppException::validation(['quotation_id' => 'Quotation not found']);
        }
        if ($d['sales_order_id'] !== null || $d['school_agreement_id'] !== null) {
            $leadPartyVal = $id
                ? Database::value('SELECT l.party_id FROM lead_opportunities o JOIN leads l ON l.id = o.lead_id WHERE o.id = ?', [$id])
                : ($d['lead_id'] ? Database::value('SELECT party_id FROM leads WHERE id = ?', [$d['lead_id']]) : null);
            $leadPartyId = $leadPartyVal !== null ? (int)$leadPartyVal : null;
            self::assertLinks($d['sales_order_id'], $d['school_agreement_id'], $leadPartyId);
        }
        return $d;
    }

    public static function assertLinks(?int $soId, ?int $agrId, ?int $leadPartyId = null): void
    {
        if ($soId !== null) {
            $so = Database::fetch('SELECT id, status, party_id FROM sales_orders WHERE id = ?', [$soId]);
            if (!$so) throw AppException::validation(['sales_order_id' => 'Sales order not found']);
            if (in_array($so['status'], ['draft', 'cancelled'], true)) {
                throw AppException::validation(['sales_order_id' => 'Sales order must be confirmed (not draft or cancelled)']);
            }
            if ($leadPartyId === null || (int)$so['party_id'] !== $leadPartyId) {
                throw AppException::validation(['sales_order_id' => 'Sales order does not belong to this lead\'s contact / school']);
            }
        }
        if ($agrId !== null) {
            $agr = Database::fetch(
                'SELECT sa.id, sa.status, sa.end_date, sa.party_id, sc.party_id AS school_party_id
                   FROM school_agreements sa LEFT JOIN schools sc ON sc.id = sa.school_id
                  WHERE sa.id = ?',
                [$agrId]
            );
            if (!$agr) throw AppException::validation(['school_agreement_id' => 'School agreement not found']);
            if ($agr['status'] !== 'active' || (string)$agr['end_date'] < date('Y-m-d')) {
                throw AppException::validation(['school_agreement_id' => 'School agreement must be active (not cancelled or expired)']);
            }
            $matchesParty = $leadPartyId !== null && (
                ((int)($agr['party_id'] ?? 0) === $leadPartyId) ||
                ((int)($agr['school_party_id'] ?? 0) === $leadPartyId)
            );
            if (!$matchesParty) {
                throw AppException::validation(['school_agreement_id' => 'School agreement does not belong to this lead\'s school / contact']);
            }
        }
    }
}
