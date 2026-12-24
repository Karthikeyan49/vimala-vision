<?php
declare(strict_types=1);

/**
 * GST place of supply and the CGST / SGST / IGST split (docs/ERP-GAP-ANALYSIS.md SL-d, AC-h, PU-g).
 *
 * Within the business's own state the tax is CGST + SGST, half each; to another state it is IGST.
 * A party's state is its `state_code`, else the first two digits of its GSTIN, else (a walk-in buyer
 * at the counter, an unregistered local customer) the business's own state.
 *
 * Mirrors `frontend/src/lib/gst.ts`.
 */
final class Gst
{
    /** GST state / UT codes (code => name). */
    public const STATES = [
        '01' => 'Jammu and Kashmir', '02' => 'Himachal Pradesh', '03' => 'Punjab', '04' => 'Chandigarh',
        '05' => 'Uttarakhand', '06' => 'Haryana', '07' => 'Delhi', '08' => 'Rajasthan', '09' => 'Uttar Pradesh',
        '10' => 'Bihar', '11' => 'Sikkim', '12' => 'Arunachal Pradesh', '13' => 'Nagaland', '14' => 'Manipur',
        '15' => 'Mizoram', '16' => 'Tripura', '17' => 'Meghalaya', '18' => 'Assam', '19' => 'West Bengal',
        '20' => 'Jharkhand', '21' => 'Odisha', '22' => 'Chhattisgarh', '23' => 'Madhya Pradesh', '24' => 'Gujarat',
        '26' => 'Dadra and Nagar Haveli and Daman and Diu', '27' => 'Maharashtra', '29' => 'Karnataka', '30' => 'Goa',
        '31' => 'Lakshadweep', '32' => 'Kerala', '33' => 'Tamil Nadu', '34' => 'Puducherry',
        '35' => 'Andaman and Nicobar Islands', '36' => 'Telangana', '37' => 'Andhra Pradesh', '38' => 'Ladakh',
        '97' => 'Other Territory',
    ];

    /** Above this invoice value a consignment needs an e-way bill (Rule 138). */
    public const EWAY_BILL_THRESHOLD = 50000.0;

    private const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

    /** The business's state: the business_state_code setting, else its GSTIN, else Tamil Nadu. */
    public static function businessState(): string
    {
        $code = (string)Settings::get('business_state_code', '');
        if (isset(self::STATES[$code])) return $code;
        $fromGstin = self::stateOfGstin((string)Settings::get('business_gstin', ''));
        return $fromGstin ?? '33';
    }

    /** The state of a party: its state code, else its GSTIN's; null when neither is known. */
    public static function stateOf(?string $stateCode, ?string $gstin): ?string
    {
        if ($stateCode !== null && isset(self::STATES[$stateCode])) return $stateCode;
        return self::stateOfGstin((string)$gstin);
    }

    /** Where the supply is taxed: the party's state when known, else the business's state. */
    public static function placeOfSupply(?string $stateCode, ?string $gstin): string
    {
        return self::stateOf($stateCode, $gstin) ?? self::businessState();
    }

    public static function isIntraState(string $placeOfSupply): bool
    {
        return $placeOfSupply === self::businessState();
    }

    /**
     * The tax amount split for a place of supply: ['cgst', 'sgst', 'igst', 'intra'].
     * Intra-state halves go to CGST and SGST; any odd paisa goes to SGST so the parts add up.
     */
    public static function split(float $tax, string $placeOfSupply): array
    {
        $tax = round($tax, 2);
        if (!self::isIntraState($placeOfSupply)) return ['cgst' => 0.0, 'sgst' => 0.0, 'igst' => $tax, 'intra' => false];
        $paise = round($tax * 100);
        $cgst = floor($paise / 2) / 100;
        return ['cgst' => $cgst, 'sgst' => round($tax - $cgst, 2), 'igst' => 0.0, 'intra' => true];
    }

    public static function stateName(?string $code): string
    {
        return self::STATES[(string)$code] ?? '';
    }

    /** "33-Tamil Nadu", as GSTR-1 writes a place of supply. */
    public static function stateLabel(?string $code): string
    {
        return isset(self::STATES[(string)$code]) ? $code . '-' . self::STATES[$code] : '';
    }

    /** Format and check digit of a GSTIN (15 characters). */
    public static function validGstin(string $gstin): bool
    {
        $g = strtoupper(trim($gstin));
        if (!preg_match('/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/', $g)) return false;
        if (!isset(self::STATES[substr($g, 0, 2)])) return false;
        return $g[14] === self::gstinCheckDigit(substr($g, 0, 14));
    }

    /** The 15th character of a GSTIN from its first 14 (mod-36 with alternating weights 1, 2). */
    public static function gstinCheckDigit(string $first14): string
    {
        $sum = 0;
        for ($i = 0; $i < 14; $i++) {
            $value = strpos(self::GSTIN_CHARS, $first14[$i]);
            if ($value === false) return '';
            $product = $value * ($i % 2 === 0 ? 1 : 2);
            $sum += intdiv($product, 36) + $product % 36;
        }
        return self::GSTIN_CHARS[(36 - $sum % 36) % 36];
    }

    public static function validPan(string $pan): bool
    {
        return (bool)preg_match('/^[A-Z]{5}[0-9]{4}[A-Z]$/', strtoupper(trim($pan)));
    }

    public static function validIfsc(string $ifsc): bool
    {
        return (bool)preg_match('/^[A-Z]{4}0[A-Z0-9]{6}$/', strtoupper(trim($ifsc)));
    }

    /** The PAN inside a GSTIN (characters 3–12). */
    public static function panOfGstin(string $gstin): ?string
    {
        $g = strtoupper(trim($gstin));
        return strlen($g) === 15 ? substr($g, 2, 10) : null;
    }

    private static function stateOfGstin(string $gstin): ?string
    {
        $code = substr(trim($gstin), 0, 2);
        return strlen(trim($gstin)) >= 2 && isset(self::STATES[$code]) ? $code : null;
    }
}
