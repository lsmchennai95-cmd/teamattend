# Local Supabase Setup & Phase 8 Verification Guide

All Phase 8 database, RLS, RPC, and browser integration tests run strictly against a **local Docker Supabase instance** — never against the remote production Supabase project or Firebase production project.

## 1. Prerequisites (Windows)

Docker Desktop and the Supabase CLI are required to run PostgreSQL, Auth (GoTrue), PostgREST, Realtime, and Deno Edge Functions locally.

### Install Docker Desktop
```powershell
winget install -e --id Docker.DockerDesktop
```
After installation, launch **Docker Desktop**, ensure the WSL 2 backend is enabled, and wait until `docker info` succeeds.

### Install Supabase CLI
Install via Scoop (recommended on Windows) or Winget / official binary:
```powershell
# Using Scoop (recommended by Supabase)
scoop bucket add supabase https://github.com/supabase/scoop-bucket.git
scoop install supabase

# Verify installation
supabase --version
```

## 2. Environment Variables (Local Only)

Start the local stack and inspect its local API URL and **local** anon/service-role credentials:
```powershell
supabase start
supabase status
```

Update `.env` (already gitignored — never commit keys) for the browser app:
```env
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=<LOCAL_ANON_KEY_FROM_SUPABASE_STATUS>
```

> **Security rule:** Keep `SUPABASE_SERVICE_ROLE_KEY` **only** in server-side shell env / Edge Functions. Never put it in any `VITE_*` variable or commit it to Git.

## 3. Apply Migrations & Seed Local Data

`supabase db reset` applies all five chronological SQL migrations in `supabase/migrations/` and executes `supabase/seed.sql`:
- `202612110001_initial_schema.sql` (18 tables, constraints, indexes, triggers)
- `202612110002_rls_and_helpers.sql` (RLS enabled on all 18 tables, least-privilege policies)
- `202612110003_domain_rpcs.sql` (server-authoritative attendance, leave workflow, ledger, month-close RPCs)
- `202612110004_seed_defaults.sql` (Mon–Fri 10:00–19:00, Sat 10:00–15:00, Sun off, leave types, Trainee/Permanent policies)
- `202612110005_admin_rpcs.sql` (audited admin RPCs + Realtime publication)

In another terminal (or background), serve Edge Functions locally:
```powershell
supabase functions serve admin-provision --no-verify-jwt
```
*(Or deploy locally inside `supabase start` container runtime.)*

## 4. Seeded Local Accounts (`supabase/seed.sql`)

| Role | Email | Password (local dev only) |
|---|---|---|
| Super Admin | `superadmin@teamattend.local` | `LocalDev-Only-Pa55!` |
| Admin | `admin@teamattend.local` | `LocalDev-Only-Pa55!` |
| Employee (Trainee, `TA-0001`) | `trainee@teamattend.local` | `LocalDev-Only-Pa55!` |
| Employee (Permanent, `TA-0002`) | `permanent@teamattend.local` | `LocalDev-Only-Pa55!` |
| Inactive Employee (`TA-0003`) | `inactive@teamattend.local` | `LocalDev-Only-Pa55!` |

## 5. Run Phase 8 Integration & End-to-End Suites

1. **PostgreSQL RLS & Business RPC Integration Tests**:
   Set `SUPABASE_LOCAL_URL`, `SUPABASE_LOCAL_ANON_KEY`, and `SUPABASE_LOCAL_SERVICE_KEY` from `supabase status`, then run:
   ```powershell
   npm run test:supabase-integration
   ```
2. **Playwright Full-Stack E2E Tests** (starts Vite against `.env` + Chrome):
   ```powershell
   npm run test:e2e:supabase
   ```
