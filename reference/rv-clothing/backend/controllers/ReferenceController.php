<?php
declare(strict_types=1);

/**
 * GET /reference — the small, slow-changing lists every form's dropdowns need,
 * in ONE call the browser caches (ETag), as chennis-raymondshop does. Large
 * lists (items, contacts) are searched on demand instead.
 */
class ReferenceController
{
    public function show(Request $request): void
    {
        $locations = Cast::rows(Database::fetchAll(
            "SELECT id, code, name, type, parent_id, party_id, school_id, tracks_stock, pos_enabled, is_active, stall_start, stall_end
               FROM locations ORDER BY FIELD(type,'warehouse','shop','stall','unit','online'), name"
        ), [], ['tracks_stock', 'pos_enabled', 'is_active'], ['parent_id', 'party_id', 'school_id']);
        $schools = Cast::rows(Database::fetchAll(
            'SELECT id, code, name, season, party_id, is_active FROM schools ORDER BY name'
        ), [], ['is_active'], ['party_id']);
        $categories = Database::fetchColumn('SELECT DISTINCT category FROM items WHERE category <> \'\' ORDER BY category');
        $sizes = Database::fetchColumn("SELECT DISTINCT size FROM item_variants WHERE size IS NOT NULL AND size <> '' ORDER BY size");

        $data = [
            'locations'       => $locations,
            'schools'         => $schools,
            'item_categories' => $categories,
            'sizes'           => $sizes,
            'item_types'      => [
                ['value' => 'fabric', 'label' => 'Fabric', 'uom' => 'm'],
                ['value' => 'garment', 'label' => 'Uniform / garment', 'uom' => 'pc'],
                ['value' => 'cut_kit', 'label' => 'Cut-piece kit', 'uom' => 'set'],
                ['value' => 'accessory', 'label' => 'Accessory', 'uom' => 'pc'],
                ['value' => 'essential', 'label' => 'Hostel essentials', 'uom' => 'pc'],
            ],
            'uoms'            => [['value' => 'm', 'label' => 'Metres'], ['value' => 'pc', 'label' => 'Pieces'], ['value' => 'set', 'label' => 'Sets']],
            'location_types'  => [
                ['value' => 'warehouse', 'label' => 'Warehouse'], ['value' => 'shop', 'label' => 'Shop'],
                ['value' => 'stall', 'label' => 'School stall'], ['value' => 'unit', 'label' => 'Production / job-work unit'],
                ['value' => 'online', 'label' => 'Online channel (no stock)'],
            ],
            'price_channels'  => array_map(fn($k, $v) => ['value' => $k, 'label' => $v], array_keys(Pricing::CHANNELS), Pricing::CHANNELS),
            'order_channels'  => [
                ['value' => 'school', 'label' => 'School'], ['value' => 'wholesale', 'label' => 'Wholesale'],
                ['value' => 'institution', 'label' => 'Hospital / B2B'], ['value' => 'website', 'label' => 'Website'],
                ['value' => 'retail', 'label' => 'Manual retail / bulk'],
            ],
            'payment_methods' => array_map(fn($k, $v) => ['value' => $k, 'label' => $v], array_keys(Settings::PAYMENT_METHODS), Settings::PAYMENT_METHODS),
            'movement_types'  => array_map(fn($k, $v) => ['value' => $k, 'label' => $v], array_keys(Stock::MOVEMENT_TYPES), Stock::MOVEMENT_TYPES),
            'adjustment_reasons' => self::options(['count' => 'Physical count', 'damage' => 'Damaged', 'loss' => 'Lost / missing', 'found' => 'Found', 'opening' => 'Opening balance', 'correction' => 'Data correction']),
            'return_reasons'  => self::options(['size' => 'Wrong size', 'defect' => 'Defect', 'wrong_item' => 'Wrong item', 'excess' => 'Excess supplied', 'other' => 'Other']),
            'roles'           => array_map(fn($k, $v) => ['value' => $k, 'label' => $v], array_keys(Permission::ROLES), Permission::ROLES),
            'business'        => [
                'name'    => Settings::get('business_name', 'RV Clothing'),
                'address' => Settings::get('business_address'),
                'phone'   => Settings::get('business_phone'),
                'gstin'   => Settings::get('business_gstin'),
                'footer'  => Settings::get('invoice_footer'),
            ],
            'policy'          => [
                'default_low_stock_pcs' => Settings::num('default_low_stock_pcs', 20),
                'default_low_stock_m'   => Settings::num('default_low_stock_m', 100),
                'default_lead_days'     => (int)Settings::num('default_lead_days', 60),
                'default_buffer_days'   => (int)Settings::num('default_buffer_days', 7),
                'production_min_days'   => (int)Settings::num('production_min_days', 7),
                'offline_oversell'      => Settings::get('offline_oversell', 'allow_review'),
                'allow_split_tender'    => Settings::bool('allow_split_tender'),
            ],
            // Display switches (Settings → Business Settings). On: every module in one sidebar.
            'flags'           => ['sidebar_all_modules' => Settings::bool('sidebar_all_modules')],
        ];
        $data['version'] = substr(hash('sha256', json_encode($data)), 0, 16);

        $etag = '"' . $data['version'] . '"';
        header('ETag: ' . $etag);
        if (trim((string)$request->header('If-None-Match')) === $etag) {
            http_response_code(304);
            exit;
        }
        Response::success($data);
    }

    private static function options(array $map): array
    {
        return array_map(fn($k, $v) => ['value' => $k, 'label' => $v], array_keys($map), $map);
    }
}
