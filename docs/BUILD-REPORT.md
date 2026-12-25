# Build report

Branch: `claude/step-1-base`. Nothing is merged, nothing is deployed, no pull request. All data is made up.

| Part | State |
|---|---|
| A. Finish step 1 | Done, except Attendance, Leave and the technician's phone (they come new in steps 4 and 8) |
| Step 3. Customers, upload | Done with made-up files. Not tried with a real portal file |
| Step 4. Tickets, phone app | Office side done in part A. Phone app not started |
| Step 5. Recharge, collection | Not started |
| Step 6. Store, returns, recovery | Items, stock, purchases, indents, approvals done. Returns and recovery not started |
| Step 7. Accounts, GST | Not started |
| Step 8. Staff, messages, clean-up | Not started |

A page that is not finished still says "This page is not built yet."

## How it is tested

- `npm run typecheck`, `npm test`, `npm run build` in `frontend/`.
- `php backend/tests/run.php`: new. It makes its own empty database from `database/install.sql`, starts the real API and tries the rules as the owner, office, store, accounts and two technicians. It takes about 5 seconds and drops its database at the end. The login in `.env` must be allowed to create a database.
- Pages opened in Chromium at 1440 and 390 wide, with made-up data (`scripts/dev-seed.php`).

## Part A: finish step 1

### Finished

- **Annai layout** on every office page: dashboard with four cards and "Needs attention", lists with one main dropdown, one search box and a "Filters" button, record pages with four white cards in one row, add and edit pages with a summary on the right.
- **Phone width:** the filters no longer stack over the table. Every list turns into cards.
- **Dates** are `DD-MM-YYYY` in every date box, in every browser. The app draws its own calendar. Money is `₹1,23,456.00`.
- **Service button** filters customers, tickets, plans, inactive customers, areas, reports and the dashboard, on the server.
- **Customer without a map location** can be saved. A customer can have more than one connection.
- **Fields taken off** the customer and ticket screens: line type, CCTV line, line category, From and To areas. The columns are still in the database.
- **Area codes** start with `AREA-`.
- **README** says the repository is public.
- **Five roles** of the plan (Owner, Office staff, Store, Accounts, Technician) replace the old ones. The server checks each request.

### Tested

- 130 checks in `backend/tests/run.php` pass: due and inactive dates, roles, customers, tickets with two photos, stock.
- 37 pages at 1440 and at 390: no page error, no sideways scrolling.
- Each role opened pages it may not see and was sent back to the dashboard. The server also refused the same requests.
- A real fault was found and fixed this way: after a temporary fix, a photo sent in the same second was counted for the next visit too.

### Removed because it was MP TV's

Wallet, Tickets overview, escalation timers, ticket raising hours, job visits, rent and landlord boxes on an area, saved reports. They were not in the plan. All are still in Git history.

## Step 3: customers, new connection, shifting, daily upload

### Finished

- **History card** of a customer: every connection with plan, end date, ONT, MAC and power level, amount due, months, tickets, items given and returned, free replacements, and what was changed when.
- **New connection:** Application, Allotted, Materials issued, Installed, Active. It cannot be installed without the map location, power level, make and MAC. Items are asked from the store, given out by MAC, and what was used is taken from the staff's name.
- **Shifting:** old and new address, items used again, extra items. The old address stays in the history.
- **Inactive customers:** 3 months after the plan's end date.
- **Daily upload:** choose the service and the Excel or CSV file, say once which column is which (saved for each service), see the preview, press Apply. Every upload is kept and the newest one of a service can be undone.
- **Indents** (from step 6) came along, because a new connection needs them.

### Rules of the upload

- An empty cell never removes a saved name, mobile or address.
- The same file twice changes nothing and makes no duplicates.
- A mobile corrected by the office stays, until the portal itself sends a different one.
- A date that goes back by more than 7 days is only listed for checking. A few days' difference counts as the same recharge.
- A later end date is saved as "paid online". If somebody was sent to collect, or the customer pays next month, the new month is saved as unpaid. The office can change this on each row before Apply.
- Customers missing from the file are only listed.
- Undo leaves alone what somebody has worked on since (a bill, a ticket, a correction) and says how many.

### Tested

- 78 checks on the upload rules, new connection and shifting, through the API, as office, store and refused roles.
- In the browser at 1440: new customer from the dropdown, application with advance, give to staff, ask for items, the store gives out an ONT by MAC, installation record, active. Then upload, preview, Apply, undo.
- The new pages opened at 390 with no sideways scrolling.

### Not tested

- **A real portal file.** All files were made up. The first real file of each service may need another column matched or another rule.

### Choices made

- The advance of a new connection pays the first month. What is left over is booked as an installation charge, fully ours.
- An application with an advance can only be cancelled after its bill is cancelled.
- Make, MAC and power level are asked for cable TV (TCCL) too, as the plan says it for every installation.
