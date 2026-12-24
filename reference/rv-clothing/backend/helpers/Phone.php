<?php
declare(strict_types=1);

/**
 * One rule for every phone number the API stores.
 *
 * Ten digits, starting 6-9 — an Indian mobile. A `+91` or a leading `0` is
 * taken off rather than kept, and anything longer or shorter is refused.
 *
 * ## Why the API has to say this and not just the form
 *
 * The form is a convenience; this is the rule. A phone number is an identity in
 * this shop — a customer is found by it at the counter and it is the key that
 * keeps two customers from sharing a number (Duplicates). Two consequences follow, and neither is fixable in the
 * browser:
 *
 *   - A number with an extra digit cannot be dialled. It sat in the database
 *     because nothing ever counted the digits: four operator records carry one.
 *   - `9445012345` and `+91 94450 12345` are the same person, but stored as
 *     typed they are two different rows, and only one of them can log in. The
 *     old rule ACCEPTED both spellings and normalised neither, which is the
 *     part that made it wrong rather than merely loose.
 *
 * The frontend rule is the same one, in `src/lib/phone.ts`, which also explains
 * what the existing data says about landlines (there are none).
 */
final class Phone
{
    public const LENGTH = 10;

    /** Everything that is not a digit, gone. */
    public static function digits(string $value): string
    {
        return preg_replace('/\D/', '', $value) ?? '';
    }

    /**
     * The same number, spelled the one way it gets stored.
     *
     * Only two things come off, and only at the exact lengths that make them a
     * prefix rather than part of the number: a `91` in front of twelve digits,
     * and a `0` in front of eleven. `9123456789` is a real mobile that begins
     * with 91 and must survive untouched.
     *
     * Anything else is handed back as its digits, NOT cut down to ten. This is
     * deliberate and it is where this differs from the browser-side rule in
     * `src/lib/phone.ts`, which does cut, because there it is filtering what a
     * field will accept as it is typed. Here the same function also serves
     * `User::create` and `User::findByPhone`, and those are shared with the
     * tenant signup — where a foreign number like +1 415 555 0123 is eleven
     * digits and truncating it to ten would silently corrupt someone's account.
     * Judging a number is `isValid`'s job; this one only spells it.
     */
    public static function normalise(string $value): string
    {
        $digits = self::digits($value);
        if (strlen($digits) === self::LENGTH + 2 && str_starts_with($digits, '91')) return substr($digits, 2);
        if (strlen($digits) === self::LENGTH + 1 && str_starts_with($digits, '0'))  return substr($digits, 1);
        return $digits;
    }

    /** Whether this is a number that can actually be dialled. */
    public static function isValid(string $value): bool
    {
        return (bool) preg_match('/^[6-9]\d{9}$/', self::normalise($value));
    }

    /**
     * A required phone, normalised — or a 422 naming the field.
     *
     * Returns the digits to store, so a caller cannot accidentally save the raw
     * string it was given.
     */
    public static function required(string $raw, string $label = 'Phone'): string
    {
        $trimmed = trim($raw);
        if ($trimmed === '') Response::error("$label is required", 422);
        if (!self::isValid($trimmed)) {
            Response::error("$label must be a 10-digit mobile number starting 6-9", 422);
        }
        return self::normalise($trimmed);
    }

    /**
     * The digits to look a phone number up by from a search box, or null when the term is not a number.
     * Phone matching needs at least $min digits ("98400-2222" or "98400 2222" count; a name, a class "6" or a stray digit does not),
     * so a name-only search never turns into "phone LIKE '%%'" that matches every number.
     */
    public static function searchDigits(string $term, int $min = 4): ?string
    {
        $digits = preg_replace('/\D/', '', $term);
        return strlen($digits) >= $min ? $digits : null;
    }
}
