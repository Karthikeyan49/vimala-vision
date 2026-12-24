# Vimala Vision

Customer, recharge, ticket, store and accounts system for a cable and internet company, with a phone app for technicians.

- What will be built: [docs/VIMALA-VISION-PLAN.md](docs/VIMALA-VISION-PLAN.md)
- How it should look: [docs/VIMALA-VISION-UI-PROMPT.md](docs/VIMALA-VISION-UI-PROMPT.md)
- Rules for working on it: [CLAUDE.md](CLAUDE.md)

**Private project. Keep this repository private.**

## State

Starting copy only. The code is the MP TV base with its branding and data removed. The Vimala Vision features are not built yet.

## Run on a computer

1. Copy `.env.example` to `.env` and fill in the database details. Copy `frontend/.env.example` to `frontend/.env`.
2. Start the API: `php -S 127.0.0.1:8000 scripts/dev-api-router.php`
3. Start the screens: `cd frontend && npm ci && npm run dev`

The database does not have a single install file yet. Making one is part of step 1 in the plan. No default admin login is included. Create the first one with a real password.
