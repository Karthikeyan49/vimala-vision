<?php
declare(strict_types=1);

/**
 * The shop's own barcodes (IN-05). A garment, a hostel-essential tier or a package gets an
 * EAN-13 style internal code: prefix 2 (the range EAN keeps for in-store use), eleven digits
 * made from the record's id, and the EAN check digit — so a scanner that insists on a valid
 * check digit accepts it, and no supplier's barcode can ever equal one of ours.
 *
 * Two number spaces that cannot meet: variants use 2 + (id + k·10⁹), bundles 2 + (5·10¹⁰ + id).
 * A code typed by hand (a manufacturer's own barcode on a bought-in item) is checked against
 * every table that holds a barcode before a generated one is used — it moves on to the next
 * number rather than ever repeating one.
 */
final class Barcodes
{
    /** Whether the user may see raw cost figures and the cost-code cipher letters. */
    public static function canViewCost(?array $user): bool
    {
        return $user !== null && Permission::can($user, 'costing.view');
    }

    /** Validated 10-letter cost-code cipher (digits 0-9), or '' when disabled/invalid. */
    public static function costCodeLetters(): string
    {
        $key = strtoupper(trim((string)Settings::get('label_cost_code_letters', '')));
        if (!preg_match('/^[A-Z]{10}$/', $key) || count(array_unique(str_split($key))) !== 10) {
            return '';
        }
        return $key;
    }

    public static function costCodeEnabled(): bool
    {
        return self::costCodeLetters() !== '';
    }

    /**
     * Encode a rupee cost on the server using the 10-letter substitution key.
     * Returns null when cost is missing/negative or no valid cipher is configured.
     */
    public static function encodeCostCode(?float $cost, ?string $letters = null): ?string
    {
        if ($cost === null || !is_finite($cost) || $cost < 0) return null;
        $key = $letters !== null ? strtoupper(trim($letters)) : self::costCodeLetters();
        if (!preg_match('/^[A-Z]{10}$/', $key) || count(array_unique(str_split($key))) !== 10) return null;
        $digits = (string)(int)round($cost);
        $out = '';
        for ($i = 0, $len = strlen($digits); $i < $len; $i++) {
            $d = ord($digits[$i]) - 48;
            if ($d < 0 || $d > 9) return null;
            $out .= $key[$d];
        }
        return $out;
    }

    /** EAN-13 check digit of the first twelve digits. */
    public static function checkDigit(string $twelve): int
    {
        $sum = 0;
        for ($i = 0; $i < 12; $i++) {
            $sum += (int)$twelve[$i] * ($i % 2 === 0 ? 1 : 3);
        }
        return (10 - $sum % 10) % 10;
    }

    /** "2" + eleven digits + check digit. */
    public static function ean13(int $elevenDigitNumber): string
    {
        $body = '2' . str_pad((string)$elevenDigitNumber, 11, '0', STR_PAD_LEFT);
        return $body . self::checkDigit($body);
    }

    public static function forVariant(int $variantId, int $attempt = 0): string
    {
        return self::ean13($variantId + $attempt * 1_000_000_000);
    }

    public static function forBundle(int $bundleId, int $attempt = 0): string
    {
        return self::ean13(50_000_000_000 + $bundleId + $attempt * 1_000_000);
    }

    /** True when any variant, bundle, supplier code, bundle tag, fabric roll or piece already carries this code. */
    public static function taken(string $code, ?int $exceptVariantId = null, ?int $exceptBundleId = null): bool
    {
        if (Database::value('SELECT 1 FROM item_variants WHERE barcode = ? AND id <> ? LIMIT 1', [$code, $exceptVariantId ?? 0])) return true;
        if (Database::value('SELECT 1 FROM bundles WHERE barcode = ? AND id <> ? LIMIT 1', [$code, $exceptBundleId ?? 0])) return true;
        // A supplier's barcode on a variant, and a bundle tag number, are codes too (brief v2 I8).
        if (Database::value('SELECT 1 FROM variant_barcodes WHERE barcode = ? LIMIT 1', [$code])) return true;
        if (Database::value('SELECT 1 FROM bundle_tags WHERE tag_no = ? LIMIT 1', [$code])) return true;
        // A piece's own sticker code (meeting 3, items with "a barcode for every piece").
        if (Database::value('SELECT 1 FROM piece_barcodes WHERE code = ? LIMIT 1', [$code])) return true;
        return (bool)Database::value('SELECT 1 FROM fabric_rolls WHERE barcode = ? OR roll_no = ? LIMIT 1', [$code, strtoupper($code)]);
    }

    /**
     * Give each of these variants without a barcode its code. Call inside a transaction.
     * @param int[] $variantIds
     * @return array<int, array{variant_id:int, barcode:string, label:string}>
     */
    public static function assignVariants(array $variantIds): array
    {
        if (!$variantIds) return [];
        $rows = Database::fetchAll(
            "SELECT v.id, " . Stock::LABEL_SQL . " AS label
               FROM item_variants v JOIN items i ON i.id = v.item_id
              WHERE v.id IN (" . Database::placeholders($variantIds) . ") AND (v.barcode IS NULL OR v.barcode = '')
              ORDER BY v.id FOR UPDATE",
            array_values($variantIds)
        );
        $out = [];
        foreach ($rows as $r) {
            $vid = (int)$r['id'];
            $code = null;
            for ($k = 0; $k < 50; $k++) {
                $try = self::forVariant($vid, $k);
                if (!self::taken($try, $vid)) { $code = $try; break; }
            }
            if ($code === null) throw AppException::businessRule('No free barcode could be made for ' . $r['label'] . '.');
            Database::update('item_variants', ['barcode' => $code], ['id' => $vid]);
            $out[] = ['variant_id' => $vid, 'barcode' => $code, 'label' => (string)$r['label']];
        }
        return $out;
    }

    /**
     * Same for sets and packages (the Core agent's `bundles`).
     * @param int[] $bundleIds
     * @return array<int, array{bundle_id:int, barcode:string, label:string}>
     */
    public static function assignBundles(array $bundleIds): array
    {
        if (!$bundleIds) return [];
        $rows = Database::fetchAll(
            "SELECT id, name FROM bundles WHERE id IN (" . Database::placeholders($bundleIds) . ") AND (barcode IS NULL OR barcode = '') ORDER BY id FOR UPDATE",
            array_values($bundleIds)
        );
        $out = [];
        foreach ($rows as $r) {
            $bid = (int)$r['id'];
            $code = null;
            for ($k = 0; $k < 50; $k++) {
                $try = self::forBundle($bid, $k);
                if (!self::taken($try, null, $bid)) { $code = $try; break; }
            }
            if ($code === null) throw AppException::businessRule('No free barcode could be made for ' . $r['name'] . '.');
            Database::update('bundles', ['barcode' => $code], ['id' => $bid]);
            $out[] = ['bundle_id' => $bid, 'barcode' => $code, 'label' => (string)$r['name']];
        }
        return $out;
    }
}
