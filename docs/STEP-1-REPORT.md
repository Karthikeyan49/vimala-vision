# Step 1 report (25-12-2026)

Branch: `claude/step-1-base`. Nothing is merged to `main`, nothing is deployed, no pull request.

Step 1 is built: the app opens with no MP TV name or data on screen, with the Annai colours, and works on a new empty database. Some screens inside still have the old layout (see "Left for later").

## Done

**Look**
- Annai colours, type and styles. Old bright blue removed.
- Login page: picture on the left, form on the right. The name is shown as text. No logo was made up.
- Header (module, service, search, bell, shortcuts, settings, full screen, support, account), module pop-up, side menu, page tabs, search (Ctrl+K), shortcuts (F1).
- Dropdowns can show a "New ..." line at the top. Used for suppliers so far.

**Menu**
- Modules and pages as in section 5 of the plan. Pages not built yet say "This page is not built yet."
- Pages that exist but are not in the plan's list are reached from buttons on top of a page: Assets, Material approvals, Sales, Customer dues, Store overview (on Stock), Purchase requests (on Purchase orders), Leave (on Attendance), Wallet (on Collections), Tickets overview (on All tickets).

**Removed**
- Operators, operator dues, trunk links, patrol days, vehicles, box adjustments: screens, routes, controllers and reports.
- Hubs are now called Areas on screen. The old free-text "area" box is now called "Locality".
- Sales and returns are for customers only. Customer dues are kept as they were.

**Database**
- `database/install.sql`: one file, 90 tables, a few starting settings, no customers, no login. See `database/README.md`.
- `backend/cli/create_admin.php` creates the first admin.
- The old SQL files are deleted (they stay in Git history).
- The old files did not describe the whole old database. `tenant_id` had to be added to some tables.

## Tested

| Check | Before | After |
|---|---|---|
| `npm run typecheck` | 0 errors | 0 errors |
| `npm test` | 125 pass | 122 pass. The 3 removed tests were for operator printing |
| `npm run build` | OK | OK |

On MariaDB 10.11, with a made-up admin, technician and data:
- `install.sql` loads into an empty database. Admin and technician can sign in.
- Created through the API: area, customer, employee, supplier, item, purchase request, order, goods receipt, stock issue, recharge, ticket, attendance, sales order, invoice, payment, staff login.
- Technician: job list, open job, accept, add note, check in.
- All 53 ready-made reports run. No list gave a server error. No SQL errors in the log.

In Chromium at 1440 and 390 wide: login, dashboard, module pop-up, search, main lists, customer page, add customer, new purchase order, supplier dropdown, technician screens. No page errors. No sideways page scrolling on the pages checked at 390.

## Not tested

- A real Hostinger server or MySQL (only MariaDB).
- Real phones, GPS, camera, photo upload, push notifications, email.
- Finishing a ticket with a photo, returns and service, material approval, payment on a purchase, leave.
- Every button on every page. Only the flows above.
- The login roles other than admin and technician.
- `npm run lint`.

## Left for later

- Inside pages are not all in the Annai layout yet. Examples: the dashboard is the old one, the customer page has coloured cards instead of four white ones, the customer list has several dropdowns instead of one plus "Filters", add pages have no summary on the right.
- Date boxes are the browser's own, so some browsers show month first. They should show `DD-MM-YYYY`.
- The service button (All, RailWire, BSNL, TIC, TCCL) does not filter anything yet. It says so.
- Names inside the code still say `mptv` (some tables, API addresses, folders, setting keys). Users do not see them.
- `reference/` is still there.

## Questions for Karthikeyan

1. **The GitHub repository is public.** `README.md` says it must be private. It holds the client meeting, the price and the plan. Should it be made private now?
2. Sales and Customer dues are not in the plan's menu. Keep them, or remove them in a later step?
3. Should Assets, Material approvals and Purchase requests be in the menu itself?
4. The database still has `mptv` table names. Rename them now, before there is real data? It is much easier now.
5. The Contact page and the support email show Kynetropo. Keep?
6. GST is set to 18% and place of supply to 33 (Tamil Nadu), as before. Please confirm with the auditor.
7. Tickets still have Main, Sub and Local line types and From and To areas. Are they needed for home customers?
8. New area codes still start with `HUB-`. Change it?
9. Old staff roles (L1, L2, L3, Account manager) are unchanged. The plan has Owner, Office, Store, Accounts, Technician. Change them in which step?
10. "Locality" for the old free-text area: is that the word you want?
11. The third kind of ticket, inactive rule, income share and GST bill (section 1 of the plan) are still open.
