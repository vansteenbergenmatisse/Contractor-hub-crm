# Forge Forward contractor CRM (Contractor Hub)

A CRM for Forge Forward's contractor clients, built on top of each client's HighLevel sub-account: leads, inbox, pipeline, calendar, quotes, invoices and settings in one app, branded per client.
Live: production https://crm.forgeforward.io (`main`), staging https://staging.crm.forgeforward.io (`staging`), develop https://dev.crm.forgeforward.io (`develop`).
Code: github.com/vansteenbergenmatisse/Contractor-hub-crm; hosting: Vercel project `contractor-hub-crm`; database: Neon Postgres with one branch per environment.
Where the project stands, what is next and every decision: `PROGRESS.md` (read it first); rules and commands: `CLAUDE.md`.

## Activate

Needs Node 22.12+ (`.nvmrc`) and pnpm, then `pnpm install`.
Local secrets are in `.env.local` (Neon `develop`), `.env.staging` and `.env.production` (all gitignored); `.env.example` shows the keys.
Run `pnpm dev`, open http://localhost:3000 and sign in with HighLevel, a code or a password.

## Use

Run `pnpm check` (lint, typecheck, tests, build) before every commit.
Work on `develop`, then promote `develop` to `staging` to `main` by pull request; a Vercel build of `staging` or `main` runs the database migrations.
Add a client or install the HighLevel app only through `docs/sop-highlevel-install.md` and `docs/sop-step-4-add-client-to-crm.md`.
Releases and migrations: `docs/release-migrations.md`.

## Folders

- `src/app/`: routing only; signed-in pages are in `src/app/(app)/`, plus sign-in, admin, embed and API routes.
- `src/features/`: one folder per feature (today, leads, inbox, pipeline, quotes, invoices, settings, highlevel, auth and more), each imported through its `index.ts`.
- `src/shared/`: generic UI, helpers and config.
- `prisma/`: the database schema and migrations.
- `tests/`: vitest tests, mirroring `src/`.
- `scripts/`: admin account creation, login-lock backfill and the Vercel migrate step.
- `docs/`: SOPs, plans and long-form notes (`docs/greenlane/` holds the build spec).
- `openspec/`: change specs.
- `.claude/`: project skills and settings (committed) and agent worktrees in `.claude/worktrees/` (local only).
- `.github/workflows/`: CI.
