# TCK Production Planner — session guide

Read this first, every session.

## Objectives & charter

- `docs/PRODUCT_SPEC.md` — the product objectives (A–I; letters are names, not
  rankings — all equally important). Frame all advice and prioritisation against
  them; name the objective every change serves.
- `docs/DEVELOPMENT_CHARTER.md` — 12 non-negotiable rules for every change.
  Highlights: no new code in `routes/production-plans.ts` / `pages/settings.tsx` /
  `pages/reports.tsx`; schema changes via Drizzle migration files in
  `lib/db/migrations/`, never `runStartupMigrations()`; zod `validate()` on every
  new endpoint; React Query for all new data fetching; no hard-coded
  product/recipe/category names in logic; autosave with visible save state on
  every data-entry field; bug fixes ship with a regression test.
- `docs/CODEBASE_ANALYSIS.md` — known structural problems, open defects, and the
  roadmap. Check it before diagnosing anything.
- `docs/ISSUE_PIPELINE.md` — how team-reported issues flow to fixes.

## Project facts

- pnpm workspace monorepo: `artifacts/api-server` (Express 5 + Drizzle +
  PostgreSQL), `artifacts/production-planner` (React + Vite + Tailwind +
  shadcn/ui + React Query), shared packages in `lib/`.
- Deployed on Railway; `master` auto-deploys production ("live"). Never merge or
  push to a deploying branch without Graeme's explicit approval.
- `replit.md` is a LEGACY file from the original Replit build — its architecture
  notes are still a useful reference, but Replit itself is no longer used.
- Verify work with: `pnpm run typecheck` (workspace-wide) and `pnpm run test`
  (vitest; tests are colocated `*.test.ts`, pure logic only — no DB/network).
- Roles: admin > manager > viewer (`middleware/roles.ts` has the shared guards).

## Working style

- Small, separately revertable commits; plain-English messages stating what
  changed and which objective it serves.
- Fix causes, not symptoms; check for existing logic before writing new logic.
- Every modal/overlay is closable and viewport-fit: an explicit dismiss
  control (X or equivalent), the card capped (`max-h-[92dvh]`) with INTERNAL
  scrolling so actions stay reachable, and sized responsively for phone and
  iPad landscape. A modal must never be able to trap the user.
  (Graeme, 2026-09-14.)
- Pages use the full width of the panel: no fixed max-width page container
  (`max-w-5xl` etc.). Lay out responsively to the container so big desktop
  screens are used; keep `max-w-prose` only for long paragraphs of text.
  New pages follow this; fix old ones as you touch them. (Graeme, 2026-10-12.)
- Anything the UI names, it links: a policy, SOP or document mentioned anywhere
  (checklists, training items, lessons, notifications) links to its canonical
  page (`/documents/:id` for the Documents repository), and the visible label
  itself is the link — never buried in a menu. Where reading is the task,
  prefer the in-app "I've read and understood" flow (`/api/training-ack`) over
  telling users to report to a manager. (Graeme, 2026-09-11.)
- New features that put something on a planning or ordering screen by
  themselves (a warning, an added line, a suggestion) carry ONE small
  "What's this?" button: `<WhatsThis explainer="…" />`
  (`components/whats-this.tsx`), with its words added to
  `lib/feature-explainers.ts` in the same three parts — what it is, why
  you're seeing it, what to do. Small, in a corner, never a block of text on
  the page itself. (Graeme, 2026-12-09.)
- Destructive/outward-facing actions (deletes, Shopify writes, emails, deploys)
  need explicit approval from Graeme.
- Close the loop on the Fix queue (Graeme, 2026-11-20). When something you fix
  in a session matches a team report — the report it came from, or any open
  Fix queue card about the same problem — check the queue once the fix is
  DEPLOYED and live (`~/TCK-Backups/bin/fix-queue-fixed-here.sh --show <n>`),
  then close it: `fix-queue-fixed-here.sh <n> <commit> <in-app test path or -> "<what changed, in plain words for the reporter>"`.
  That marks it fixed, resolves the report, tells the reporter and credits
  them if it's a genuine fix. Never before it's live; say in your summary
  which cards you closed. Nothing should sit in the queue that's already done.

## You may not be the only session in this folder

Graeme sends several jobs at once from the production area, and they can land
as separate sessions sharing ONE working tree and ONE branch. On 2026-09-03 two
sessions edited this folder at the same time, and only luck kept their work in
different files.

- Run `git status` before you start and again before you commit. Uncommitted
  changes you did not make mean another session is live right now.
- **Stage by name, never `git add -A` / `git add .` / `git commit -a`.** Commit
  only the files you wrote. Sweeping up someone else's half-built feature makes
  it impossible to revert either one on its own.
- Don't commit at the same moment as another session — a shared git index will
  jam. If a commit fails on `index.lock`, wait and retry rather than deleting
  the lock.
- Never revert, stash or "clean up" changes you don't recognise. Tell Graeme.
- Say so in your summary when you see another session's work in the tree; he
  can't see `git status` from the factory floor.
