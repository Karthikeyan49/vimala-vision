<?php
declare(strict_types=1);

/**
 * TM-03 Quotations — what the field team offers a school, hospital or hostel.
 *
 * Rates are GST-INCLUSIVE, as on the shop's price list: a line of 100 shirts at ₹450 is ₹45,000, of which
 * the 5 % GST is backed out (Pricing::line) — never added on top. The header keeps the split:
 * subtotal (before GST), tax, and total (what the client pays).
 *
 *   draft → sent → won | declined | expired      (a draft may also be declined without ever being sent)
 *
 * Checks:
 *   • a quotation is for a lead or a contact, and every line has a quantity and a rate
 *   • only a draft or sent quotation is edited; a won / declined / expired one is a record
 *   • sending moves a new / contacted / visited lead to "quoted"; winning moves it to "won"
 *   • a sent quotation past its valid-until date turns "expired" by itself
 */
class QuotationController
{
    private const STATUSES = ['draft', 'sent', 'won', 'declined', 'expired'];
    private const NEXT = ['draft' => ['sent', 'declined'], 'sent' => ['won', 'declined', 'expired'], 'won' => [], 'declined' => [], 'expired' => []];
    private const SORTABLE = ['date' => 'q.quote_date', 'quote_no' => 'q.quote_no', 'customer' => 'customer_name', 'total' => 'q.total', 'status' => 'q.status', 'valid' => '(q.valid_until IS NULL) ASC, q.valid_until'];
    private const VALID_DAYS = 30;

    // GET /quotations?status=&lead_id=&party_id=&mine=1&search=
    public function index(Request $request): void
    {
        self::sweepExpired($request);
        $where = ' WHERE 1 = 1';
        $params = [];
        $filterWhere = ' WHERE 1 = 1';
        $filterParams = [];
        $status = (string)$request->query('status', '');
        if (in_array($status, self::STATUSES, true)) { $where .= ' AND q.status = ?'; $params[] = $status; }
        if ($lead = (int)$request->query('lead_id', 0)) { $where .= ' AND q.lead_id = ?'; $params[] = $lead; $filterWhere .= ' AND q.lead_id = ?'; $filterParams[] = $lead; }
        if ($opp = (int)$request->query('opportunity_id', 0)) { $where .= ' AND q.opportunity_id = ?'; $params[] = $opp; $filterWhere .= ' AND q.opportunity_id = ?'; $filterParams[] = $opp; }
        if ($party = (int)$request->query('party_id', 0)) { $where .= ' AND q.party_id = ?'; $params[] = $party; $filterWhere .= ' AND q.party_id = ?'; $filterParams[] = $party; }
        if ((string)$request->query('mine', '') === '1') {
            $uid = (int)$request->user['user_id'];
            $where .= ' AND q.created_by = ?'; $params[] = $uid;
            $filterWhere .= ' AND q.created_by = ?'; $filterParams[] = $uid;
        } elseif ($owner = (int)$request->query('owner_id', 0)) {
            $where .= ' AND q.created_by = ?'; $params[] = $owner;
            $filterWhere .= ' AND q.created_by = ?'; $filterParams[] = $owner;
        }
        if ($locId = (int)$request->query('location_id', 0)) {
            $where .= ' AND COALESCE(o.location_id, l.location_id) = ?'; $params[] = $locId;
            $filterWhere .= ' AND COALESCE(o.location_id, l.location_id) = ?'; $filterParams[] = $locId;
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $searchSql = ' AND (q.quote_no LIKE ? OR l.name LIKE ? OR p.name LIKE ?)';
            $where .= $searchSql;
            $filterWhere .= $searchSql;
            array_push($params, "%$search%", "%$search%", "%$search%");
            array_push($filterParams, "%$search%", "%$search%", "%$search%");
        }
        [$rows, $pg] = ListQuery::run($request,
            'q.id, q.quote_no, q.lead_id, q.opportunity_id, q.party_id, q.parent_quotation_id, q.revision_no, q.declined_reason, q.quote_date, q.valid_until, q.status, q.subtotal, q.tax, q.total, q.created_by, COALESCE(p.name, l.name) AS customer_name,
             l.lead_no, o.opp_no, o.season AS opp_season, u.name AS created_by_name, (SELECT COUNT(*) FROM quotation_lines x WHERE x.quotation_id = q.id) AS line_count',
            'FROM quotations q LEFT JOIN leads l ON l.id = q.lead_id LEFT JOIN lead_opportunities o ON o.id = q.opportunity_id LEFT JOIN parties p ON p.id = q.party_id LEFT JOIN users u ON u.user_id = q.created_by' . $where,
            $params, self::SORTABLE, 'date', 'desc');
        $c = Cast::counts('SELECT q.status AS k, COUNT(*) AS c FROM quotations q LEFT JOIN leads l ON l.id = q.lead_id LEFT JOIN lead_opportunities o ON o.id = q.opportunity_id LEFT JOIN parties p ON p.id = q.party_id' . $filterWhere . ' GROUP BY q.status', $filterParams);
        Response::paginated(Cast::rows($rows, ['subtotal', 'tax', 'total'], [], ['lead_id', 'opportunity_id', 'party_id', 'parent_quotation_id', 'revision_no', 'created_by', 'line_count']), $pg, 200, ['summary' => [
            'counts' => ['all' => array_sum($c)] + array_map('intval', array_merge(array_fill_keys(self::STATUSES, 0), $c)),
        ]]);
    }

    // GET /quotations/{id} — header, lines and the customer's details (the print page uses this too).
    public function show(Request $request): void
    {
        self::sweepExpired($request);
        Response::success(self::load((int)$request->param('id')));
    }

    /**
     * POST /quotations  (Idempotency-Key required)
     * { lead_id? | party_id?, quote_date?, valid_until?, terms?, notes?, send?: bool,
     *   lines: [{ variant_id? | item_id? | description, qty, rate, tax_rate?, uom? }] }
     */
    public function store(Request $request): void
    {
        $d = $this->read($request);
        Idempotency::run($request, 'quotations.create', function () use ($request, $d) {
            $head = $d['head'];
            $head['quote_no'] = Sequence::next('quotation');
            $head['status'] = $d['send'] ? 'sent' : 'draft';
            $head['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('quotations', $head + self::totals($d['lines']));
            foreach ($d['lines'] as $l) Database::insert('quotation_lines', ['quotation_id' => $id] + $l);
            if ($d['send']) {
                if ($head['lead_id'] !== null) self::onSent((int)$head['lead_id']);
                if ($head['opportunity_id'] !== null) OpportunityController::onQuotationSent((int)$head['opportunity_id'], $id, (int)$request->user['user_id']);
            }
            Audit::log($request, 'quotation_created', 'quotations', $id, null, ['quote_no' => $head['quote_no'], 'total' => self::totals($d['lines'])['total'], 'status' => $head['status']]);
            return [self::load($id), 'Quotation ' . $head['quote_no'] . ($d['send'] ? ' saved as sent' : ' saved as draft'), 201];
        }, true);
    }

    // PUT /quotations/{id} — the same body; only a draft quotation is edited in place (sent/expired/declined use revise).
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        $loaded = EditVersion::from($request->body());
        $q = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = Database::fetch('SELECT * FROM quotations WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Quotation');
            if ($loaded !== null && (int)$row['version'] !== $loaded) throw AppException::conflict('Quotation ' . $row['quote_no'] . ' was changed by someone else. Reload it and try again.');
            if ($row['status'] !== 'draft') {
                throw AppException::invalidState('A ' . $row['status'] . ' quotation is a record and is not edited in place. Create a revised quotation instead.');
            }
            $head = $d['head'];
            $head['opportunity_id'] ??= $row['opportunity_id'] !== null ? (int)$row['opportunity_id'] : null;
            Database::update('quotations', $head + self::totals($d['lines']) + ['version' => (int)$row['version'] + 1], ['id' => $id]);
            Database::execute('DELETE FROM quotation_lines WHERE quotation_id = ?', [$id]);
            foreach ($d['lines'] as $l) Database::insert('quotation_lines', ['quotation_id' => $id] + $l);
            Audit::log($request, 'quotation_updated', 'quotations', $id, ['total' => $row['total']], ['total' => self::totals($d['lines'])['total']]);
            return self::load($id);
        });
        Response::success($q, 'Quotation saved');
    }

    /**
     * POST /quotations/{id}/revise — clones a sent / expired / declined quotation into a new revision (revision_no + 1)
     * linked via parent_quotation_id, preserving the original quotation and its lines untouched.
     */
    public function revise(Request $request): void
    {
        $id = (int)$request->param('id');
        $body = $request->body();
        $hasLines = isset($body['lines']) && is_array($body['lines']);
        $q = Database::transaction(function () use ($request, $id, $body, $hasLines) {
            $old = Database::fetch('SELECT * FROM quotations WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Quotation');
            if ($old['status'] === 'won') {
                throw AppException::invalidState('A won quotation cannot be revised.');
            }
            $oldLines = Database::fetchAll('SELECT variant_id, item_id, description, uom, qty, rate, tax_rate, amount FROM quotation_lines WHERE quotation_id = ? ORDER BY id', [$id]);
            if ($hasLines) {
                $parsed = $this->readArray([
                    'lead_id'        => $old['lead_id'] !== null ? (int)$old['lead_id'] : null,
                    'opportunity_id' => $old['opportunity_id'] !== null ? (int)$old['opportunity_id'] : null,
                    'party_id'       => $old['party_id'] !== null ? (int)$old['party_id'] : null,
                    'quote_date'     => $body['quote_date'] ?? date('Y-m-d'),
                    'valid_until'    => $body['valid_until'] ?? null,
                    'terms'          => $body['terms'] ?? $old['terms'],
                    'notes'          => $body['notes'] ?? $old['notes'],
                    'send'           => $body['send'] ?? false,
                    'lines'          => $body['lines'],
                ]);
                $head = $parsed['head'];
                $lines = $parsed['lines'];
                $send = $parsed['send'];
            } else {
                $in = new Input($body);
                $date = $in->date('quote_date', false, 'Quotation date') ?? date('Y-m-d');
                $valid = $in->date('valid_until', false, 'Valid until') ?? date('Y-m-d', strtotime($date . ' +' . self::VALID_DAYS . ' days'));
                $terms = $in->has('terms') ? $in->str('terms', false, 1000, 'Terms') : $old['terms'];
                $notes = $in->has('notes') ? $in->str('notes', false, 1000, 'Notes') : $old['notes'];
                $send = $in->bool('send', false);
                $in->done();
                if ($valid < $date) throw AppException::validation(['valid_until' => 'Valid until is before the quotation date']);
                $head = [
                    'lead_id'        => $old['lead_id'] !== null ? (int)$old['lead_id'] : null,
                    'opportunity_id' => $old['opportunity_id'] !== null ? (int)$old['opportunity_id'] : null,
                    'party_id'       => $old['party_id'] !== null ? (int)$old['party_id'] : null,
                    'quote_date'     => $date,
                    'valid_until'    => $valid,
                    'terms'          => $terms,
                    'notes'          => $notes,
                ];
                $lines = [];
                foreach ($oldLines as $ol) {
                    $lines[] = [
                        'variant_id'  => $ol['variant_id'] !== null ? (int)$ol['variant_id'] : null,
                        'item_id'     => $ol['item_id'] !== null ? (int)$ol['item_id'] : null,
                        'description' => $ol['description'],
                        'uom'         => $ol['uom'] ?? 'pc',
                        'qty'         => (float)$ol['qty'],
                        'rate'        => (float)$ol['rate'],
                        'tax_rate'    => (float)$ol['tax_rate'],
                        'amount'      => (float)$ol['amount'],
                    ];
                }
            }
            $rootId = $old['parent_quotation_id'] !== null ? (int)$old['parent_quotation_id'] : (int)$old['id'];
            $maxRev = (int)Database::value('SELECT COALESCE(MAX(revision_no), 1) FROM quotations WHERE id = ? OR parent_quotation_id = ?', [$rootId, $rootId]);
            $revNo = max((int)($old['revision_no'] ?? 1) + 1, $maxRev + 1);
            $quoteNo = Sequence::next('quotation');
            $head['quote_no'] = $quoteNo;
            $head['parent_quotation_id'] = (int)$old['id'];
            $head['revision_no'] = $revNo;
            $head['status'] = $send ? 'sent' : 'draft';
            $head['created_by'] = (int)$request->user['user_id'];
            $newId = Database::insert('quotations', $head + self::totals($lines));
            foreach ($lines as $l) {
                Database::insert('quotation_lines', ['quotation_id' => $newId] + $l);
            }
            if ($send) {
                if ($head['lead_id'] !== null) self::onSent((int)$head['lead_id']);
                if ($head['opportunity_id'] !== null) OpportunityController::onQuotationSent((int)$head['opportunity_id'], $newId, (int)$request->user['user_id']);
            }
            Audit::log($request, 'quotation_revised', 'quotations', $newId, ['parent_quotation_id' => (int)$old['id'], 'parent_quote_no' => $old['quote_no']], ['quote_no' => $quoteNo, 'revision_no' => $revNo]);
            return self::load($newId);
        });
        Response::success($q, 'Revised quotation ' . $q['quote_no'] . ' (Rev ' . $q['revision_no'] . ') created', 201);
    }

    // POST /quotations/{id}/status { status: sent | won | declined | expired, declined_reason? }
    public function status(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $to = $in->enum('status', ['sent', 'won', 'declined', 'expired'], true, null, 'Status');
        $reason = $in->str('declined_reason', false, 255, 'Declined reason') ?? $in->str('reason', false, 255, 'Declined reason');
        $in->done();
        if ($to === 'declined' && ($reason === null || trim($reason) === '')) {
            throw AppException::validation(['declined_reason' => 'Say why the quotation was declined']);
        }
        $q = Database::transaction(function () use ($request, $id, $to, $reason) {
            $row = Database::fetch('SELECT * FROM quotations WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Quotation');
            if ($row['status'] === $to) return self::load($id);
            if (!in_array($to, self::NEXT[$row['status']], true)) throw AppException::invalidState('A ' . $row['status'] . ' quotation cannot become ' . $to . '.');
            if ($to === 'sent' && (float)$row['total'] <= 0 && !Database::value('SELECT 1 FROM quotation_lines WHERE quotation_id = ?', [$id])) throw AppException::businessRule('Add at least one line before sending.');
            Database::execute('UPDATE quotations SET status = ?, declined_reason = ?, version = version + 1 WHERE id = ?', [$to, $to === 'declined' ? $reason : $row['declined_reason'], $id]);
            $oppId = $row['opportunity_id'] !== null ? (int)$row['opportunity_id'] : null;
            if ($oppId === null && $row['lead_id'] !== null) {
                $curOpp = Database::value('SELECT current_opportunity_id FROM leads WHERE id = ?', [(int)$row['lead_id']]);
                if ($curOpp !== null) $oppId = (int)$curOpp;
            }
            if ($row['lead_id'] !== null) {
                if ($to === 'sent') self::onSent((int)$row['lead_id']);
                if ($to === 'won') {
                    $oppD11Won = $oppId !== null && (bool)Database::value(
                        "SELECT 1 FROM lead_opportunities WHERE id = ? AND stage = 'won' AND (sales_order_id IS NOT NULL OR school_agreement_id IS NOT NULL)",
                        [$oppId]
                    );
                    if ($oppD11Won) {
                        Database::execute("UPDATE leads SET stage = 'won', lost_reason = NULL, stage_changed_at = ?, version = version + 1 WHERE id = ? AND stage NOT IN ('won','lost')", [date('Y-m-d H:i:s'), (int)$row['lead_id']]);
                    } else {
                        Database::execute("UPDATE leads SET stage = 'negotiation', lost_reason = NULL, stage_changed_at = ?, version = version + 1 WHERE id = ? AND stage IN ('new','contacted','visited','quoted')", [date('Y-m-d H:i:s'), (int)$row['lead_id']]);
                    }
                }
            }
            if ($oppId !== null) {
                if ($to === 'sent') OpportunityController::onQuotationSent($oppId, $id, (int)$request->user['user_id']);
                if ($to === 'won') OpportunityController::onQuotationWon($oppId, $id, (int)$request->user['user_id']);
            }
            Audit::log($request, 'quotation_' . $to, 'quotations', $id, ['status' => $row['status']], ['status' => $to, 'declined_reason' => $to === 'declined' ? $reason : null]);
            return self::load($id);
        });
        Response::success($q, 'Quotation ' . $to);
    }

    // ── Internals ─────────────────────────────────────────────────────────────

    public static function load(int $id): array
    {
        $q = Database::fetch(
            'SELECT q.*, l.lead_no, l.name AS lead_name, l.org_type AS lead_org_type, l.contact_person AS lead_contact, l.phone AS lead_phone, l.city AS lead_city, l.party_id AS lead_party_id,
                    o.opp_no, o.season AS opp_season, o.stage AS opp_stage,
                    p.code AS party_code, p.name AS party_name, p.contact_person AS party_contact, p.mobile AS party_mobile, p.gstin AS party_gstin, p.address AS party_address, p.city AS party_city,
                    (SELECT sc.id FROM schools sc WHERE sc.party_id = COALESCE(q.party_id, l.party_id) ORDER BY sc.id LIMIT 1) AS school_id,
                    pq.quote_no AS parent_quote_no,
                    u.name AS created_by_name
               FROM quotations q
               LEFT JOIN leads l ON l.id = q.lead_id
               LEFT JOIN lead_opportunities o ON o.id = q.opportunity_id
               LEFT JOIN parties p ON p.id = COALESCE(q.party_id, l.party_id)
               LEFT JOIN quotations pq ON pq.id = q.parent_quotation_id
               LEFT JOIN users u ON u.user_id = q.created_by
              WHERE q.id = ?', [$id]);
        if (!$q) throw AppException::notFound('Quotation');
        $q = Cast::row($q, ['subtotal', 'tax', 'total'], [], ['lead_id', 'opportunity_id', 'party_id', 'lead_party_id', 'school_id', 'parent_quotation_id', 'revision_no', 'created_by', 'version']);
        $q['party_id'] ??= $q['lead_party_id'] ?? null;
        $q['customer_name'] = $q['party_name'] ?? $q['lead_name'];
        $q['customer_contact'] = $q['party_contact'] ?? $q['lead_contact'];
        $q['customer_phone'] = $q['party_mobile'] ?? $q['lead_phone'];
        $q['customer_address'] = $q['party_address'];
        $q['customer_city'] = $q['party_city'] ?? $q['lead_city'];
        $q['lines'] = Cast::rows(Database::fetchAll('SELECT * FROM quotation_lines WHERE quotation_id = ? ORDER BY id', [$id]), ['qty', 'rate', 'tax_rate', 'amount'], [], ['variant_id', 'item_id']);
        $q['revisions'] = Cast::rows(Database::fetchAll(
            'SELECT id, quote_no, revision_no, quote_date, status, total FROM quotations WHERE (id = ? OR parent_quotation_id = ? OR id = ?) AND id <> ? ORDER BY revision_no DESC, id DESC',
            [$q['parent_quotation_id'] ?? $id, $q['parent_quotation_id'] ?? $id, $id, $id]
        ), ['total'], [], ['id', 'revision_no']);
        $q['expired'] = $q['status'] === 'expired' || ($q['status'] === 'sent' && $q['valid_until'] < date('Y-m-d'));
        return $q;
    }

    /** A sent quotation past its date is expired — exposed as public static for nightly cron and audited with opportunity timeline events. */
    public static function sweepExpired(?Request $request = null): int
    {
        $rows = Database::fetchAll("SELECT id, quote_no, lead_id, opportunity_id, valid_until FROM quotations WHERE status = 'sent' AND valid_until < CURDATE()");
        if (!$rows) return 0;
        $count = 0;
        $now = date('Y-m-d H:i:s');
        foreach ($rows as $r) {
            $qid = (int)$r['id'];
            $updated = Database::execute("UPDATE quotations SET status = 'expired', version = version + 1 WHERE id = ? AND status = 'sent'", [$qid]);
            if ($updated > 0) {
                $count++;
                Audit::log($request, 'quotation_expired', 'quotations', $qid, ['status' => 'sent'], ['status' => 'expired', 'valid_until' => $r['valid_until']]);
                if ($r['opportunity_id'] !== null) {
                    Database::insert('lead_opportunity_events', [
                        'opportunity_id'  => (int)$r['opportunity_id'],
                        'event_type'      => 'note',
                        'from_stage'      => null,
                        'to_stage'        => null,
                        'seconds_in_from' => null,
                        'note'            => 'Quotation ' . $r['quote_no'] . ' expired (valid until ' . $r['valid_until'] . ')',
                        'ref_type'        => 'quotation',
                        'ref_id'          => $qid,
                        'by_user_id'      => $request && isset($request->user['user_id']) ? (int)$request->user['user_id'] : null,
                        'at'              => $now,
                    ]);
                }
            }
        }
        return $count;
    }

    /** A lead that has been visited or merely contacted is "quoted" once a quotation goes out. */
    private static function onSent(int $leadId): void
    {
        if ($leadId > 0) Database::execute("UPDATE leads SET stage = 'quoted', stage_changed_at = ?, version = version + 1 WHERE id = ? AND stage IN ('new','contacted','visited')", [date('Y-m-d H:i:s'), $leadId]);
    }

    /** subtotal (before GST), tax and total from the lines — each line's tax is backed out of its inclusive amount. */
    public static function totals(array $lines): array
    {
        $sub = 0.0; $tax = 0.0; $total = 0.0;
        foreach ($lines as $l) {
            $m = Pricing::line((float)$l['qty'], (float)$l['rate'], 0.0, (float)$l['tax_rate'], true);
            $sub += $m['taxable']; $tax += $m['tax']; $total += $m['total'];
        }
        return ['subtotal' => round($sub, 2), 'tax' => round($tax, 2), 'total' => round($total, 2)];
    }

    private function read(Request $request): array
    {
        return $this->readArray($request->body());
    }

    private function readArray(array $body): array
    {
        $in = new Input($body);
        $leadId = $in->int('lead_id', false, 1);
        $oppId = $in->int('opportunity_id', false, 1);
        $partyId = $in->int('party_id', false, 1);
        $date = $in->date('quote_date', false, 'Quotation date') ?? date('Y-m-d');
        $valid = $in->date('valid_until', false, 'Valid until') ?? date('Y-m-d', strtotime($date . ' +' . self::VALID_DAYS . ' days'));
        $terms = $in->str('terms', false, 1000, 'Terms');
        $notes = $in->str('notes', false, 1000, 'Notes');
        $send = $in->bool('send', false);
        $lines = [];
        foreach ($in->rows('lines', true, 100) as $n => $raw) {
            $r = new Input($raw);
            $variantId = $r->int('variant_id', false, 1);
            $itemId = $r->int('item_id', false, 1);
            $desc = $r->str('description', false, 255, 'Description');
            $qty = $r->qty('qty', true, false, 'Quantity');
            $rate = $r->money('rate', true, true, 9999999.99, 'Rate');
            $tax = $r->num('tax_rate', false, 0, 28, 'GST %');
            $uom = $r->str('uom', false, 10, 'Unit');
            if ($variantId === null && $itemId === null && $desc === null) $r->fail('description', 'Pick an item or type a description');
            $in->absorb($r, "lines.$n");
            $lines[] = ['variant_id' => $variantId, 'item_id' => $itemId, 'description' => $desc, 'uom' => $uom, 'qty' => $qty, 'rate' => $rate, 'tax_rate' => $tax];
        }
        $in->done();
        if ($leadId === null && $oppId === null && $partyId === null) throw AppException::validation(['lead_id' => 'Choose the lead or contact this quotation is for']);
        if ($valid < $date) throw AppException::validation(['valid_until' => 'Valid until is before the quotation date']);
        if ($oppId !== null) {
            $opp = Database::fetch('SELECT id, lead_id FROM lead_opportunities WHERE id = ?', [$oppId]);
            if (!$opp) throw AppException::validation(['opportunity_id' => 'Opportunity not found']);
            if ($leadId !== null && (int)$opp['lead_id'] !== $leadId) {
                throw AppException::validation(['opportunity_id' => 'Opportunity belongs to a different lead']);
            }
            $leadId ??= (int)$opp['lead_id'];
        }
        if ($leadId !== null) {
            $lead = Database::fetch('SELECT id, party_id, current_opportunity_id FROM leads WHERE id = ?', [$leadId]);
            if (!$lead) throw AppException::validation(['lead_id' => 'Lead not found']);
            $partyId ??= $lead['party_id'] !== null ? (int)$lead['party_id'] : null;
            if ($oppId === null && $lead['current_opportunity_id'] !== null) {
                $oppId = (int)$lead['current_opportunity_id'];
            }
        }
        if ($partyId !== null && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$partyId])) throw AppException::validation(['party_id' => 'Contact not found']);
        foreach ($lines as $n => &$l) {
            if ($l['variant_id'] !== null) {
                $v = Database::fetch('SELECT v.item_id, i.uom, i.tax_rate, ' . Stock::LABEL_SQL . ' AS label FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [$l['variant_id']]);
                if (!$v) throw AppException::validation(["lines.$n.variant_id" => 'Item not found']);
                $l['item_id'] = (int)$v['item_id'];
                $l['description'] ??= $v['label'];
                $l['uom'] ??= $v['uom'];
                $l['tax_rate'] ??= (float)($v['tax_rate'] ?? 0);
            } elseif ($l['item_id'] !== null) {
                $i = Database::fetch('SELECT name, uom, tax_rate FROM items WHERE id = ?', [$l['item_id']]);
                if (!$i) throw AppException::validation(["lines.$n.item_id" => 'Item not found']);
                $l['description'] ??= $i['name'];
                $l['uom'] ??= $i['uom'];
                $l['tax_rate'] ??= (float)($i['tax_rate'] ?? 0);
            }
            $l['tax_rate'] ??= 0.0;
            $l['uom'] ??= 'pc';
            $l['amount'] = Pricing::line((float)$l['qty'], (float)$l['rate'], 0.0, (float)$l['tax_rate'], true)['total'];
        }
        unset($l);
        return [
            'head' => ['lead_id' => $leadId, 'opportunity_id' => $oppId, 'party_id' => $partyId, 'quote_date' => $date, 'valid_until' => $valid, 'terms' => $terms, 'notes' => $notes],
            'lines' => $lines, 'send' => $send,
        ];
    }
}
