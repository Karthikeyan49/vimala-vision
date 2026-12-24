/**
 * One rule for every phone number in the app.
 *
 * ## What the rule is
 *
 * Ten digits, starting 6-9 — an Indian mobile number. Nothing longer, nothing
 * shorter, and a `+91` or a leading `0` taken off rather than stored.
 *
 * ## Why that rule
 *
 * Every phone field in the business took as many digits as anyone cared to type. The
 * data bears out what the rule should be: of the 606 numbers on record —
 * operators, customers, staff and login accounts — 602 are already plain
 * 10-digit mobiles starting 6-9, and there is not one landline among them. The
 * four exceptions are typing mistakes (one digit short, one digit over), not a
 * kind of number the rule fails to cover.
 *
 * That matters beyond tidiness, because a phone number is an identity here:
 * staff sign in with it, and an operator's record is looked up by it when they
 * ring in. A number with an extra digit cannot be dialled, and a number stored
 * as `+919445012345` cannot be logged in with, so `9445012345` and
 * `+91 94450 12345` have to end up as the same ten digits or they become two
 * different people.
 *
 * The 6-9 check is the mobile prefix range the Indian numbering plan reserves.
 * A landline is the one thing this rule turns away, and if the business ever records
 * one, this is the single place that decides it.
 *
 * `api/helpers/Phone.php` is the same rule on the server, because a form is a
 * convenience and the API is where the rule actually holds.
 */

/** Indian subscriber numbers are ten digits. */
export const PHONE_LENGTH = 10;

/** Shown when what is in the field is not a phone number. */
export const PHONE_ERROR = "Enter a 10-digit mobile number starting 6-9";

/** Shown when more than ten digits arrived and the extra ones were dropped. */
export const PHONE_TOO_LONG = `More than ${PHONE_LENGTH} digits — the extra ones were not kept`;

/** Everything that is not a digit, gone. */
export function phoneDigits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

/**
 * The digits with a country code or trunk prefix removed — and nothing else
 * removed.
 *
 * Only two things come off, and only at the exact lengths that make them a
 * prefix rather than part of the number: a `91` in front of twelve digits, and
 * a `0` in front of eleven. `9123456789` is a real mobile that begins with 91
 * and has to survive untouched.
 *
 * Nothing is cut to length here, so a caller can tell a stripped prefix apart
 * from digits it is about to throw away. That is the whole difference between
 * "+91 94450 12345", which should be quietly accepted, and "94450123456",
 * which is a typo somebody needs to be told about.
 */
export function phoneCore(value: string | null | undefined): string {
  const digits = phoneDigits(value);
  if (digits.length === PHONE_LENGTH + 2 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === PHONE_LENGTH + 1 && digits.startsWith("0"))  return digits.slice(1);
  return digits;
}

/**
 * What a phone field should hold after this was typed or pasted into it, and
 * whether anything had to be dropped to get there.
 *
 * The field cannot hold more than ten digits — that is the point of it — but
 * dropping the eleventh silently is how a wrong number gets saved looking
 * right. So the caller is told, and `PhoneField` says so on screen.
 */
export function acceptTypedPhone(value: string | null | undefined): { value: string; dropped: boolean } {
  const core = phoneCore(value);
  return { value: core.slice(0, PHONE_LENGTH), dropped: core.length > PHONE_LENGTH };
}

/** The ten digits to store. */
export function normalisePhone(value: string | null | undefined): string {
  return acceptTypedPhone(value).value;
}

/** Whether this is a number that can actually be dialled. */
export function isValidPhone(value: string | null | undefined): boolean {
  return /^[6-9]\d{9}$/.test(phoneCore(value));
}

/**
 * For reading, not for storing: `94450 12345`.
 *
 * Anything that is not a clean ten digits is shown exactly as it is held, so a
 * record with a bad number on it looks wrong rather than looking tidy.
 */
export function formatPhone(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  const digits = phoneDigits(raw);
  return digits.length === PHONE_LENGTH ? `${digits.slice(0, 5)} ${digits.slice(5)}` : raw;
}
