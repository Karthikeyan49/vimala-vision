<?php
declare(strict_types=1);

/**
 * Single shared server-side barcode resolver (BC-9).
 *
 * Resolves every code kind in the ERP consistently:
 *   1. Variant barcode (`item_variants.barcode`)
 *   2. Supplier / pack barcode (`variant_barcodes.barcode`)
 *   3. Unique piece barcode (`piece_barcodes.code`)
 *   4. Bundle tag (`bundle_tags.tag_no` — printed BT-… AND handwritten)
 *   5. Set / package (`bundles.barcode`)
 *   6. Fabric roll (`fabric_rolls.barcode` or `fabric_rolls.roll_no`) — uses CURRENT location & metres
 *   7. Optional variant SKU fallback (for Stock Count `3*SKU` scans)
 */
final class BarcodeResolver
{
    /**
     * @param array{
     *   location_id?: ?int,
     *   allow_sku?: bool,
     *   reject_closed_bundle_tag?: bool,
     *   user?: ?array
     * } $options
     * @return array<string, mixed>
     */
    public static function resolve(string $rawCode, array $options = []): array
    {
        $code = trim($rawCode);
        if ($code === '') {
            throw AppException::validation(['code' => 'Scan or type a code']);
        }
        $upper = strtoupper($code);
        $locationId = isset($options['location_id']) && (int)$options['location_id'] > 0 ? (int)$options['location_id'] : null;
        $allowSku = !empty($options['allow_sku']);
        $rejectClosedTag = array_key_exists('reject_closed_bundle_tag', $options) ? (bool)$options['reject_closed_bundle_tag'] : true;
        $user = $options['user'] ?? null;

        // 1. Variant barcode
        $v = Database::fetch(
            'SELECT v.id, v.variant_sku, i.uom, ' . Stock::LABEL_SQL . ' AS label
               FROM item_variants v JOIN items i ON i.id = v.item_id
              WHERE v.barcode = ? LIMIT 1',
            [$code]
        );
        if ($v) {
            return [
                'type' => 'variant',
                'code' => $code,
                'variant_id' => (int)$v['id'],
                'variant_sku' => (string)$v['variant_sku'],
                'uom' => (string)$v['uom'],
                'qty' => 1.0,
                'label' => $v['label'],
            ];
        }

        // 2. Supplier / pack barcode
        $a = Database::fetch(
            'SELECT vb.variant_id, vb.pack_qty, vb.kind, p.name AS supplier_name, v.variant_sku, i.uom, ' . Stock::LABEL_SQL . ' AS label
               FROM variant_barcodes vb
               JOIN item_variants v ON v.id = vb.variant_id
               JOIN items i ON i.id = v.item_id
               LEFT JOIN parties p ON p.id = vb.supplier_id
              WHERE vb.barcode = ? LIMIT 1',
            [$code]
        );
        if ($a) {
            return [
                'type' => 'supplier_barcode',
                'code' => $code,
                'variant_id' => (int)$a['variant_id'],
                'variant_sku' => (string)$a['variant_sku'],
                'uom' => (string)$a['uom'],
                'qty' => (float)$a['pack_qty'],
                'label' => $a['label'],
                'supplier_name' => $a['supplier_name'],
            ];
        }

        // 3. Unique piece barcode
        $pb = Database::fetch(
            'SELECT pb.id, pb.code, pb.variant_id, pb.location_id, pb.origin_location_id, pb.status, pb.transfer_id, pb.cost, pb.sale_rate, pb.void_reason,
                    l.name AS location_name, b.bill_no, v.variant_sku, i.uom,
                    COALESCE(pb.cost, grl.rate,
                        (SELECT gl2.rate FROM goods_receipt_lines gl2 JOIN goods_receipts g2 ON g2.id = gl2.grn_id
                          WHERE gl2.variant_id = pb.variant_id AND g2.status <> \'cancelled\'
                          ORDER BY g2.receipt_date DESC, gl2.id DESC LIMIT 1)
                    ) AS effective_cost, ' . Stock::LABEL_SQL . ' AS label
               FROM piece_barcodes pb
               JOIN item_variants v ON v.id = pb.variant_id
               JOIN items i ON i.id = v.item_id
               LEFT JOIN locations l ON l.id = pb.location_id
               LEFT JOIN pos_bills b ON b.id = pb.bill_id
               LEFT JOIN goods_receipt_lines grl ON grl.id = pb.grn_line_id
              WHERE pb.code = ? LIMIT 1',
            [$upper]
        );
        if ($pb) {
            $effCost = $pb['effective_cost'] !== null ? (float)$pb['effective_cost'] : null;
            $out = [
                'type' => 'piece',
                'code' => (string)$pb['code'],
                'piece_id' => (int)$pb['id'],
                'variant_id' => (int)$pb['variant_id'],
                'variant_sku' => (string)$pb['variant_sku'],
                'uom' => (string)$pb['uom'],
                'qty' => 1.0,
                'label' => $pb['label'],
                'status' => (string)$pb['status'],
                'location_id' => (int)$pb['location_id'],
                'location_name' => $pb['location_name'],
                'origin_location_id' => $pb['origin_location_id'] !== null ? (int)$pb['origin_location_id'] : null,
                'transfer_id' => $pb['transfer_id'] !== null ? (int)$pb['transfer_id'] : null,
                'bill_no' => $pb['bill_no'],
                'void_reason' => $pb['void_reason'],
                'cost_code' => Barcodes::encodeCostCode($effCost),
                'sale_rate' => $pb['sale_rate'] !== null ? (float)$pb['sale_rate'] : null,
            ];
            if ($user === null || Barcodes::canViewCost($user)) {
                $out['cost'] = $pb['cost'] !== null ? (float)$pb['cost'] : null;
            }
            return $out;
        }

        // 4. Bundle tag (printed BT-… OR handwritten)
        $t = Database::fetch(
            'SELECT bt.*, v.variant_sku, i.uom, ' . Stock::LABEL_SQL . ' AS label, s.name AS school_name
               FROM bundle_tags bt
               JOIN item_variants v ON v.id = bt.variant_id
               JOIN items i ON i.id = v.item_id
               LEFT JOIN schools s ON s.id = bt.school_id
              WHERE bt.tag_no = ? LIMIT 1',
            [$upper]
        );
        if ($t) {
            if ($rejectClosedTag && in_array($t['status'], ['opened', 'cancelled'], true)) {
                throw AppException::invalidState("Bundle tag {$t['tag_no']} is already {$t['status']} and cannot be scanned.");
            }
            return [
                'type' => 'bundle_tag',
                'code' => (string)$t['tag_no'],
                'variant_id' => (int)$t['variant_id'],
                'variant_sku' => (string)$t['variant_sku'],
                'uom' => (string)$t['uom'],
                'qty' => (float)$t['qty'],
                'label' => $t['label'],
                'tag_id' => (int)$t['id'],
                'handwritten' => (bool)$t['handwritten'],
                'location_id' => $t['location_id'] !== null ? (int)$t['location_id'] : null,
                'status' => (string)$t['status'],
                'school_name' => $t['school_name'],
                'note' => 'A bundle tag: the count is ' . Stock::fmt((float)$t['qty']) . ' — confirm it.',
            ];
        }

        // 5. Set / package
        $b = Database::fetch('SELECT id, code, name, kind, stocked, variant_id FROM bundles WHERE barcode = ? LIMIT 1', [$code]);
        if ($b) {
            $kindWord = ($b['kind'] ?? 'set') === 'package' ? 'package' : 'set';
            return [
                'type' => 'package',
                'code' => $code,
                'bundle_id' => (int)$b['id'],
                'kind' => $kindWord,
                'stocked' => (bool)$b['stocked'],
                'variant_id' => $b['variant_id'] !== null ? (int)$b['variant_id'] : null,
                'qty' => 1.0,
                'label' => (string)$b['name'],
                'note' => "This is a {$kindWord} ({$b['name']}).",
            ];
        }

        // 6. Fabric roll (barcode or roll_no) — uses CURRENT location and metres from stock_balances!
        $r = Database::fetch(
            'SELECT r.id, r.roll_no, r.variant_id, r.lot_no, r.home_location_id, r.status, i.uom, ' . Stock::LABEL_SQL . ' AS fabric_label
               FROM fabric_rolls r
               JOIN item_variants v ON v.id = r.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE r.barcode = ? OR r.roll_no = ? LIMIT 1',
            [$code, $upper]
        );
        if ($r) {
            $vid = (int)$r['variant_id'];
            $lot = (string)$r['lot_no'];
            $places = Database::fetchAll(
                'SELECT b.location_id, l.name AS location_name, b.on_hand, b.quarantine, b.in_transit
                   FROM stock_balances b
                   JOIN locations l ON l.id = b.location_id
                  WHERE b.variant_id = ? AND b.lot_no = ? AND (b.on_hand > 0 OR b.quarantine > 0 OR b.in_transit > 0)
                  ORDER BY b.on_hand DESC, b.quarantine DESC, b.in_transit DESC, b.location_id ASC',
                [$vid, $lot]
            );
            $totalOnHand = 0.0;
            $picked = null;
            foreach ($places as $pl) {
                $totalOnHand = round($totalOnHand + (float)$pl['on_hand'], 3);
                if ($locationId !== null && (int)$pl['location_id'] === $locationId) {
                    $picked = $pl;
                }
            }
            if ($picked === null && $places) {
                $picked = $places[0];
            }
            $curLoc = $picked !== null ? (int)$picked['location_id'] : (int)$r['home_location_id'];
            $avail = $picked !== null ? round((float)$picked['on_hand'], 3) : 0.0;
            return [
                'type' => 'roll',
                'code' => $code,
                'variant_id' => $vid,
                'uom' => (string)$r['uom'],
                'qty' => 0.0,
                'available_metres' => $avail,
                'total_metres' => $totalOnHand,
                'lot_no' => $lot,
                'location_id' => $curLoc,
                'location_name' => $picked['location_name'] ?? null,
                'home_location_id' => (int)$r['home_location_id'],
                'status' => (string)$r['status'],
                'label' => (string)$r['roll_no'],
                'fabric_label' => (string)$r['fabric_label'],
                'roll_id' => (int)$r['id'],
            ];
        }

        // 7. Optional variant SKU fallback (Stock Count)
        if ($allowSku) {
            $skuV = Database::fetch(
                'SELECT v.id, v.variant_sku, i.uom, ' . Stock::LABEL_SQL . ' AS label
                   FROM item_variants v JOIN items i ON i.id = v.item_id
                  WHERE v.variant_sku = ? LIMIT 1',
                [$code]
            );
            if ($skuV) {
                return [
                    'type' => 'variant',
                    'code' => $code,
                    'variant_id' => (int)$skuV['id'],
                    'variant_sku' => (string)$skuV['variant_sku'],
                    'uom' => (string)$skuV['uom'],
                    'qty' => 1.0,
                    'label' => $skuV['label'],
                ];
            }
        }

        throw AppException::notFound('Code ' . $code);
    }
}
