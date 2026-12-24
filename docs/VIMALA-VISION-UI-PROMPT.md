# Make Vimala Vision look and work like Annai Pet Clinic

Build every Vimala Vision screen to the Annai standard: same header, colours, dashboard, search popup, lists, detail pages, add and edit pages, dropdowns and popups. Match it inch by inch, then use the words and fields of a cable and internet company. Keep it simple and professional.

This is the prompt used for rv-clothing on 24-12-2026, rewritten for Vimala Vision. What to build is in `VIMALA-VISION-PLAN.md`. This file covers only how it looks and works.

## 1. Where to look first

- **Finished code to copy:** `reference/rv-clothing` in this repo (from branch `annai-look`, commit `0d38adc`). It already has the Annai look plus safe saving and permissions. Read only. Its component guide is `reference/rv-clothing/docs/UI-COMPONENT-GUIDE.md`.
- **Original design:** Annai Pet Clinic, commit `b85b35a`. Its code is not in this repo. When the reference code and the pictures differ, follow the pictures.
- **Pictures:** `docs/annai-handoff/screens`, 12 files. Open all of them before starting.

Port the existing components. Do not design something new.

Do not bring over anything about schools, uniforms, fabric, pets, doctors or prescriptions, or the names, logos, data or passwords of any other company.

## 2. Brand

- Use the Vimala Vision logo from the client. Until it arrives, show the plain name "Vimala Vision". Do not invent a logo.
- **Login page:** two halves like picture 01. Line: "Every customer, every job, every rupee, in one place." Steps: Connection, Recharge, Ticket, Store, Collection, Accounts. On a phone, show only the form.
- Picture 01 has the form on the right. The rv-clothing prompt asked for the left. Follow the picture.

## 3. Colours and type

- Use rv-clothing's `index.css`, `tailwind.config` and `styles/*.css` as they are.
- Navy `#2e3192`, dark `#23266f`, light `#7b80dd`, text `#0f1729`. Inter font.
- White cards, thin grey borders, light grey boxes, small shadows.
- Green, amber and red only for status. No hard-coded colours in pages.

## 4. Header, menu and search

- **Header order:** module button, **service button** (All, RailWire, BSNL, TIC, TCCL), search in the centre, then bell, shortcuts, settings, full screen, support, account. Open pages show as tabs under it.
- **Module popup:** search on top, modules on the left, pages on the right (picture 03).
- **Sidebar:** only the chosen module's pages.
- **Search popup (Ctrl+K):** finds customers by user ID, landline, mobile or name, and also tickets, MAC numbers, items, suppliers, bills, staff and pages. Show only what that login may see.
- **Keyboard:** F1 shortcut list, Ctrl+S save, Esc close, Alt+C new.

## 5. Dashboard

Layout from picture 02:

1. Greeting, date and four buttons: New ticket, New connection, Collect payment, Upload file.
2. Date strip: Today, Yesterday, Last 7 days, This month, or a date.
3. Four cards: Collected, To collect, Open tickets, Active customers.
4. Collection by day chart beside the "Needs attention" list from the plan, section 7.
5. Tickets by technician, collection by service, how customers paid.

Every number opens the list behind it.

## 6. Lists

One line above the table: **one main dropdown and one search box**. Anything more goes behind one "Filters" button. Tabs only for status. Six to eight columns at most. The row opens the record, and other actions go in the three-dot menu.

| Page | Keep outside |
|---|---|
| Customers | Area, search |
| Tickets | Kind, search |
| Recharge due | Area, search |
| Collections | Staff, date, search |
| Stock | Item type, search |
| Returns | Staff, search |
| Purchase orders | Supplier, search |
| Expenses | Type, date, search |
| Attendance | Date, search |

## 7. Detail pages

Same order on every record, like picture 06:

1. Header with the wave: icon, number, status, name, main buttons on the right.
2. Four number cards.
3. Progress steps with the next step as a button.
4. Left: items and related records. Right: details, notes, history.

| Record | Four cards | Progress steps |
|---|---|---|
| Customer | Plan ends, Amount due, Free replacements, Open tickets | none |
| Issue ticket | Waiting time, Staff, Power level, Materials used | New, Assigned, Accepted, Fixed, Closed |
| New connection | Plan, Advance paid, Materials, Staff | Application, Allotted, Materials issued, Installed, Active |
| Recovery | Items to collect, Collected, Days left, Staff | Requested, Assigned, Collected, Store received |
| Purchase order | Total, Billed, Paid, Received | Request, Ordered, Received, Checked |

A temporary fix shows an amber "Temporary fix" mark and its date next to the status.

## 8. Add and edit

- From its own list, Add and Edit open a **full page** (picture 07): form on the left, summary on the right, Save and Cancel at the bottom.
- Inside another form, never leave the page. Every record dropdown has search and a "New ..." line at the top. It opens a popup, saves and selects the new record (pictures 08 and 09). What was already typed must stay.
- The page and the popup use the same field component.
- Small actions such as cancel, approve and reason stay as small popups.
- Two boxes per row, required ones first, the rest under "More details".

| Form | Order |
|---|---|
| Customer | Service, user ID or landline, name, mobile, installation address, area, map location, plan. More: permanent address, second mobile, email, GSTIN |
| New connection | Customer, service, plan, offer, installation address, area, staff, visit date |
| Installation record | Map location, power level, make, MAC, EPON or GPON, materials used |
| Ticket | Kind, customer, problem, staff (two), date, urgent, note |
| Shifting | Customer, old address, new address, map location, materials reused, extra materials, staff |
| Collect payment | Customer, months unpaid, amount, cash or Google Pay, reference |
| Indent | Staff, customer, items and quantity, MAC for each ONT or router |
| Return | Staff, customer, item, make, MAC, condition, what to do next |
| Expense | Type, amount, date, paid from, note, bill photo |

## 9. Collect payment screen

Use the payment popup from picture 12: amount payable in the navy box, then Cash, Google Pay or Online, then Save only or Save and print. Show every unpaid month with a tick box. The large billing grid in pictures 10 and 11 is not needed here.

## 10. Phone app for technicians

Use rv-clothing's phone frame (`components/mobile/PhoneShell.tsx`). Bottom tabs: **Today, Collect, Materials, Attendance, Me.**

- **Today:** temporary fixes from yesterday first, then urgent, then the rest. Each card has the name, area, problem, Call and Map buttons.
- **Finish job:** Issue photo, Power photo, power reading, what was wrong, materials used, then **Fixed fully** or **Temporary fix**. The button stays off until both photos are taken.
- **Morning popup:** after punch-in, unfinished temporary fixes open by themselves.
- **Attendance:** one large button for the next punch, with the reason shown if the phone is away from the office.
- Large touch areas, one main button per screen, no sideways scrolling.
- If the internet drops, keep the photos and send them once when it returns.

## 11. Wording

Simple English and the same word for the same thing everywhere. Short labels, no long help text. Dates `DD-MM-YYYY`, money `₹1,23,456.00`.

## 12. How to work

1. Build in this order and show pictures after each step: brand, header and login; shared list, detail, form and popup; dashboard; customers; tickets and phone app; recharge; store; accounts; staff, messages, reports and settings.
2. Do not leave two versions of the same component.
3. Before saying a step is done:
   - Compare each screen with its Annai picture at 1440 wide.
   - Check phone width 390: no sideways scrolling, buttons reachable.
   - Add from a dropdown keeps what was typed.
   - Each role sees only its own pages.
   - Type check, tests and build pass. Say honestly what was not tested.
4. Do not push or deploy until Karthikeyan says so. Never put passwords or `.env` files in Git.
5. Ask only when something changes money, stock or saved data.
