<?php
declare(strict_types=1);

/**
 * ST-06 Data import — vendors / customers, students, student strength and last seasons' sales from a spreadsheet. The browser reads the CSV or
 * Excel file; this controller checks every row and, on commit, writes them.
 *
 *   GET  /imports                         the entities, their columns (for the template download) and the last imports
 *   GET  /imports/jobs                    the import log
 *   POST /imports/{entity}/preview        { rows[] }  → per row: create / update / skip / error, what changes
 *   POST /imports/{entity}/commit         { rows[], file_name?, skip_errors? }  (Idempotency-Key) → created / updated / skipped
 *
 * Matching: parties by code, else GSTIN, else exact name; students by school + admission no (else dhobi no);
 * student strength by school + season + class; sales history by school + season + size + pattern (the numbers replace
 * what is stored — import a season again to correct it).
 * A blank cell never erases what is stored; a row that would change nothing is skipped. The commit checks
 * the rows again (it never trusts the preview) and, unless skip_errors is set, writes nothing when any row
 * has an error. One file is one transaction.
 */
class ImportController
{
    public const MAX_ROWS = 2000;

    private const PARTY_ROLES = ['supplier' => 'is_supplier', 'customer' => 'is_customer', 'school' => 'is_school', 'institution' => 'is_institution', 'job_worker' => 'is_job_worker'];
    private const ROLE_ALIASES = ['vendor' => 'supplier', 'suppliers' => 'supplier', 'customers' => 'customer', 'buyer' => 'customer', 'schools' => 'school',
        'hospital' => 'institution', 'b2b' => 'institution', 'jobworker' => 'job_worker', 'job-worker' => 'job_worker', 'job' => 'job_worker', 'unit' => 'job_worker'];
    private const GST_REG = ['regular', 'composition', 'unregistered', 'consumer', 'sez', 'overseas'];
    /** sales_history rows written by this commit, to stamp with the import job. */
    private array $historyIds = [];

    /** entity => [label, columns [key, label, required, help, example]] — also the template's header row. */
    private function entities(): array
    {
        return [
            'parties' => [
                'label' => 'Suppliers and customers',
                'description' => 'Matched by code, else GSTIN, else exact name. A blank cell keeps what is stored.',
                'columns' => [
                    ['code', 'Code', false, 'Leave blank for a new party; an existing code updates that party', 'PTY-00012'],
                    ['name', 'Name', true, 'As on the GST registration', 'Sri Murugan Textiles'],
                    ['roles', 'Roles', false, 'supplier, customer, school, institution, job_worker (separate several with |). Needed for a new party', 'supplier|job_worker'],
                    ['gstin', 'GSTIN', false, '15 characters; fills the state and PAN', '33ABCDE1234F1Z5'],
                    ['pan', 'PAN', false, '', 'ABCDE1234F'],
                    ['state', 'State', false, 'State code (33) or name; taken from the GSTIN when blank', '33'],
                    ['gst_registration', 'GST registration', false, 'regular, composition, unregistered, consumer, sez or overseas', 'regular'],
                    ['mobile', 'Mobile', false, '10 digits', '9876543210'],
                    ['email', 'Email', false, '', 'accounts@example.com'],
                    ['address', 'Address', false, '', '12 Textile Road'],
                    ['city', 'City', false, '', 'Karur'],
                    ['pin', 'PIN code', false, '', '639001'],
                    ['shipping_address', 'Shipping address', false, '', ''],
                    ['credit_days', 'Credit days', false, 'Whole days', '30'],
                    ['credit_limit', 'Credit limit', false, 'Amount', '500000'],
                    ['payment_terms', 'Payment terms', false, '', '30 days from invoice'],
                    ['msme_type', 'MSME type', false, 'micro, small or medium', 'small'],
                    ['msme_no', 'Udyam number', false, '', ''],
                    ['bank_name', 'Bank', false, '', 'State Bank of India'],
                    ['bank_account', 'Bank account', false, 'Digits', '12345678901'],
                    ['bank_ifsc', 'IFSC', false, '', 'SBIN0001234'],
                    ['tds_section', 'TDS section', false, '194C, 194Q, 194J', '194C'],
                    ['tds_rate', 'TDS rate %', false, '', '1'],
                    ['opening_balance', 'Opening balance', false, 'Plus: they owe us. Minus: we owe them', '-25000'],
                    ['opening_as_of', 'Opening balance as on', false, 'Date; needed with an opening balance', '2026-04-01'],
                    ['notes', 'Notes', false, '', ''],
                    ['contact_name', 'Contact person', false, 'Becomes the primary contact', 'Murugan'],
                    ['contact_designation', 'Contact designation', false, '', 'Owner'],
                    ['contact_phone', 'Contact mobile', false, '', '9876543211'],
                    ['contact_email', 'Contact email', false, '', ''],
                ],
            ],
            'students' => [
                'label' => 'Students',
                'description' => 'Matched by school and admission number (else the dhobi number). A blank cell keeps what is stored.',
                'columns' => [
                    ['school', 'School', true, 'School code or exact name', 'SCH-001'],
                    ['admission_no', 'Admission no.', false, "The school's student ID", 'A1234'],
                    ['dhobi_no', 'Dhobi no.', false, 'Needed when there is no admission number', 'D-17'],
                    ['name', 'Student name', true, '', 'Priya S'],
                    ['gender', 'Gender', false, 'male, female or other', 'female'],
                    ['class_name', 'Class', false, '', '8'],
                    ['section', 'Section', false, '', 'B'],
                    ['parent_name', 'Parent', false, '', 'Selvi'],
                    ['phone', 'Parent mobile', false, '10 digits', '9876543210'],
                    ['notes', 'Notes', false, '', ''],
                ],
            ],
            'school_strength' => [
                'label' => 'Student strength',
                'description' => 'Students per class, boys and girls, for a season. Matched by school, season and class; the numbers replace what is stored.',
                'columns' => [
                    ['school', 'School', true, 'School code or exact name', 'SCH-001'],
                    ['season', 'Season', true, 'The academic year planned for', '2027-28'],
                    ['class', 'Class', true, 'LKG, UKG, 1 … 12 (Class III and Std 3 are read as 3)', '3'],
                    ['boys', 'Boys', false, 'Whole number', '42'],
                    ['girls', 'Girls', false, 'Whole number', '38'],
                ],
            ],
            'sales_history' => [
                'label' => 'Sales history (before this system)',
                'description' => "Last seasons' sales by garment, pattern and size, for seasons before this system was used. Matched by school, season, size and pattern; the quantity replaces what is stored.",
                'columns' => [
                    ['school', 'School', true, 'School code or exact name', 'SCH-001'],
                    ['season', 'Season', true, 'The season the pieces were sold for', '2026-27'],
                    ['variant_sku', 'Size SKU', false, "The size's SKU; or give the item and the size", 'GPS-SH-30'],
                    ['item', 'Item', false, 'Item SKU or exact name (with Size)', 'GPS-SH'],
                    ['size', 'Size', false, 'As on the item', '30'],
                    ['pattern', 'Pattern code', false, "Leave blank when the sales are not by pattern", 'GP-SH-JR'],
                    ['qty', 'Pieces sold', true, 'Whole number', '64'],
                ],
            ],
            'staff' => [
                'label' => 'Staff',
                'description' => 'Matched by code, else exact name and mobile. A blank cell keeps what is stored.',
                'columns' => [
                    ['code', 'Code', false, 'Leave blank for a new staff member; an existing code updates them', 'ST010'],
                    ['name', 'Name', true, 'Full name', 'Karthik R'],
                    ['phone', 'Mobile', false, '10 digits', '9876543210'],
                    ['role_title', 'Role title', false, 'Salesman, Tailor, Supervisor …', 'Salesman'],
                    ['department', 'Department', false, 'sales, operations, production, marketing, design, accounts or other', 'sales'],
                    ['location', 'Location', false, 'Home location code or exact name', 'KRR-SHOP'],
                    ['is_salesperson', 'Salesperson', false, 'yes or no', 'yes'],
                    ['commission_pct', 'Commission %', false, '0 to 100', '2.5'],
                    ['is_active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
            'schools' => [
                'label' => 'Schools',
                'description' => 'Matched by code, else exact name. New schools also get a linked billing contact.',
                'columns' => [
                    ['code', 'Code', false, 'Leave blank for automatic numbering', 'SCH-010'],
                    ['name', 'School name', true, '', 'Green Park Public School'],
                    ['season', 'Season', false, 'Academic year (defaults to current season)', '2026-27'],
                    ['contact_person', 'Contact person', false, '', 'Principal'],
                    ['phone', 'Phone', false, '10 digits', '9876543210'],
                    ['address', 'Address', false, '', 'Karur'],
                    ['is_active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
            'size_charts' => [
                'label' => 'School size charts',
                'description' => 'Matched by school (blank = default), item, size label and effective date.',
                'columns' => [
                    ['school', 'School', false, 'School code or exact name (blank = default chart)', 'SCH-001'],
                    ['item', 'Item', true, 'Item SKU or exact name', 'GPS-SH'],
                    ['size_label', 'Size', true, 'Size label (e.g. 26, 28, M)', '28'],
                    ['effective_from', 'Effective from', false, 'Date (defaults to today)', '2026-04-01'],
                    ['chest', 'Chest (in)', false, 'Inches', '28'],
                    ['waist', 'Waist (in)', false, 'Inches', '24'],
                    ['length', 'Length (in)', false, 'Inches', '21'],
                    ['sleeve', 'Sleeve (in)', false, 'Inches', '7.5'],
                ],
            ],
            'patterns' => [
                'label' => 'School patterns',
                'description' => 'Matched by pattern code, garment item and school. A blank cell keeps what is stored.',
                'columns' => [
                    ['code', 'Pattern code', true, 'Short code (e.g. GP-SH-JR)', 'GP-SH-JR'],
                    ['name', 'Pattern name', true, 'Descriptive name', 'Junior Shirt'],
                    ['item', 'Garment item', true, 'Garment or cut-kit SKU or exact name', 'GPS-SH'],
                    ['school', 'School', false, 'School code or exact name (blank = any school)', 'SCH-001'],
                    ['fabric_sku', 'Fabric SKU', false, 'Fabric variant SKU', 'FAB-WHT-01'],
                    ['sets_per_student', 'Sets per student', false, 'Default sets for planning (e.g. 2)', '2'],
                    ['priority', 'Priority', false, 'Lower number releases first when fabric is short', '100'],
                    ['notes', 'Notes', false, '', ''],
                    ['is_active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
            'boms' => [
                'label' => 'Cutting standards (BOMs)',
                'description' => 'Matched by output item, fabric SKU, school, pattern and size / size group.',
                'columns' => [
                    ['output_item', 'Output item', true, 'Garment or cut-kit SKU or exact name', 'GPS-SH'],
                    ['fabric_sku', 'Fabric SKU', true, 'Fabric variant SKU', 'FAB-WHT-01'],
                    ['metres_per_pc', 'Metres per piece', true, 'Fabric consumption in metres', '1.25'],
                    ['wastage_pct', 'Waste %', false, '0 to 100', '5'],
                    ['wastage_included', 'Waste included', false, 'yes if metres already include waste', 'no'],
                    ['school', 'School', false, 'School code or exact name', 'SCH-001'],
                    ['pattern', 'Pattern code', false, 'Pattern code for this item', 'GP-SH-JR'],
                    ['size', 'Size', false, 'Specific size (leave blank for every size)', '28'],
                    ['size_group', 'Size group', false, 'Optional size group label (e.g. 26-30)', ''],
                    ['effective_from', 'Effective from', false, 'Date (defaults to today)', '2026-04-01'],
                    ['notes', 'Notes', false, '', ''],
                ],
            ],
            'price_rules' => [
                'label' => 'Price rules',
                'description' => 'Matched by name, item, size SKU, channel, school, customer and start date.',
                'columns' => [
                    ['name', 'Rule name', true, 'Short description', 'GP Shirt Retail'],
                    ['item', 'Item', true, 'Item SKU or exact name', 'GPS-SH'],
                    ['variant_sku', 'Size SKU', false, 'Leave blank for every size of the item', 'GPS-SH-28'],
                    ['channel', 'Channel', true, 'all, retail, stall, b2b, school or online', 'retail'],
                    ['rate', 'Rate', true, 'Selling price in rupees', '450'],
                    ['school', 'School', false, 'School code or exact name', 'SCH-001'],
                    ['party', 'Customer', false, 'Party code or exact name', ''],
                    ['min_qty', 'Min qty', false, 'Minimum quantity for this rate', '0'],
                    ['discount_cap', 'Discount cap %', false, 'Max cashier discount % (0 to 100)', '5'],
                    ['valid_from', 'Valid from', true, 'Start date (2026-04-01)', '2026-04-01'],
                    ['valid_to', 'Valid to', false, 'Optional end date', ''],
                    ['tax_included', 'Tax included', false, 'yes or no (default yes)', 'yes'],
                    ['priority', 'Priority', false, 'Lower number wins (default 100)', '100'],
                    ['is_active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
            'locations' => [
                'label' => 'Locations',
                'description' => 'Matched by code, else exact name. Includes unit capacity and working days.',
                'columns' => [
                    ['code', 'Code', true, 'Short unique code (e.g. KRR-U2)', 'KRR-U2'],
                    ['name', 'Location name', true, '', 'Karur Stitching Unit 2'],
                    ['type', 'Type', true, 'warehouse, shop, stall, unit or online', 'unit'],
                    ['address', 'Address', false, '', 'Karur'],
                    ['phone', 'Phone', false, '10 digits', '9876543210'],
                    ['tracks_stock', 'Tracks stock', false, 'yes or no (online is always no)', 'yes'],
                    ['pos_enabled', 'POS enabled', false, 'yes or no', 'no'],
                    ['daily_capacity_pcs', 'Daily capacity (pcs)', false, 'Production units only', '250'],
                    ['working_days_per_week', 'Working days / week', false, '1 to 7 (default 6)', '6'],
                    ['is_active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
            'stage_wages' => [
                'label' => 'Stage wage rates',
                'description' => 'Matched by item (blank = all garments default) and stage.',
                'columns' => [
                    ['item', 'Item', false, 'Garment SKU or exact name (blank = all garments default)', 'GPS-SH'],
                    ['stage', 'Stage', true, 'cutting, stitching, finishing, qc or packed', 'stitching'],
                    ['rate_per_pc', 'Rate per piece', true, 'Rupees per piece', '45'],
                    ['active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
            'transporters' => [
                'label' => 'Transporters',
                'description' => 'Matched by exact transporter name. Blank cells keep stored values.',
                'columns' => [
                    ['name', 'Name', true, 'Carrier / parcel service name', 'KPN Parcel'],
                    ['gstin_or_transin', 'GSTIN / TRANSIN', false, '15 characters', '33AABCK1234L1Z5'],
                    ['phone', 'Mobile', false, '10 digits', '9876543210'],
                    ['default_vehicle', 'Default vehicle', false, 'Registration number', 'TN47AB1234'],
                    ['is_active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
            'reason_codes' => [
                'label' => 'Stock reason codes',
                'description' => 'Matched by reason code. Used on stock adjustments and material issues.',
                'columns' => [
                    ['code', 'Code', true, 'Lowercase letters, digits and underscores', 'audit_shrink'],
                    ['label', 'Label', true, 'Display label', 'Audit shrinkage'],
                    ['direction', 'Direction', false, 'in, out or both (default both)', 'out'],
                    ['sort_order', 'Sort order', false, 'Whole number', '90'],
                    ['is_active', 'Active', false, 'yes or no', 'yes'],
                ],
            ],
        ];
    }

    // GET /imports
    public function index(Request $request): void
    {
        $out = [];
        foreach ($this->entities() as $key => $e) {
            $out[] = [
                'key' => $key, 'label' => $e['label'], 'description' => $e['description'],
                'columns' => array_map(fn($c) => ['key' => $c[0], 'label' => $c[1], 'required' => $c[2], 'help' => $c[3], 'example' => $c[4]], $e['columns']),
            ];
        }
        Response::success([
            'entities' => $out,
            'max_rows' => self::MAX_ROWS,
            'jobs' => $this->jobList(50),
            'other_imports' => [
                ['label' => 'Opening stock', 'url' => '/inventory/opening', 'description' => 'One-time go-live quantities and costs by location (via Stock Count).'],
                ['label' => 'Opening balances', 'url' => '/accounts/statements', 'description' => 'Customer receivables and supplier payables as on go-live date.'],
                ['label' => 'Items & Variants', 'url' => '/inventory/items', 'description' => 'Bulk catalog import directly on the Items & Variants screen.'],
                ['label' => 'Setup Checklist', 'url' => '/settings/setup', 'description' => 'Profile-based readiness tracker across Retail, Manufacturing, Schools and Website.'],
            ],
        ]);
    }

    private function jobList(int $limit): array
    {
        $rows = Database::fetchAll('SELECT j.*, u.name AS user_name FROM import_jobs j LEFT JOIN users u ON u.user_id = j.created_by ORDER BY j.id DESC LIMIT ' . $limit);
        foreach ($rows as &$r) $r['details'] = $r['details'] ? json_decode((string)$r['details'], true) : null;
        unset($r);
        return Cast::rows($rows, [], [], ['id', 'total_rows', 'created_rows', 'updated_rows', 'skipped_rows', 'error_rows']);
    }

    // POST /imports/{entity}/preview
    public function preview(Request $request): void
    {
        $entity = $this->entity($request);
        $rows = $this->readRows($request);
        $result = $this->evaluateAll($entity, $rows, $request->user);
        Response::success($this->report($entity, $result));
    }

    // POST /imports/{entity}/commit
    public function commit(Request $request): void
    {
        $entity = $this->entity($request);
        $rows = $this->readRows($request);
        $in = new Input($request->body());
        $fileName = $in->str('file_name', false, 190, 'File name');
        $skipErrors = $in->bool('skip_errors');
        $in->done();
        Idempotency::run($request, 'imports.commit', function () use ($request, $entity, $rows, $fileName, $skipErrors) {
            $this->historyIds = [];
            $result = $this->evaluateAll($entity, $rows, $request->user);
            $bad = count(array_filter($result, fn($r) => $r['action'] === 'error'));
            if ($bad > 0 && !$skipErrors) {
                throw AppException::businessRule("$bad row" . ($bad === 1 ? ' has' : 's have') . ' errors. Fix them, or choose to skip those rows and import the rest.');
            }
            $created = $updated = $unchanged = 0;
            foreach ($result as $r) {
                if ($r['action'] === 'create') { $this->apply($request, $entity, $r); $created++; }
                elseif ($r['action'] === 'update') { $this->apply($request, $entity, $r); $updated++; }
                elseif ($r['action'] === 'skip') $unchanged++;
            }
            $details = array_values(array_map(fn($r) => ['row' => $r['row'], 'name' => $r['name'], 'errors' => $r['errors']], array_slice(array_filter($result, fn($r) => $r['action'] === 'error'), 0, 50)));
            $jobId = Database::insert('import_jobs', [
                'entity' => $entity, 'file_name' => $fileName, 'total_rows' => count($result), 'created_rows' => $created, 'updated_rows' => $updated,
                'skipped_rows' => $unchanged, 'error_rows' => $bad, 'details' => $details ? json_encode($details, JSON_UNESCAPED_UNICODE) : null,
                'created_by' => (int)$request->user['user_id'],
            ]);
            if ($this->historyIds) Database::execute('UPDATE sales_history SET import_job_id = ? WHERE id IN (' . Database::placeholders($this->historyIds) . ')', array_merge([$jobId], $this->historyIds));
            Audit::log($request, 'data_imported', 'import_jobs', $jobId, null, ['entity' => $entity, 'created' => $created, 'updated' => $updated, 'skipped' => $unchanged, 'errors' => $bad]);
            return [['job_id' => $jobId, 'entity' => $entity, 'total' => count($result), 'created' => $created, 'updated' => $updated, 'skipped' => $unchanged, 'errors' => $bad],
                "Imported: $created new, $updated updated" . ($unchanged ? ", $unchanged unchanged" : '') . ($bad ? ", $bad skipped with errors" : ''), 201];
        }, true);
    }

    // ── Reading the request ───────────────────────────────────────────────────

    private function entity(Request $request): string
    {
        $e = (string)$request->param('entity');
        if (!isset($this->entities()[$e])) throw AppException::notFound('Import type');
        return $e;
    }

    /** Rows of the body: header keys made lower-case with underscores; every value text. */
    private function readRows(Request $request): array
    {
        $raw = $request->input('rows');
        if (!is_array($raw) || !$raw) throw AppException::validation(['rows' => 'The file has no rows. Choose a file with a header row and at least one row.']);
        if (count($raw) > self::MAX_ROWS) throw AppException::validation(['rows' => 'At most ' . self::MAX_ROWS . ' rows at a time. Split the file.']);
        $out = [];
        foreach (array_values($raw) as $row) {
            if (!is_array($row)) throw AppException::validation(['rows' => 'The rows are not in the expected form.']);
            $clean = [];
            foreach ($row as $k => $v) {
                $key = trim((string)preg_replace('/[^a-z0-9]+/', '_', strtolower(trim((string)$k))), '_');
                $clean[$key] = is_scalar($v) ? trim(str_replace("\0", '', (string)$v)) : '';
            }
            $out[] = $clean;
        }
        return $out;
    }

    /** @return array<int,array> one result per row, in order */
    private function evaluateAll(string $entity, array $rows, ?array $user = null): array
    {
        $seen = [];
        $out = [];
        foreach ($rows as $i => $row) {
            $no = $i + 1;
            if (!array_filter($row, fn($v) => $v !== '')) {
                $out[] = ['row' => $no, 'action' => 'skip', 'name' => '', 'match' => null, 'errors' => [], 'changes' => [], 'note' => 'Empty row', 'data' => [], 'id' => null];
                continue;
            }
            $out[] = ['row' => $no] + match ($entity) {
                'parties'         => $this->evaluateParty($row, $no, $seen),
                'students'        => $this->evaluateStudent($row, $no, $seen),
                'school_strength' => $this->evaluateStrength($row, $no, $seen),
                'sales_history'   => $this->evaluateHistory($row, $no, $seen),
                'staff'           => $this->evaluateStaff($row, $no, $seen, $user),
                'schools'         => $this->evaluateSchool($row, $no, $seen),
                'size_charts'     => $this->evaluateSizeChart($row, $no, $seen),
                'patterns'        => $this->evaluatePattern($row, $no, $seen),
                'boms'            => $this->evaluateBom($row, $no, $seen),
                'price_rules'     => $this->evaluatePriceRule($row, $no, $seen),
                'locations'       => $this->evaluateLocation($row, $no, $seen, $user),
                'stage_wages'     => $this->evaluateStageWage($row, $no, $seen),
                'transporters'    => $this->evaluateTransporter($row, $no, $seen),
                'reason_codes'    => $this->evaluateReasonCode($row, $no, $seen),
            };
        }
        return $out;
    }

    private function report(string $entity, array $result): array
    {
        $count = fn(string $a) => count(array_filter($result, fn($r) => $r['action'] === $a));
        return [
            'entity' => $entity, 'total' => count($result),
            'summary' => ['create' => $count('create'), 'update' => $count('update'), 'skip' => $count('skip'), 'error' => $count('error')],
            'rows' => array_map(fn($r) => ['row' => $r['row'], 'action' => $r['action'], 'name' => $r['name'], 'match' => $r['match'],
                'errors' => $r['errors'], 'changes' => $r['changes'], 'note' => $r['note'] ?? null], $result),
        ];
    }

    private function apply(Request $request, string $entity, array $r): void
    {
        match ($entity) {
            'parties'         => $this->applyParty($request, $r),
            'students'        => $this->applyStudent($request, $r),
            'school_strength' => $this->applyStrength($request, $r),
            'sales_history'   => $this->applyHistory($request, $r),
            'staff'           => $this->applyStaff($request, $r),
            'schools'         => $this->applySchool($request, $r),
            'size_charts'     => $this->applySizeChart($request, $r),
            'patterns'        => $this->applyPattern($request, $r),
            'boms'            => $this->applyBom($request, $r),
            'price_rules'     => $this->applyPriceRule($request, $r),
            'locations'       => $this->applyLocation($request, $r),
            'stage_wages'     => $this->applyStageWage($request, $r),
            'transporters'    => $this->applyTransporter($request, $r),
            'reason_codes'    => $this->applyReasonCode($request, $r),
        };
    }

    // ── Student strength ──────────────────────────────────────────────────────

    private function findSchool(?string $ref, array &$errors): ?array
    {
        if ($ref === null) { $errors[] = 'School is required (its code or exact name).'; return null; }
        $found = Database::fetchAll('SELECT id, code, name FROM schools WHERE code = ? OR name = ?', [$ref, $ref]);
        if (!$found) { $errors[] = "School \"$ref\" was not found."; return null; }
        if (count($found) > 1) { $errors[] = "More than one school matches \"$ref\". Use the school code."; return null; }
        return $found[0];
    }

    private function evaluateStrength(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $school = $this->findSchool($g('school', 'school_code', 'school_name'), $errors);
        $season = $g('season', 'academic_year', 'year');
        if ($season !== null) $season = ProductionPlans::normaliseSeason($season);
        if ($season === null) $errors[] = 'Season is required (for example 2027-28).'; elseif (mb_strlen($season) > 20) $errors[] = 'Season is longer than 20 characters.'; elseif (preg_match('/\d/', $season) && ProductionPlans::seasonRange($season) === null) $errors[] = 'Write the season as years, like 2027-28.';
        $classRaw = $g('class', 'class_name', 'std', 'grade');
        $class = $classRaw !== null ? ClassLabels::normalise($classRaw) : '';
        if ($class === '') $errors[] = 'Class is required.';
        $n = [];
        foreach (['boys' => ['boys', 'male'], 'girls' => ['girls', 'female']] as $sex => $keys) {
            $v = $g(...$keys);
            if ($v === null) { $n[$sex] = null; continue; }
            $num = $this->number($v);
            if ($num === null || $num < 0 || abs($num - round($num)) > 0.0001) $errors[] = ucfirst($sex) . " must be a whole number ($v)."; else $n[$sex] = (int)round($num);
        }
        if (($n['boys'] ?? null) === null && ($n['girls'] ?? null) === null) $errors[] = 'Give the boys, the girls, or both.';
        $label = $school ? $school['name'] . ' · ' . ($season ?? '') . ' · class ' . ClassLabels::show($class) : ($classRaw ?? '');
        if ($school && $season !== null && $class !== '') {
            $key = "strength:{$school['id']}:$season:$class";
            if (isset($seen[$key])) $errors[] = 'This class is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $base = ['name' => $label, 'match' => null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => null];
        if ($errors) return ['action' => 'error'] + $base;
        $old = [];
        foreach (Database::fetchAll('SELECT gender, students FROM school_strength WHERE school_id = ? AND season = ? AND class_label = ?', [$school['id'], $season, $class]) as $r) $old[$r['gender']] = (int)$r['students'];
        $changes = [];
        foreach (['boys', 'girls'] as $sex) {
            if ($n[$sex] === null || ($old[$sex] ?? null) === $n[$sex]) continue;
            $changes[] = ['field' => $sex, 'from' => $old[$sex] ?? null, 'to' => $n[$sex]];
        }
        $data = ['school_id' => (int)$school['id'], 'season' => $season, 'class_label' => $class, 'boys' => $n['boys'], 'girls' => $n['girls']];
        if (!$changes) return ['action' => 'skip', 'note' => 'No changes', 'match' => 'class'] + $base;
        return ['action' => $old ? 'update' : 'create', 'changes' => $changes, 'data' => $data, 'match' => $old ? 'class' : null] + $base;
    }

    private function applyStrength(Request $request, array $r): void
    {
        $d = $r['data'];
        foreach (['boys', 'girls'] as $sex) {
            if ($d[$sex] === null) continue;
            $prev = Database::fetch('SELECT id, students FROM school_strength WHERE school_id = ? AND season = ? AND class_label = ? AND gender = ? FOR UPDATE',
                [$d['school_id'], $d['season'], $d['class_label'], $sex]);
            Database::execute("INSERT INTO school_strength (school_id, season, class_label, gender, students, source, updated_by) VALUES (?, ?, ?, ?, ?, 'imported', ?)
                               ON DUPLICATE KEY UPDATE students = VALUES(students), source = 'imported', updated_by = VALUES(updated_by), version = version + 1",
                [$d['school_id'], $d['season'], $d['class_label'], $sex, $d[$sex], (int)$request->user['user_id']]);
            $id = $prev ? (int)$prev['id'] : (int)Database::value('SELECT id FROM school_strength WHERE school_id = ? AND season = ? AND class_label = ? AND gender = ?',
                [$d['school_id'], $d['season'], $d['class_label'], $sex]);
            $oldVal = $prev ? ['students' => (int)$prev['students']] : null;
            $newVal = ['school_id' => $d['school_id'], 'season' => $d['season'], 'class_label' => $d['class_label'], 'gender' => $sex, 'students' => $d[$sex], 'row' => $r['row']];
            if (!$prev || (int)$prev['students'] !== (int)$d[$sex]) {
                Audit::log($request, 'school_strength_imported', 'school_strength', $id ?: null, $oldVal, $newVal);
            }
        }
    }

    // ── Sales history ─────────────────────────────────────────────────────────

    private function evaluateHistory(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $school = $this->findSchool($g('school', 'school_code', 'school_name'), $errors);
        $season = $g('season', 'academic_year', 'year');
        if ($season !== null) $season = ProductionPlans::normaliseSeason($season);
        if ($season === null) $errors[] = 'Season is required (for example 2026-27).'; elseif (mb_strlen($season) > 20) $errors[] = 'Season is longer than 20 characters.'; elseif (preg_match('/\d/', $season) && ProductionPlans::seasonRange($season) === null) $errors[] = 'Write the season as years, like 2026-27.';
        $variant = null;
        if (($sku = $g('variant_sku', 'size_sku', 'sku')) !== null) {
            $variant = Database::fetch('SELECT v.id, v.item_id, v.size, i.name FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.variant_sku = ?', [$sku]);
            if (!$variant) $errors[] = "No size has the SKU \"$sku\".";
        } else {
            $itemRef = $g('item', 'item_sku', 'item_name', 'garment');
            $size = $g('size');
            if ($itemRef === null) $errors[] = 'Give the size SKU, or the item and the size.';
            else {
                $items = Database::fetchAll("SELECT id, name FROM items WHERE (sku = ? OR name = ?) AND item_type IN ('garment','cut_kit')", [$itemRef, $itemRef]);
                if (!$items) $errors[] = "No garment matches \"$itemRef\".";
                elseif (count($items) > 1) $errors[] = "More than one garment matches \"$itemRef\". Use the SKU.";
                else {
                    $variant = Database::fetch('SELECT v.id, v.item_id, v.size, i.name FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.item_id = ? AND v.size <=> ?', [$items[0]['id'], $size]);
                    if (!$variant) $errors[] = $items[0]['name'] . ' has no size ' . ($size ?? '(blank)') . '.';
                }
            }
        }
        $pattern = null;
        if (($pc = $g('pattern', 'pattern_code')) !== null && $variant) {
            $pattern = Database::fetch('SELECT id, code FROM patterns WHERE item_id = ? AND code = ? AND (school_id IS NULL OR school_id <=> ?) ORDER BY (school_id IS NOT NULL) DESC LIMIT 1',
                [$variant['item_id'], strtoupper($pc), $school['id'] ?? null]);
            if (!$pattern) $errors[] = "Pattern \"$pc\" is not a pattern of " . $variant['name'] . '.';
        }
        $qtyRaw = $g('qty', 'quantity', 'pieces', 'sold');
        $qty = $qtyRaw !== null ? $this->number($qtyRaw) : null;
        if ($qty === null || $qty < 0 || abs($qty - round($qty)) > 0.0001) $errors[] = 'Pieces sold must be a whole number.';
        $label = ($variant ? $variant['name'] . ' · ' . ($variant['size'] ?? '') : '') . ($pattern ? ' · ' . $pattern['code'] : '') . ($season ? " · $season" : '');
        if ($school && $season !== null && $variant) {
            $key = "hist:{$school['id']}:$season:{$variant['id']}:" . ($pattern['id'] ?? 0);
            if (isset($seen[$key])) $errors[] = 'The same size, pattern and season is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $base = ['name' => $label, 'match' => null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => null];
        if ($errors) return ['action' => 'error'] + $base;
        $old = Database::fetch('SELECT id, qty FROM sales_history WHERE school_id = ? AND season = ? AND variant_id = ? AND pattern_id <=> ?', [$school['id'], $season, $variant['id'], $pattern['id'] ?? null]);
        $data = ['school_id' => (int)$school['id'], 'season' => $season, 'item_id' => (int)$variant['item_id'], 'variant_id' => (int)$variant['id'], 'pattern_id' => $pattern ? (int)$pattern['id'] : null, 'qty' => round((float)$qty)];
        if ($old && abs((float)$old['qty'] - $data['qty']) < 0.0005) return ['action' => 'skip', 'note' => 'No changes', 'match' => 'size', 'id' => (int)$old['id']] + $base;
        return ['action' => $old ? 'update' : 'create', 'changes' => [['field' => 'qty', 'from' => $old ? (float)$old['qty'] : null, 'to' => $data['qty']]], 'data' => $data,
            'match' => $old ? 'size' : null, 'id' => $old ? (int)$old['id'] : null] + $base;
    }

    private function applyHistory(Request $request, array $r): void
    {
        if ($r['action'] === 'update') {
            $id = (int)$r['id'];
            $prev = Database::fetch('SELECT qty FROM sales_history WHERE id = ? FOR UPDATE', [$id]);
            Database::execute('UPDATE sales_history SET qty = ? WHERE id = ?', [$r['data']['qty'], $id]);
            $this->historyIds[] = $id;
            Audit::log($request, 'sales_history_imported', 'sales_history', $id, $prev ? ['qty' => (float)$prev['qty']] : null,
                ['qty' => (float)$r['data']['qty'], 'season' => $r['data']['season'], 'row' => $r['row']]);
            return;
        }
        $id = Database::insert('sales_history', $r['data'] + ['created_by' => (int)$request->user['user_id']]);
        $this->historyIds[] = $id;
        Audit::log($request, 'sales_history_imported', 'sales_history', $id, null,
            ['school_id' => $r['data']['school_id'], 'season' => $r['data']['season'], 'variant_id' => $r['data']['variant_id'], 'qty' => (float)$r['data']['qty'], 'row' => $r['row']]);
    }

    // ── Parties ───────────────────────────────────────────────────────────────

    private function evaluateParty(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $name = $g('name', 'party_name');
        $code = $g('code');
        $gstin = ($v = $g('gstin')) !== null ? strtoupper(preg_replace('/\s+/', '', $v)) : null;
        $pan = ($v = $g('pan')) !== null ? strtoupper($v) : null;
        $data = [];

        if ($name === null) $errors[] = 'Name is required.';
        elseif (mb_strlen($name) > 160) $errors[] = 'Name is longer than 160 characters.';
        else $data['name'] = $name;
        if ($code !== null) { if (mb_strlen($code) > 20) $errors[] = 'Code is longer than 20 characters.'; else $code = strtoupper($code); }

        if ($gstin !== null && !Gst::validGstin($gstin)) { $errors[] = "GSTIN $gstin is not valid."; $gstin = null; }
        if ($pan !== null && !Gst::validPan($pan)) { $errors[] = "PAN $pan is not valid."; $pan = null; }
        if ($gstin !== null) {
            $gp = Gst::panOfGstin($gstin);
            if ($pan !== null && $pan !== $gp) $errors[] = "PAN $pan does not match the GSTIN (its PAN is $gp).";
            $pan ??= $gp;
            $data['gstin'] = $gstin;
        }
        if ($pan !== null) $data['pan'] = $pan;

        $state = $g('state', 'state_code');
        if ($state !== null) {
            $sc = $this->stateCode($state);
            if ($sc === null) $errors[] = "State \"$state\" is not a GST state.";
            elseif ($gstin !== null && substr($gstin, 0, 2) !== $sc) $errors[] = 'State ' . Gst::stateLabel($sc) . ' does not match the GSTIN, which is registered in ' . Gst::stateLabel(substr($gstin, 0, 2)) . '.';
            else $data['state_code'] = $sc;
        } elseif ($gstin !== null) {
            $data['state_code'] = substr($gstin, 0, 2);
        }
        if (($v = $g('gst_registration', 'gst_type')) !== null) {
            $reg = str_replace([' ', '-'], '', strtolower($v));
            if (in_array($reg, self::GST_REG, true)) $data['gst_registration'] = $reg;
            else $errors[] = 'GST registration must be one of: ' . implode(', ', self::GST_REG) . '.';
        }
        if (($v = $g('mobile', 'phone')) !== null) {
            if (Phone::isValid($v)) $data['mobile'] = Phone::normalise($v); else $errors[] = "Mobile $v is not a 10-digit number starting 6 to 9.";
        }
        if (($v = $g('email')) !== null) {
            if (filter_var($v, FILTER_VALIDATE_EMAIL) && mb_strlen($v) <= 190) $data['email'] = strtolower($v); else $errors[] = "Email $v is not valid.";
        }
        foreach (['address' => 255, 'city' => 80, 'pin' => 10, 'shipping_address' => 255, 'payment_terms' => 120, 'msme_no' => 30, 'bank_name' => 80, 'tds_section' => 10] as $col => $max) {
            if (($v = $g($col)) === null) continue;
            if (mb_strlen($v) > $max) $errors[] = ucfirst(str_replace('_', ' ', $col)) . " is longer than $max characters."; else $data[$col] = $v;
        }
        if (($v = $g('notes')) !== null) $data['notes'] = mb_substr($v, 0, 2000);
        if (($v = $g('msme_type')) !== null) {
            $m = strtolower($v);
            if (in_array($m, ['micro', 'small', 'medium'], true)) $data['msme_type'] = $m; else $errors[] = 'MSME type must be micro, small or medium.';
        }
        if (($v = $g('bank_account')) !== null) {
            $acct = preg_replace('/\s+/', '', $v);
            if (preg_match('/^[0-9]{6,30}$/', $acct)) $data['bank_account'] = $acct; else $errors[] = 'Bank account must be 6 or more digits.';
        }
        if (($v = $g('bank_ifsc', 'ifsc')) !== null) {
            if (Gst::validIfsc($v)) $data['bank_ifsc'] = strtoupper($v); else $errors[] = "IFSC $v is not valid.";
        }
        if (($v = $g('tds_rate')) !== null) {
            $n = $this->number($v);
            if ($n === null || $n < 0 || $n > 100) $errors[] = 'TDS rate must be between 0 and 100.'; else $data['tds_rate'] = round($n, 2);
        }
        if (($v = $g('credit_days')) !== null) {
            if (ctype_digit($v) && (int)$v <= 365) $data['credit_days'] = (int)$v; else $errors[] = 'Credit days must be a whole number up to 365.';
        }
        if (($v = $g('lead_days')) !== null) {
            if (ctype_digit($v) && (int)$v <= 365) $data['lead_days'] = (int)$v; else $errors[] = 'Lead days must be a whole number up to 365.';
        }
        if (($v = $g('credit_limit')) !== null) {
            $n = $this->number($v);
            if ($n === null || $n < 0 || $n > 9999999999) $errors[] = 'Credit limit must be an amount.'; else $data['credit_limit'] = round($n, 2);
        }
        $asOf = null;
        if (($v = $g('opening_as_of', 'opening_date')) !== null) {
            $asOf = $this->date($v);
            if ($asOf === null) $errors[] = "Opening date $v is not a date (use 2026-04-01 or 01-04-2026).";
            else $data['opening_as_of'] = $asOf;
        }
        if (($v = $g('opening_balance')) !== null) {
            $n = $this->number($v);
            if ($n === null || abs($n) > 9999999999) $errors[] = "Opening balance $v is not an amount.";
            else {
                $data['opening_balance'] = round($n, 2);
                if ($n != 0 && $asOf === null) $errors[] = 'Give the date the opening balance is as on.';
            }
        }

        $roles = [];
        if (($v = $g('roles', 'role', 'type')) !== null) {
            foreach (preg_split('/[|,;\/]+/', strtolower($v)) as $p) {
                $p = trim($p);
                if ($p === '') continue;
                $p = self::ROLE_ALIASES[$p] ?? str_replace(' ', '_', $p);
                if (!isset(self::PARTY_ROLES[$p])) { $errors[] = "Role \"$p\" is not one of: " . implode(', ', array_keys(self::PARTY_ROLES)) . '.'; continue; }
                $roles[$p] = self::PARTY_ROLES[$p];
            }
        }

        $contact = array_filter([
            'name' => $g('contact_name', 'contact_person'), 'designation' => $g('contact_designation'),
            'phone' => $g('contact_phone'), 'email' => $g('contact_email'),
        ], fn($x) => $x !== null);
        if ($contact) {
            if (!isset($contact['name'])) $errors[] = 'Give the contact person\'s name with their mobile or email.';
            if (isset($contact['phone'])) { if (Phone::isValid($contact['phone'])) $contact['phone'] = Phone::normalise($contact['phone']); else $errors[] = 'Contact mobile is not a 10-digit number.'; }
            if (isset($contact['email'])) { if (filter_var($contact['email'], FILTER_VALIDATE_EMAIL)) $contact['email'] = strtolower($contact['email']); else $errors[] = 'Contact email is not valid.'; }
            if (isset($contact['name']) && mb_strlen($contact['name']) > 120) $errors[] = 'Contact name is longer than 120 characters.';
        }

        // Which stored party is this row?
        $existing = null;
        $match = null;
        if ($name !== null || $code !== null || $gstin !== null) {
            if ($code !== null) {
                $existing = Database::fetch('SELECT * FROM parties WHERE code = ?', [$code]);
                if ($existing) $match = 'code';
            }
            if (!$existing && $gstin !== null) {
                $found = Database::fetchAll('SELECT * FROM parties WHERE gstin = ?', [$gstin]);
                if (count($found) > 1) $errors[] = "More than one party has GSTIN $gstin. Use the party code to say which.";
                elseif ($found) { $existing = $found[0]; $match = 'gstin'; }
            }
            if (!$existing && $name !== null) {
                $found = Database::fetchAll('SELECT * FROM parties WHERE name = ?', [$name]);
                if (count($found) > 1) $errors[] = "More than one party is called \"$name\". Use the party code or GSTIN to say which.";
                elseif ($found) { $existing = $found[0]; $match = 'name'; }
            }
            if ($existing && $code !== null && $match !== 'code') {
                $errors[] = "Code $code does not exist, but the row matches {$existing['code']} ({$existing['name']}) by " . ($match === 'gstin' ? 'GSTIN' : 'name') . '. Fix the code or leave it blank.';
            }
        }

        // The same party twice in one file.
        foreach (['code' => $code, 'gstin' => $gstin, 'name' => $name !== null ? mb_strtolower($name) : null] as $k => $val) {
            if ($val === null) continue;
            $key = "$k:$val";
            if (isset($seen[$key])) $errors[] = 'The same ' . ($k === 'gstin' ? 'GSTIN' : $k) . ' is on row ' . $seen[$key] . '.';
            else $seen[$key] = $no;
        }
        if ($existing) { // the same stored party reached by two rows (one by GSTIN, one by name) is still the same party twice
            $key = 'id:' . $existing['id'];
            if (isset($seen[$key])) $errors[] = 'This is the same party as row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }

        $base = ['name' => $name ?? ($existing['name'] ?? ''), 'match' => $match, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;

        if (!$existing) {
            if (!$roles) return ['action' => 'error', 'errors' => ['Say what this party is: supplier, customer, school, institution or job_worker.']] + $base;
            $data += array_fill_keys(self::PARTY_ROLES, 0);
            foreach ($roles as $col) $data[$col] = 1;
            $data['gst_registration'] ??= isset($data['gstin']) ? 'regular' : 'unregistered';
            $data['code'] = $code;
            $changes = [];
            foreach ($data as $f => $val) if ($val !== null && $f !== 'code' && !in_array($f, self::PARTY_ROLES, true)) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            if ($roles) $changes[] = ['field' => 'roles', 'from' => null, 'to' => implode(', ', array_keys($roles))];
            if ($contact) $changes[] = ['field' => 'contact', 'from' => null, 'to' => $contact['name'] . (isset($contact['phone']) ? ' ' . $contact['phone'] : '')];
            return ['action' => 'create', 'changes' => $changes, 'data' => ['party' => $data, 'contact' => $contact]] + $base;
        }

        // Update: only what is given and different.
        $changes = [];
        $update = [];
        foreach ($data as $f => $val) {
            $old = $existing[$f] ?? null;
            if ($this->same($old, $val)) continue;
            $update[$f] = $val;
            $changes[] = ['field' => $f, 'from' => $old, 'to' => $val];
        }
        foreach ($roles as $role => $col) {
            if ((int)$existing[$col] !== 1) { $update[$col] = 1; $changes[] = ['field' => 'roles', 'from' => null, 'to' => '+ ' . $role]; }
        }
        $contactChange = false;
        if ($contact) {
            $c = Database::fetch('SELECT * FROM party_contacts WHERE party_id = ? AND name = ?', [$existing['id'], $contact['name']]);
            foreach (['designation', 'phone', 'email'] as $f) if (isset($contact[$f]) && (!$c || !$this->same($c[$f], $contact[$f]))) $contactChange = true;
            if (!$c || !(int)$c['is_primary']) $contactChange = true;
            if ($contactChange) $changes[] = ['field' => 'contact', 'from' => $c['name'] ?? null, 'to' => $contact['name']];
        }
        if (!$changes) return ['action' => 'skip', 'note' => 'No changes'] + $base;
        return ['action' => 'update', 'changes' => $changes, 'data' => ['party' => $update, 'contact' => $contactChange ? $contact : []]] + $base;
    }

    private function applyParty(Request $request, array $r): void
    {
        $data = $r['data']['party'];
        $contact = $r['data']['contact'];
        if ($r['action'] === 'create') {
            $code = $data['code'] ?? null;
            if ($code !== null) Sequence::claimManual('party', $code); else $code = Sequence::next('party');
            $data['code'] = $code;
            $id = Database::insert('parties', $data);
            Audit::log($request, 'party_imported', 'parties', $id, null, ['code' => $code, 'name' => $data['name'], 'row' => $r['row']]);
        } else {
            $id = (int)$r['id'];
            $row = Database::fetch('SELECT * FROM parties WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Party');
            if ($data) {
                [$old, $new] = Audit::diff($row, $data);
                Database::update('parties', $data + ['version' => (int)$row['version'] + 1], ['id' => $id]);
                if ($new) Audit::log($request, 'party_imported', 'parties', $id, $old, $new + ['row' => $r['row']]);
            }
        }
        if ($contact) {
            $c = Database::fetch('SELECT * FROM party_contacts WHERE party_id = ? AND name = ?', [$id, $contact['name']]);
            Database::execute('UPDATE party_contacts SET is_primary = 0 WHERE party_id = ?', [$id]);
            if ($c) Database::update('party_contacts', array_intersect_key($contact, array_flip(['designation', 'phone', 'email'])) + ['is_primary' => 1], ['id' => (int)$c['id']]);
            else Database::insert('party_contacts', $contact + ['party_id' => $id, 'is_primary' => 1]);
            if (!Database::value('SELECT contact_person FROM parties WHERE id = ?', [$id])) Database::execute('UPDATE parties SET contact_person = ? WHERE id = ?', [$contact['name'], $id]);
        }
    }

    // ── Students ──────────────────────────────────────────────────────────────

    private function evaluateStudent(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $name = $g('name', 'student_name', 'student');
        $schoolRef = $g('school', 'school_code', 'school_name');
        $admission = $g('admission_no', 'admission', 'student_id');
        $dhobi = $g('dhobi_no', 'dhobi');
        $data = [];

        if ($name === null) $errors[] = 'Student name is required.'; elseif (mb_strlen($name) > 120) $errors[] = 'Name is longer than 120 characters.'; else $data['name'] = $name;
        $school = null;
        if ($schoolRef === null) $errors[] = 'School is required (its code or exact name).';
        else {
            $found = Database::fetchAll('SELECT id, code, name FROM schools WHERE code = ? OR name = ?', [$schoolRef, $schoolRef]);
            if (!$found) $errors[] = "School \"$schoolRef\" was not found.";
            elseif (count($found) > 1) $errors[] = "More than one school matches \"$schoolRef\". Use the school code.";
            else $school = $found[0];
        }
        if ($admission !== null) { if (mb_strlen($admission) > 40) $errors[] = 'Admission no. is longer than 40 characters.'; else $data['admission_no'] = $admission; }
        if ($dhobi !== null) { if (mb_strlen($dhobi) > 20) $errors[] = 'Dhobi no. is longer than 20 characters.'; else $data['dhobi_no'] = $dhobi; }
        if ($admission === null && $dhobi === null) $errors[] = 'Give the admission no. or the dhobi no., so the student can be matched on the next import.';
        if (($v = $g('gender')) !== null) {
            $gen = ['m' => 'male', 'boy' => 'male', 'male' => 'male', 'f' => 'female', 'girl' => 'female', 'female' => 'female', 'other' => 'other', 'o' => 'other'][strtolower($v)] ?? null;
            if ($gen) $data['gender'] = $gen; else $errors[] = 'Gender must be male, female or other.';
        }
        foreach (['class_name' => [20, ['class', 'class_name', 'std']], 'section' => [10, ['section']], 'parent_name' => [120, ['parent_name', 'parent']]] as $col => [$max, $keys]) {
            if (($v = $g(...$keys)) === null) continue;
            if (mb_strlen($v) > $max) $errors[] = ucfirst(str_replace('_', ' ', $col)) . " is longer than $max characters."; else $data[$col] = $v;
        }
        if (($v = $g('phone', 'parent_mobile', 'mobile')) !== null) {
            if (Phone::isValid($v)) $data['phone'] = Phone::normalise($v); else $errors[] = "Mobile $v is not a 10-digit number starting 6 to 9.";
        }
        if (($v = $g('notes')) !== null) $data['notes'] = mb_substr($v, 0, 255);

        $existing = null;
        $match = null;
        if ($school) {
            $data['school_id'] = (int)$school['id'];
            if ($admission !== null) {
                $existing = Database::fetch('SELECT * FROM students WHERE school_id = ? AND admission_no = ?', [$school['id'], $admission]);
                if ($existing) $match = 'admission_no';
            }
            if (!$existing && $dhobi !== null) {
                $found = Database::fetchAll('SELECT * FROM students WHERE school_id = ? AND dhobi_no = ?', [$school['id'], $dhobi]);
                if (count($found) > 1) $errors[] = "More than one student at this school has dhobi no. $dhobi. Give the admission no.";
                elseif ($found) { $existing = $found[0]; $match = 'dhobi_no'; }
            }
            foreach (['adm' => $admission, 'dh' => $dhobi] as $k => $val) {
                if ($val === null) continue;
                $key = "student:{$school['id']}:$k:" . mb_strtolower($val);
                if (isset($seen[$key])) $errors[] = ($k === 'adm' ? 'This admission no.' : 'This dhobi no.') . ' is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
            }
            // A new admission no. must not collide with another student at the school (the unique key).
            if ($existing && $admission !== null && $match === 'dhobi_no' && $existing['admission_no'] !== null && $existing['admission_no'] !== $admission) {
                $errors[] = "The dhobi no. matches {$existing['name']}, whose admission no. is {$existing['admission_no']}, not $admission.";
            }
        }

        $base = ['name' => $name ?? ($existing['name'] ?? ''), 'match' => $match, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $data += ['gender' => null, 'class_name' => null, 'section' => null, 'parent_name' => null, 'phone' => null, 'notes' => null, 'admission_no' => null, 'dhobi_no' => null, 'is_active' => 1];
            $changes = [];
            foreach ($data as $f => $val) if ($val !== null && $f !== 'is_active' && $f !== 'school_id') $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $data] + $base;
        }
        $changes = [];
        $update = [];
        foreach ($data as $f => $val) {
            if ($f === 'school_id' || $this->same($existing[$f] ?? null, $val)) continue;
            $update[$f] = $val;
            $changes[] = ['field' => $f, 'from' => $existing[$f] ?? null, 'to' => $val];
        }
        if (!$changes) return ['action' => 'skip', 'note' => 'No changes'] + $base;
        return ['action' => 'update', 'changes' => $changes, 'data' => $update] + $base;
    }

    private function applyStudent(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            StudentController::create($request, $r['data']);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM students WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Student');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('students', $r['data'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'student_imported', 'students', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Staff ─────────────────────────────────────────────────────────────────

    private function findLocation(?string $ref, array &$errors): ?array
    {
        if ($ref === null) return null;
        $found = Database::fetchAll('SELECT id, code, name, type FROM locations WHERE code = ? OR name = ?', [$ref, $ref]);
        if (!$found) { $errors[] = "Location \"$ref\" was not found."; return null; }
        if (count($found) > 1) { $errors[] = "More than one location matches \"$ref\". Use the location code."; return null; }
        return $found[0];
    }

    private function findItem(?string $ref, array &$errors, ?array $types = null): ?array
    {
        if ($ref === null) { $errors[] = 'Item is required (SKU or exact name).'; return null; }
        $sql = 'SELECT id, sku, name, item_type FROM items WHERE (sku = ? OR name = ?)';
        $p = [$ref, $ref];
        if ($types) {
            $sql .= ' AND item_type IN (' . Database::placeholders($types) . ')';
            array_push($p, ...$types);
        }
        $found = Database::fetchAll($sql, $p);
        if (!$found) { $errors[] = "Item \"$ref\" was not found."; return null; }
        if (count($found) > 1) { $errors[] = "More than one item matches \"$ref\". Use the SKU."; return null; }
        return $found[0];
    }

    private function evaluateStaff(array $row, int $no, array &$seen, ?array $user): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $name = $g('name', 'staff_name', 'full_name');
        $code = ($c = $g('code', 'staff_code')) !== null ? strtoupper($c) : null;
        $data = [];
        if ($name === null) $errors[] = 'Name is required.'; elseif (mb_strlen($name) > 120) $errors[] = 'Name is longer than 120 characters.'; else $data['name'] = $name;
        if ($code !== null && mb_strlen($code) > 20) $errors[] = 'Code is longer than 20 characters.';
        if (($v = $g('phone', 'mobile')) !== null) {
            if (Phone::isValid($v)) $data['phone'] = Phone::normalise($v); else $errors[] = "Mobile $v is not a 10-digit number starting 6 to 9.";
        }
        if (($v = $g('role_title', 'designation')) !== null) {
            if (mb_strlen($v) > 60) $errors[] = 'Role title is longer than 60 characters.'; else $data['role_title'] = $v;
        }
        if (($v = $g('department', 'dept')) !== null) {
            $dept = strtolower($v);
            if (in_array($dept, ['sales', 'operations', 'production', 'marketing', 'design', 'accounts', 'other'], true)) $data['department'] = $dept;
            else $errors[] = 'Department must be sales, operations, production, marketing, design, accounts or other.';
        }
        if (($v = $g('location', 'location_code', 'location_name')) !== null) {
            $loc = $this->findLocation($v, $errors);
            if ($loc) {
                if ($user && !Scope::allows($user, (int)$loc['id'])) $errors[] = "You do not have access to location {$loc['name']}.";
                else $data['location_id'] = (int)$loc['id'];
            }
        }
        if (($v = $g('is_salesperson', 'salesperson')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Salesperson must be yes or no.'; else $data['is_salesperson'] = $b ? 1 : 0;
        }
        if (($v = $g('commission_pct', 'commission')) !== null) {
            $n = $this->number($v);
            if ($n === null || $n < 0 || $n > 100) $errors[] = 'Commission % must be between 0 and 100.'; else $data['commission_pct'] = round($n, 2);
        }
        if (($v = $g('is_active', 'active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['is_active'] = $b ? 1 : 0;
        }

        $existing = null;
        $match = null;
        if ($code !== null) {
            $existing = Database::fetch('SELECT * FROM staff WHERE code = ?', [$code]);
            if ($existing) $match = 'code';
        }
        if (!$existing && $name !== null && isset($data['phone'])) {
            $existing = Database::fetch('SELECT * FROM staff WHERE name = ? AND phone = ?', [$name, $data['phone']]);
            if ($existing) $match = 'name+phone';
        }
        if (!$existing && $name !== null) {
            $found = Database::fetchAll('SELECT * FROM staff WHERE name = ?', [$name]);
            if (count($found) === 1) { $existing = $found[0]; $match = 'name'; }
            elseif (count($found) > 1 && $code === null) $errors[] = "More than one staff member is called \"$name\". Give the staff code or mobile.";
        }
        if ($existing && $user && $existing['location_id'] !== null && !Scope::allows($user, (int)$existing['location_id'])) {
            $errors[] = 'This staff member belongs to a location outside your access.';
        }
        $seenKey = $existing ? 'staff:id:' . $existing['id'] : ($code !== null ? 'staff:code:' . $code : ($name !== null ? 'staff:name:' . mb_strtolower($name) . ':' . ($data['phone'] ?? '') : null));
        if ($seenKey !== null) {
            if (isset($seen[$seenKey])) $errors[] = 'This staff member is also on row ' . $seen[$seenKey] . '.'; else $seen[$seenKey] = $no;
        }

        $base = ['name' => $name ?? ($existing['name'] ?? ''), 'match' => $match, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $data += ['department' => 'sales', 'is_salesperson' => 0, 'commission_pct' => 0, 'is_active' => 1];
            if ($code !== null) $data['code'] = $code;
            $changes = [];
            foreach ($data as $f => $val) if ($val !== null) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $data] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyStaff(Request $request, array $r): void
    {
        $d = $r['data'];
        if ($r['action'] === 'create') {
            $code = $d['code'] ?? null;
            if ($code !== null) Sequence::claimManual('staff', $code); else $code = Sequence::next('staff');
            $d['code'] = $code;
            $id = Database::insert('staff', $d);
            Audit::log($request, 'staff_imported', 'staff', $id, null, $d + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM staff WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Staff');
        [$old, $new] = Audit::diff($row, $d);
        Database::update('staff', $d + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'staff_imported', 'staff', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Schools ───────────────────────────────────────────────────────────────

    private function evaluateSchool(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $name = $g('name', 'school_name', 'school');
        $code = ($c = $g('code', 'school_code')) !== null ? strtoupper($c) : null;
        $data = [];
        if ($name === null) $errors[] = 'School name is required.'; elseif (mb_strlen($name) > 160) $errors[] = 'School name is longer than 160 characters.'; else $data['name'] = $name;
        if ($code !== null && mb_strlen($code) > 20) $errors[] = 'Code is longer than 20 characters.';
        if (($v = $g('season', 'academic_year')) !== null) {
            if (mb_strlen($v) > 20) $errors[] = 'Season is longer than 20 characters.'; else $data['season'] = $v;
        }
        if (($v = $g('contact_person', 'contact')) !== null) $data['contact_person'] = mb_substr($v, 0, 120);
        if (($v = $g('phone', 'mobile')) !== null) {
            if (Phone::isValid($v)) $data['phone'] = Phone::normalise($v); else $errors[] = "Phone $v is not a 10-digit number starting 6 to 9.";
        }
        if (($v = $g('address')) !== null) $data['address'] = mb_substr($v, 0, 255);
        if (($v = $g('is_active', 'active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['is_active'] = $b ? 1 : 0;
        }

        $existing = null;
        $match = null;
        if ($code !== null) {
            $existing = Database::fetch('SELECT * FROM schools WHERE code = ?', [$code]);
            if ($existing) $match = 'code';
        }
        if (!$existing && $name !== null) {
            $found = Database::fetchAll('SELECT * FROM schools WHERE name = ?', [$name]);
            if (count($found) > 1) $errors[] = "More than one school is called \"$name\". Use the school code.";
            elseif ($found) { $existing = $found[0]; $match = 'name'; }
        }
        $seenKey = $existing ? 'school:id:' . $existing['id'] : ($code !== null ? 'school:code:' . $code : ($name !== null ? 'school:name:' . mb_strtolower($name) : null));
        if ($seenKey !== null) {
            if (isset($seen[$seenKey])) $errors[] = 'This school is also on row ' . $seen[$seenKey] . '.'; else $seen[$seenKey] = $no;
        }

        $base = ['name' => $name ?? ($existing['name'] ?? ''), 'match' => $match, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $data['season'] ??= Settings::get('current_season', date('Y') . '-' . substr((string)((int)date('Y') + 1), 2));
            $data += ['is_active' => 1];
            if ($code !== null) $data['code'] = $code;
            $changes = [];
            foreach ($data as $f => $val) if ($val !== null) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $data] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applySchool(Request $request, array $r): void
    {
        $d = $r['data'];
        if ($r['action'] === 'create') {
            $code = $d['code'] ?? null;
            if ($code !== null) Sequence::claimManual('school', $code); else $code = Sequence::next('school');
            $d['code'] = $code;
            $id = Database::insert('schools', $d);
            $pid = Database::insert('parties', [
                'code' => Sequence::next('party'), 'name' => $d['name'], 'is_customer' => 1, 'is_school' => 1,
                'mobile' => $d['phone'] ?? null, 'address' => $d['address'] ?? null, 'contact_person' => $d['contact_person'] ?? null,
            ]);
            Database::update('schools', ['party_id' => $pid], ['id' => $id]);
            Audit::log($request, 'school_imported', 'schools', $id, null, $d + ['party_id' => $pid, 'row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM schools WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('School');
        [$old, $new] = Audit::diff($row, $d);
        Database::update('schools', $d + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'school_imported', 'schools', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── School size charts ────────────────────────────────────────────────────

    private function evaluateSizeChart(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $school = null;
        if (($sr = $g('school', 'school_code', 'school_name')) !== null) $school = $this->findSchool($sr, $errors);
        $item = $this->findItem($g('item', 'item_sku', 'item_name'), $errors);
        $sizeLabel = $g('size_label', 'size');
        if ($sizeLabel === null) $errors[] = 'Size label is required.'; elseif (mb_strlen($sizeLabel) > 20) $errors[] = 'Size label is longer than 20 characters.';
        $effRaw = $g('effective_from', 'date');
        $eff = $effRaw !== null ? $this->date($effRaw) : date('Y-m-d');
        if ($effRaw !== null && $eff === null) $errors[] = "Effective date \"$effRaw\" is not valid.";

        $data = [];
        foreach (['chest', 'waist', 'length', 'sleeve'] as $col) {
            if (($v = $g($col)) === null) continue;
            $n = $this->number($v);
            if ($n === null || $n <= 0 || $n > 200) $errors[] = ucfirst($col) . " must be a positive measurement ($v).";
            else $data[$col] = round($n, 2);
        }
        if (!$data) $errors[] = 'Give at least one measurement (chest, waist, length or sleeve).';

        $label = ($school ? $school['code'] . ' · ' : 'Default · ') . ($item['name'] ?? '') . ($sizeLabel ? " · $sizeLabel" : '');
        if ($item && $sizeLabel !== null && $eff !== null) {
            $key = 'sc:' . ($school['id'] ?? 0) . ':' . $item['id'] . ':' . mb_strtolower($sizeLabel) . ':' . $eff;
            if (isset($seen[$key])) $errors[] = 'This size chart row is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }

        $existing = ($item && $sizeLabel !== null && $eff !== null && !$errors)
            ? Database::fetch('SELECT * FROM size_charts WHERE school_id <=> ? AND item_id = ? AND size_label = ? AND effective_from = ?',
                [$school['id'] ?? null, $item['id'], $sizeLabel, $eff])
            : null;
        $base = ['name' => $label, 'match' => $existing ? 'school+item+size+date' : null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = ['school_id' => $school ? (int)$school['id'] : null, 'item_id' => (int)$item['id'], 'size_label' => $sizeLabel, 'effective_from' => $eff, 'is_active' => 1] + $data;
            $changes = [];
            foreach ($data as $f => $val) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applySizeChart(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('size_charts', $r['data']);
            Audit::log($request, 'size_chart_imported', 'size_charts', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM size_charts WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Size chart');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('size_charts', $r['data'], ['id' => $id]);
        if ($new) Audit::log($request, 'size_chart_imported', 'size_charts', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Patterns ──────────────────────────────────────────────────────────────

    private function evaluatePattern(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $code = ($c = $g('code', 'pattern_code')) !== null ? strtoupper($c) : null;
        $name = $g('name', 'pattern_name');
        if ($code === null) $errors[] = 'Pattern code is required.'; elseif (mb_strlen($code) > 30) $errors[] = 'Pattern code is longer than 30 characters.';
        if ($name === null) $errors[] = 'Pattern name is required.'; elseif (mb_strlen($name) > 80) $errors[] = 'Pattern name is longer than 80 characters.';
        $item = $this->findItem($g('item', 'item_sku', 'garment'), $errors, ['garment', 'cut_kit']);
        $school = null;
        if (($sr = $g('school', 'school_code', 'school_name')) !== null) $school = $this->findSchool($sr, $errors);
        $data = [];
        if ($name !== null) $data['name'] = $name;
        if (($fsku = $g('fabric_sku', 'fabric')) !== null) {
            $fv = Database::fetch("SELECT v.id FROM item_variants v JOIN items i ON i.id = v.item_id WHERE (v.variant_sku = ? OR i.sku = ?) AND i.item_type = 'fabric' LIMIT 1", [$fsku, $fsku]);
            if (!$fv) $errors[] = "Fabric SKU \"$fsku\" was not found."; else $data['fabric_variant_id'] = (int)$fv['id'];
        }
        if (($v = $g('sets_per_student', 'sets')) !== null) {
            $n = $this->number($v);
            if ($n === null || $n <= 0 || $n > 99) $errors[] = 'Sets per student must be greater than 0.'; else $data['sets_per_student'] = round($n, 2);
        }
        if (($v = $g('priority')) !== null) {
            if (!ctype_digit($v) || (int)$v > 65000) $errors[] = 'Priority must be a whole number.'; else $data['priority'] = (int)$v;
        }
        if (($v = $g('notes')) !== null) $data['notes'] = mb_substr($v, 0, 255);
        if (($v = $g('is_active', 'active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['is_active'] = $b ? 1 : 0;
        }

        if ($code !== null && $item) {
            $key = 'pat:' . ($school['id'] ?? 0) . ':' . $item['id'] . ':' . $code;
            if (isset($seen[$key])) $errors[] = 'This pattern is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $existing = ($code !== null && $item && !$errors)
            ? Database::fetch('SELECT * FROM patterns WHERE code = ? AND item_id = ? AND school_id <=> ?', [$code, $item['id'], $school['id'] ?? null])
            : null;
        $base = ['name' => trim(($code ?? '') . ($name ? " · $name" : '')), 'match' => $existing ? 'code+item' : null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = $data + ['code' => $code, 'item_id' => (int)$item['id'], 'school_id' => $school ? (int)$school['id'] : null, 'sets_per_student' => 1, 'priority' => 100, 'is_active' => 1];
            $changes = [];
            foreach ($full as $f => $val) if ($val !== null && !in_array($f, ['item_id', 'school_id'], true)) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyPattern(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('patterns', $r['data'] + ['created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'pattern_imported', 'patterns', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM patterns WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Pattern');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('patterns', $r['data'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'pattern_imported', 'patterns', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Cutting standards (BOMs) ──────────────────────────────────────────────

    private function evaluateBom(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $item = $this->findItem($g('output_item', 'item', 'item_sku'), $errors, ['garment', 'cut_kit']);
        $fsku = $g('fabric_sku', 'fabric');
        $fabric = null;
        if ($fsku === null) $errors[] = 'Fabric SKU is required.';
        else {
            $fabric = Database::fetch("SELECT v.id, v.variant_sku FROM item_variants v JOIN items i ON i.id = v.item_id WHERE (v.variant_sku = ? OR i.sku = ?) AND i.item_type = 'fabric' LIMIT 1", [$fsku, $fsku]);
            if (!$fabric) $errors[] = "Fabric SKU \"$fsku\" was not found.";
        }
        $mRaw = $g('metres_per_pc', 'metres');
        $metres = $mRaw !== null ? $this->number($mRaw) : null;
        if ($metres === null || $metres <= 0 || $metres > 100) $errors[] = 'Metres per piece must be a positive number.';
        $data = [];
        if ($metres !== null) $data['metres_per_pc'] = round($metres, 3);
        if (($v = $g('wastage_pct', 'wastage', 'waste')) !== null) {
            $w = $this->number($v);
            if ($w === null || $w < 0 || $w > 100) $errors[] = 'Waste % must be between 0 and 100.'; else $data['wastage_pct'] = round($w, 2);
        }
        if (($v = $g('wastage_included', 'waste_included')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Waste included must be yes or no.'; else $data['wastage_included'] = $b ? 1 : 0;
        }
        $school = null;
        if (($sr = $g('school', 'school_code', 'school_name')) !== null) $school = $this->findSchool($sr, $errors);
        $pattern = null;
        if (($pc = $g('pattern', 'pattern_code')) !== null && $item) {
            $pattern = Database::fetch('SELECT id, code, name FROM patterns WHERE item_id = ? AND code = ? AND (school_id IS NULL OR school_id <=> ?) ORDER BY (school_id IS NOT NULL) DESC LIMIT 1',
                [$item['id'], strtoupper($pc), $school['id'] ?? null]);
            if (!$pattern) $errors[] = "Pattern \"$pc\" was not found for {$item['name']}.";
        }
        $size = $g('size');
        $sizeGroup = $g('size_group');
        if ($size !== null && $sizeGroup !== null) $errors[] = 'Give either size or size group, not both.';
        $effRaw = $g('effective_from');
        $eff = $effRaw !== null ? $this->date($effRaw) : date('Y-m-d');
        if ($effRaw !== null && $eff === null) $errors[] = "Effective date \"$effRaw\" is not valid.";
        if (($v = $g('notes')) !== null) $data['notes'] = mb_substr($v, 0, 255);

        if ($item && $fabric) {
            $key = 'bom:' . $item['id'] . ':' . $fabric['id'] . ':' . ($school['id'] ?? 0) . ':' . ($pattern['id'] ?? 0) . ':' . ($size ?? '') . ':' . ($sizeGroup ?? '');
            if (isset($seen[$key])) $errors[] = 'This cutting standard is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $existing = ($item && $fabric && !$errors)
            ? Database::fetch("SELECT * FROM boms WHERE status = 'active' AND output_item_id = ? AND input_variant_id = ? AND school_id <=> ? AND pattern_id <=> ? AND size <=> ? AND size_group <=> ? LIMIT 1",
                [$item['id'], $fabric['id'], $school['id'] ?? null, $pattern['id'] ?? null, $size, $sizeGroup])
            : null;
        $label = ($item['name'] ?? '') . ($size ? " · $size" : ($sizeGroup ? " · $sizeGroup" : '')) . ($pattern ? ' · ' . $pattern['code'] : '');
        $base = ['name' => $label, 'match' => $existing ? 'item+fabric+scope' : null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = $data + [
                'bom_type' => $item['item_type'] === 'cut_kit' ? 'cut_kit' : 'uniform',
                'output_item_id' => (int)$item['id'], 'size' => $size, 'size_group' => $sizeGroup,
                'school_id' => $school ? (int)$school['id'] : null,
                'pattern_id' => $pattern ? (int)$pattern['id'] : null,
                'pattern_code' => $pattern ? $pattern['code'] : null,
                'pattern_name' => $pattern ? $pattern['name'] : null,
                'input_variant_id' => (int)$fabric['id'],
                'wastage_pct' => 0, 'wastage_included' => 0, 'effective_from' => $eff, 'status' => 'active',
            ];
            $changes = [['field' => 'metres_per_pc', 'from' => null, 'to' => $full['metres_per_pc']]];
            if (isset($data['wastage_pct'])) $changes[] = ['field' => 'wastage_pct', 'from' => null, 'to' => $data['wastage_pct']];
            return ['action' => 'create', 'changes' => $changes, 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyBom(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('boms', $r['data'] + ['created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'bom_imported', 'boms', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM boms WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Cutting standard');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('boms', $r['data'] + ['version_no' => (int)$row['version_no'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'bom_imported', 'boms', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Price rules ───────────────────────────────────────────────────────────

    private function evaluatePriceRule(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $name = $g('name', 'rule_name');
        if ($name === null) $errors[] = 'Rule name is required.'; elseif (mb_strlen($name) > 120) $errors[] = 'Rule name is longer than 120 characters.';
        $item = $this->findItem($g('item', 'item_sku', 'item_name'), $errors);
        $variant = null;
        if (($vsku = $g('variant_sku', 'size_sku')) !== null && $item) {
            $variant = Database::fetch('SELECT id, variant_sku FROM item_variants WHERE item_id = ? AND variant_sku = ?', [$item['id'], $vsku]);
            if (!$variant) $errors[] = "Size SKU \"$vsku\" does not belong to {$item['name']}.";
        }
        $channelRaw = $g('channel');
        $channel = $channelRaw !== null ? strtolower($channelRaw) : null;
        if ($channel === null || !in_array($channel, ['all', 'retail', 'stall', 'b2b', 'school', 'online'], true)) {
            $errors[] = 'Channel must be all, retail, stall, b2b, school or online.';
        }
        $rateRaw = $g('rate', 'price');
        $rate = $rateRaw !== null ? $this->number($rateRaw) : null;
        if ($rate === null || $rate <= 0 || $rate > 99999999) $errors[] = 'Rate must be a positive amount.';
        $school = null;
        if (($sr = $g('school', 'school_code', 'school_name')) !== null) $school = $this->findSchool($sr, $errors);
        $party = null;
        if (($pr = $g('party', 'customer', 'party_code')) !== null) {
            $found = Database::fetchAll('SELECT id, code, name FROM parties WHERE code = ? OR name = ?', [$pr, $pr]);
            if (!$found) $errors[] = "Customer \"$pr\" was not found.";
            elseif (count($found) > 1) $errors[] = "More than one customer matches \"$pr\". Use the party code.";
            else $party = $found[0];
        }
        $vfRaw = $g('valid_from', 'from');
        $validFrom = $vfRaw !== null ? $this->date($vfRaw) : null;
        if ($validFrom === null) $errors[] = 'Valid from date is required (e.g. 2026-04-01).';
        $validTo = null;
        if (($vtRaw = $g('valid_to', 'to')) !== null) {
            $validTo = $this->date($vtRaw);
            if ($validTo === null) $errors[] = "Valid to date \"$vtRaw\" is not valid.";
            elseif ($validFrom !== null && $validTo < $validFrom) $errors[] = 'Valid to date must be on or after valid from.';
        }

        $data = [];
        if ($rate !== null) $data['rate'] = round($rate, 2);
        if ($validTo !== null) $data['valid_to'] = $validTo;
        if (($v = $g('min_qty')) !== null) {
            $mq = $this->number($v);
            if ($mq === null || $mq < 0) $errors[] = 'Min qty must be 0 or more.'; else $data['min_qty'] = round($mq, 3);
        }
        if (($v = $g('discount_cap')) !== null) {
            $dc = $this->number($v);
            if ($dc === null || $dc < 0 || $dc > 100) $errors[] = 'Discount cap % must be between 0 and 100.'; else $data['discount_cap'] = round($dc, 2);
        }
        if (($v = $g('tax_included')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Tax included must be yes or no.'; else $data['tax_included'] = $b ? 1 : 0;
        }
        if (($v = $g('priority')) !== null) {
            if (!ctype_digit($v) || (int)$v > 32000) $errors[] = 'Priority must be a whole number.'; else $data['priority'] = (int)$v;
        }
        if (($v = $g('is_active', 'active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['is_active'] = $b ? 1 : 0;
        }

        if ($name !== null && $item && $channel !== null && $validFrom !== null) {
            $key = 'pr:' . mb_strtolower($name) . ':' . $item['id'] . ':' . ($variant['id'] ?? 0) . ':' . $channel . ':' . ($school['id'] ?? 0) . ':' . ($party['id'] ?? 0) . ':' . $validFrom;
            if (isset($seen[$key])) $errors[] = 'This price rule is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $existing = ($name !== null && $item && $channel !== null && $validFrom !== null && !$errors)
            ? Database::fetch('SELECT * FROM price_rules WHERE name = ? AND item_id = ? AND variant_id <=> ? AND channel = ? AND school_id <=> ? AND party_id <=> ? AND valid_from = ? LIMIT 1',
                [$name, $item['id'], $variant['id'] ?? null, $channel, $school['id'] ?? null, $party['id'] ?? null, $validFrom])
            : null;
        $base = ['name' => ($name ?? '') . ($item ? ' · ' . $item['sku'] : ''), 'match' => $existing ? 'rule' : null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = $data + [
                'name' => $name, 'item_id' => (int)$item['id'], 'variant_id' => $variant ? (int)$variant['id'] : null,
                'channel' => $channel, 'school_id' => $school ? (int)$school['id'] : null, 'party_id' => $party ? (int)$party['id'] : null,
                'valid_from' => $validFrom, 'min_qty' => 0, 'tax_included' => 1, 'priority' => 100, 'is_active' => 1,
            ];
            $changes = [['field' => 'rate', 'from' => null, 'to' => $full['rate']], ['field' => 'channel', 'from' => null, 'to' => $channel], ['field' => 'valid_from', 'from' => null, 'to' => $validFrom]];
            return ['action' => 'create', 'changes' => $changes, 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyPriceRule(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('price_rules', $r['data'] + ['approved_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'price_rule_imported', 'price_rules', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM price_rules WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Price rule');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('price_rules', $r['data'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'price_rule_imported', 'price_rules', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Locations ─────────────────────────────────────────────────────────────

    private function evaluateLocation(array $row, int $no, array &$seen, ?array $user): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $code = ($c = $g('code', 'location_code')) !== null ? strtoupper($c) : null;
        $name = $g('name', 'location_name');
        $type = ($t = $g('type')) !== null ? strtolower($t) : null;
        if ($code === null) $errors[] = 'Location code is required.'; elseif (mb_strlen($code) > 20) $errors[] = 'Code is longer than 20 characters.';
        if ($name === null) $errors[] = 'Location name is required.'; elseif (mb_strlen($name) > 120) $errors[] = 'Name is longer than 120 characters.';
        if ($type === null || !in_array($type, ['warehouse', 'shop', 'stall', 'unit', 'online'], true)) {
            $errors[] = 'Type must be warehouse, shop, stall, unit or online.';
        }
        $data = [];
        if ($name !== null) $data['name'] = $name;
        if ($type !== null) $data['type'] = $type;
        if (($v = $g('address')) !== null) $data['address'] = mb_substr($v, 0, 255);
        if (($v = $g('phone', 'mobile')) !== null) {
            if (Phone::isValid($v)) $data['phone'] = Phone::normalise($v); else $errors[] = "Mobile $v is not a 10-digit number starting 6 to 9.";
        }
        if (($v = $g('tracks_stock')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Tracks stock must be yes or no.'; else $data['tracks_stock'] = ($type === 'online') ? 0 : ($b ? 1 : 0);
        } elseif ($type === 'online') {
            $data['tracks_stock'] = 0;
        }
        if (($v = $g('pos_enabled')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'POS enabled must be yes or no.'; else $data['pos_enabled'] = $b ? 1 : 0;
        }
        if (($v = $g('daily_capacity_pcs', 'daily_capacity')) !== null) {
            if (!ctype_digit($v) || (int)$v < 1) $errors[] = 'Daily capacity must be a positive whole number.'; else $data['daily_capacity_pcs'] = (int)$v;
        }
        if (($v = $g('working_days_per_week', 'working_days')) !== null) {
            if (!ctype_digit($v) || (int)$v < 1 || (int)$v > 7) $errors[] = 'Working days per week must be between 1 and 7.'; else $data['working_days_per_week'] = (int)$v;
        }
        if (($v = $g('is_active', 'active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['is_active'] = $b ? 1 : 0;
        }

        $existing = null;
        $match = null;
        if ($code !== null) {
            $existing = Database::fetch('SELECT * FROM locations WHERE code = ?', [$code]);
            if ($existing) $match = 'code';
        }
        if (!$existing && $name !== null) {
            $found = Database::fetchAll('SELECT * FROM locations WHERE name = ?', [$name]);
            if (count($found) === 1) { $existing = $found[0]; $match = 'name'; }
        }
        if ($user && Scope::locations($user) !== null) {
            if (!$existing) $errors[] = 'Only all-location users can create new locations.';
            elseif (!Scope::allows($user, (int)$existing['id'])) $errors[] = 'You do not have access to this location.';
        }
        $seenKey = $existing ? 'loc:id:' . $existing['id'] : ($code !== null ? 'loc:code:' . $code : null);
        if ($seenKey !== null) {
            if (isset($seen[$seenKey])) $errors[] = 'This location is also on row ' . $seen[$seenKey] . '.'; else $seen[$seenKey] = $no;
        }

        $base = ['name' => $name ?? ($code ?? ''), 'match' => $match, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = $data + ['code' => $code, 'tracks_stock' => $type === 'online' ? 0 : 1, 'pos_enabled' => in_array($type, ['shop', 'stall'], true) ? 1 : 0, 'working_days_per_week' => 6, 'is_active' => 1];
            $changes = [];
            foreach ($full as $f => $val) if ($val !== null) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyLocation(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('locations', $r['data']);
            Audit::log($request, 'location_imported', 'locations', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM locations WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Location');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('locations', $r['data'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'location_imported', 'locations', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Stage wage rates ──────────────────────────────────────────────────────

    private function evaluateStageWage(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $item = null;
        if (($ir = $g('item', 'item_sku', 'item_name')) !== null) $item = $this->findItem($ir, $errors, ['garment', 'cut_kit']);
        $stage = ($st = $g('stage')) !== null ? strtolower($st) : null;
        if ($stage === null || !in_array($stage, ['cutting', 'stitching', 'finishing', 'qc', 'packed'], true)) {
            $errors[] = 'Stage must be cutting, stitching, finishing, qc or packed.';
        }
        $rateRaw = $g('rate_per_pc', 'rate');
        $rate = $rateRaw !== null ? $this->number($rateRaw) : null;
        if ($rate === null || $rate < 0 || $rate > 100000) $errors[] = 'Rate per piece must be 0 or more.';
        $data = [];
        if ($rate !== null) $data['rate_per_pc'] = round($rate, 2);
        if (($v = $g('active', 'is_active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['active'] = $b ? 1 : 0;
        }

        if ($stage !== null) {
            $key = 'sw:' . ($item['id'] ?? 0) . ':' . $stage;
            if (isset($seen[$key])) $errors[] = 'This stage wage rate is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $existing = ($stage !== null && !$errors)
            ? Database::fetch('SELECT * FROM stage_wage_rates WHERE item_id <=> ? AND stage = ?', [$item['id'] ?? null, $stage])
            : null;
        $label = ($item ? $item['name'] : 'All garments (default)') . ($stage ? " · $stage" : '');
        $base = ['name' => $label, 'match' => $existing ? 'item+stage' : null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = $data + ['item_id' => $item ? (int)$item['id'] : null, 'stage' => $stage, 'active' => 1];
            return ['action' => 'create', 'changes' => [['field' => 'rate_per_pc', 'from' => null, 'to' => $full['rate_per_pc']]], 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyStageWage(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('stage_wage_rates', $r['data']);
            Audit::log($request, 'stage_wage_imported', 'stage_wage_rates', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM stage_wage_rates WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Stage wage rate');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('stage_wage_rates', $r['data'], ['id' => $id]);
        if ($new) Audit::log($request, 'stage_wage_imported', 'stage_wage_rates', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Transporters ──────────────────────────────────────────────────────────

    private function evaluateTransporter(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $name = $g('name', 'transporter_name', 'transporter');
        $data = [];
        if ($name === null) $errors[] = 'Transporter name is required.'; elseif (mb_strlen($name) > 120) $errors[] = 'Name is longer than 120 characters.'; else $data['name'] = $name;
        if (($v = $g('gstin_or_transin', 'gstin', 'transin')) !== null) {
            $idCode = strtoupper(preg_replace('/\s+/', '', $v));
            if (strlen($idCode) === 15 && preg_match('/^[0-9A-Z]{15}$/', $idCode)) $data['gstin_or_transin'] = $idCode;
            else $errors[] = 'GSTIN / TRANSIN must be 15 alphanumeric characters.';
        }
        if (($v = $g('phone', 'mobile')) !== null) {
            if (Phone::isValid($v)) $data['phone'] = Phone::normalise($v); else $errors[] = "Mobile $v is not a 10-digit number starting 6 to 9.";
        }
        if (($v = $g('default_vehicle', 'vehicle', 'vehicle_no')) !== null) {
            $veh = strtoupper(preg_replace('/\s+/', '', $v));
            if (mb_strlen($veh) > 20) $errors[] = 'Vehicle number is longer than 20 characters.'; else $data['default_vehicle'] = $veh;
        }
        if (($v = $g('is_active', 'active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['is_active'] = $b ? 1 : 0;
        }

        if ($name !== null) {
            $key = 'tr:' . mb_strtolower($name);
            if (isset($seen[$key])) $errors[] = 'This transporter is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $existing = $name !== null ? Database::fetch('SELECT * FROM transporters WHERE name = ?', [$name]) : null;
        $base = ['name' => $name ?? '', 'match' => $existing ? 'name' : null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = $data + ['is_active' => 1];
            $changes = [];
            foreach ($full as $f => $val) if ($val !== null) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyTransporter(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('transporters', $r['data']);
            Audit::log($request, 'transporter_imported', 'transporters', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM transporters WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Transporter');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('transporters', $r['data'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'transporter_imported', 'transporters', $id, $old, $new + ['row' => $r['row']]);
    }

    // ── Stock reason codes ────────────────────────────────────────────────────

    private function evaluateReasonCode(array $row, int $no, array &$seen): array
    {
        $errors = [];
        $g = fn(string ...$keys) => $this->pick($row, $keys);
        $code = ($c = $g('code', 'reason_code')) !== null ? strtolower(preg_replace('/[^a-zA-Z0-9_]+/', '_', $c)) : null;
        $label = $g('label', 'name');
        if ($code === null || $code === '') $errors[] = 'Reason code is required.'; elseif (mb_strlen($code) > 30) $errors[] = 'Reason code is longer than 30 characters.';
        if ($label === null) $errors[] = 'Label is required.'; elseif (mb_strlen($label) > 80) $errors[] = 'Label is longer than 80 characters.';
        $data = [];
        if ($label !== null) $data['label'] = $label;
        if (($v = $g('direction')) !== null) {
            $dir = strtolower($v);
            if (in_array($dir, ['in', 'out', 'both'], true)) $data['direction'] = $dir; else $errors[] = 'Direction must be in, out or both.';
        }
        if (($v = $g('sort_order', 'sort')) !== null) {
            if (!ctype_digit($v) || (int)$v > 32000) $errors[] = 'Sort order must be a whole number.'; else $data['sort_order'] = (int)$v;
        }
        if (($v = $g('is_active', 'active')) !== null) {
            $b = $this->parseBool($v);
            if ($b === null) $errors[] = 'Active must be yes or no.'; else $data['is_active'] = $b ? 1 : 0;
        }

        if ($code !== null && $code !== '') {
            $key = 'rc:' . $code;
            if (isset($seen[$key])) $errors[] = 'This reason code is also on row ' . $seen[$key] . '.'; else $seen[$key] = $no;
        }
        $existing = ($code !== null && $code !== '') ? Database::fetch('SELECT * FROM stock_reason_codes WHERE code = ?', [$code]) : null;
        $base = ['name' => trim(($code ?? '') . ($label ? " · $label" : '')), 'match' => $existing ? 'code' : null, 'errors' => $errors, 'changes' => [], 'data' => [], 'id' => $existing ? (int)$existing['id'] : null];
        if ($errors) return ['action' => 'error'] + $base;
        if (!$existing) {
            $full = $data + ['code' => $code, 'direction' => 'both', 'sort_order' => 100, 'is_active' => 1];
            $changes = [];
            foreach ($full as $f => $val) if ($val !== null) $changes[] = ['field' => $f, 'from' => null, 'to' => $val];
            return ['action' => 'create', 'changes' => $changes, 'data' => $full] + $base;
        }
        return $this->diffUpdate($existing, $data, $base);
    }

    private function applyReasonCode(Request $request, array $r): void
    {
        if ($r['action'] === 'create') {
            $id = Database::insert('stock_reason_codes', $r['data']);
            Audit::log($request, 'stock_reason_code_imported', 'stock_reason_codes', $id, null, $r['data'] + ['row' => $r['row']]);
            return;
        }
        $id = (int)$r['id'];
        $row = Database::fetch('SELECT * FROM stock_reason_codes WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Reason code');
        [$old, $new] = Audit::diff($row, $r['data']);
        Database::update('stock_reason_codes', $r['data'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
        if ($new) Audit::log($request, 'stock_reason_code_imported', 'stock_reason_codes', $id, $old, $new + ['row' => $r['row']]);
    }

    /** Reusable update diff builder: blank cells never erase stored values; unchanged rows skip. */
    private function diffUpdate(array $existing, array $data, array $base): array
    {
        $changes = [];
        $update = [];
        foreach ($data as $f => $val) {
            $old = $existing[$f] ?? null;
            if ($this->same($old, $val)) continue;
            $update[$f] = $val;
            $changes[] = ['field' => $f, 'from' => $old, 'to' => $val];
        }
        if (!$changes) return ['action' => 'skip', 'note' => 'No changes'] + $base;
        return ['action' => 'update', 'changes' => $changes, 'data' => $update] + $base;
    }

    private function parseBool(string $v): ?bool
    {
        $l = strtolower(trim($v));
        if (in_array($l, ['1', 'yes', 'y', 'true', 'on'], true)) return true;
        if (in_array($l, ['0', 'no', 'n', 'false', 'off'], true)) return false;
        return null;
    }

    // ── Cell readers ──────────────────────────────────────────────────────────

    /** The first non-blank cell among the keys (a column may be headed in more than one way). */
    private function pick(array $row, array $keys): ?string
    {
        foreach ($keys as $k) if (($row[$k] ?? '') !== '') return $row[$k];
        return null;
    }

    private function same(mixed $a, mixed $b): bool
    {
        if ($a === null || $a === '') return $b === null || $b === '';
        if (is_numeric($a) && is_numeric($b)) return abs((float)$a - (float)$b) < 0.00001;
        return mb_strtolower((string)$a) === mb_strtolower((string)$b);
    }

    /** A number from a cell: commas and a rupee sign are ignored, (500) is minus 500. */
    private function number(string $v): ?float
    {
        $v = str_replace([',', '₹', ' ', 'Rs.', 'Rs'], '', $v);
        if (preg_match('/^\((.+)\)$/', $v, $m)) $v = '-' . $m[1];
        if (preg_match('/^(.+?)(Dr|Cr)$/i', $v, $m)) $v = (strtolower($m[2]) === 'cr' ? '-' : '') . $m[1]; // Dr = they owe us, Cr = we owe them
        return is_numeric($v) ? (float)$v : null;
    }

    /** 2026-04-01, 01-04-2026 or 01/04/2026 → 2026-04-01. */
    private function date(string $v): ?string
    {
        if (preg_match('/^(\d{4})-(\d{1,2})-(\d{1,2})/', $v, $m)) [$y, $mo, $d] = [(int)$m[1], (int)$m[2], (int)$m[3]];
        elseif (preg_match('/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/', $v, $m)) [$d, $mo, $y] = [(int)$m[1], (int)$m[2], (int)$m[3]];
        else return null;
        return checkdate($mo, $d, $y) && $y >= 2000 ? sprintf('%04d-%02d-%02d', $y, $mo, $d) : null;
    }

    private function stateCode(string $v): ?string
    {
        $v = trim($v);
        if (preg_match('/^(\d{1,2})\b/', $v, $m) && isset(Gst::STATES[str_pad($m[1], 2, '0', STR_PAD_LEFT)])) return str_pad($m[1], 2, '0', STR_PAD_LEFT);
        foreach (Gst::STATES as $code => $n) if (mb_strtolower($n) === mb_strtolower($v)) return (string)$code;
        return null;
    }
}
