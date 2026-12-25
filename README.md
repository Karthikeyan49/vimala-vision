# Vimala Vision

Customer, recharge, ticket, store and accounts system for a cable and internet company, with a phone app for technicians.

- What will be built: [docs/VIMALA-VISION-PLAN.md](docs/VIMALA-VISION-PLAN.md)
- How it should look: [docs/VIMALA-VISION-UI-PROMPT.md](docs/VIMALA-VISION-UI-PROMPT.md)
- Rules for working on it: [CLAUDE.md](CLAUDE.md)

This repository is public. Never commit customer data, portal files, passwords or keys.

## State

Step 1 of the plan is built on the branch `claude/step-1-base`: see [docs/STEP-1-REPORT.md](docs/STEP-1-REPORT.md). The later features are not built yet.

## Run on a computer

1. Copy `.env.example` to `.env` and fill in the database details. Copy `frontend/.env.example` to `frontend/.env`.
2. Start the API: `php -S 127.0.0.1:8000 scripts/dev-api-router.php`
3. Start the screens: `cd frontend && npm ci && npm run dev`

Load the database and create the first admin as described in [database/README.md](database/README.md). No default login is included.
