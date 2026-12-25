/** Reads a portal's Excel or CSV file in the browser. Only its cells are sent to the server, as text. */
export interface Sheet { name: string; rows: string[][] }

const pad = (n: number) => String(n).padStart(2, "0");
const text = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  // A landline or a mobile saved as a number must not become 9.8E+9.
  if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(0) : String(v);
  return String(v).trim();
};

export async function readSheets(file: File): Promise<Sheet[]> {
  const XLSX = await import("xlsx");
  const book = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  return book.SheetNames.map((name) => ({ name, rows: (XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true, defval: "", blankrows: false }) as unknown[][]).map((r) => r.map(text)) })).filter((s) => s.rows.length > 1);
}

/** Reports often begin with a title or two: the heading row is the first one with the most filled cells. */
export function headingRow(rows: string[][]): number {
  let best = 0; let most = 0;
  rows.slice(0, 15).forEach((r, i) => { const n = r.filter((c) => c && !/^[\d./:-]+$/.test(c)).length; if (n > most) { most = n; best = i; } });
  return best;
}

/** Two columns with one name would be mixed up: the second gets a number. */
export function headings(row: string[]): string[] {
  const seen = new Map<string, number>();
  return row.map((c, i) => { const name = c.trim() || `Column ${i + 1}`; const n = (seen.get(name) ?? 0) + 1; seen.set(name, n); return n > 1 ? `${name} (${n})` : name; });
}

const GUESS: Record<string, RegExp[]> = {
  user_ref: [/^(user|login|account|subscriber|customer|cust|can|box|stb)[\s_.-]*(id|name|no|number|code)$/i, /user\s*name|userid|landline|telephone\s*n|phone\s*no.*(line|ftth)/i, /^id$/i],
  name: [/^(customer|subscriber|cust|full|first)?[\s_.-]*name$/i, /name/i],
  phone: [/^(mobile|contact|phone|cell)/i, /mobile|contact/i],
  phone2: [/(alternate|second|other).*(mobile|phone|contact|no)/i],
  address: [/install.*address/i, /address/i],
  area: [/^(area|locality|zone|location)$/i],
  plan: [/^(plan|package|pack|scheme|tariff)([\s_.-]*name)?$/i, /plan\s*name|package/i],
  amount: [/^(plan|package|recharge)?[\s_.-]*(amount|price|rate|rental|mrp)$/i],
  plan_start: [/(start|activation|renew|recharge|from)[\s_.-]*(date|on)?$/i],
  plan_end: [/(expiry|expire|end|valid|renewal due|to)[\s_.-]*(date|on|till|upto|up to)?$/i],
  email: [/e-?mail/i],
  mac: [/mac/i],
};

/** A first try at the columns, from what they are called. The office checks it before the preview. */
export function guess(heads: string[]): Record<string, string> {
  const out: Record<string, string> = {}; const taken = new Set<string>();
  for (const [field, tests] of Object.entries(GUESS)) for (const t of tests) { const h = heads.find((x) => !taken.has(x) && t.test(x)); if (h) { out[field] = h; taken.add(h); break; } }
  return out;
}
