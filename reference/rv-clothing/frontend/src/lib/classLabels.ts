/** One class label in its stored form, the same rules as the server's ClassLabels::normalise ("Class III" → "3", "pre kg" → "PREKG", "1st" → "1"). */
const ROMAN: Record<string, string> = { I: "1", II: "2", III: "3", IV: "4", V: "5", VI: "6", VII: "7", VIII: "8", IX: "9", X: "10", XI: "11", XII: "12" };
const ALIASES: Record<string, string> = {
  "PRE-KG": "PREKG", "PRE KG": "PREKG", PREKG: "PREKG", PKG: "PREKG", PLAYSCHOOL: "PREKG", "PLAY SCHOOL": "PREKG",
  NURSERY: "NURSERY", NUR: "NURSERY", LKG: "LKG", "L.K.G": "LKG", "L.K.G.": "LKG", UKG: "UKG", "U.K.G": "UKG", "U.K.G.": "UKG",
};

export function normaliseClassLabel(label: string): string {
  let s = label.replace(/\s+/g, " ").trim().toUpperCase();
  s = s.replace(/^(CLASS|STD\.?|STANDARD|GRADE|GR\.?)\s*/, "").trim();
  if (!s) return "";
  if (ALIASES[s]) return ALIASES[s];
  if (ROMAN[s]) return ROMAN[s];
  const m = s.match(/^0*(\d{1,2})(ST|ND|RD|TH)?$/);
  if (m) return String(Number(m[1]));
  return s.slice(0, 20);
}

const LADDER = ["PREKG", "NURSERY", "LKG", "UKG", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"];

/**
 * The class a child moves to next year, resolved from the school's class sequence when provided.
 * Pre-KG → Nursery → LKG → UKG → 1 → … → 12; when `sequence` uses PREKG without NURSERY, PREKG moves to LKG.
 * Returns null once class 12 has left or the label is not on the ladder.
 */
export function nextClassLabel(label: string, sequence?: string[]): string | null {
  const c = normaliseClassLabel(label);
  if (!c) return null;
  let ladder = LADDER;
  if (sequence && sequence.length > 0) {
    const norm = new Set(sequence.map(normaliseClassLabel).filter(Boolean));
    if (norm.has("PREKG") && !norm.has("NURSERY")) {
      ladder = LADDER.filter((x) => x !== "NURSERY");
    }
  }
  const i = ladder.indexOf(c);
  return i < 0 || i + 1 >= ladder.length ? null : ladder[i + 1];
}

/** Normalize academic-year season spellings ("2027–2028", "2027-2028", "27-28", "2027/28" → "2027-28"). */
export function normaliseSeasonLabel(season: string): string {
  const s = season.replace(/\s+/g, " ").trim();
  if (!s) return "";
  const clean = s.replace(/\s*[-–—/]\s*/g, "-");
  const m4 = clean.match(/^(\d{4})-(\d{2}|\d{4})$/);
  if (m4) {
    const y = Number(m4[1]);
    if (y >= 1900 && y <= 2199) {
      const expected = m4[2].length === 2 ? (y + 1) % 100 : y + 1;
      if (Number(m4[2]) === expected) {
        return `${String(y).padStart(4, "0")}-${String((y + 1) % 100).padStart(2, "0")}`;
      }
    }
    return s;
  }
  const m2 = clean.match(/^(\d{2})-(\d{2})$/);
  if (m2) {
    const a = Number(m2[1]);
    const b = Number(m2[2]);
    if (b === (a + 1) % 100) {
      const y = 2000 + a;
      return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
    }
    return s;
  }
  return s;
}
