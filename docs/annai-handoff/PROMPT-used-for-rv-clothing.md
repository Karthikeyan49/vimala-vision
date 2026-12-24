# Make RV Clothing ERP look and work like Annai Pet Clinic

You are in the RV Clothing ERP project folder. Rebuild its **screens** to the same standard as my Annai Pet Clinic system: same header, colours, dashboard, search popup, lists, detail pages, add/edit pages, dropdowns and billing. Match it inch by inch, then adapt the words and fields to uniforms and fabric. Keep it simple and professional.

## 1. Where to look first

- **Annai code:** https://github.com/processai2026-arch/annai-pet-clinic (branch `main`, commit `b85b35a` or newer). Clone it into a folder **outside** this project and only read it. Never change or push it. The screens are in `frontend/src`.
- **Handoff folder:** `rv-clothing-handoff.zip`, sent with this prompt. Unzip it outside this project too. `screens` has 12 pictures of every standard: open all of them before you start. `brand` has the RV logo, favicon and side picture, ready to use.
- If you cannot open the repository or the handoff folder, stop and tell me. Do not guess the design.

Both apps come from the same base (React, TypeScript, Tailwind, shadcn, PHP), and many RV files have the same names. So compare file by file and **port Annai's version**; do not design something new.

## 2. Keep these in RV exactly as they are

- The backend, database, API addresses, permissions, roles and stock ledger. Change the backend only if a screen truly needs it, and tell me first.
- Business rules: reservations, price rules, job work, BOM, returns to quarantine, approvals, advances.
- The counter **must keep working offline**: device, receipt numbers, held bills, waiting queue and sync.
- All RV data and logins.

Do not bring over anything about pets, doctors, clinic or prescriptions, or Annai's name, logo, data or passwords.

## 3. Brand: logo, favicon, side picture

Copy from the handoff `brand` folder into `frontend/public`:

| File | Use |
|---|---|
| `rv-logo.svg` | Sidebar top and login form |
| `rv-logo-white.svg` | On dark backgrounds |
| `rv-mark.svg` | Collapsed sidebar, print header when there is no uploaded logo |
| `favicon.ico`, `favicon-32.png`, `apple-touch-icon.png` | Browser tab and iPhone |
| `icon-192/512.png`, `icon-maskable-192/512.png` | Installed app icons in the manifest |
| `login-side.svg` | Login side panel |

- **Login page:** two halves like Annai. Sign-in form on the **left**, picture panel on the **right** with `login-side.svg`, the line "Fabric, uniforms, shops and orders, in one place." and small steps: Fabric, Stitching, Stock, Shop, Bill, Payment. On a phone show only the form.
- Update the browser title, manifest, theme colour (`#2e3192`), `brand.ts` and `BrandLogo.tsx`. Remove the old "U" mark and old icons. Raise the service worker version so people do not keep the old icon.
- Keep the logo upload in Business Settings: an uploaded logo wins over these files.

## 4. Colours and type

Use Annai's `index.css`, `tailwind.config` and `styles/*.css` as they are.

- Main colour navy `#2e3192`, dark `#23266f`, light `#7b80dd`, text `#0f1729`. Replace RV's sky blue `#2ea0da` everywhere, including charts, prints and the manifest.
- White cards, thin grey borders, light grey boxes, small shadows. Inter font.
- Green, amber and red only for status. No other new colours, no hard-coded colours in pages.

## 5. Header, menu and search

- **Header order:** module button, location button, search in the exact centre, then bell, shortcuts icon, settings, full screen, support, account. Open pages show as tabs under it.
  Files: `components/layout/TopNavbar.tsx`, `BranchSwitcher.tsx`, `WorkspaceTabs.tsx`, `NotificationBell.tsx`.
- **Module popup:** search on top, modules on the left, that module's pages on the right. File: `ModulesDialog.tsx`.
- **Sidebar:** only the chosen module's pages. It becomes a small icon strip by itself on the billing page.
- **Search popup (Ctrl+K):** opens on the search bar itself, results grouped with icons, arrow keys to move, Enter to open. File: `GlobalSearch.tsx`. It must find items, SKU, barcode, schools, customers, suppliers, purchase orders, sales orders, bills, work orders and pages, only what that login may see.
- **Keyboard:** port `lib/keyboard/*`. F1 opens the shortcut list, Ctrl+S saves, Esc closes the top box, Alt+C is New.

## 6. Dashboard

Copy Annai's dashboard layout (`pages/dashboard/DashboardPage.tsx`, `charts.tsx`):

1. Greeting, date and 3 or 4 quick buttons: New bill, New sales order, New purchase order, Receive goods.
2. One date strip: Today, Yesterday, Last 7 days, This month, or a date.
3. Four cards: Sales, Collected, To collect, Low stock.
4. Sales by day chart beside a "Needs attention" list: late work orders, goods to receive, low stock, orders due.
5. How customers paid, sales by shop, top items, sales by school.

Every number opens the list it came from. Show each person only what their permission allows.

## 7. Lists: fewer filters

One line above the table: **one main dropdown + one search box**. Nothing else is open by default. If a page really needs more, put them behind one "Filters" button. Use tabs only for status (All, Pending, Done). Files: `ListShell.tsx`, `FilterBar.tsx`, `ListTabs.tsx`, `RecordListPage.tsx`.

| Page | Keep outside |
|---|---|
| Items | Type, search |
| Stock Overview | Location, search |
| Purchase Orders, Goods Receipts | Supplier, search |
| Sales Orders | Channel, search |
| Transfers, Replenishment | Location, search |
| Work Orders | Unit, search |
| Invoices, Payments | Type, date, search |

Six to eight columns at most, second detail in small grey text under the first, the row opens the record, other actions in the three-dot menu.

## 8. Detail pages

Same order on every record, like `PurchaseOrderDetailPage.tsx` in Annai (picture 06):

1. Header with the wave: icon, number, status, name, main buttons on the right.
2. Four number cards.
3. Progress steps, for records that move through stages (purchase order, sales order, work order, transfer), with the next step as a button.
4. Left: items, then related records. Right: details, notes, history.

Files: `RecordDetailPage`, `RecordProfileHeader`, `DetailStats`, `PipelineTracker`, `DetailWorkspace`, `DetailTimeline`, `MiniTable`.

## 9. Add and edit

- **From its own list, Add and Edit open a full page**, never a dropdown or a side drawer. Use `RecordFormPage` with section cards: main form on the left, summary on the right, Save and Cancel at the bottom.
- **Inside another form, never leave the page.** Every record dropdown has search and a "New ..." line at the top. It opens a clean popup, saves, and the new record is chosen in the dropdown. What was already typed must stay. Files: `RecordCombobox`, `ComboboxWithAdd`, `FormPopup`, `FormDialogWrapper`.
  Needed for: supplier, customer, school, item, size, location, category, colour, job-work unit, fabric.
  Show "New ..." only to people allowed to create that record.
- The page and the popup must use the **same field component**, so they never differ.
- Small actions (cancel, approve, reason, settle) stay as small popups.

**Put boxes in the order people think.** Two per row, required first, the rest under "More details". Long text full width. Money and quantity right-aligned.

| Form | Order |
|---|---|
| Item | Type, name, SKU, category, school, colour, unit, sizes with barcode and price, GST %, HSN. More: width, GSM, metres per set |
| School | Name, code, season, contact person, phone, billing contact, address |
| Contact | Role, name, mobile, GSTIN, city, credit days. More: email, address, credit limit, lead days |
| Purchase order | Supplier, order date, expected date, deliver to, items, freight, terms, note |
| Goods receipt | Purchase order, supplier bill no, date, location, items received / rejected / roll |
| Sales order | Channel, customer or school, required by, ships from, items by size, advance, note |
| Work order | Unit, style, size mix, fabric source, start, due, rate, note |
| Transfer | From, to, items, required by, note |
| Payment | Who, amount, mode, reference, bills it pays |

## 10. Billing, the most important screen

Rebuild `pages/sales/pos/Pos.tsx` to look and work like Annai's Retail Bill (pictures 10, 11, 12). Source: `pages/sales/BillingPage.tsx` and the folder `pages/sales/billing/`. **Change the screen and keys; keep RV's offline saving, device, price rules and sync code underneath.**

**Layout, top to bottom**
1. Title, open-bill tabs with +, this bill number, last bill, big total in a navy box. The online/offline mark and waiting count sit here.
2. The grid, full width like a spreadsheet: No, SKU, Item name, Size, Colour, Qty, Unit, Rate, Dis %, Dis amt, GST, Amount, HSN.
3. One line about the selected item: in shop, after this bill, godown stock, rack, GST %.
4. Customer, mobile, school, GSTIN, sales person on the left; total, discount, round off and bill amount on the right.
5. Function key buttons along the bottom.

**Working**
- Type a few letters of name, school or size, or scan. A small list shows SKU, item, size, in shop and rate. Enter takes it.
- Enter goes to the next box, then the next line. Enter on an empty line goes to customer, then payment.
- All four arrow keys move between boxes. Ctrl+Delete removes a line.
- Scanning the same pack again adds one to its quantity. Fabric allows decimals in metres.
- F2 new bill, F3 scan with camera, F4 size, F6 customer, F7 discount, F8 hold, F9 held bills, F10 pay and save, F12 print the last bill, Esc close.
- If the shop is short and the godown has stock, say so and offer to bring it. Warn before selling more than there is, following RV's current rule.
- Open bills survive a refresh.
- **Payment popup:** amount payable in navy, modes Cash, UPI, Card, Split payment, Credit; cash received and change to return; Back, Save only, Save and print. Show only modes RV's backend supports today. List the missing ones for me instead of faking them.
- After saving: Print, WhatsApp, Next bill.
- Returns and exchange: a clean popup with the bill, the items ticked, and refund or exchange, using RV's existing rules.
- Bills and print: 58 mm, 80 mm and A5/A4 with the RV logo, GST split and HSN.

## 11. Wording

Simple English, correct trade words, the same word for the same thing on every page. Short labels, no long help text, no technical words. Dates `DD-MM-YYYY`, money `₹1,23,456.00`.

## 12. How to work

1. Read both apps and open the 12 pictures. Reply with a **short plan** and a table: RV page, Annai page to copy, what changes. Wait for my OK.
2. Build in this order and show me pictures after each step:
   a. Brand, colours, header, menu, search, login
   b. Shared pieces: list, detail, form page, dropdown with "New", popup
   c. Billing
   d. Dashboard
   e. Purchase, Inventory, Sales
   f. Manufacturing, Master Data, Finance, Reports, Settings
3. Replace old pieces, do not leave two versions of the same component. Delete RV's old one only when no page uses it.
4. Check before saying it is done:
   - Put each RV screen beside the matching Annai picture at 1440 wide and fix differences in spacing, size and colour.
   - Phone 390 wide: no sideways scroll, buttons reachable.
   - Billing: keyboard only, scan, hold, split payment, print, internet off then on again (the bill must reach the server once, not twice).
   - Add from a dropdown: the form behind keeps what was typed.
   - Each role sees only its own pages.
   - Type check, all existing tests and the build pass. Tell me honestly what you could not test.
5. Before you start, run `git log` and tell me the latest commit you have, so we know it is the newest RV code. Work on a new branch. **Do not push or deploy until I say so.** Never put passwords or `.env` files in GitHub.

If something in Annai does not fit uniforms and fabric, choose the simplest option, tell me in one line, and continue. Ask me only when it changes money, stock or saved data.
