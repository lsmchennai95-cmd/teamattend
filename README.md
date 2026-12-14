# TeamAttend

An internal attendance and leave tracker for a small team. Employees clock in and out, submit leave requests, and view their history, calendar, and monthly summary. Administrators manage employees, approve or reject leave requests, configure leave policies/types, manage office settings and holidays, inspect audit logs (Super Admin), and export Excel (`.xlsx`), PDF (`.pdf`), and CSV reports.

## Technology

- React 18, TypeScript (strict), Vite 5, React Router 6
- Supabase Authentication, PostgreSQL (Row Level Security + `SECURITY DEFINER` RPCs), Realtime, and Edge Functions (`admin-provision`)
- dayjs (`Asia/Kolkata` timezone-aware dates), Recharts, ExcelJS, jsPDF + jspdf-autotable, lucide-react icons
- Vitest, ESLint, Prettier, Playwright

## Environment configuration

Create `.env` from [`.env.example`](.env.example):

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
```

> Never put `SUPABASE_SERVICE_ROLE_KEY` in `.env` or any `VITE_*` variable. The service-role key is used only by the server-side `admin-provision` Edge Function and offline migration scripts.

For local containerized Supabase setup, see [docs/LOCAL_SUPABASE.md](docs/LOCAL_SUPABASE.md).

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite development server (`vite`) against `.env` |
| `npm run build` | Type-check (`tsc -b`) and build to `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run typecheck` | TypeScript project check without emitting |
| `npm run lint` | ESLint |
| `npm test` / `npm run test:watch` | Vitest unit tests (`tests/unit/`) |
| `npm run test:supabase-integration` | PostgreSQL RLS & business RPC tests (requires local Supabase) |
| `npm run test:e2e:supabase` | Playwright E2E flows against `.env` Supabase |
| `npm run format` / `npm run format:check` | Prettier |

## Project layout

```
src/app               Bootstrap, router guards, layouts
src/components        Shared UI primitives
src/features          Auth, dashboards, attendance, leave, employees, policies, calendar, reports, settings, audit
src/services/supabase Supabase client, domain services, Realtime helpers, and report column configs
src/services/reports  Excel (.xlsx), PDF (.pdf), CSV, and monthly calculations
supabase/migrations   Ordered PostgreSQL schema, RLS, RPCs, seed defaults, and admin RPC migrations
supabase/functions    Deno Edge Function (`admin-provision`)
tests/unit            Unit test suites
tests/integration     PostgreSQL RLS & RPC integration suite
docs/                 Migration plan, local Supabase guide, and historical backup documentation
```
