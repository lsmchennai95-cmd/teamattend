# TeamAttend

An internal attendance and leave tracker for a small team. Employees clock in and out, record leave, and see their history, calendar and monthly summary. Administrators see team attendance, leave records, employees and pending access requests, leave policies, office settings and audit logs. They can export Excel-compatible CSV reports.

## Technology

- React 18, TypeScript (strict), Vite 5, React Router 6
- Firebase Authentication and Cloud Firestore (Security Rules enforce access)
- dayjs (timezone-aware dates), Recharts, lucide-react icons, Tailwind/PostCSS with a hand-written CSS design system
- Vitest, ESLint (typescript-eslint, react-hooks), Prettier

## Getting started

Requires Node.js 22 LTS (`.nvmrc`); any version ≥ 20.19 works.

```sh
npm ci
npm run dev                    # Starts local Auth + Firestore emulators, seeds demo data, and opens Vite
```

For local development, `npm run dev` (and `npm run dev:emulator`) default to the Firebase emulators (`demo-teamattend`) and seed test accounts automatically. Attempting to start Vite directly against the live Firebase project (`teamattend-d5487`) is refused unless you explicitly opt in with `ALLOW_LIVE_DEV=true` (PowerShell: `$env:ALLOW_LIVE_DEV='true'`).

To initialise an empty Firebase project (rules, super admin, configuration), follow [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md). For v2 deployment steps, see [docs/DEPLOY.md](docs/DEPLOY.md).

## Scripts

| Command                                   | Purpose                                                 |
| ----------------------------------------- | ------------------------------------------------------- |
| `npm run dev`                             | Start local emulators, seed demo data, and run Vite (`--mode emulator`) |
| `npm run dev:emulator`                    | Explicitly start Auth + Firestore emulators, seed, and launch Vite      |
| `npm run dev:seed`                        | Reset and seed local Auth + Firestore emulators with test accounts      |
| `npm run dev:live`                        | Start Vite against configured `.env` (refused unless `ALLOW_LIVE_DEV=true`) |
| `npm run build`                           | Type-check (`tsc -b`) and build to `dist/`                              |
| `npm run preview`                         | Serve the production build locally                      |
| `npm run typecheck`                       | TypeScript project check without emitting               |
| `npm run lint`                            | ESLint                                                  |
| `npm test` / `npm run test:watch`         | Vitest unit tests (`tests/`)                            |
| `npm run format` / `npm run format:check` | Prettier                                                |
| `npm run test:emulator`                   | Rules + bootstrap/login tests on emulators (needs Java) |
| `npm run emulators`                       | Start local Auth + Firestore emulators                  |
| `npm run admin:bootstrap`                 | Admin SDK: create the initial super admin               |
| `npm run admin:seed`                      | Admin SDK: seed settings, policies, holidays            |

## Project layout

```
src/app         bootstrap, providers, router + guards, layouts
src/components  shared UI
src/features    auth, dashboard, attendance, leave, employees, policies, calendar, reports, settings, audit
src/services    pure business logic (lateness, leave, reports/CSV)
src/lib         Firebase integration and constants
tests/unit      unit tests
docs/           architecture, schema, setup, security, deployment, audit
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Database schema](docs/DATABASE_SCHEMA.md)
- [Firebase setup](docs/FIREBASE_SETUP.md)
- [Security model](docs/SECURITY.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Project audit and recovery notes](docs/PROJECT_AUDIT.md)

## Current limitations

The leave balance, monthly carry-forward, authoritative lateness, admin edits and audit-log writes all need trusted server-side code (Admin SDK, or Cloud Functions on the Blaze plan). The UI shows these values read-only, or as "—" until that code exists. See [docs/SECURITY.md](docs/SECURITY.md#known-limitations).
