# Build report

Branch: `claude/step-1-base`. Nothing is merged, nothing is deployed, no pull request. All data is made up.

| Part | State |
|---|---|
| A. Finish step 1 | Done |
| Step 3. Customers, upload | Done with made-up files. Not tried with a real portal file |
| Step 4. Tickets, phone app | Done in the browser. Not tried on a real phone |
| Step 5. Recharge, collection | Done |
| Step 6. Store, returns, recovery | Done |
| Step 7. Accounts, expenses, GST, Profit & Loss | Done, from the branch `claude/accounts-messages`. Our share and what the GST bill covers must be set first |
| Step 8. Attendance, live map, performance | Done in the browser. Not tried on a real phone outdoors |
| Step 8. Messages, photo clean-up | Done, from the branch `claude/accounts-messages`. Messages cannot be sent yet: there is no SMS or WhatsApp account |

No page says "not built yet" any more. Steps 2 (Android test), 9 (importing the customers) and 10 (testing with the client) were not part of this work.

## How it is tested

- `npm run typecheck`, `npm test`, `npm run build` in `frontend/`.
- `php backend/tests/run.php`: new. It makes its own empty database from `database/install.sql`, starts the real API and tries the rules as the owner, office, store, accounts and three technicians. It takes about 10 seconds and drops its database at the end. The login in `.env` must be allowed to create a database. After the merge: 538 checks pass on MariaDB 10.11 and on MySQL 8.0.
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

## Step 4: tickets and the technician's phone

### Finished

- **Four kinds of ticket:** Issue, Collection, Recovery, Office. One or two people on each. Both see it.
- **Phone app** with five tabs: Today, Collect, Materials, Attendance, Me. Today shows temporary fixes first, then urgent, then the rest, each with Call and Map.
- **Finish job:** issue photo, power photo, power reading, what was wrong, items used, then Fixed fully or Temporary fix. Save stays off until both photos are taken. The place is saved with them.
- **Temporary fix:** needs a reason and a later day. The ticket stays open and urgent. On its day it opens by itself after the morning punch and stays on top of Today. New photos are needed for the next visit.
- **No internet:** the finished job is kept on the phone and sent once when the internet returns. Today shows what is waiting.
- **Items:** the technician sees what is in their name, what to bring back, and can ask the store for more.
- **Recovery:** every item is ticked as recovered, or has a reason. The connection is disconnected and the items stay in the technician's name until the store receives them.
- The office can do the same steps for somebody whose phone does not work. It also needs both photos.

### Tested

- API: a technician gets only their own tickets, jobs and bills; the number of somebody else's is "not found". Every office page is refused to them.
- Browser at 390 as a technician: morning punch, popup, finish with two photos, Save off with one photo, internet switched off while saving and switched on again (sent once, two photos), ask for items, collect a payment, bill.
- 5 automatic tests of the "keep and send once" rule.

### Not tested

- A real phone, a real camera, real GPS, and new-job notifications (they need keys on the server).
- Android app. Step 2 was left out as asked.

## Step 5: recharge, collection, bill, cash handover

### Finished

- **Due and expired:** the morning call list (ends today, ends tomorrow, ended yesterday), everybody expired, and every unpaid month. BSNL customers are never in it.
- **Call result:** will pay online, send someone (makes a Collection ticket), will pay next month with a reason, not reachable.
- **Next month:** the month is given and stays unpaid. Both months show at the next visit.
- **Collect payment:** every unpaid month with a tick box, the amount in the navy box, Cash, Google Pay or Online, Save only or Save and print. Part payment is allowed.
- **Bill:** prints on an 80 mm roll or A4. On the phone it can be shared by the technician. Nothing is sent by itself.
- **Cash handover:** cash a technician collected is in their name until the office counts it. The counted cash must match the ticked bills.
- **Plans** were finished in part A.
- A wrong bill is cancelled with a reason: the months are unpaid again and the money leaves the cash book. Nothing is deleted.

### Tested

- API: 35 checks on unpaid months, part payment, two months in one bill, cancelling, the call list and the handover.
- Browser at 1440 as office: call with "send someone" and "next month", collect two months, bill, handover with a wrong count (refused) and the right count, cancel a bill. The pages were opened at 390.

### Not tested

- Printing on a real printer.

### Choices made

- An early recharge starts the day after the plan ends. A late one starts on the day it is paid. Please check this with the client.
- When a customer pays at the office, the open Collection ticket closes by itself.
- Google Pay and Online go to the bank account, office cash to the cash account.

## Step 6: store, indents, returns, recovery

### Finished

- **Items and stock** (part A): common, for one customer, returnable. Critical level with a warning on the dashboard.
- **Indents:** items asked for and given to staff, for a ticket, a job or general work. The balance goes down when they are given out. Each ONT and router goes out by its MAC.
- **Material approvals:** what staff used without having it issued waits here. The stock goes down only after approval. Nobody approves their own use.
- **Returns:** a replaced ONT is "return pending" in the technician's name until the store receives it. The store reads the MAC off it; another MAC is asked about first. Then: back on the shelf, to service, exchanged at half price, or scrapped.
- **EPON to GPON** is its own reason.
- **Unused items back** to the shelf.
- **Recovery:** customers with no recharge for 3 months and those leaving in 3 days stand under "To decide". One ticket lists the ONT, splitter, patch cord, closure and cable. It closes when the store has received the last item.
- **Where it has been:** Stock, "ONTs and routers by MAC", press one to see its whole way.
- All nine lines of "Needs attention" on the dashboard work now.

### Tested

- API: 23 checks. A replaced ONT out and back by MAC, wrong MAC, broken items not on the shelf, service and back, exchange on the supplier's account, recovery to the closed ticket.
- Browser at 1440 as office and store: two recovery tickets, ticking the items, receiving with a wrong and the right MAC, service, back on the shelf, history by MAC. Pages opened at 390.
- **A serious fault was found and fixed:** when the server refused a form and the box was corrected, pressing Save again repeated the old refusal. This was in the shared form taken over in step 1, so it was in every form. There is a test for it now.

### Choices made

- "Exchange at half price" offers half the buying price and puts it on the supplier's account. The amount can be changed.
- An ONT from before this system has no record in the store. When it comes back, the store says which item it is, and it gets its record by its MAC.
- A service charge is written under Expenses, not on the return.

## Step 7: accounts, and the merge with `claude/accounts-messages`

The Accounts pages, Send to area, Sent messages and Photo clean-up are the ones from `claude/accounts-messages`. What they do, one month worked out by hand, and the choices are in **`docs/ACCOUNTS-REPORT.md`**. Pictures are in `docs/screens/accounts/`.

### How the two branches were joined

- Where the Accounts files clashed, the version of `claude/accounts-messages` was kept. My own Accounts pages, their server code and their tests were removed.
- **Removed tables:** `money_entries`, `message_batches`, `message_items`, and my second copy of seven others. `install.sql` now makes every table once.
- **One cash book.** It is read from the bills, sales, expenses and payments themselves. Nothing writes a second book any more.
- **One way to pay a supplier.** "Pay supplier" on the Suppliers page and on an order now opens the form under Accounts, with the supplier, the order and the amount filled in. Only Accounts and the owner can pay; the store could do it before.

### Faults fixed on the way

- **The printed bill of an item sale asked for too much.** The GST was added a second time: a sale of 354.00 was printed as 417.72. It prints 354.00 now.
- **Paying more than the open orders** on the Suppliers page lost the rest. It is kept as an advance now.
- The day of an earlier photo clean-up was not shown. It was a clash of the two tables.

### Tested after the merge

- 538 server checks on MariaDB and on MySQL 8.0, 182 screen tests, type check with 0 errors, production build.
- `020_accounts_messages.sql` run twice on an older database: no error, and a saved expense is still there.
- Clicked through in the browser: pay an order, cash and bank, printed bill, daily upload with Apply and undo, collection, cash handover, returns, recovery, and the technician's phone without internet.
- The pages opened at 1440 and 390. The store is sent away from the money pages.

## Step 8: attendance, leave, live map, performance

### Finished

- **Attendance:** one day of everybody with the four punches, late arrival and lunch over the limit. One month as numbers for each person, and one person day by day. Both can be exported to Excel.
- **A forgotten punch** is corrected by the owner with a reason. The day is marked "Corrected".
- **Office location and holidays** are set on the Attendance page (three dots). Until the office location is set, nobody can punch in, and the page says so.
- **Leave:** staff ask on the phone, somebody else approves or refuses. Office staff find "My attendance" in the menu under their name.
- **Live map:** every technician at work, the office, and who has location switched off. One person's route for a day with stops, distance, finished tickets, and the times without a place.
- **Location off** shows on the map, on the dashboard, in the bell, and as a red bar on the technician's phone.
- **Performance** for each technician: tickets, time for an issue, temporary fixes, new connections, money collected, days here and late. Every number opens the records behind it.

### Rules kept

- A place is saved only between the morning and the evening punch. The server throws away everything else, whatever the phone sends.
- Places are deleted after 90 days.
- Two people on one ticket both get it in the performance report.

### Tested

- API: 53 checks. One month worked out by hand, places before and after the punches refused, distance and stops, the performance figures against the records.
- Browser: technician's phone at 390 (punch, places sent, leave, location switched off) and owner at 1440 and 390. Office, store, accounts and technicians are refused.
- **Not tested:** a real phone outdoors, and the street picture behind the map. This cloud computer cannot reach the map service, so only the dots and lines were seen.

### What does not work yet

- **In the browser the phone sends its place only while the app is open on the screen.** With the phone locked it stops. That needs the Android app (step 2 of the plan).

### Choices made

- Attendance, leave, live map and performance are for the owner only. The owner can allow more under Users and roles.
- The street picture comes from OpenStreetMap, which is free for small use. No names or customer data go there.
- "Location off" means switched off, or no place for 20 minutes.
- Somebody without a joining date is counted as missing only from the first punch in the system.
- The old attendance and leave files of the earlier system were removed. They used tables that are gone.

## Fix: dates in the daily upload file

- **The fault:** on a computer set to Indian time, a real Excel date was read one day early. 25-12-2026 came out as 24-12-2026. Plan end dates from such a file would have been a day short.
- **Fixed** in `frontend/src/pages/uploads/readFile.ts`. The day is now counted from the number Excel saves, without the computer's clock.
- **Two more faults in the same place were found and fixed.** In a CSV, or a web page saved as `.xls`, `05/12/2026` was read as 12 May, and a landline lost its first 0. The text now stays as it is written.
- **Tested** with `TZ=Asia/Kolkata` and `TZ=UTC`, in `.xlsx`, `.xls`, `.xlsb`, CSV and web page files, with and without a time. The new tests fail with the old code. `npm test` now always runs them in both time zones.
- Files saved in Excel's rare "Strict" kind hold dates in another way. They had the same fault and are fixed and tested as well.
- **If a real portal file was uploaded before this fix, undo that upload and upload it again.**

## What is left

- **Android app** (step 2): the live map while the phone is locked.
- **A real test on the staff's phones:** camera, GPS, notifications, printing.
- **Real portal files:** the daily upload was tried only with made-up files.
- **SMS or WhatsApp:** the part that talks to the company that sends them is not written. It depends on the account.
- **Importing** about 2,300 customers and the opening stock (step 9), and **testing with the client** (step 10). No server was touched.
- Some old files of the earlier system are still in the code but nothing uses them. They do no harm.

## Questions for Karthikeyan

1. **Our share** for RailWire, TIC, TCCL and BSNL, and from which day?
2. **GST bill:** the full recharge or only our share? Which SAC number? This is for the auditor.
3. **Office location** for the punches, the weekly off and the holidays.
4. **Real portal files** of each service, to check the daily upload.
5. **Logins:** 15 technicians and the office staff, but the quotation has 12. The system allows 50.
6. **Late recharge:** when a customer pays some days after the end date, does the new month start on the day of payment or on the old end date? Now it starts on the day of payment, unless "next month" was agreed on the phone.
7. **Cable TV (TCCL):** are make, MAC and power level also needed there before a connection is finished?
8. **Live map and performance:** only the owner sees them now. Should office staff see them too?
9. **SMS or WhatsApp**, and in whose name is the account?
10. **BSNL's share:** income on the day the customer pays, as now, or when BSNL pays us?
