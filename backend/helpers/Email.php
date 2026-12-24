<?php
declare(strict_types=1);

/**
 * One rule for every email address the API stores.
 *
 * ## Why the API has to say this and not just the form
 *
 * The form was saying it, and saying it wrong. Every email field in the app was
 * a plain `<Input type="email">`, and the HTML email rule does not require a dot
 * in the domain — so `abc@d` stayed green in the browser, the form submitted,
 * and whether it was refused depended entirely on whether the controller it
 * reached happened to call FILTER_VALIDATE_EMAIL. Twelve of them did not.
 *
 * The result was two different answers to "is this an email address", neither of
 * them announced: on some screens a typo came back as a 422 nobody was warned
 * about, and on others it was simply stored, leaving an address on the record
 * that can never receive anything.
 *
 * ## What the rule is
 *
 * PHP's own FILTER_VALIDATE_EMAIL, and lower-cased and trimmed before storing.
 * The case matters more than it looks: `Ravi@Gmail.com` and `ravi@gmail.com` are
 * the same mailbox, but stored as typed they are two different rows, and login
 * and duplicate checks compare strings. This is the same reasoning `Phone` uses
 * for stripping `+91` — spell it one way or it becomes two people.
 *
 * `src/lib/email.ts` is the same rule in the browser, deliberately matching what
 * this accepts, so a form cannot pass something the API will refuse.
 */
final class Email
{
    /** The one spelling an address gets stored as. */
    public static function normalise(string $value): string
    {
        return strtolower(trim($value));
    }

    /** Whether this is an address that could actually receive mail. */
    public static function isValid(string $value): bool
    {
        return (bool) filter_var(self::normalise($value), FILTER_VALIDATE_EMAIL);
    }

    /**
     * A required address, normalised — or a 422 naming the field.
     *
     * Returns what to store, so a caller cannot accidentally save the raw string
     * it was handed.
     */
    public static function required(string $raw, string $label = 'Email'): string
    {
        $trimmed = trim($raw);
        if ($trimmed === '') Response::error("$label is required", 422);
        if (!self::isValid($trimmed)) Response::error("$label is not a valid email address", 422);
        return self::normalise($trimmed);
    }

    /** The same, except that nothing at all is allowed. */
    public static function optional(string $raw, string $label = 'Email'): string
    {
        $trimmed = trim($raw);
        if ($trimmed === '') return '';
        return self::required($trimmed, $label);
    }
}
