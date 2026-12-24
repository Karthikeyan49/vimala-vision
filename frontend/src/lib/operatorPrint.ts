import type { CompanyProfile } from "@/lib/companyProfile";
import { dash, formatDate, humanise, inr } from "@/lib/mptv";
import type { OperatorDocuments } from "@/types/mptv/documents";
import type { OperatorDetail } from "@/types/mptv/operators";

/**
 * Print everything on file for one operator, on paper.
 *
 * The page itself cannot simply be printed. It lives inside the app shell — a
 * fixed-height, scroll-contained layout — so the browser prints one clipped
 * screenful with the sidebar beside it, and the tabs hide most of the record
 * anyway. This builds a standalone A4 document from the record and prints that,
 * in a hidden frame, so the shell never enters into it.
 *
 * Everything that comes from the record goes through `esc`: names, addresses and
 * notes are typed by people, and this is HTML.
 */

const esc = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** A blank value prints as a dash, never as an empty box that looks like a bug. */
const text = (value: unknown): string => esc(dash(value as string | number | null | undefined));

function field(label: string, value: string): string {
  return `<div class="f"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
}

function section(title: string, body: string): string {
  return `<section><h2>${esc(title)}</h2>${body}</section>`;
}

function grid(fields: string[]): string {
  return `<dl class="grid">${fields.join("")}</dl>`;
}

function table(head: string[], rows: string[][], empty: string): string {
  if (rows.length === 0) return `<p class="none">${esc(empty)}</p>`;
  return `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${
    rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")
  }</tbody></table>`;
}

export interface OperatorPrintInput {
  operator: OperatorDetail;
  company: CompanyProfile;
  /** The operator's photograph as a data URL, or null when none is filed. */
  photo: string | null;
  /** What is filed in the documents panel; null when it could not be read. */
  documents: OperatorDocuments | null;
  /** How the page words a unit's status, so paper and screen agree. */
  unitStatus: (status: string) => string;
}

/** The whole printable document, as one HTML string. */
export function buildOperatorPrintHtml({ operator: op, company, photo, documents, unitStatus }: OperatorPrintInput): string {
  const code = op.code || op.operator_code;
  const location = [op.area, op.city].filter(Boolean).join(", ");
  const units = op.units ?? [];
  const replacements = op.replacements ?? [];
  const stats = op.service_stats;
  const logo = company.logo.startsWith("data:image/") ? company.logo : `${window.location.origin}/vimala-logo.png`;
  const hasCoordinates = Number.isFinite(Number(op.latitude)) && Number.isFinite(Number(op.longitude))
    && (Number(op.latitude) !== 0 || Number(op.longitude) !== 0);

  const letterhead = `
    <header class="letterhead">
      <img class="logo" src="${esc(logo)}" alt="">
      <div class="company">
        <strong>${esc(company.name)}</strong>
        ${company.address ? `<span>${esc(company.address)}</span>` : ""}
        ${[company.phone, company.email].filter(Boolean).length ? `<span>${esc([company.phone, company.email].filter(Boolean).join(" · "))}</span>` : ""}
        ${company.gstin ? `<span>GSTIN: ${esc(company.gstin)}</span>` : ""}
      </div>
      <div class="doc">
        <strong>OPERATOR PROFILE</strong>
        <span>${esc(code)}</span>
        <span>Printed ${esc(new Date().toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }))}</span>
      </div>
    </header>`;

  const identity = `
    <div class="identity">
      ${photo ? `<img class="photo" src="${esc(photo)}" alt="">` : `<div class="photo none-photo">No photo</div>`}
      <div>
        <h1>${esc(op.name)}</h1>
        <p class="meta"><span>${esc(code)}</span><span class="status">${esc(humanise(op.status))}</span></p>
        <p>Hub ${text(op.hub_name)} · ${esc(location || "Location not recorded")}</p>
        <p>${text(op.phone)}${op.email ? ` · ${esc(op.email)}` : ""}</p>
      </div>
    </div>`;

  const body = [
    section("Personal information", grid([
      field("Contact person", text(op.contact_person)),
      field("Email", text(op.email)),
      field("Phone", text(op.phone)),
      field("Field technician", text(op.service_incharge_name)),
    ])),
    section("Address", grid([
      field("Address", text(op.address)),
      field("Area", text(op.area)),
      field("City", text(op.city)),
      field("Taluk", text(op.taluk)),
      field("District", text(op.district)),
      field("State", text(op.state)),
      field("Pincode", text(op.pincode)),
      field("Map location", hasCoordinates ? esc(`${op.latitude}, ${op.longitude}`) : "—"),
    ])),
    section("Network IDs", grid([
      field("TCCL", text(op.code)),
      field("TIC", text(op.tic_id)),
      field("BSNL", text(op.bsnl_id)),
      field("TCOA", text(op.tcoa_id)),
      field("RailWire", text(op.railwire_id)),
      field("Network name", text(op.network_name)),
      field("GSTIN", text(op.gstin)),
    ])),
    section("KYC", grid([
      field("Aadhaar", text(op.aadhaar_no)),
      field("PAN", text(op.pan_no)),
      field("Date of birth", esc(formatDate(op.date_of_birth))),
      field("Blood group", text(op.blood_group)),
    ])),
    section("Connections", grid([
      field("STB count", esc(op.stb_count ?? 0)),
      field("Setup box count", esc(op.setup_box_count ?? 0)),
      ...(op.internet_breakdown ?? []).map((row) => field(row.provider, esc(row.count.toLocaleString("en-IN")))),
      field("Internet total", esc(op.internet_count ?? 0)),
      field("Activated", esc(op.activated_count ?? 0)),
      field("Deactivated", esc(op.deactivated_count ?? 0)),
    ])),
    section("Service calls", grid([
      field("Total raised", esc(stats?.total ?? 0)),
      field("Open", esc(stats?.open ?? 0)),
      field("Resolved", esc(stats?.resolved ?? 0)),
      field("Latest raised", esc(formatDate(stats?.last_raised))),
    ])),
    section("Documents on file", documents
      ? table(
          ["Document", "File", "Filed on"],
          [
            ...documents.documents.map((d) => [esc(d.label || humanise(d.category)), text(d.original_name), esc(formatDate(d.created_at))]),
            ...documents.missing.map((m) => [esc(m.label), `<span class="missing">Not on file</span>`, "—"]),
          ],
          "Nothing is filed for this operator.",
        )
      : `<p class="none">The document list could not be read.</p>`),
    section(`Boxes and ONTs with this operator (${units.length})`, table(
      ["ID", "Serial number", "Stock name", "Status", "Sold"],
      units.map((u) => [
        text(u.machine_id),
        text(u.serial_no),
        text(u.name || [u.make, u.model].filter(Boolean).join(" ")),
        esc(unitStatus(u.status)),
        esc([u.sale_code, u.sold_on ? formatDate(u.sold_on) : ""].filter(Boolean).join(" · ") || "—"),
      ]),
      "No boxes or ONTs have been sold to this operator.",
    )),
    section(`Box adjustments (${replacements.length})`, table(
      ["Date", "Type", "Detail"],
      replacements.map((r) => [
        esc(formatDate(r.replaced_on)),
        esc(r.mode === "swap" ? "Box replaced" : "Cash adjustment"),
        esc(r.notes || (r.mode === "swap" ? `${dash(r.old_code)} → ${dash(r.new_code)}` : inr(r.cash_amount))),
      ]),
      "None on record.",
    )),
    op.notes ? section("Notes", `<p class="notes">${esc(op.notes)}</p>`) : "",
    section("Record", grid([
      field("Added", esc(formatDate(op.created_at))),
      field("Last updated", esc(formatDate(op.updated_at))),
    ])),
  ].join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Operator ${esc(code)} — ${esc(op.name)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 10pt/1.4 "Helvetica Neue", Helvetica, Arial, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .letterhead { display: flex; align-items: flex-start; gap: 12px; padding-bottom: 10px; border-bottom: 1.5px solid #222; }
  .logo { width: 28mm; max-height: 18mm; object-fit: contain; }
  .company { flex: 1; display: flex; flex-direction: column; font-size: 8.5pt; color: #333; }
  .company strong { font-size: 12pt; color: #000; }
  .doc { display: flex; flex-direction: column; align-items: flex-end; font-size: 8.5pt; color: #333; }
  .doc strong { font-size: 13pt; color: #000; letter-spacing: .5px; }
  .identity { display: flex; gap: 14px; align-items: center; margin: 12px 0 6px; padding: 10px; border: 1px solid #ccc; border-radius: 6px; break-inside: avoid; }
  .photo { width: 30mm; height: 36mm; object-fit: cover; border-radius: 4px; border: 1px solid #bbb; flex: none; }
  .none-photo { display: grid; place-items: center; font-size: 8pt; color: #888; background: #f3f3f3; }
  h1 { margin: 0 0 3px; font-size: 17pt; line-height: 1.2; }
  .identity p { margin: 2px 0; }
  .meta { display: flex; gap: 10px; align-items: center; color: #444; }
  .status { padding: 0 7px; border: 1px solid #999; border-radius: 99px; font-size: 8pt; text-transform: capitalize; }
  section { margin-top: 11px; break-inside: avoid-page; }
  h2 { margin: 0 0 5px; padding-bottom: 2px; font-size: 10pt; text-transform: uppercase; letter-spacing: .6px; border-bottom: 1px solid #bbb; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 4px 18px; margin: 0; }
  .f { display: flex; gap: 8px; break-inside: avoid; }
  dt { flex: 0 0 34%; color: #555; }
  dd { margin: 0; flex: 1; overflow-wrap: anywhere; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
  thead { display: table-header-group; }
  th { text-align: left; background: #eee; font-size: 8pt; text-transform: uppercase; letter-spacing: .4px; }
  th, td { padding: 3px 6px; border: 1px solid #ccc; vertical-align: top; }
  tr { break-inside: avoid; }
  .none, .missing { color: #777; font-style: italic; margin: 2px 0; }
  .notes { white-space: pre-wrap; margin: 0; }
</style></head>
<body>${letterhead}${identity}${body}</body></html>`;
}

/** Wait for every image in the frame, but never hang the print on a broken one. */
function imagesSettled(doc: Document, timeoutMs = 4000): Promise<void> {
  const pending = Array.from(doc.images).filter((img) => !img.complete);
  if (pending.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let left = pending.length;
    const done = () => { if (--left <= 0) resolve(); };
    pending.forEach((img) => { img.addEventListener("load", done, { once: true }); img.addEventListener("error", done, { once: true }); });
    window.setTimeout(resolve, timeoutMs);
  });
}

/**
 * Open the browser's print dialog for this document.
 *
 * A frame, not a popup: popups are blocked, and a blocked popup looks like the
 * button did nothing. The frame is kept off-screen rather than `display:none`,
 * because some browsers refuse to print a frame that is not rendered.
 */
export async function printOperatorSheet(input: OperatorPrintInput): Promise<void> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.title = "Operator print";
  Object.assign(frame.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0", visibility: "hidden" });
  document.body.appendChild(frame);

  const cleanup = () => window.setTimeout(() => frame.remove(), 1000);
  try {
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) throw new Error("Could not open the print view");
    doc.open();
    doc.write(buildOperatorPrintHtml(input));
    doc.close();
    await imagesSettled(doc);
    win.addEventListener("afterprint", cleanup, { once: true });
    win.focus();
    win.print();
    // Some browsers never fire afterprint (dialog dismissed, or Safari), so the
    // frame is also removed on a long timer rather than left in the page.
    window.setTimeout(() => frame.remove(), 5 * 60 * 1000);
  } catch (error) {
    frame.remove();
    throw error;
  }
}
