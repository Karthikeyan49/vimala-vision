const MAX_SHORTHAND_COUNT = 1000;

/**
 * Parses roll lengths and multiplier shorthands ("20x50", "20 x 50", "20*50", "20×50", "100 98.5")
 * into an ordered array of positive roll lengths in metres.
 */
export function parseRollLengths(raw: string): number[] {
  const normalized = raw.replace(/\s*([xX×*])\s*/g, "x");
  const out: number[] = [];
  for (const token of normalized.split(/[\s,]+/)) {
    if (!token) continue;
    const match = token.match(/^(\d+)x(\d+(?:\.\d+)?)$/);
    if (match) {
      const count = Number(match[1]);
      const length = Math.round(Number(match[2]) * 1000) / 1000;
      if (Number.isInteger(count) && count > 0 && count <= MAX_SHORTHAND_COUNT && Number.isFinite(length) && length > 0) {
        for (let i = 0; i < count; i++) out.push(length);
      }
      continue;
    }
    const n = Number(token);
    if (Number.isFinite(n) && n > 0) out.push(Math.round(n * 1000) / 1000);
  }
  return out;
}
