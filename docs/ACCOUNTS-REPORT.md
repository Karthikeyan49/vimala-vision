# Accounts, Messages and Photo clean-up: report

Branch: `claude/accounts-messages`, with the newest `claude/step-1-base` merged in. Nothing is merged into another branch, nothing is deployed, no pull request. All data is made up. No real message was sent.

| Page | State |
|---|---|
| Cash and bank | Done |
| Expenses | Done |
| Other income | Done |
| Provider share | Done. Shows no split until you enter each share |
| Supplier payments | Done |
| GST | Done. Shows no sales register until you choose what the bill covers |
| Profit & Loss | Done. Shows no profit for a month with a missing share |
| Send to area | Done, but **cannot send yet**: there is no SMS or WhatsApp account |
| Sent messages | Done |
| Photo clean-up | Done |

## Set these before the first real month

1. **Cash and bank**, menu (⋮), Edit: the opening balance of Cash and of Bank, and its day.
2. **Provider share:** the client's share for RailWire, BSNL, TIC and TCCL, each with its start day.
3. **Settings, Business:** what the GST bill covers, the GSTIN, and the SAC for recharge.

## What each page does

**Cash and bank.** Every bill, item sale, expense, income, supplier payment, provider payment and move between accounts is one line, with opening balance, money in, money out and closing balance. Nothing is typed twice: the lines are read from the records. A technician's cash is shown apart as "Cash with staff" and comes in on the day of the handover. "Where money goes" says which account Cash and Google Pay go to, from a day on.

**Expenses.** Type, amount, date, paid from, note and bill photo. More: paid to, or which staff (salary), bill number, GSTIN, GST.

**Other income.** The same, for money that is neither a recharge nor an item sale.

**Provider share.** Our share for each service, from a start day. It splits every recharge into "our share" and "to pay provider". What BSNL customers pay online is shown apart: it is not our cash, and BSNL then owes us our part. Payments to and from providers are saved here.

**Supplier payments.** What we owe, and what was paid. It uses the existing supplier account, so the Suppliers page shows the same balance. A payment goes to the oldest unpaid orders first; the rest is kept as an advance.

**GST.** Sales register, purchase register, HSN summary and monthly totals, in one Excel file with four sheets.

**Profit & Loss.** Month by month, beside the month before, with all months of the financial year.

**Cancelling.** No money entry can be deleted. It is cancelled with a reason, stays in its list, and every total is corrected. The amount, day and account of a saved entry cannot be edited: cancel it and add it again.

**Messages.** Choose the area and service, write the message, see how many will get it, confirm, send. Each customer shows sent or failed with the reason. Two connections or a shared mobile get it once. Disconnected and inactive customers do not get it.

**Photo clean-up.** Only the owner. Number of photos and space first, a .zip download for each month, then a tick and a confirm. The ticket and its history stay. Bill photos and staff documents are never touched.

**Who may open them.** The Accounts pages: only Owner and Accounts, also when somebody ticks them for another role in Users and roles. Messages: Owner and Office. Photo clean-up: only Owner. The server checks every request.

## One month worked out by hand: November 2026 (made up)

The shares here (RailWire 50%, from 16-11 40%; TIC 50%; TCCL 30%; BSNL 40%) are invented for the test.

| Record | Day | Amount |
|---|---|---|
| Opening: Cash 5,000.00, Bank 20,000.00 | 01-11 | |
| RailWire bill, cash | 05-11 | 10,000.00 |
| RailWire bill, Google Pay | 20-11 | 999.00 |
| TIC bill, cash, still with the technician | 10-11 | 501.00 |
| TCCL bill, cash | 12-11 | 333.00 |
| RailWire bill, Google Pay: recharge 590, installation 590 | 25-11 | 1,180.00 |
| BSNL customer paid BSNL online | 15-11 | 900.00 |
| Other income, New connection, cash, GST 18% | 18-11 | 590.00 |
| Item sold for 354.00 (GST 18%), of it paid in cash | 22-11 | 200.00 |
| Goods bought: 2,000.00 + 360.00 GST | 06-11 | 2,360.00 |
| Paid to that supplier from Bank | 11-11 | 1,000.00 |
| Expenses: Rent 300 (Bank), Fuel 450.50 (Cash), Office items 1,180 (Cash, GST 18%), Salary 800 (Bank) | | 2,730.50 |
| Cash put in the bank | 13-11 | 1,500.00 |
| Paid to RailWire 700.00, received from BSNL 300.00, both Bank | 28, 29-11 | |

Also entered, and rightly **not** counted: a cancelled bill, cancelled expense, income, move and payments, a bill of 31-10 and a bill of 01-12.

**Cash and bank**

| | Opening | In | Out | Closing |
|---|---|---|---|---|
| Cash | 5,000.00 | 10,000 + 333 + 590 + 200 = 11,123.00 | 450.50 + 1,180 + 1,500 = 3,130.50 | **12,992.50** |
| Bank | 20,000.00 | 999 + 1,180 + 300 + 1,500 = 3,979.00 | 300 + 800 + 1,000 + 700 = 2,800.00 | **21,179.00** |

The 501.00 is under "Cash with staff".

**Provider share**

- RailWire: 50% of 10,000 = 5,000.00; 40% of 999 = 399.60; 40% of 590 = 236.00. Ours **5,635.60**, theirs 11,589.00 − 5,635.60 = **5,953.40**.
- TIC 250.50 and TCCL 99.90 are ours. BSNL: 40% of 900 = 360.00, of which 300.00 came, so BSNL owes us 60.00.

**Profit & Loss**

- Income: 5,635.60 + 250.50 + 99.90 + 360.00 + 590.00 (installation) + 354.00 (item) + 590.00 (new connection) = **7,880.00**
- Costs: 2,360.00 + 1,180.00 + 800.00 + 450.50 + 300.00 = **5,090.50**
- Profit: **2,789.50**

**GST** (with "Full recharge" chosen for the test)

| | Before GST | CGST | SGST | Total |
|---|---|---|---|---|
| Sales: 10,000 + 999 + 501 + 333 + 590 + 590 + 590 + 354 | 11,827.98 | 1,064.51 | 1,064.51 | **13,957.00** |
| Purchases: goods 2,360 + office items 1,180 | 3,000.00 | 270.00 | 270.00 | **3,540.00** |

Difference: 2,129.02 − 540.00 = **1,589.02**.

The pages show the same figures. To see it yourself, load it into an empty local database: `php scripts/dev-seed-accounts.php`. Pictures are in `docs/screens/accounts/` (the SAC 0000 on the GST picture is invented).

## Tested

- `npm run typecheck`: 0 errors. `npm test`: 161 pass. `npm run build`: OK.
- `php backend/tests/run.php`: 478 checks pass on MariaDB 10.11 and on MySQL 8.0. The new files are `20-accounts`, `21-messages` and `22-photo-cleanup`: totals, share split, a new share in the middle of a month, one bill with two services, cancelled entries, GST rounding, month limits, real bills and handovers, roles, photo dates.
- `install.sql` loads into an empty database. `020_accounts_messages.sql` loads on top of an older one, twice, with no change the second time. Both on MariaDB and MySQL.
- In Chromium at 1440 and 390 wide, by clicking: expense with photo and its cancelling, move money, change a share, pay a supplier and cancel it, GST Excel file (opened and read), send with the test sender, photo download and clean-up. No page error, no sideways scrolling.
- As Owner, Accounts, Office, Store and Technician: those who may not open a page are sent away, and the server refuses the request.
- Speed with a made-up year of 18,000 bills and 7,000 online recharges: each money page answers in under half a second on this machine.

## Not tested

- A real SMS or WhatsApp account. The code to talk to one is **not written**, because it depends on which account the client gets.
- A real Hostinger server, real phones, and a phone's camera.
- The GST figures with an auditor.
- Clean-up with thousands of real photos.

## Choices I made (tell me if one is wrong)

1. **Our share of online recharges counts as income** on the day the customer paid, also before the provider pays us. It has its own line in Profit & Loss.
2. **Installation charges on a bill are fully ours**, as in the other part of the system. Only recharges are split.
3. **Profit & Loss counts what was earned and bought**, not what was paid. Goods count on the day of the order. An old item given back to the supplier at half price makes the costs smaller. The value of goods still in the store is not taken off.
4. **GST is inside all Profit & Loss amounts.** GST paid to the government is entered as an expense.
5. **CGST and SGST are always equal**, so an amount before GST can differ by one paisa from another way of rounding.
6. **The purchase register uses the day the goods were received**, with the supplier's own bill number.
7. **A cancelled entry is taken out of its own day**, so a past month can change.
8. In "Items sold", both tax bills and normal bills are in the sales register.
9. Paying a provider or supplier more than is owed, or changing a share in a past month, asks first.

## Seen in the other pages

**All four are solved since the merge into `claude/step-1-base`** (see `docs/BUILD-REPORT.md`, step 7). The list stays as a record.

1. **Two cash books in the code.** Bills and handovers also write into a table `money_entries` (`backend/helpers/Money.php`). No page reads it. Cash and bank reads the records themselves, because item sales and supplier payments never write there. One of the two should go, or they will drift apart.
2. **Suppliers page, "Pay supplier":** an Accounts login sees the button, but the server refuses. They can use Supplier payments.
3. **Suppliers page, paying more than the open orders:** the page says the rest is kept as an advance, but the rest is not saved. I tried it: of 2,000 only 1,360 was saved. Supplier payments saves it.
4. **Printed tax bill of an item sale: wrong total.** The page says the GST is inside the price, but the printed bill adds it again. I printed one for 354.00 and it asked for 417.72 (`print` in `frontend/src/pages/store/Sales.tsx` does not pass `pricesIncludeGst`). Correct this before a real bill is given.

## Questions for Karthikeyan

1. What is the client's share for RailWire, BSNL, TIC and TCCL, and from which day? In the meeting the client spoke of 50% and 40%, but not clearly for which service. I entered nothing.
2. For the auditor: does the GST bill cover the full recharge or only our share? If only our share, do we also bill the provider for our part of the online recharges?
3. For the auditor: the SAC for internet and for cable TV. There is one box for both now. Are two needed?
4. Is choice 1 right: does BSNL's part count as income when the customer pays, or only when BSNL pays us?
5. Do we owe the providers anything from before the start? There is no box for an old balance with a provider yet.
6. SMS or WhatsApp? Both usually allow only approved message texts to be sent to many people. A freely written message may then not be possible.
7. ~~Remove `money_entries`?~~ Done in the merge.

## Left to do

- The real SMS or WhatsApp sender, when there is an account (`sendOne()` in `backend/helpers/Messages.php`).
- An old balance with a provider, if question 5 is yes.
