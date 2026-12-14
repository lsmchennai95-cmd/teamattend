# TeamAttend v2 upgrade: Phase 1 audit

Date: 2026-12-10. Branch: `upgrade/teamattend-v2` (from clean `main`, commit `c512aff`).
Companion document: [SCHEMA.md](SCHEMA.md) covers collections, field usage, the v2 target and the name mapping.

Nothing was run against production. Every Firebase command used the emulators with a `demo-*` project id.

---

## 1. Baseline (measured, not assumed)

| Check | Command | Result |
|---|---|---|
| TypeScript | `npm run typecheck` | Pass, 0 errors |
| ESLint | `npm run lint` | Pass, 0 problems |
| Unit tests | `npm test` | 7 files, **71 passed** |
| Rules + integration tests | `npm run test:emulator` | 3 files, **51 passed** (Java: OpenJDK 21.0.13 present) |
| Bundle | existing `dist/assets` | 1.3 MB on disk (built 2026-12-09). Fresh build and size table come in Phase 2. |
| Node | `node -v` | v24.20.0 |

**Production deploy finding.** `firebase-deploy-debug.log` (2026-12-09) shows that `firebase deploy` of `firestore.rules` **failed**. The rules compiled, but the ruleset upload returned HTTP 400 `INVALID_ARGUMENT`. Production may therefore be running older or default rules, not the ones in this repo. That was not checked: the brief forbids reading production. The human should check the active ruleset in the Firebase console. `docs/DEPLOY.md` (Phase 6) will cover it.

---

## 2. Structure and routing

- **Stack:** React 18, Vite 5 (Rollup pinned to `@rollup/wasm-node` because Smart App Control blocks native addons; keep it), TypeScript 5.6 strict, Firebase JS SDK 11, dayjs (+utc/timezone), recharts, lucide-react, Tailwind (directives only; the design is plain CSS in `src/styles/global.css`, about 1,480 lines).
- **Layout:** feature folders under `src/features/*`. Pure logic lives in `src/services/*`, Firebase wrappers in `src/lib/firebase`. Shared UI: `components/ui` (Card, StatCard, Badge), `components/feedback` (Alert, EmptyState, LoadingScreen, StatusScreen), `components/tables/DataTable`, navigation (Sidebar, Topbar).
- **Routes** (`src/app/router/AppRouter.tsx`), all lazy-loaded:
  - Public: `/login`, `/forgot-password`, `/register`.
  - `/employee/*`: dashboard, attendance, calendar, leave (record), leave-history, summary.
  - `/admin/*`: dashboard, employees, attendance, leave-records, leave-policies, office-settings, reports, audit-logs.
- **Guards** (`ProtectedRoute.tsx`): `RequireRole area=…` resolves the area from `profile.role` (display field) and, for the admin area, additionally requires the `admin` claim. Inactive or missing profiles get a blocking screen. `safeRedirect` limits post-login redirects to the user's own area.
- **No route takes a `uid` parameter today.** Employee pages read `profile.uid` from the session.

## 3. Current RBAC

| Layer | Today |
|---|---|
| Rules | `admin()` = claim `admin == true`. Employees: `request.auth.uid` + `users/{uid}.accountStatus == 'active'`. No Super Admin distinction, no permissions. |
| Route guards | Area from `profile.role`; admin area also needs the claim. Super Admin and Admin see identical screens. |
| Nav/UI | One `ADMIN_NAV` for both admin roles. Audit Logs is visible to every admin. |
| Admin provisioning | `bootstrap-super-admin.mjs` only. No script promotes a regular admin or sets permissions. |
| Employee provisioning | Admin UI on Spark: secondary app creates the Auth user, then a batch writes the profile, approves the request and writes the audit entry. Good; v2 keeps it. |

Admins have no clock-in UI: the admin area has no attendance card for "own" attendance.

## 4. Current rules: gaps against the brief

Rules summary as it stands is in [SECURITY.md](SECURITY.md). Phase 2 rewrites `firestore.rules` and logs each change there.

| # | Gap | Severity |
|---|---|---|
| R1 | **Attendance date not tied to today.** An employee can create `attendance/{uid}_{any date}`, backfilling or pre-filling days. | High |
| R2 | **Derived values are trusted from the client.** `status`, `isLate`, `lateMinutes` and `workingMinutes` are client-computed (device clock for lateness) and read by dashboards and reports. | High |
| R3 | Clock-out has no same-day limit. It can happen days later and inflate hours. | Medium |
| R4 | `leaveRecords`: employees create their own records with any `duration`, unchecked dates and overlaps allowed. The brief moves leave entry to admins (setting `employeesCanRecordOwnLeave`, default off). | High |
| R5 | No Super Admin vs Admin distinction and no `perms`. Admins can read audit logs (brief: Super Admin only). | Medium |
| R6 | `officeSettings`, `holidays` and `leavePolicies` are not client-writable, so the required admin features cannot exist. | Feature gap |
| R7 | `leaveTransactions`, `monthlySummaries` and `leaveDays` have no writer or rules for one. | Feature gap |
| R8 | Attendance corrections are impossible, and no rule couples an edit to an audit entry. | Feature gap |
| R9 | `employeeId` uniqueness is enforced only by the app. | Low |
| R10 | `registrationRequests` admin update/delete is unvalidated (any fields). | Low |
| R11 | The audit log has no `reason` field. | Low |

What is already right and stays: default deny, claims-only admin authority, `== request.time` timestamps, deterministic attendance ids, the exact `hasOnly` field sets, no client deletes, admins unable to create or edit admin profiles.

**Spike result (the brief's blocker (a)).** A scratch ruleset in the emulator verified that rules can compare the doc id's date with the IST date from `request.time` (`request.time + duration.value(330,'m')`, then `year()/month()/day()`). Today's IST id passed. Yesterday's and tomorrow's were denied, and client `Timestamp` values were denied. **No Cloud Functions are needed for trusted clock-in/out.** Blocker (a) does not apply.

## 5. Existing tests

- `tests/unit`: lateness (fixed threshold), leaveCalculation (half-day maths), leaveUsage, employees validation, reports, routing, admin scripts (arg parsing, guards).
- `tests/security/firestore.rules.test.ts`: 40 cases (users reads/writes, registration, attendance create/clock-out, config collections denied, audit log).
- `tests/integration`: bootstrap and seed scripts against the emulators.
- **Missing against the brief:** IST date helpers, Saturday/Sunday/holiday rules, break deduction, status priority, working-day leave counting, ledger/policy versions, per-role negative rules for the new collections, route-guard tests per role, export tests, responsive screenshots.

## 6. Bugs found

| # | Bug | Where |
|---|---|---|
| B1 | Multi-day leave counts Sundays and holidays as leave days. | `services/leave/leaveUsage.ts` `leaveDuration` |
| B2 | Clock-in allowed on Sunday and holidays (UI and rules). | `attendanceService.clockIn`, rules |
| B3 | Saturday schedule ignored. `lateMinutes` is measured from 10:15 (grace) instead of 10:00 (start). | `attendanceService.clockIn`, `lateness.ts` |
| B4 | No break deduction. `workingMinutes` uses the device clock at clock-out. | `attendanceService.clockOut` |
| B5 | Office settings in Firestore are never read; the client uses constants. | `lib/constants`, `OfficeSettingsPage` |
| B6 | Employee "Leave balance" card shows `—`. It is honest but the feature is missing. | `EmployeeDashboardPage` |
| B7 | Admin dashboard cards do not link to filtered pages. The trend chart is an empty placeholder. | `AdminDashboardPage` |
| B8 | CSV export does not neutralise formula injection (`=`, `+`, `-`, `@`). | `services/reports/csv.ts` |
| B9 | No admin clock-in, though the brief gives admins their own clock-in. | admin area |
| B10 | `.gitignore` has no trailing newline after `teamattend-admin.json`. Harmless; fixed in passing. | `.gitignore` |

Secrets check: `.env` is git-ignored and holds only `VITE_FIREBASE_*` client identifiers. Service-account patterns (`*firebase-adminsdk*.json`, `service-account*.json`, `teamattend-admin.json`) are ignored. No key file is in the working tree. The admin scripts refuse a key located inside the repo.

## 7. Gap list against the brief, by section

| Brief § | Status today | Phase |
|---|---|---|
| 0 Rules of operation | Branch created; emulator-only workflow already exists | all |
| 1 Decisions | Partial: IST and 10:15 exist. Saturday, Sunday, versioned policies, admin-entered leave missing | 2–3 |
| 2 Defaults as settings | Missing (Half Day, break rule, proration, holiday exclusion, employee-ID format) | 2 |
| 3 Trusted time / claims | Partial: server timestamps yes; date-of-today check, raw-facts-only, `perms`, `set-role` script missing | 2 |
| 4 Data model | See SCHEMA.md §2. New: `leaveDays`, `counters`, policy `versions`; first writers for ledger and summaries | 2 |
| 5 Ledger, month close, policy history | Missing | 2 (logic), 3 (UI) |
| 6 Core rules as pure functions | Partial (lateness, leave calc); needs the full `src/lib` set | 2 |
| 7 RBAC, three layers | Partial (admin vs employee only) | 2–3 |
| 8.1 Employee dashboard | Partial: no balance, schedule, holidays, device-clock notice | 5 |
| 8.2 Attendance corrections | Missing | 3 |
| 8.3 Employee management | Partial: create, approve, (de)activate; no edit, filters, tabs, ID allocation | 3 |
| 8.4 Leave policy management | Read-only list | 3 |
| 8.5 Leave management | Employee self-entry only; no admin entry or correction; no balance | 3 |
| 8.6 Reports and exports | CSV only; no Excel or PDF, no leave export, no range or department filters | 4 |
| 8.7 Admin dashboard | Partial: real counts; no links, trend or activity feeds | 5 |
| 8.8 Audit logs | Basic list; no filters; visible to all admins | 3 |
| 9 UI/UX | Design direction matches; shared components partial (no Dialog, Drawer, Skeleton, Select, Date picker) | 5 |
| 10 Rules and indexes | See §4 | 2 |
| 11 Testing | Strong base; see §5 for missing cases | 2–6 |
| 12–13 Phases / report | This document starts them | — |

## 8. Proposed dependencies

| Package | Kind | Reason |
|---|---|---|
| `exceljs` | runtime, loaded with dynamic `import()` | Excel export (brief §8.6). Not the npm `xlsx` package. |
| `jspdf` | runtime, dynamic `import()` | PDF export |
| `jspdf-autotable` | runtime, dynamic `import()` | PDF tables |
| `@playwright/test` (+ Chromium download) | dev | Responsive screenshots at 360/768/1280 px (brief §11.6). **Risk:** Smart App Control may block the downloaded browser binary, as it blocked Rollup's native addon. If it does, screenshots are reported as Not verified. |

Already installed and reused: `vitest`, `@firebase/rules-unit-testing`, `firebase-admin`, `firebase-tools`, `dayjs`. No other additions planned.

## 9. Spark or Blaze

The plan cannot be read without touching production, and nothing in the repo or deploy log shows Functions use. **v2 is designed to run entirely on Spark:**

- Trusted clock-in/out: rules plus `request.time` (spike verified).
- Derived values: computed from raw facts by shared pure functions, never stored from the client.
- Month close: a manual admin button with idempotent deterministic ids and a "last closed month" indicator.
- Admin promotion and permissions: a local Admin SDK script (`scripts/admin/set-role.mjs`).

**Would need Functions (Blaze), documented only:** scheduled automatic month close; promoting admins from the UI; server-side recomputation of ledger amounts. On Spark, month-close amounts are computed in the admin's browser. The rules restrict who may write them and their shape, not the arithmetic. Admins are trusted for this, and every close is audited.

## 10. Risks and decisions taken (no blocker reached)

1. **Naming:** existing names kept everywhere (SCHEMA.md §3), including claims (`admin` + `role: 'super_admin'`, adding `role: 'admin'` and `perms`) and `officeSettings/active`.
2. **Legacy attendance** keeps its derived fields, which are ignored on read and never deleted. No migration needed.
3. **Legacy leave records** have no `leaveDays` markers. A Phase 3 script (`--dry-run` default, JSON backup, `--apply`) creates them and their `leave_used` transactions, and **reports overlapping legacy records instead of dropping them**. If production has overlaps, that is blocker (b) and the human decides.
4. **Policies:** existing flat docs become version headers. A dry-run-default script materialises `versions/v1`. The normaliser handles missing versions, so the app works before the script runs.
5. **Rules access-call limit:** a batch (leave record + N day markers + ledger entry + audit) counts `get`/`exists` calls across the whole request. The marker rules reference the same record doc (cached). Multi-day leave is capped at 31 days per record, and a rules test with a long range verifies it.
6. **Clock-out is limited to the same IST day** (assumption). After the day ends, an open record shows **Incomplete** and an admin corrects it. This matches the brief's status definition.
7. **Deploy ordering:** the new client writes fewer attendance fields than the old rules require, so rules and hosting must deploy together. DEPLOY.md will say so.

## 11. Plan

**Phase 2: security foundation and core logic**
- `src/lib/time.ts` (IST helpers), `officeSettings.ts` (types, defaults, normaliser), `attendanceRules.ts` (day type, late, hours, status), `leaveRules.ts` (working-day count, overlap check), `ledger.ts` (late deduction, balance, month close plan), `policies.ts` (version in force, assignment in force), `normalize.ts`.
- Claims: `useSession` exposes `isSuperAdmin` and `perms`; `getIdToken(true)` refresh helper; `scripts/admin/set-role.mjs` (emulator-tested; refuses live without `--yes`, like the existing scripts).
- Route guards: capability-based (`canManagePolicies`, `canViewAudit`…) shared by guards, nav and buttons.
- Rules rewrite per §4, plus rules tests for every positive and negative case in brief §11.
- Services: trusted clock-in/out (raw facts), holidays CRUD, leave record + markers + ledger batch, policy versions, settings write, audit helper.
- Gate: typecheck, lint, unit and rules tests green, then commit `phase 2: …`.

**Phase 3: features.** Employee management (edit, ID allocation, filters, profile tabs, policy assignment), policy editor with confirmation and history, admin leave entry and correction, attendance corrections, month close, Holidays page, office settings editor, audit viewer (Super Admin), migration scripts. Gate includes a role walkthrough in the emulator.

**Phase 4: reports.** Excel and PDF attendance and leave exports (lazy-loaded, IST formatting, formula escaping), employee own-data exports, admin filters. Tests generate the files and re-read them to check columns and values.

**Phase 5: UI/UX.** Shared components (Dialog, Drawer, Skeleton, Select, form fields, error state with retry), dashboards per §8.1 and §8.7, collapsible sidebar and mobile drawer, mobile clock button placement, reduced motion. Playwright screenshots at 360/768/1280 with an overflow check.

**Phase 6: final QA.** Full test pass, rules re-review, `docs/DEPLOY.md` (verify the active production ruleset, then deploy rules and indexes together with hosting, bootstrap or set-role, migrations dry-run then apply), final report in the brief's §13 format.
