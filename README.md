# Health dashboard and AI strength coach

A single-user, training-first health dashboard. Health data exported from a phone lands in Google Drive, gets
ingested into Postgres, and sits beside a workout logger and a coach engine that raises a flag only when the
data supports one.

**Stack:** Next.js 16, TypeScript, Supabase (Postgres with row-level security), Tailwind, Recharts, Vitest.

All data in this repository is synthetic. It is a cleaned copy of a private project, so code comments that mention an
`ADR-` number refer to design notes that are not included here.

## Try it without any accounts

```
npm ci
npm run preview        # http://localhost:3200, against a mock Supabase with made-up data
npm run preview:stop
```

## What's inside

| Path | What |
|---|---|
| `src/app/(app)/` | Pages: Home, Analytics (Lifts, Health), Settings, and the workout logger |
| `src/app/api/` | Scheduled ingest, the analysis API, a private calendar feed |
| `src/lib/coach/` | The coach engine: pure TypeScript, one module per check in `detectors/` |
| `src/lib/ingest/` | Parsing and validating health exports; each file counts exactly once |
| `supabase/migrations/` | Schema, views, functions and access policies |
| `scripts/db/` | SQL tests on a throwaway Postgres, including access-control tests |
| `analysis/` | Instructions for the optional scheduled AI analysis, and the training rules it applies |
| `COACH_ENGINE.md` | Every check and its threshold, generated from the code |

## Security model

- **One owner.** Every table has row-level security tied to a single owner email. Other signed-in users can read nothing
  personal and change nothing, and signed-out visitors have no table access.
- **Secrets stay in environment variables.** `.env.example` lists the names; no values are committed.
- **The analysis API** needs a bearer token, compared in constant time. It returns 503 if the token isn't configured.
- **Tests cover it.** `scripts/db/non-owner.test.sql` and `scripts/db/owner-access.test.sql` check both sides.

## Set up your own

1. Create a Supabase project and apply `supabase/migrations/` in order.
2. Set yourself as the owner:
   `update public.app_config set value = 'you@example.com' where key = 'owner_email';`
3. Copy `.env.example` to `.env.local` and fill it in. Set the same variables on your host.
4. Share your Drive export folders with the service account (read-only).
5. `npm run dev`, sign in, then fill in Settings: goals, profile and training program.
6. For the scheduled AI analysis, replace `your-app.vercel.app` in `analysis/` with your own address.

## Commands

```
npm run verify     # lint, typecheck, tests, build, SQL tests
npm run check      # lint, typecheck, tests
npm run test:db    # SQL tests only (needs Postgres 15+ binaries)
```

Not medical advice.
