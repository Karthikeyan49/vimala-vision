# Build report

Branch: `claude/step-1-base`. Nothing is merged, nothing is deployed, no pull request. All data is made up.

| Part | State |
|---|---|
| A. Finish step 1 | Done, except Attendance, Leave and the technician's phone (they come new in steps 4 and 8) |
| Step 3. Customers, upload | Not started |
| Step 4. Tickets, phone app | Office side done in part A. Phone app not started |
| Step 5. Recharge, collection | Not started |
| Step 6. Store, returns, recovery | Items, stock, purchases done in part A. Rest not started |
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
