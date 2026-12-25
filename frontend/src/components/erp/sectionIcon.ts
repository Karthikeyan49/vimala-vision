import {
  Banknote, CalendarDays, ClipboardList, FileText, HandCoins, History, IndianRupee, MapPin, Package, Paperclip,
  Percent, ReceiptText, Route, Ruler, Scissors, SlidersHorizontal, Truck, UsersRound, type LucideIcon,
} from "lucide-react";
import { ALL_HUB_TABS, EXTRA_HUB_PAGES, matchLength } from "@/lib/hubs";

/** The icon a page has in the menu, so its list, its records and its forms all carry the same mark. */
export function pageIcon(pathname: string | undefined): LucideIcon {
  let best: LucideIcon = ClipboardList;
  let len = 0;
  for (const t of [...ALL_HUB_TABS, ...EXTRA_HUB_PAGES]) {
    for (const u of [t.url, ...(t.also ?? [])]) {
      const l = matchLength(u, pathname ?? "");
      if (l > len) { best = t.icon; len = l; }
    }
  }
  return best;
}

const WORDS: [RegExp, LucideIcon][] = [
  [/history|timeline|version|revision|log\b|activity/i, History],
  [/attach|file|photo|evidence|document/i, Paperclip],
  [/note|remark|terms|reason|message/i, FileText],
  [/progress|stage|step|movement|track/i, Route],
  [/advance|paid|payment|collect|settle|refund|deposit|credit/i, HandCoins],
  [/bill|invoice|voucher|debit/i, ReceiptText],
  [/gst|tax|discount|margin|percent/i, Percent],
  [/cash|bank|wage|salary/i, Banknote],
  [/price|rate|cost|amount|value|total|balance|money|charge/i, IndianRupee],
  [/measure|metre|width|yield|size/i, Ruler],
  [/cut|stitch|pattern/i, Scissors],
  [/date|time|schedule|due|period|day/i, CalendarDays],
  [/dispatch|transport|deliver|receipt|receiv|transit|supplier/i, Truck],
  [/address|location|shop|unit|where|place/i, MapPin],
  [/contact|person|people|customer|student|staff|who|school|job worker|assign/i, UsersRound],
  [/item|product|line|variant|piece|material|fabric|stock|roll|goods|trim|barcode|kit|set/i, Package],
  [/more|option|setting|rule/i, SlidersHorizontal],
];

/** Icons of goods on the move: never the sign of an amount of money. */
const GOODS = new Set<LucideIcon>([Truck, Package, MapPin, Route, Ruler, Scissors]);

/** The icon of a number card. "Received" is a truck beside metres and pieces, and a hand with coins beside rupees. */
export function figureIcon(label: string, value: unknown): LucideIcon {
  const icon = sectionIcon(label);
  const money = typeof value === "string" && value.includes("₹");
  if (!money || !(GOODS.has(icon) || icon === ClipboardList)) return icon;
  return /receiv|collect|given|taken/i.test(label) ? HandCoins : IndianRupee;
}

/** A section or a figure without an icon of its own gets one from its name. */
export function sectionIcon(title: string | undefined, fallback: LucideIcon = ClipboardList): LucideIcon {
  return (title && WORDS.find(([re]) => re.test(title))?.[1]) || fallback;
}
