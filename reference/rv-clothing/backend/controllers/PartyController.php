<?php
declare(strict_types=1);

/**
 * MD-03 Contacts — ONE directory for suppliers, retail customers, schools,
 * hospitals / B2B buyers and job-work partners, with role flags.
 * Checks (blueprint MD-03):
 *   • one party may be both customer and supplier
 *   • the same GSTIN gives a duplicate WARNING (409 duplicate_warning) — the
 *     user may confirm and save anyway; nothing is overwritten
 *   • no deletion once transactions exist — the party is deactivated instead
 */
class PartyController
{
    private const SORTABLE = ['name' => 'p.name', 'code' => 'p.code', 'city' => 'p.city', 'updated' => 'p.updated_at'];
    private const ROLE_COLS = ['supplier' => 'is_supplier', 'customer' => 'is_customer', 'school' => 'is_school', 'institution' => 'is_institution', 'job_worker' => 'is_job_worker'];
    private const BOOLS = ['is_supplier', 'is_customer', 'is_school', 'is_institution', 'is_job_worker', 'is_active'];
    private const KYC_FIELDS = ['pan', 'state_code', 'gst_registration', 'shipping_address', 'msme_type', 'msme_no', 'bank_name', 'bank_account', 'bank_ifsc', 'tds_section', 'tds_rate', 'notes'];
    private const FLOATS = ['credit_limit', 'tds_rate', 'opening_balance'];

    // GET /parties?role=&status=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $role = (string)$request->query('role', '');
        if (isset(self::ROLE_COLS[$role])) $where .= ' AND p.' . self::ROLE_COLS[$role] . ' = 1';
        if ($role === 'customers') $where .= ' AND (p.is_customer = 1 OR p.is_school = 1 OR p.is_institution = 1)';
        $status = (string)$request->query('status', '');
        if ($status === 'active') $where .= ' AND p.is_active = 1';
        if ($status === 'inactive') $where .= ' AND p.is_active = 0';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (p.name LIKE ? OR p.code LIKE ? OR p.mobile LIKE ? OR p.gstin LIKE ? OR p.city LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $showBalance = Permission::can($request->user, 'accounts.view');
        [$rows, $pg] = ListQuery::run($request,
            // The same "to collect" as the Customers screen and "to pay" as the Vendors screen.
            'p.*' . ($showBalance ? ', ' . CreditControl::outstandingSql('p') . ' AS receivable, ' . VendorController::PAYABLE_SQL . ' AS payable' : ''),
            'FROM parties p' . $where, $params, self::SORTABLE, 'name');

        $counts = Database::fetch(
            'SELECT COUNT(*) AS all_count, SUM(is_supplier) AS supplier, SUM(is_customer OR is_school OR is_institution) AS customers, SUM(is_job_worker) AS job_worker FROM parties'
        );
        Response::paginated(Cast::rows($rows, ['credit_limit', 'receivable', 'payable', 'tds_rate', 'opening_balance'], self::BOOLS, ['credit_days', 'lead_days', 'version']), $pg, 200, [
            'summary' => ['counts' => ['all' => (int)$counts['all_count'], 'supplier' => (int)$counts['supplier'], 'customers' => (int)$counts['customers'], 'job_worker' => (int)$counts['job_worker']]],
        ]);
    }

    // GET /parties/search?q=&role=supplier|customers|job_worker|school&limit=&page=
    public function search(Request $request): void
    {
        $q = trim((string)$request->query('q', ''));
        $role = (string)$request->query('role', '');
        $params = [];
        $where = 'WHERE is_active = 1';
        if (isset(self::ROLE_COLS[$role])) $where .= ' AND ' . self::ROLE_COLS[$role] . ' = 1';
        if ($role === 'customers') $where .= ' AND (is_customer = 1 OR is_school = 1 OR is_institution = 1)';
        if ($q !== '') { $where .= ' AND (name LIKE ? OR code LIKE ? OR mobile LIKE ? OR gstin = ?)'; array_push($params, "%$q%", "%$q%", "%$q%", strtoupper($q)); }
        $limit = max(1, min(50, (int)$request->query('limit', 20)));
        $page = max(1, min(ListQuery::MAX_PAGE, (int)$request->query('page', 1)));
        $offset = ($page - 1) * $limit;
        $total = (int)Database::value("SELECT COUNT(*) FROM parties $where", $params);
        Response::paginated(Cast::rows(Database::fetchAll(
            "SELECT id, code, name, mobile, city, gstin, lead_days, credit_days, credit_limit, payment_terms, is_supplier, is_customer, is_school, is_institution, is_job_worker
               FROM parties $where ORDER BY name, id LIMIT $limit OFFSET $offset", $params
        ), ['credit_limit'], self::BOOLS, ['lead_days', 'credit_days']),
            ['total' => $total, 'page' => $page, 'per_page' => $limit, 'total_pages' => max(1, (int)ceil($total / $limit))]);
    }

    // GET /parties/{id}  — the party with its account view (MD-03 "Ledger")
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $p = Database::fetch('SELECT * FROM parties WHERE id = ?', [$id]);
        if (!$p) throw AppException::notFound('Contact');
        $out = ['party' => Cast::row($p, self::FLOATS, self::BOOLS, ['credit_days', 'lead_days', 'version'])];
        $out['contacts'] = self::contactsOf($id);
        $out['schools'] = Database::fetchAll('SELECT id, code, name, season FROM schools WHERE party_id = ?', [$id]);
        $out['units'] = Database::fetchAll('SELECT id, code, name FROM locations WHERE party_id = ?', [$id]);
        if (Permission::can($request->user, 'accounts.view')) {
            // One ledger for every screen (services/AccountsLedger.php): the same lines, opening balance and closing as
            // Statements; "to collect" is the Customers screen's outstanding and "to pay" the Vendors screen's payable.
            $st = AccountsLedger::statement($id, '1900-01-01', date('Y-m-d'));
            $out['ledger'] = array_map(fn(array $l) => ['doc_date' => $l['date'], 'doc_no' => $l['doc_no'], 'doc' => $l['kind'], 'debit' => $l['debit'], 'credit' => $l['credit'], 'balance' => $l['balance']],
                array_slice(array_reverse($st['lines']), 0, 200));
            $out['balance'] = [
                'receivable' => round((float)Database::value('SELECT ' . CreditControl::outstandingSql('p') . ' FROM parties p WHERE p.id = ?', [$id]), 2),
                'payable'    => VendorController::payableOf($id),
                'opening'    => $st['opening'],
                'closing'    => $st['closing'],
            ];
        }
        $out['recent'] = [
            'purchase_orders' => Cast::rows(Database::fetchAll('SELECT id, po_no, po_date, status, total FROM purchase_orders WHERE supplier_id = ? ORDER BY id DESC LIMIT 10', [$id]), ['total']),
            'sales_orders'    => Cast::rows(Database::fetchAll('SELECT id, so_no, order_date, channel, status, total FROM sales_orders WHERE party_id = ? ORDER BY id DESC LIMIT 10', [$id]), ['total']),
        ];
        Response::success($out);
    }

    // POST /parties  { …, confirm_duplicate? }
    public function store(Request $request): void
    {
        $data = $this->read($request);
        $warnings = [];
        $data = $this->resolveKyc($data, [], new Input($request->body()), $warnings);
        $confirm = (new Input($request->body()))->bool('confirm_duplicate');
        $row = Database::transaction(function () use ($request, $data, $confirm) {
            $this->duplicateCheck($data, null, $confirm);
            $data['code'] = Sequence::nextUnique('party', 'parties', 'code');
            $id = Database::insert('parties', $data);
            Audit::log($request, 'party_created', 'parties', $id, null, $data);
            return Database::fetch('SELECT * FROM parties WHERE id = ?', [$id]);
        });
        $out = Cast::row($row, self::FLOATS, self::BOOLS) + ['warnings' => $warnings];
        Response::success($out, 'Contact created', 201, ['warnings' => $warnings]);
    }

    // PUT /parties/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $data = $this->read($request);
        $body = new Input($request->body());
        $confirm = $body->bool('confirm_duplicate');
        $loaded = EditVersion::from($request->body());
        $warnings = [];
        $row = Database::transaction(function () use ($request, $id, $data, $confirm, $loaded, $body, &$warnings) {
            $row = Database::fetch('SELECT * FROM parties WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Contact');
            EditVersion::assert($row, $loaded, 'Contact ' . $row['name']);
            $data = $this->resolveKyc($data, $row, $body, $warnings);
            $this->duplicateCheck($data, $id, $confirm);
            [$old, $new] = Audit::diff($row, $data);
            if ($new) {
                EditVersion::update('parties', $data, $id, (int)$row['version'], 'Contact ' . $row['name']);
                Audit::log($request, isset($new['credit_limit']) || isset($new['credit_days']) ? 'party_credit_changed' : 'party_updated', 'parties', $id, $old, $new);
            }
            return Database::fetch('SELECT * FROM parties WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, self::FLOATS, self::BOOLS) + ['warnings' => $warnings], 'Contact saved', 200, ['warnings' => $warnings]);
    }

    // DELETE /parties/{id} — removed only when nothing references it; otherwise deactivated.
    public function destroy(Request $request): void
    {
        $id = (int)$request->param('id');
        $kept = Database::transaction(function () use ($request, $id) {
            $row = Database::fetch('SELECT * FROM parties WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Contact');
            $used = Database::value(
                'SELECT (SELECT COUNT(*) FROM purchase_orders WHERE supplier_id = ?) + (SELECT COUNT(*) FROM sales_orders WHERE party_id = ?)
                      + (SELECT COUNT(*) FROM payments WHERE party_id = ?) + (SELECT COUNT(*) FROM invoices WHERE party_id = ?)
                      + (SELECT COUNT(*) FROM supplier_bills WHERE supplier_id = ?) + (SELECT COUNT(*) FROM schools WHERE party_id = ?)
                      + (SELECT COUNT(*) FROM locations WHERE party_id = ?) + (SELECT COUNT(*) FROM pos_bills WHERE party_id = ?)
                      + (SELECT COUNT(*) FROM students WHERE party_id = ?) + (SELECT COUNT(*) FROM price_rules WHERE party_id = ?)
                      + (SELECT COUNT(*) FROM measurement_records WHERE party_id = ?) + (SELECT COUNT(*) FROM stitch_jobs WHERE outside_party_id = ?)',
                array_fill(0, 12, $id)
            );
            if ((int)$used > 0) {
                Database::execute('UPDATE parties SET is_active = 0, version = version + 1 WHERE id = ?', [$id]);
                Audit::log($request, 'party_deactivated', 'parties', $id, null, ['reason' => 'has transactions']);
                return true;
            }
            Database::execute('DELETE FROM parties WHERE id = ?', [$id]);
            Audit::log($request, 'party_deleted', 'parties', $id, $row, null);
            return false;
        });
        Response::success(['kept_for_history' => $kept], $kept ? 'Contact has transactions, so it was deactivated instead of deleted' : 'Contact deleted');
    }

    /**
     * The cross-field rules of the KYC block, on top of what was typed (and what is stored, on an edit):
     *   • a GSTIN gives the state (its first two digits) and the PAN (characters 3–12) when they are not typed;
     *     a state or PAN that disagrees with the GSTIN is refused
     *   • PAN and IFSC must have the right shape; a registered party needs a GSTIN
     *   • a wrong GSTIN check digit, an unknown state in it or an odd Udyam number is only a warning (`warnings`)
     * @param string[] $warnings filled with plain sentences
     */
    private function resolveKyc(array $data, array $stored, Input $body, array &$warnings): array
    {
        $errors = [];
        $m = fn(string $k) => array_key_exists($k, $data) ? $data[$k] : ($stored[$k] ?? null);
        $gstin = $m('gstin');
        $gstinTyped = array_key_exists('gstin', $data) && ($stored['gstin'] ?? null) !== $data['gstin'];
        if ($gstin) {
            $prefix = substr($gstin, 0, 2);
            $known = isset(Gst::STATES[$prefix]);
            if (!Gst::validGstin($gstin)) {
                $warnings[] = 'The GSTIN ' . $gstin . ' does not pass the GST check digit. Check it against the supplier\'s registration certificate.';
            }
            if (!$known) {
                $warnings[] = 'The first two digits of the GSTIN (' . $prefix . ') are not a GST state code, so the state was not filled in.';
            } else {
                $typedState = $body->has('state_code') ? $data['state_code'] : null;
                if ($typedState !== null && $typedState !== $prefix) {
                    $errors['state_code'] = 'The GSTIN is for ' . Gst::stateLabel($prefix) . ', but the state says ' . (Gst::stateLabel($typedState) ?: $typedState) . '. Fix one of them.';
                } elseif ($typedState === null && ($gstinTyped || $m('state_code') === null)) {
                    $data['state_code'] = $prefix;
                }
            }
            $pan = Gst::panOfGstin($gstin);
            $typedPan = $body->has('pan') ? $data['pan'] : null;
            if ($typedPan !== null && $pan !== null && $typedPan !== $pan) {
                $errors['pan'] = 'The PAN does not match the GSTIN (characters 3 to 12 of the GSTIN are ' . $pan . ').';
            } elseif ($typedPan === null && $pan !== null && ($gstinTyped || $m('pan') === null)) {
                $data['pan'] = $pan;
            }
        }
        $st = $m('state_code');
        if ($st !== null && !isset(Gst::STATES[$st])) $errors['state_code'] = 'Choose a state from the list';
        if (($p = $m('pan')) !== null && !Gst::validPan($p)) $errors['pan'] = 'PAN must be 5 letters, 4 digits and a letter (like ABCDE1234F)';
        if (($f = $m('bank_ifsc')) !== null && !Gst::validIfsc($f)) $errors['bank_ifsc'] = 'IFSC must be 4 letters, a 0 and 6 letters or digits (like SBIN0001234)';
        if (($a = $m('bank_account')) !== null && !preg_match('/^[0-9A-Za-z]{4,30}$/', $a)) $errors['bank_account'] = 'Account number has digits only (4 to 30)';
        if (($u = $m('msme_no')) !== null && !preg_match('/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/', $u)) $warnings[] = 'The Udyam number ' . $u . ' is not in the usual form UDYAM-TN-00-0000000.';
        $typedReg = array_key_exists('gst_registration', $data) ? $data['gst_registration'] : null;
        $cur = $stored['gst_registration'] ?? 'unregistered';
        if ($typedReg !== null) {
            if (!$gstin && in_array($typedReg, ['regular', 'composition', 'sez'], true)) $errors['gst_registration'] = 'A registered supplier needs a GSTIN. Enter it, or choose Unregistered.';
            $reg = $typedReg;
        } elseif ($gstin) {
            $reg = in_array($cur, ['unregistered', 'consumer', 'overseas'], true) ? 'regular' : $cur;
        } else {
            $reg = in_array($cur, ['regular', 'composition', 'sez'], true) ? 'unregistered' : $cur;
        }
        $data['gst_registration'] = $reg;
        if ($errors) throw AppException::validation($errors);
        return $data;
    }

    // ── Contacts of a party (several people, one primary) ────────────────────────────────

    public static function contactsOf(int $partyId): array
    {
        return Cast::rows(Database::fetchAll('SELECT * FROM party_contacts WHERE party_id = ? ORDER BY is_primary DESC, id', [$partyId]), [], ['is_primary'], ['id', 'party_id']);
    }

    // GET /parties/{id}/contacts
    public function contacts(Request $request): void
    {
        $id = (int)$request->param('id');
        if (!Database::value('SELECT 1 FROM parties WHERE id = ?', [$id])) throw AppException::notFound('Contact');
        Response::success(self::contactsOf($id));
    }

    // POST /parties/{id}/contacts { name, designation?, phone?, email?, is_primary?, notes? }
    public function addContact(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->readContact($request);
        $c = Database::transaction(function () use ($request, $id, $d) {
            if (!Database::fetch('SELECT id FROM parties WHERE id = ? FOR UPDATE', [$id])) throw AppException::notFound('Contact');
            $first = !Database::value('SELECT 1 FROM party_contacts WHERE party_id = ?', [$id]);
            $primary = $d['is_primary'] || $first;
            if ($primary) Database::execute('UPDATE party_contacts SET is_primary = 0 WHERE party_id = ?', [$id]);
            $cid = Database::insert('party_contacts', ['party_id' => $id, 'is_primary' => $primary ? 1 : 0] + array_diff_key($d, ['is_primary' => 1]));
            Audit::log($request, 'party_contact_added', 'party_contacts', $cid, null, ['party_id' => $id, 'name' => $d['name']]);
            return self::contactsOf($id);
        });
        Response::success($c, 'Contact person added', 201);
    }

    // PUT /party-contacts/{id}
    public function updateContact(Request $request): void
    {
        $cid = (int)$request->param('id');
        $d = $this->readContact($request);
        $c = Database::transaction(function () use ($request, $cid, $d) {
            $row = Database::fetch('SELECT * FROM party_contacts WHERE id = ? FOR UPDATE', [$cid]);
            if (!$row) throw AppException::notFound('Contact person');
            $pid = (int)$row['party_id'];
            EditVersion::claim('party_contacts', $cid, EditVersion::from($request->body()), 'This contact person');
            if ($d['is_primary']) Database::execute('UPDATE party_contacts SET is_primary = 0 WHERE party_id = ? AND id <> ?', [$pid, $cid]);
            // The only primary cannot be un-set: a party with contacts always has one.
            $primary = $d['is_primary'] || ((int)$row['is_primary'] === 1 && !Database::value('SELECT 1 FROM party_contacts WHERE party_id = ? AND id <> ? AND is_primary = 1', [$pid, $cid]));
            Database::update('party_contacts', array_diff_key($d, ['is_primary' => 1]) + ['is_primary' => $primary ? 1 : 0], ['id' => $cid]);
            Audit::log($request, 'party_contact_updated', 'party_contacts', $cid, null, $d);
            return self::contactsOf($pid);
        });
        Response::success($c, 'Contact person saved');
    }

    // DELETE /party-contacts/{id}
    public function deleteContact(Request $request): void
    {
        $cid = (int)$request->param('id');
        $c = Database::transaction(function () use ($request, $cid) {
            $row = Database::fetch('SELECT * FROM party_contacts WHERE id = ? FOR UPDATE', [$cid]);
            if (!$row) throw AppException::notFound('Contact person');
            $pid = (int)$row['party_id'];
            Database::execute('DELETE FROM party_contacts WHERE id = ?', [$cid]);
            if ((int)$row['is_primary'] === 1) Database::execute('UPDATE party_contacts SET is_primary = 1 WHERE party_id = ? ORDER BY id LIMIT 1', [$pid]);
            Audit::log($request, 'party_contact_removed', 'party_contacts', $cid, ['name' => $row['name']], null);
            return self::contactsOf($pid);
        });
        Response::success($c, 'Contact person removed');
    }

    private function readContact(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'name'        => $in->str('name', true, 120, 'Name'),
            'designation' => $in->str('designation', false, 80),
            'phone'       => $in->phone('phone', false, 'Phone'),
            'email'       => $in->str('email', false, 190),
            'notes'       => $in->str('notes', false, 255),
            'is_primary'  => $in->bool('is_primary'),
        ];
        if ($d['email'] !== null && !filter_var($d['email'], FILTER_VALIDATE_EMAIL)) $in->fail('email', 'Email is not valid');
        $in->done();
        if ($d['email'] !== null) $d['email'] = strtolower($d['email']);
        return $d;
    }

    private function duplicateCheck(array $data, ?int $exceptId, bool $confirmed): void
    {
        if ($confirmed) return;
        $dups = [];
        if ($data['gstin']) {
            foreach (Database::fetchAll('SELECT id, code, name FROM parties WHERE gstin = ? AND id <> ?', [$data['gstin'], $exceptId ?? 0]) as $d) $dups[] = $d + ['match' => 'GSTIN'];
        }
        if ($data['mobile']) {
            foreach (Database::fetchAll('SELECT id, code, name FROM parties WHERE mobile = ? AND id <> ?', [$data['mobile'], $exceptId ?? 0]) as $d) $dups[] = $d + ['match' => 'mobile'];
        }
        if ($dups) {
            throw new AppException(
                'Another contact has the same ' . $dups[0]['match'] . ': ' . $dups[0]['name'] . ' (' . $dups[0]['code'] . '). Save anyway?',
                409, 'duplicate_warning', ['duplicates' => $dups]
            );
        }
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $roles = $request->input('roles');
        $roles = is_array($roles) ? $roles : [];
        $data = [
            'name'           => $in->str('name', true, 160, 'Party name'),
            'mobile'         => $in->phone('mobile', true, 'Mobile'),
            'email'          => $in->str('email', false, 190),
            'gstin'          => ($g = $in->str('gstin', false, 15)) ? strtoupper($g) : null,
            'address'        => $in->str('address', false, 255),
            'city'           => $in->str('city', false, 80),
            'pin'            => $in->str('pin', false, 10),
            'contact_person' => $in->str('contact_person', false, 120),
            'credit_days'    => $in->int('credit_days', false, 0, 365),
            'credit_limit'   => $in->money('credit_limit', false, true),
            'payment_terms'  => $in->str('payment_terms', false, 120),
            'lead_days'      => $in->int('lead_days', false, 0, 365),
            'is_active'      => $in->bool('is_active', true) ? 1 : 0,
        ];
        foreach (self::ROLE_COLS as $role => $col) $data[$col] = in_array($role, $roles, true) ? 1 : 0;
        // KYC (PU-a): only the fields the request names are touched, so an older form that does not send them keeps what is stored.
        if ($in->has('pan')) $data['pan'] = ($v = $in->str('pan', false, 10, 'PAN')) ? strtoupper($v) : null;
        if ($in->has('state_code')) $data['state_code'] = $in->str('state_code', false, 2, 'State');
        if ($in->has('gst_registration')) $data['gst_registration'] = $in->enum('gst_registration', ['regular', 'composition', 'unregistered', 'consumer', 'sez', 'overseas'], false, null, 'GST registration');
        if ($in->has('shipping_address')) $data['shipping_address'] = $in->str('shipping_address', false, 255, 'Shipping address');
        if ($in->has('msme_type')) $data['msme_type'] = $in->enum('msme_type', ['micro', 'small', 'medium'], false, null, 'MSME type');
        if ($in->has('msme_no')) $data['msme_no'] = ($v = $in->str('msme_no', false, 30, 'Udyam number')) ? strtoupper($v) : null;
        if ($in->has('bank_name')) $data['bank_name'] = $in->str('bank_name', false, 80, 'Bank');
        if ($in->has('bank_account')) $data['bank_account'] = $in->str('bank_account', false, 30, 'Account number');
        if ($in->has('bank_ifsc')) $data['bank_ifsc'] = ($v = $in->str('bank_ifsc', false, 11, 'IFSC')) ? strtoupper($v) : null;
        if ($in->has('tds_section')) $data['tds_section'] = ($v = $in->str('tds_section', false, 10, 'TDS section')) ? strtoupper($v) : null;
        if ($in->has('tds_rate')) $data['tds_rate'] = $in->num('tds_rate', false, 0, 30, 'TDS rate');
        if ($in->has('notes')) $data['notes'] = $in->str('notes', false, 5000, 'Notes');
        if (!array_filter(array_intersect_key($data, array_flip(self::ROLE_COLS)))) $in->fail('roles', 'Choose at least one role');
        if ($data['email'] !== null && !filter_var($data['email'], FILTER_VALIDATE_EMAIL)) $in->fail('email', 'Email is not valid');
        if ($data['gstin'] !== null && !preg_match('/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/', $data['gstin'])) $in->fail('gstin', 'GSTIN must be 15 characters');
        $in->done();
        if ($data['email'] !== null) $data['email'] = strtolower($data['email']);
        return $data;
    }
}
