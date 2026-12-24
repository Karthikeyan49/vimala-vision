/**
 * One rule for every email address in the app.
 *
 * ## Why this file exists at all
 *
 * Every email field in the business was a plain `<Input type="email">`, and that is
 * the whole of the validation that was happening. It is worth being precise
 * about what the browser does with that, because it looks like validation and
 * is not:
 *
 *   - `abc@d` passes. The HTML spec's email rule does not require a dot in the
 *     domain, so the field stays green, the form submits, and the API — which
 *     runs PHP's FILTER_VALIDATE_EMAIL — refuses it at the last moment with a
 *     422. The person filling the form is told nothing is wrong right up until
 *     the save fails.
 *   - Where the API does NOT check, the same `abc@d` is simply stored, and an
 *     address that can never receive anything sits on the record looking fine.
 *   - The check only runs on a native form submit, so any dialog that saves
 *     from a click handler skips it entirely.
 *
 * So the browser and the server disagreed about what an email address is, and
 * the browser was the more permissive of the two. This file is the browser
 * saying the same thing the server says.
 *
 * ## What the rule is
 *
 * Something before an `@`, a domain after it, and a dot in that domain with at
 * least two letters after the dot. It was checked case by case against what
 * PHP's FILTER_VALIDATE_EMAIL actually does, and agrees with it on everything
 * except a single-letter TLD — see the pattern below for why that one is
 * deliberate. Agreeing matters in both directions: a form that accepts what the
 * API refuses brings the late 422 back, and one that refuses what the API would
 * have taken turns away a real address.
 *
 * `api/helpers/Email.php` is the same rule on the server, because a form is a
 * convenience and the API is where the rule actually holds.
 */

/** Shown when what is in the field is not an email address. */
export const EMAIL_ERROR = "Enter a valid email address, like name@company.com";

/**
 * The one pattern, checked case by case against what PHP's FILTER_VALIDATE_EMAIL
 * does — because a rule that is merely *stricter than the browser* is not the
 * point. If this accepts something the API refuses, the late 422 is back.
 *
 *   local part   the characters an unquoted address may use. Written out rather
 *                than `[^\s@]+`, which let `<script>@x.com` through here and
 *                straight into a 422 from the API.
 *   domain       labels of letters and digits, hyphens allowed inside but not
 *                at either end, so `a@-b.com` and `a@b_c.com` are refused the
 *                same way the API refuses them.
 *   TLD          two letters or more. This is the ONE deliberate difference:
 *                FILTER_VALIDATE_EMAIL accepts a single-letter TLD like
 *                `a@b.c`, and no such TLD exists. Erring here is safe in the
 *                direction that matters — the form says so while the field is
 *                still on screen, rather than the save failing later.
 *
 * It is not RFC 5322, and nothing in practice is: the RFC permits quoted local
 * parts and bracketed IP literals no the business record will ever hold, and a regex
 * that admits them admits far more typos.
 */
const EMAIL_PATTERN =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

/** How an address is stored: trimmed, and lower-cased as the API stores it. */
export function normaliseEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/** Whether this is an address that could actually receive mail. */
export function isValidEmail(value: string | null | undefined): boolean {
  return EMAIL_PATTERN.test(normaliseEmail(value));
}

/**
 * Blank is fine, anything else has to be real.
 *
 * Nearly every email field in the business is optional — an operator who has never
 * given one is normal — so this is the check a form wants, and "required" is
 * spelt out separately by the handful of forms that mean it.
 */
export function isValidOptionalEmail(value: string | null | undefined): boolean {
  const trimmed = (value ?? "").trim();
  return trimmed === "" || isValidEmail(trimmed);
}
