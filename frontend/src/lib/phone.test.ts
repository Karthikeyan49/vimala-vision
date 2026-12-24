/**
 * The phone rule, checked against one table of cases — and checked in BOTH
 * implementations of it.
 *
 * `src/lib/phone.ts` decides what a field will hold; `backend/helpers/Phone.php`
 * decides what the database will hold. They have to agree, because the moment
 * they do not, a number the form accepted gets refused on save (or worse, the
 * other way round). So the same JSON drives both, and the PHP half runs here
 * rather than in a test suite nobody remembers to run.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import cases from "./phone-cases.json";
import {
  PHONE_LENGTH, acceptTypedPhone, formatPhone, isValidPhone, normalisePhone, phoneCore, phoneDigits,
} from "./phone";

describe("the phone rule, in TypeScript", () => {
  it.each(cases)("$why — $input", ({ input, core, field, dropped, valid }) => {
    expect(phoneCore(input), "core").toBe(core);
    expect(acceptTypedPhone(input).value, "what the field holds").toBe(field);
    expect(acceptTypedPhone(input).dropped, "whether digits were dropped").toBe(dropped);
    expect(isValidPhone(input), "valid").toBe(valid);
    expect(normalisePhone(input)).toBe(field);
  });

  it("never lets a field hold more than ten digits", () => {
    for (const { input } of cases) {
      expect(acceptTypedPhone(input).value.length).toBeLessThanOrEqual(PHONE_LENGTH);
    }
    // And not for anything else either.
    expect(acceptTypedPhone("1".repeat(50)).value).toHaveLength(PHONE_LENGTH);
  });

  it("says when it dropped digits, and only then", () => {
    // A stripped country code loses nothing, and must not be reported as a loss.
    expect(acceptTypedPhone("+91 94450 12345").dropped).toBe(false);
    expect(acceptTypedPhone("09445012345").dropped).toBe(false);
    // An eleventh digit is a loss.
    expect(acceptTypedPhone("94450123456").dropped).toBe(true);
  });

  it("is stable: normalising twice changes nothing", () => {
    for (const { input } of cases) {
      const once = normalisePhone(input);
      expect(normalisePhone(once), input).toBe(once);
    }
  });

  it("handles null and undefined without throwing", () => {
    expect(phoneDigits(null)).toBe("");
    expect(phoneCore(undefined)).toBe("");
    expect(isValidPhone(null)).toBe(false);
    expect(formatPhone(null)).toBe("");
  });

  it("formats ten digits for reading and leaves anything else alone", () => {
    expect(formatPhone("9445012345")).toBe("94450 12345");
    expect(formatPhone("995232683")).toBe("995232683");
    expect(formatPhone("  ")).toBe("");
  });
});

/**
 * The PHP half. Skipped rather than failed where php is not installed — a
 * frontend-only checkout should not report a red suite for a tool it does not
 * have — and the skip says so out loud.
 */
const php = (() => {
  try {
    execFileSync("php", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!php)("the phone rule, in PHP, agrees case for case", () => {
  it("gives the same answer as the TypeScript for every case", () => {
    expect(existsSync("../backend/helpers/Phone.php"), "../backend/helpers/Phone.php").toBe(true);

    const script = `
      require '../backend/helpers/Phone.php';
      $out = [];
      foreach (json_decode(file_get_contents('src/lib/phone-cases.json'), true) as $c) {
        $out[] = [
          'input' => $c['input'],
          'core'  => Phone::normalise($c['input']),
          'valid' => Phone::isValid($c['input']),
        ];
      }
      echo json_encode($out);
    `;
    const answers = JSON.parse(execFileSync("php", ["-r", script], { encoding: "utf8" }));

    expect(answers).toHaveLength(cases.length);
    for (const [i, answer] of answers.entries()) {
      const expected = cases[i];
      expect(answer.input).toBe(expected.input);
      // The server keeps the whole number rather than cutting it to ten — see
      // the note in Phone::normalise — so it is `core` it must match, not the
      // field value.
      expect(answer.core, `PHP core for "${expected.input}" (${expected.why})`).toBe(expected.core);
      expect(answer.valid, `PHP valid for "${expected.input}" (${expected.why})`).toBe(expected.valid);
    }
  });
});
