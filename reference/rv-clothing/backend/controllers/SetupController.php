<?php
declare(strict_types=1);

/**
 * ST-10 Setup Checklist — profile-aware operational readiness across Retail POS,
 * Manufacturing, Schools, and Website flows (GA4C-10 / D-39). Checks data coverage
 * and policy completeness rather than mere row existence, keeping transaction
 * blockers clearly distinct from non-blocking coverage warnings.
 */
class SetupController
{
    private const PROFILES = [
        ['key' => 'all',           'label' => 'All flows',     'description' => 'Complete ERP readiness across every flow'],
        ['key' => 'retail',        'label' => 'Retail POS',    'description' => 'Shops, counters, pricing, barcodes and opening stock'],
        ['key' => 'manufacturing', 'label' => 'Manufacturing', 'description' => 'Units, capacity, cutting standards, patterns, stage wages and job cards'],
        ['key' => 'school',        'label' => 'Schools',       'description' => 'Schools, size charts, student strength, planning formulas and uniforms'],
        ['key' => 'website',       'label' => 'Website',       'description' => 'Online connectors, fulfilment warehouse, catalog, GST and prices'],
    ];

    // GET /setup/checklist?profile=all|retail|manufacturing|school|website
    public function checklist(Request $request): void
    {
        $profile = strtolower(trim((string)$request->query('profile', 'all')));
        if ($profile === '') $profile = 'all';
        $validProfiles = array_column(self::PROFILES, 'key');
        if (!in_array($profile, $validProfiles, true)) {
            throw AppException::validation(['profile' => 'Choose all, retail, manufacturing, school or website']);
        }

        $n = static fn(string $sql, array $p = []): int => (int)Database::value($sql, $p);
        $businessName = Settings::get('business_legal_name', '') !== '' || Settings::get('business_name', '') !== '';
        $gstin = Settings::get('business_gstin', '') !== '';
        $stateCode = Settings::get('business_state_code', '') !== '';
        $gstinValid = $gstin && Gst::validGstin((string)Settings::get('business_gstin', ''));

        $items = $n('SELECT COUNT(*) FROM items WHERE is_active = 1');
        $rules = $n('SELECT COUNT(*) FROM price_rules WHERE is_active = 1');
        $variants = $n('SELECT COUNT(*) FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.is_active = 1 AND i.is_active = 1');
        $sold = "i.is_active = 1 AND v.is_active = 1 AND i.item_type IN ('garment','cut_kit','essential')";
        $noBarcode = $n("SELECT COUNT(*) FROM item_variants v JOIN items i ON i.id = v.item_id WHERE $sold AND (v.barcode IS NULL OR v.barcode = '')");
        $noHsnOrTax = $n("SELECT COUNT(*) FROM items WHERE is_active = 1 AND (hsn_code IS NULL OR hsn_code = '' OR tax_rate IS NULL)");
        $unpriced = $n("SELECT COUNT(*) FROM item_variants v JOIN items i ON i.id = v.item_id WHERE $sold AND (i.base_rate IS NULL OR i.base_rate <= 0)
            AND NOT EXISTS (SELECT 1 FROM price_rules r WHERE r.is_active = 1 AND r.item_id = i.id AND (r.variant_id IS NULL OR r.variant_id = v.id)
                            AND r.valid_from <= CURDATE() AND (r.valid_to IS NULL OR r.valid_to >= CURDATE()))");

        $locations = $n('SELECT COUNT(*) FROM locations WHERE is_active = 1');
        $posLocations = $n("SELECT COUNT(*) FROM locations WHERE is_active = 1 AND pos_enabled = 1");
        $warehouses = $n("SELECT COUNT(*) FROM locations WHERE is_active = 1 AND type = 'warehouse'");
        $units = $n("SELECT COUNT(*) FROM locations WHERE is_active = 1 AND type = 'unit'");
        $unitsWithCap = $n("SELECT COUNT(*) FROM locations WHERE is_active = 1 AND type = 'unit' AND daily_capacity_pcs IS NOT NULL AND daily_capacity_pcs > 0 AND working_days_per_week > 0");
        $unitsNoCap = max(0, $units - $unitsWithCap);

        $schools = $n('SELECT COUNT(*) FROM schools WHERE is_active = 1');
        $schoolsNoItems = $n("SELECT COUNT(*) FROM schools s WHERE s.is_active = 1 AND NOT EXISTS (SELECT 1 FROM school_items si WHERE si.school_id = s.id AND si.is_active = 1)");
        $schoolsNoCharts = $n("SELECT COUNT(*) FROM schools s WHERE s.is_active = 1 AND NOT EXISTS (SELECT 1 FROM size_charts sc WHERE sc.school_id = s.id AND sc.is_active = 1)");
        $schoolsNoStrength = $n("SELECT COUNT(*) FROM schools s WHERE s.is_active = 1 AND NOT EXISTS (SELECT 1 FROM school_strength st WHERE st.school_id = s.id AND st.students > 0)");

        $boms = $n("SELECT COUNT(*) FROM boms WHERE status = 'active'");
        $patterns = $n("SELECT COUNT(*) FROM patterns WHERE is_active = 1");
        $patternsNoGroups = $n("SELECT COUNT(*) FROM patterns p WHERE p.is_active = 1 AND NOT EXISTS (SELECT 1 FROM pattern_groups g WHERE g.pattern_id = p.id)");

        $formulas = $n('SELECT COUNT(*) FROM planning_formulas WHERE is_active = 1');
        $defaultFormula = $n('SELECT COUNT(*) FROM planning_formulas WHERE is_active = 1 AND is_default = 1');
        $stageWages = $n('SELECT COUNT(*) FROM stage_wage_rates WHERE active = 1');
        $reasonCodes = $n('SELECT COUNT(*) FROM stock_reason_codes WHERE is_active = 1');
        $sequences = $n('SELECT COUNT(*) FROM document_sequences');
        $posDevices = $n('SELECT COUNT(*) FROM pos_devices WHERE is_active = 1');
        $webConnectors = $n('SELECT COUNT(*) FROM website_connectors WHERE is_active = 1');
        $jobReturnDays = (int)Settings::get('job_card_return_days', '0');
        $currentSeason = trim((string)Settings::get('current_season', ''));

        $businessWarnings = [];
        if ($gstin && !$gstinValid) $businessWarnings[] = 'Stored GSTIN fails format/checksum validation';
        if (!$stateCode) $businessWarnings[] = 'Business state (place of supply) is not set';

        $locWarnings = [];
        if ($warehouses === 0) $locWarnings[] = 'No active warehouse configured';
        if (($profile === 'retail' || $profile === 'all') && $posLocations === 0) $locWarnings[] = 'No POS-enabled shop or stall location';
        if (($profile === 'manufacturing' || $profile === 'all') && $units === 0) $locWarnings[] = 'No active production unit configured';
        $locDone = $locations > 0
            && ($profile !== 'retail' || $posLocations > 0)
            && ($profile !== 'manufacturing' || $units > 0)
            && ($profile !== 'website' || $warehouses > 0);

        $itemWarnings = [];
        if ($noBarcode > 0) $itemWarnings[] = "$noBarcode sold size(s) have no barcode yet";
        if ($noHsnOrTax > 0) $itemWarnings[] = "$noHsnOrTax active item(s) are missing HSN code or GST rate";

        $schoolWarnings = [];
        if ($schools > 0 && $schoolsNoItems > 0) $schoolWarnings[] = "$schoolsNoItems school(s) have no uniform items linked";
        if ($schools > 0 && $schoolsNoCharts > 0) $schoolWarnings[] = "$schoolsNoCharts school(s) have no size chart rows";
        if ($schools > 0 && $schoolsNoStrength > 0) $schoolWarnings[] = "$schoolsNoStrength school(s) have no student strength loaded";

        $standardWarnings = [];
        if ($boms > 0 && $patterns === 0) $standardWarnings[] = 'No active school patterns defined yet';
        if ($patternsNoGroups > 0) $standardWarnings[] = "$patternsNoGroups active pattern(s) have no class/gender groups";

        $policyWarnings = [];
        if ($jobReturnDays <= 0) $policyWarnings[] = 'Work card expected return days is not set';
        if ($currentSeason === '') $policyWarnings[] = 'Current school season is blank in Business Rules';
        if ($sequences === 0) $policyWarnings[] = 'Document numbering sequences are missing';

        $allSteps = [
            self::makeStep(
                'business', 'Business Profile', 'Settings → Business Profile', '/settings/business',
                ($businessName ? 1 : 0) + ($gstin ? 1 : 0),
                ($businessName ? 0 : 1) + ($gstin ? 0 : 1),
                $businessName && $gstin && $gstinValid,
                true,
                $businessName && $gstin ? 'Name and GSTIN are set' : 'Add the legal name and GSTIN printed on every bill',
                ['all', 'retail', 'manufacturing', 'school', 'website'],
                $businessWarnings
            ),
            self::makeStep(
                'locations', 'Locations', 'Inventory → Locations', '/inventory/locations',
                $locations,
                count($locWarnings),
                $locDone,
                true,
                $locations > 0 ? "$locations active ($warehouses warehouse, $posLocations POS, $units units)" : 'None yet',
                ['all', 'retail', 'manufacturing', 'school', 'website'],
                $locWarnings
            ),
            self::makeStep(
                'users', 'Users & Access', 'Settings → Users & Access', '/settings/users',
                $uCount = $n('SELECT COUNT(*) FROM users WHERE is_active = 1'), 0, $uCount > 0, true,
                $uCount > 0 ? "$uCount active logins" : 'None yet',
                ['all', 'retail', 'manufacturing', 'school', 'website']
            ),
            self::makeStep(
                'staff', 'Staff', 'Teams → Staff', '/teams/staff',
                $stCount = $n('SELECT COUNT(*) FROM staff WHERE is_active = 1'), 0, $stCount > 0,
                in_array($profile, ['all', 'retail', 'manufacturing', 'school'], true),
                $stCount > 0 ? "$stCount staff members" : 'None yet',
                ['all', 'retail', 'manufacturing', 'school']
            ),
            self::makeStep(
                'items', 'Items & Variants', 'Inventory → Items & Variants', '/inventory/items',
                $items, $noBarcode + $noHsnOrTax, $items > 0, true,
                $items > 0
                    ? Stock::many($items, 'item') . ", $variants sizes / colours" . ($noBarcode ? " — $noBarcode sizes sold at the counter have no barcode yet" : '')
                    : 'None yet',
                ['all', 'retail', 'manufacturing', 'school', 'website'],
                $itemWarnings
            ),
            self::makeStep(
                'schools', 'Schools & Sizes', 'Schools → Schools & Sizes', '/schools/setup',
                $schools, $schoolsNoItems + $schoolsNoCharts + $schoolsNoStrength, $schools > 0,
                in_array($profile, ['all', 'school'], true),
                $schools > 0 ? Stock::many($schools, 'school with its', 'schools with their') . ' uniforms and size charts' : 'None yet',
                ['all', 'school', 'manufacturing'],
                $schoolWarnings
            ),
            self::makeStep(
                'vendors', 'Suppliers', 'Purchase → Suppliers', '/purchase/vendors',
                $vCount = $n('SELECT COUNT(*) FROM parties WHERE is_active = 1 AND (is_supplier = 1 OR is_job_worker = 1)'), 0, $vCount > 0,
                in_array($profile, ['all', 'manufacturing', 'retail'], true),
                $vCount > 0 ? Stock::many($vCount, 'supplier or job worker', 'suppliers and job workers') : 'None yet',
                ['all', 'manufacturing', 'retail', 'school']
            ),
            self::makeStep(
                'customers', 'Customers', 'Sales → Customers', '/sales/customers',
                $cCount = $n('SELECT COUNT(*) FROM parties WHERE is_active = 1 AND (is_customer = 1 OR is_school = 1 OR is_institution = 1)'), 0, $cCount > 0,
                in_array($profile, ['all', 'school', 'website'], true),
                $cCount > 0 ? "$cCount schools, hospitals and wholesale buyers" : 'None yet',
                ['all', 'retail', 'school', 'website']
            ),
            self::makeStep(
                'prices', 'Price Rules', 'Sales → Pricing → Price rules', '/sales/prices',
                $rules, $unpriced, $items > 0 && $unpriced === 0,
                in_array($profile, ['all', 'retail', 'school', 'website'], true),
                "$rules price rules" . ($unpriced ? " — $unpriced sizes sold at the counter have no price (no rule and no base rate) and cannot be billed" : ($items > 0 ? ' — every size sold at the counter has a price' : '')),
                ['all', 'retail', 'school', 'website'],
                $unpriced > 0 ? ["$unpriced sold size(s) have no active price rule and no item base rate"] : []
            ),
            self::makeStep(
                'pos_devices', 'POS Devices', 'Settings → Website Sync & POS Devices', '/settings/integrations?tab=devices',
                $posDevices, 0, $posDevices > 0,
                $profile === 'retail',
                $posDevices > 0 ? "$posDevices active POS counter device(s)" : 'No POS counter device configured yet',
                ['all', 'retail']
            ),
            self::makeStep(
                'website_connectors', 'Website Connectors', 'Settings → Website Sync & POS Devices', '/settings/integrations?tab=website',
                $webConnectors, 0, $webConnectors > 0,
                $profile === 'website',
                $webConnectors > 0 ? "$webConnectors active storefront connector(s)" : 'No website connector configured yet',
                ['all', 'website']
            ),
            self::makeStep(
                'standards', 'Cutting Standards & Patterns', 'Manufacturing → Cutting Standards', '/production/bom',
                $boms, $patternsNoGroups, $boms > 0,
                in_array($profile, ['manufacturing', 'school'], true),
                $boms > 0 ? "$boms active cutting standards, $patterns active patterns" : 'None yet',
                ['all', 'manufacturing', 'school'],
                $standardWarnings
            ),
            self::makeStep(
                'unit_capacity', 'Unit Capacity & Working Days', 'Inventory → Locations', '/inventory/locations',
                $unitsWithCap, $unitsNoCap, $units > 0 && $unitsNoCap === 0,
                $profile === 'manufacturing',
                $units > 0 ? "$unitsWithCap of $units active production unit(s) have daily capacity configured" : 'No active production units yet',
                ['all', 'manufacturing'],
                $unitsNoCap > 0 ? ["$unitsNoCap active production unit(s) have no daily capacity set"] : []
            ),
            self::makeStep(
                'stage_wages', 'Stage Wage Rates', 'Manufacturing → Setup', '/production/setup',
                $stageWages, 0, $stageWages > 0,
                false,
                $stageWages > 0 ? "$stageWages active in-house stage wage rate(s)" : 'None set (optional if all work is outside job work)',
                ['all', 'manufacturing']
            ),
            self::makeStep(
                'planning_formulas', 'Planning Formulas', 'Settings → Planning Formulas', '/settings/planning-formulas',
                $formulas, $defaultFormula > 0 ? 0 : 1, $formulas > 0 && $defaultFormula > 0,
                $profile === 'school',
                $formulas > 0 ? "$formulas active formula(s)" . ($defaultFormula > 0 ? ' with default set' : ' — no default formula selected') : 'None yet',
                ['all', 'school', 'manufacturing'],
                $formulas > 0 && $defaultFormula === 0 ? ['Mark one planning formula as default'] : []
            ),
            self::makeStep(
                'policies', 'Business Policies & Numbering', 'Settings → Website Sync & POS Devices', '/settings/integrations?tab=rules',
                $sequences, count($policyWarnings), $sequences > 0 && $jobReturnDays > 0,
                in_array($profile, ['manufacturing', 'school'], true),
                "$sequences document sequences · job-card return window {$jobReturnDays}d" . ($currentSeason !== '' ? " · season $currentSeason" : ''),
                ['all', 'retail', 'manufacturing', 'school', 'website'],
                $policyWarnings
            ),
            self::makeStep(
                'reason_codes', 'Stock Reason Codes', 'Inventory → Stock Overview', '/inventory/stock',
                $reasonCodes, 0, $reasonCodes > 0,
                false,
                $reasonCodes > 0 ? "$reasonCodes active adjustment/issue reason code(s)" : 'None yet',
                ['all', 'retail', 'manufacturing']
            ),
            self::makeStep(
                'students', 'Students & People', 'Sales → Customers → Students & people', '/sales/students',
                $stuCount = $n('SELECT COUNT(*) FROM students WHERE is_active = 1'), 0, $stuCount > 0, false,
                $stuCount > 0 ? Stock::many($stuCount, 'student or regular customer', 'students and regular customers') . ' (can also be added at the counter)' : 'None yet',
                ['all', 'retail', 'school']
            ),
            self::makeStep(
                'sets', 'Sets & Packages', 'Sales → Pricing → Sets & packages', '/sales/sets',
                $setCount = $n('SELECT COUNT(*) FROM bundles WHERE is_active = 1'), 0, $setCount > 0, false,
                $setCount > 0 ? Stock::many($setCount, 'set or package', 'sets and packages') . ' sold at one price' : 'None yet',
                ['all', 'retail', 'school', 'website']
            ),
            self::makeStep(
                'transporters', 'Transporters', 'Settings → Transporters', '/settings/transporters',
                $trCount = $n('SELECT COUNT(*) FROM transporters WHERE is_active = 1'), 0, $trCount > 0, false,
                $trCount > 0 ? "$trCount carriers and GSTIN / TRANSIN numbers for dispatch and e-way bills" : 'None yet',
                ['all', 'school', 'website', 'manufacturing']
            ),
            self::makeStep(
                'opening', 'Opening Stock', 'Inventory → Stock Count → Opening stock', '/inventory/opening',
                $opCount = $n("SELECT COUNT(DISTINCT variant_id) FROM stock_movements WHERE movement_type = 'opening'"), 0, $opCount > 0,
                in_array($profile, ['all', 'retail', 'website'], true),
                $opCount > 0 ? "$opCount sizes with opening stock loaded" : 'None yet',
                ['all', 'retail', 'manufacturing', 'school', 'website']
            ),
        ];

        $steps = array_values(array_filter($allSteps, static fn($s) => $profile === 'all' || in_array($profile, $s['profiles'], true)));
        $required = array_values(array_filter($steps, static fn($s) => $s['required']));
        $doneCount = count(array_filter($required, static fn($s) => $s['done']));
        $blockers = count($required) - $doneCount;
        $warningsCount = array_sum(array_map(static fn($s) => count($s['warnings']), $steps));

        Response::success([
            'profile'        => $profile,
            'profiles'       => self::PROFILES,
            'steps'          => $steps,
            'done'           => $doneCount,
            'total'          => count($required),
            'blockers_count' => $blockers,
            'warnings_count' => $warningsCount,
            'ready'          => $blockers === 0,
        ]);
    }

    private static function makeStep(
        string $key,
        string $title,
        string $where,
        string $url,
        int $count,
        int $missing,
        bool $done,
        bool $required,
        string $detail,
        array $profiles,
        array $warnings = []
    ): array {
        $status = !$done ? ($required ? 'blocked' : 'optional') : (($missing > 0 || $warnings) ? 'warning' : 'ready');
        return [
            'key'      => $key,
            'title'    => $title,
            'where'    => $where,
            'url'      => $url,
            'count'    => $count,
            'missing'  => $missing,
            'done'     => $done,
            'required' => $required,
            'detail'   => $detail,
            'profiles' => $profiles,
            'warnings' => $warnings,
            'status'   => $status,
        ];
    }
}
