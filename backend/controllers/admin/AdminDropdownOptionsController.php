<?php
declare(strict_types=1);

/**
 * Admin Dropdown Options Controller
 * GET  /admin/dropdown-options/{key}  — fetch options for a named dropdown
 * POST /admin/dropdown-options/{key}  — add a new option value
 * DELETE /admin/dropdown-options/{key}/{value} — remove a custom option
 *
 * Options are stored in the `settings` table as JSON arrays under the key:
 *   dropdown_options_{key}  e.g.  dropdown_options_marketplace
 *
 * Built-in defaults are merged with tenant-added custom values.
 * Deleting a built-in default is not allowed — only custom values can be deleted.
 */
class AdminDropdownOptionsController
{
    // NOTE: private const requires PHP 7.1+. Using a private static method with a
    // static local variable is compatible with PHP 5.3+ and avoids parse errors on
    // hosts running older PHP versions.
    private static function builtInMap(): array
    {
        static $map = [
            'marketplace'        => ['amazon', 'flipkart', 'meesho', 'other'],
            'customer_type'      => ['b2b', 'b2c'],
            'invoice_type'       => ['sale', 'purchase', 'return', 'commission'],
            'vendor_type'        => ['manufacturer', 'distributor', 'wholesaler', 'retailer', 'importer', 'other'],
            'expense_category'   => ['Shipping', 'Marketplace Commission', 'Packaging', 'Advertising', 'Other'],
            'product_category'   => ['Electronics', 'Clothing', 'Accessories', 'Books', 'Home', 'Other'],
            'product_unit'       => ['pcs', 'kg', 'g', 'L', 'mL', 'box', 'pair', 'set', 'roll', 'sheet'],
            'payment_method'     => ['cash', 'bank_transfer', 'upi', 'cheque', 'card', 'other'],
            'statement_type'     => ['sales', 'purchase', 'all'],
            'settlement_status'  => ['pending', 'received', 'disputed'],
            'invoice_status'     => ['pending', 'processing', 'review', 'approved', 'rejected', 'error'],
            'order_status'       => ['completed', 'pending', 'cancelled', 'returned'],
            'expense_marketplace' => ['amazon', 'flipkart', 'meesho', 'other', 'none'],
            // General module keys
            'expense_payment_mode'  => ['Cash', 'Bank Transfer', 'UPI', 'Cheque', 'Card'],
            'general_expense_category' => ['Office Stationery', 'Employee Welfare', 'Rent', 'Fuel & Transport',
                                            'Food & Hospitality', 'Maintenance & Repairs', 'Professional Services',
                                            'IT & Software', 'Miscellaneous', 'Other'],
            'employee_department'   => ['Engineering', 'Sales', 'Marketing', 'Finance', 'HR', 'Operations',
                                        'Warehouse', 'Customer Support', 'Management', 'Other'],
            'crm_lead_source'       => ['Website', 'Referral', 'Cold Call', 'Social Media', 'Exhibition',
                                        'Advertisement', 'Email Campaign', 'Walk-in', 'Other'],
            'product_catalog_category' => ['Electronics', 'Clothing', 'Accessories', 'Books', 'Home',
                                            'Sports', 'Toys', 'Food', 'Health', 'Other'],
            'inventory_unit'        => ['pcs', 'kg', 'g', 'L', 'mL', 'box', 'pair', 'set', 'roll', 'sheet',
                                        'mt', 'ft', 'cm', 'dozen', 'bag', 'carton'],
            'invoice_payment_status' => ['paid', 'unpaid', 'partial', 'overdue', 'refunded'],
            // ── MP TV (req.md §1.10, §1.11, §1.12, §7.1, §6.7) ──────────────
            // Namespaced with mptv_ so they never collide with the invoice
            // module's own `customer_type` (b2b/b2c) above. Anything the user
            // adds through "Custom Add" is appended to the settings row for the
            // same key and comes back merged — that is the "saved for reuse"
            // behaviour req.md §1.10 asks for.
            'mptv_customer_type'     => ['Cable', 'Internet', 'Others'],
            // Sub type is asked only of an Internet customer — Cable has no sub
            // type and the form hides the field for it — so this is the list of
            // internet lines MP TV carries, and it is the same three as
            // mptv_line_provider below. It used to carry five more: "Internet",
            // which restated the customer type; "Failover", "Other 1" and
            // "Other 2", which named no line; and "Cable Thick", which is a
            // cable, on a field a cable customer is never shown. They are gone
            // from the offer, not from the records — the combobox displays a
            // stored value whether or not it is still in the list, so no
            // customer's line changes meaning here. The one real line among
            // them, "Rail Wire", is the RailWire below under a second spelling;
            // migration 177 settles the four records on one of them.
            'mptv_customer_sub_type' => ['TICK', 'BSNL', 'RailWire'],
            'mptv_sales_item'        => ['MP TV Set-top Box', 'Modem', 'Cable'],
            'mptv_machine_category'  => ['Set-top Box', 'Modem', 'Amplifier', 'Node',
                                         'Optical Receiver', 'Router', 'Switch', 'Other'],
            'mptv_machine_make'      => ['Sunrise', 'Skyworth', 'Catvision', 'DEN',
                                         'Syrotech', 'Tenda', 'TP-Link', 'Other'],
            'mptv_defect_category'   => ['Water bottle', 'Manual cut', 'Animal bite', 'Cable cut',
                                         'Connector fault', 'Power failure', 'Signal loss',
                                         'Equipment failure', 'Weather damage', 'Other'],
            'mptv_ticket_type'       => ['Complaint', 'Installation', 'Maintenance', 'Inspection'],
            'mptv_ticket_work'       => ['Cable repair', 'Splicing', 'Replacement', 'Configuration'],
            'mptv_item_type'         => ['Machine', 'ONT', 'EDL', 'Battery', 'Transformer',
                                         'Set-top Box', 'Modem', 'Cable', 'Connector', 'Other'],
            // Which internet line an operator carries. The four *_id columns on
            // `operators` hold their ID *on* each network; this is which one
            // they actually sell. Creatable, because the client signs up with
            // new providers and will not wait for a migration.
            // TCOA was seeded here and is not a line MP TV carries. It could
            // not be removed from the desk either — a built-in has no × — so it
            // is dropped from the defaults. Any provider they do sign up with is
            // typed into the box once and saved for everyone from then on.
            // TICK, not TIC — the network's name, corrected here and in the
            // `settings` copy of this list by migration 175. Correcting only
            // the map would have left the stale saved value merging back in and
            // the dropdown offering both spellings.
            'mptv_line_provider'     => ['TICK', 'RailWire', 'BSNL'],
            // The Asset page and the Stock page keep separate type lists: they
            // answer to different people and grow apart. Headend and technician
            // kit on one side, the two things an operator gets on the other.
            'mptv_asset_type'        => ['OLT', 'Switch', 'EDFA', 'Transmitter', 'Splitter',
                                         'Battery', 'UPS', 'QAM', 'Splicing Machine', 'OTDR',
                                         'Power Meter', 'Fibre Cleaver', 'Other'],
            'mptv_stock_type'        => ['ONT', 'Set-top Box'],
            // Category was removed from the item forms — an item is identified by
            // its make/model/name, not a second grouping the desk had to keep in
            // step with the type list. The two former category lists
            // (mptv_asset_category / mptv_stock_category) are gone; the type
            // lists above are the one grouping that survives.
            // The variant within a type. Only Transmitter uses it today, which
            // is why it is a separate field and not two more entries above — an
            // external transmitter is still a transmitter to every report.
            'mptv_item_subtype'      => ['External', 'Internal'],
            // How a purchase line is measured. Taken from the client's own
            // purchase sheet, which writes quantities as "10-km" and "2-No's";
            // anything else they buy is added from the form itself.
            'mptv_uom'               => ['nos', 'km', 'mtr', 'ft', 'kg', 'ltr',
                                         'set', 'roll', 'box', 'pair'],
            // The address parts on a hub. These were offered by the form and
            // known to nothing on this side, which is what broke "Add new":
            // the list came back merged with an EMPTY set of built-ins, so the
            // whole dropdown became the one value just typed and every
            // district already on file vanished from it. Seeded here from the
            // spellings already on the hub records, so the merge has something
            // to merge WITH and adding one more leaves the rest standing.
            'mptv_taluk'             => ['Arakkonam', 'Arcot', 'Cheyyar', 'Chittoor', 'Kalavai',
                                         'Kanchipuram', 'Katpadi', 'Konavattam', 'Nemili',
                                         'Nemili North', 'Pallipet', 'Sholinghur', 'Sriperumbudhur',
                                         'Thiruvallur', 'Tiruttani', 'Vembakkam', 'Walajah',
                                         'Walajapet'],
            'mptv_district'          => ['Chittoor', 'Kanchipuram', 'Ranipet', 'Tirupathi',
                                         'Tiruvallur', 'Tiruvannamalai', 'Vellore'],
            'mptv_state'             => ['Tamil Nadu', 'Andhra Pradesh'],
            'indian_state'           => ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh',
                                         'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand',
                                         'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
                                         'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
                                         'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
                                         'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
                                         'Delhi', 'Jammu & Kashmir', 'Ladakh', 'Puducherry'],
        ];
        return $map;
    }

    /**
     * The initial MP TV migration used `dropdown_{key}` while this controller
     * later wrote `dropdown_options_{key}`. Reading and mirroring both keeps
     * previously saved values and makes the seeded lists visible again.
     */
    private function settingKeys(string $key): array
    {
        $clean = preg_replace('/[^a-z0-9_]/', '', strtolower($key));
        return ['dropdown_' . $clean, 'dropdown_options_' . $clean];
    }

    private function builtIn(string $key): array
    {
        return self::builtInMap()[$key] ?? [];
    }

    private function custom(string $key): array
    {
        $tid      = Database::tenantId();
        $all  = [];
        $seen = [];
        foreach ($this->settingKeys($key) as $sKey) {
            $row = Database::fetch('SELECT setting_value FROM settings WHERE setting_key = ? AND tenant_id = ? LIMIT 1', [$sKey, $tid]);
            if (!$row || !$row['setting_value']) continue;
            $decoded = json_decode((string)$row['setting_value'], true);
            if (!is_array($decoded)) continue;
            foreach ($decoded as $v) {
                // De-duplicated here, once, at the door.
                //
                // The list lives under TWO keys (the historical `dropdown_…` and
                // `dropdown_options_…`), this method joins them, and saveCustom()
                // then writes the joined list back to BOTH. With no de-duplication
                // every save therefore doubled the list: n entries became 2n + 1.
                // Eleven additions to the defect-category list had made it 2,047
                // entries for 11 different values, and the twelfth would have been
                // ~82 KB into a 64 KB column — "Data too long", a 500, and no new
                // complaint type or defect category could be added at all. The
                // ticket-type list was one addition behind it.
                //
                // Matching is case-insensitive and ignores surrounding spaces,
                // like the screens that show the list, so "Fiber Cut" and
                // "fiber cut " are the same entry. The first spelling wins.
                $text = trim((string)$v);
                $fold = strtolower($text);
                if ($text === '' || isset($seen[$fold])) continue;
                $seen[$fold] = true;
                $all[] = $text;
            }
        }
        return $all;
    }

    private function saveCustom(string $key, array $values): void
    {
        $tid  = Database::tenantId();
        $json = json_encode(array_values($values), JSON_UNESCAPED_UNICODE);
        // Keep both historical key forms identical. This makes add/remove
        // reliable whether a tenant was created before or after the rename.
        foreach ($this->settingKeys($key) as $sKey) {
            $existing = Database::fetch('SELECT setting_key FROM settings WHERE setting_key = ? AND tenant_id = ? LIMIT 1', [$sKey, $tid]);
            if ($existing) {
                Database::execute('UPDATE settings SET setting_value = ?, updated_at = NOW() WHERE setting_key = ? AND tenant_id = ?', [$json, $sKey, $tid]);
            } else {
                Database::insert('INSERT INTO settings (tenant_id, setting_key, setting_value) VALUES (?, ?, ?)', [$tid, $sKey, $json]);
            }
        }
    }

    // GET /admin/dropdown-options/{key}
    public function index(Request $request): void
    {
        $key     = $request->param('key');
        $builtIn = $this->builtIn($key);
        $custom  = $this->custom($key);
        // Merge: built-in first, then custom additions (deduplicated, case-insensitive)
        $seen = [];
        $all  = [];
        foreach (array_merge($builtIn, $custom) as $v) {
            $lower = strtolower(trim((string)$v));
            if ($lower === '' || isset($seen[$lower])) continue;
            $seen[$lower] = true;
            $all[] = ['value' => trim((string)$v), 'is_custom' => !in_array(trim((string)$v), $builtIn, true)];
        }
        Response::success(['key' => $key, 'options' => $all]);
    }

    // POST /admin/dropdown-options/{key}  body: { value: "New Option" }
    public function store(Request $request): void
    {
        $key   = $request->param('key');
        $value = trim((string)($request->input('value') ?? ''));
        if ($value === '' || strlen($value) > 100) {
            Response::error('value is required and must be at most 100 characters', 422);
        }
        $value = Request::sanitize($value);
        // Don't add if already in built-ins
        $builtIn = $this->builtIn($key);
        $existing = $this->custom($key);
        $allLower = array_map('strtolower', array_merge($builtIn, $existing));
        if (in_array(strtolower($value), $allLower, true)) {
            // Already exists — return success (idempotent)
            $builtIn2 = $this->builtIn($key);
            $custom2  = $this->custom($key);
            $all = [];
            $seen = [];
            foreach (array_merge($builtIn2, $custom2) as $v) {
                $lower = strtolower(trim((string)$v));
                if ($lower === '' || isset($seen[$lower])) continue;
                $seen[$lower] = true;
                $all[] = ['value' => trim((string)$v), 'is_custom' => !in_array(trim((string)$v), $builtIn2, true)];
            }
            Response::success(['key' => $key, 'options' => $all, 'added' => false]);
        }
        $updated = [...$existing, $value];
        $this->saveCustom($key, $updated);
        // Return full updated list
        $this->index($request);
    }

    // DELETE /admin/dropdown-options/{key}/{value}
    public function destroy(Request $request): void
    {
        $key   = $request->param('key');
        $value = urldecode((string)$request->param('value'));
        // Cannot delete built-in values
        if (in_array($value, $this->builtIn($key), true)) {
            Response::error('Built-in options cannot be deleted', 422);
        }
        $existing = $this->custom($key);
        $updated  = array_values(array_filter($existing, fn($v) => strtolower($v) !== strtolower($value)));
        $this->saveCustom($key, $updated);
        Response::success(null, 'Option removed');
    }
}
