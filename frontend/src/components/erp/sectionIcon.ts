import {
  Banknote, CalendarDays, ClipboardList, FileText, HandCoins, History, IndianRupee, MapPin, Package, Paperclip,
  Percent, Radio, ReceiptText, Route, Router, SlidersHorizontal, Ticket, Truck, UsersRound, type LucideIcon,
} from "lucide-react";
import { routeIcon } from "@/lib/navigation";

/** The icon a page has in the menu, so its list, its records and its forms all carry the same mark. */
export const pageIcon = (pathname: string | undefined): LucideIcon => (pathname ? (routeIcon(pathname) as LucideIcon) : ClipboardList);

const WORDS: [RegExp, LucideIcon][] = [
  [/history|timeline|log\b|activity/i, History],
  [/attach|file|photo|evidence|document/i, Paperclip],
  [/note|remark|terms|reason|message/i, FileText],
  [/progress|stage|step|movement|track/i, Route],
  [/waiting|date|time|schedule|due|period|day|month|plan|ends/i, CalendarDays],
  [/power|signal/i, Radio],
  [/connection|service|ont\b|router|mac\b/i, Router],
  [/advance|paid|payment|collect|settle|refund|share/i, HandCoins],
  [/bill|invoice/i, ReceiptText],
  [/gst|tax|discount|percent/i, Percent],
  [/cash|bank|salary/i, Banknote],
  [/price|rate|cost|amount|value|total|balance|money|charge|income|expense/i, IndianRupee],
  [/ticket|issue|problem|work/i, Ticket],
  [/dispatch|transport|deliver|receipt|receiv|supplier/i, Truck],
  [/address|location|area|where|place|map/i, MapPin],
  [/contact|person|people|customer|staff|who/i, UsersRound],
  [/item|material|stock|goods|replacement|return/i, Package],
  [/more|option|setting|rule/i, SlidersHorizontal],
];

/** Icons of goods on the move: never the sign of an amount of money. */
const GOODS = new Set<LucideIcon>([Truck, Package, MapPin, Route]);

/** The icon of a number card. "Received" is a truck beside a quantity, and a hand with coins beside rupees. */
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
