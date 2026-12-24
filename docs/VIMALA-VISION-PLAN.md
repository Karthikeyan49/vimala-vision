# Vimala Vision: build plan

Cable and internet service system for Vimala Vision, Arakkonam.
Draft of 25-12-2026, for Karthikeyan to approve.

State: the code in this repo is still the MP TV base with its branding removed. None of the changes below are built yet.

Sources: the client meeting recording, quotation KYN-QT-2026-26 (₹48,000), and Karthikeyan's 10 extra points of 25-12-2026.

---

## 1. Decide these first

| # | Question | Why it matters | Suggested answer |
|---|---|---|---|
| 1 | **What is the third kind of ticket?** The quotation says disconnection and material recovery. The 10 points say office staff's own work. | It changes the ticket screens and what the client was promised. | Keep both: **Issue, Collection, Recovery, Office**. |
| 2 | **How many logins?** The client has 15 technicians. The quotation gives 12 logins including office staff. | GPS, attendance and the performance report need one login per person. | One login each. Quote the extra users before the build. |
| 3 | **When is a customer inactive?** "3 months since the last recharge" would wrongly catch people who paid for 4, 6 or 12 months. | Good customers would show as inactive and get recovery visits. | Count 3 months **from the plan's end date**. |
| 4 | **What is the company's income?** The client keeps a share of each recharge (about 50%), not the full amount. | Profit & Loss would show far too much income. | Record the full collection, then split it into "our share" and "to pay the provider". |
| 5 | **What does the GST bill cover?** Full recharge or only the client's share, and who bills the customer. | It decides the bill format and the GST report. | Ask the client's auditor. Do not guess. |

## 2. Needed from the client

- One sample Excel file from each portal: RailWire, BSNL, TIC and TCCL.
- The number of TCCL cable TV customers. The recording gives RailWire about 1,700, BSNL about 600 and TIC about 20, but no TCCL number.
- The company logo.
- Current Excel sheets for stock and customers.
- The list of areas and streets, the plans with prices, and each provider's share.
- The office location, for attendance.
- WhatsApp Business or SMS (DLT) registration in the client's name. Start early, because approval is outside our control.
- Written approval of the quotation and the ₹24,000 advance. The quotation says work starts after both.

## 3. Where the code comes from

| Part | Source |
|---|---|
| Core, backend and database | MP TV, folder `mp-tv-205`, including its uncommitted fixes |
| Screens and design | `reference/rv-clothing`, from branch `annai-look` (commit `0d38adc`), where the Annai look is finished |
| Cash and bank book, GST returns, message sending | `reference/rv-clothing/backend` |
| Android wrapper | `reference/android`, the Capacitor setup of the Shri Amman app |

Rules for the copy:

- New folder and new Git repo. Copy the files, not MP TV's Git history.
- No MP TV customer data, Excel files, `.env`, passwords, logo or company name.
- One clean database file for a new install, instead of MP TV's 156 separate SQL files.
- **Remove:** operators, operator dues, trunk links, patrol days, vehicles, box adjustments.
- **Rename:** Hubs become Areas.

## 4. Who uses it

| Role | Sees |
|---|---|
| Owner | Everything, including money, GPS and staff performance |
| Office staff | Customers, tickets, recharge follow-up, upload, messages |
| Store | Items, stock, indents, returns, purchases |
| Accounts | Collections, expenses, dues, GST, Profit & Loss |
| Technician | Phone app only: own jobs, collections, materials, attendance |

## 5. Modules and pages

| Module | Pages |
|---|---|
| Dashboard | Dashboard |
| Customers | Customers, New connections, Shifting, Daily upload, Inactive customers |
| Tickets | All tickets, Work board, Recovery, Areas |
| Recharge | Due and expired, Collections, Cash handover, Plans |
| Store | Items, Stock, Indents, Returns, Purchase orders, Goods receipt, Suppliers |
| Accounts | Cash and bank, Expenses, Other income, Provider share, Supplier payments, GST, Profit & Loss |
| Staff | Employees, Attendance, Live map, Performance |
| Messages | Send to area, Sent messages |
| Reports | Reports |
| Settings | Business, Users and roles, Lists, Photo clean-up |

The branch button in the Annai header becomes a **service button**: All, RailWire, BSNL, TIC, TCCL.

## 6. How each part works

### Customers and history card
- One customer can have more than one connection. Each connection has a service and a user ID, or a landline number for BSNL.
- Search by user ID, landline, mobile or name.
- Permanent address and installation address are separate. The map location belongs to the installation address.
- The card shows the plan, end date, amount due, ONT make, MAC, EPON or GPON, power level, tickets, payments, every item given and returned, and **how many free replacements** were given.
- Customers are never deleted. A customer who returns after two years is found, not entered again.

### New connection and shifting
- New connection: application, allot staff, issue materials, install, then active. Install cannot finish without the map location, power level, make and MAC.
- Shifting: old address, new address, materials reused and extra materials given. The old address stays in the history.

### Daily upload
1. Choose the service and upload its Excel file.
2. The system shows a preview: new, recharged, expired, changed and not matched.
3. Office staff press Apply. Nothing changes before that.
4. Every upload is kept in a list and can be undone.

A blank cell never wipes a saved address or phone number, because the portals drop old customer details after a year. A customer missing from the file is listed for checking, not removed.

### Recharge and collection
- Status: Active, Ending soon, Expired, Inactive.
- Call list each morning: ending today, ending tomorrow, and expired yesterday.
- Call result: will pay online, send someone, will pay next month with a reason, or not reachable.
- "Send someone" creates a Collection ticket with the map.
- The technician sees every unpaid month, takes cash or Google Pay, and gives the bill there.
- "Next month" is carried forward, and both months show at the next visit.
- Cash with each technician stays in their name until the office receives it.
- BSNL customers pay online themselves, so they stay out of the collection list.

### Tickets
- **Issue:** fibre cut, red light, speed issue, net not connected. The list can be changed in Settings.
- **Collection:** from the recharge call list.
- **Recovery:** ONT, splitter, patch cord, closure and cable, each ticked as recovered or not, with a reason.
- **Office:** internal work given to staff, with no customer needed.
- Two people can be put on one ticket. Both see it, and both count in the performance report.

### Finishing an issue
- Two photos are **required**: the issue and the power level. The power reading is also typed in.
- GPS location, what was wrong and materials used are saved with the photos.
- MP TV takes only one photo today, so this step is rebuilt.

### Temporary fix: "finish properly tomorrow"
- The technician picks **Fixed fully** or **Temporary fix**.
- Temporary fix needs a reason and a date, normally tomorrow. The ticket stays open and is marked urgent.
- Next morning it pops up for the technician after punch-in and stays at the top until done.
- The office sees all temporary fixes on the dashboard. One that is still open the next evening is shown to the owner.

### Store and returns
- Item kinds: common (sleeves, tape, stay wire), for one customer, and returnable (ONT, router).
- Indent, then issue to a technician for a customer. Balance and critical level update on issue.
- Every ONT and router is tracked by make and MAC, going out and coming back.
- When a replacement goes out, the old item shows as **return pending** against the technician until the store receives it.
- A returned item is then serviced and reused, exchanged at half price, or scrapped.
- EPON to GPON changes are recorded as their own reason.

### Attendance
- Four punches: in 9:30, lunch out, lunch in, out 19:30. All are accepted only at the office location.
- Reports show late arrival and lunch over one hour.
- Weekly off and holidays are set before go-live. MP TV marked staff absent on Sundays because this was not set.

### GPS tracking
- Runs in the Android app from morning punch-in to evening punch-out, also when the phone is locked.
- Stops outside working hours. Staff should be told about the tracking and agree to it in writing.
- The office sees a live map, each person's route for the day, and an alert when location is switched off.
- Location points are deleted after 90 days to save space.
- A website cannot do this, so it needs the Android app. It must be tested on the staff's own phones, because some brands stop apps in the background.

### Bulk messages
- Choose the area and the message, see how many customers will get it, then send.
- Each message shows sent or failed.

### Photo clean-up
- The owner can delete job photos older than 6 months, or another chosen period.
- It shows the number of photos and the space first, and offers a download. The ticket and its history stay.
- At about 300 KB a photo, 7 GB holds roughly 11,000 finished issues. This is an estimate and leaves little room for other data.

### Accounts and GST
- Collections, other income, office expenses, purchases, salaries and provider share all reach one cash and bank book.
- Expenses have a type, amount, date, paid from, and bill photo.
- GST: sales register, purchase register, HSN summary and monthly totals in Excel for the auditor. Filing is done by the auditor.
- Profit & Loss by month, using the client's share as income.

## 7. Dashboard

Four cards: **Collected today, To collect, Open tickets, Active customers.**

"Needs attention" list, each opening its own page:

1. Temporary fixes to finish today
2. Recharge ending today, tomorrow and in 3 days
3. Expired and not recharged
4. **No recharge for 3 months**: decide on recovery
5. Disconnect in 3 days: collect the materials
6. Returns pending with staff
7. Stock below critical level
8. Staff not punched in, or location switched off
9. Today's upload not done yet

## 8. The 10 points

| # | Point | Where | In the quotation? |
|---|---|---|---|
| 1 | Finance and accounting | Accounts | Yes |
| 2 | Three kinds of ticket | Tickets | **Different third kind**, see section 1 |
| 3 | Daily Excel upload | Customers | Yes |
| 4 | Two people, two required photos | Tickets, phone app | Yes |
| 5 | Delete photos every 6 months | Settings | Yes |
| 6 | Report for each technician | Staff | Yes |
| 7 | Company expenses | Accounts | Yes |
| 8 | Not fixed properly, pop up tomorrow | Tickets, phone app | **No, this is new** |
| 9 | Recharge coming up, on the dashboard | Dashboard | Yes, as the call list |
| 10 | 3 months inactive, on the dashboard | Dashboard | Yes |
| + | GST reports | Accounts | Yes |
| + | Regular GPS tracking | Phone app, Staff | Yes |

Point 9 is read as "customers whose recharge is about to end". If it means customers who **paid in advance**, tell me and that card changes.

## 9. Build order

This follows the quotation: 5 weeks to build and 2 weeks to test.

| Step | Week | Work | Finished when |
|---|---|---|---|
| 1 | 1 | Clean copy, remove operator parts, new database, Annai look, login, menu | The app opens with no MP TV name, data or old colours |
| 2 | 1 | Android test: tracking with the phone locked | A full day's route is recorded on two real phones |
| 3 | 2 | Customers, history card, daily upload | Sample files from all four portals load correctly, twice, with no duplicates |
| 4 | 2–3 | Tickets, technician app, two photos, temporary fix | An issue goes from call to closed on a phone |
| 5 | 3 | Recharge follow-up, collection, bill, cash handover | Two unpaid months are collected and the cash reaches the office |
| 6 | 3–4 | Store, indents, returns, recovery, shifting | A replaced ONT is tracked by MAC out and back |
| 7 | 4 | Accounts, expenses, GST, Profit & Loss | One month's figures match a hand calculation |
| 8 | 5 | Attendance, live map, performance, messages, photo clean-up | Each report matches the records behind it |
| 9 | 5 | Import about 2,300 customers and opening stock | Counts match the client's files |
| 10 | 6–7 | Client testing, fixes, training | Client signs off |

GPS is tested in week 1 because it is the least certain part.

## 10. Not included

Airtel customers, recharging inside the provider portals, controlling the OLT, GST filing, iPhone app, and linking the face-reading attendance machine.
