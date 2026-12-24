# Vimala Vision

Cable and internet service system for Vimala Vision, Arakkonam. It serves home customers (B2C) of RailWire, BSNL, TIC and TCCL.

## Read first

1. `docs/VIMALA-VISION-PLAN.md`: what to build, the order, and the open questions
2. `docs/VIMALA-VISION-UI-PROMPT.md`: how every screen must look and work
3. `docs/requirements/`: the client meeting and Karthikeyan's extra points
4. `docs/annai-handoff/screens/`: the 12 design pictures

If the documents disagree, ask Karthikeyan. Do not guess.

## Current state

`backend/`, `frontend/` and `database/` are the MP TV system with its name, logo and data removed. The operator (B2B) parts are still inside and must come out in step 1 of the plan.

## Folders

| Folder | What it is |
|---|---|
| `backend/` | PHP API, no framework. Routes are in `backend/index.php` |
| `frontend/` | React 18, TypeScript, Vite, Tailwind, shadcn |
| `database/` | MP TV's SQL files. Step 1 replaces them with one clean install file |
| `reference/rv-clothing/` | Finished Annai-style screens, accounts, GST and messages. **Read only** |
| `reference/android/` | Capacitor setup from another app. **Read only** |

Copy from `reference/` into the app. Never import from it. Delete the folder when nothing more is needed from it.

## Commands

Run these in `frontend/`:

- `npm ci`: install
- `npm run dev`: start the screens
- `npm run build`: production build. It does **not** check types
- `npm run typecheck`: type check. The MP TV base already has errors, so note the count before you start and never raise it
- `npm test`: tests

API, from the project root: `php -S 127.0.0.1:8000 scripts/dev-api-router.php`. After changing a PHP file, run `php -l <file>`.

## Rules

- Follow the build order in the plan. Finish and check one step before the next.
- Work on a branch, not on `main`. Do not deploy, and do not merge to `main`, until Karthikeyan says so.
- Never commit `.env`, passwords, keys, real customer data, portal Excel files or database dumps. Use made-up samples.
- Never bring in names, logos or data of MP TV, Men Power, RV Clothing, Annai or Shri Amman.
- Ask first when a change affects money, stock or saved customer data.
- Simple English on screens, the same word for the same thing everywhere. Dates `DD-MM-YYYY`, money `₹1,23,456.00`.
- Say honestly what was not tested.

## Business rules that are easy to get wrong

- Inactive means 3 months after the **plan's end date**, not after the last recharge. Some customers pay for 6 or 12 months.
- The client keeps only a share of each recharge. The full collection is not income.
- BSNL customers pay online themselves, so they are not in the collection list.
- A blank cell in a daily upload never wipes a saved address or phone number.
- Customers are never deleted.
- An issue needs **two photos**, the issue and the power level, before it can be finished.
- GPS tracking runs only between morning punch-in and evening punch-out.
- Airtel is out of scope.
