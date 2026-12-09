# Architecture

TeamAttend is a React 18 + Vite + TypeScript single-page app that uses Firebase Authentication for identity and Cloud Firestore for data. The browser is untrusted: **Firestore Security Rules are the access control**, and the UI route guards only control navigation.

## Layers

```
src/
  app/          Bootstrap and composition
    main.tsx        Entry point (index.html → /src/app/main.tsx); imports global styles
    App.tsx         <AppProviders><AppRouter/></AppProviders>
    providers/      StrictMode, BrowserRouter, SessionProvider, ToastProvider
    router/         AppRouter (lazy routes), ProtectedRoute guards, navigation config, NotFoundPage
    layouts/        AuthLayout, WorkspaceLayout (shared shell), EmployeeLayout, AdminLayout
  components/   Shared presentational UI — no Firestore access, no business rules
    ui/             Card, StatCard, Badge
    common/         PageHeader, MonthPicker
    feedback/       Alert, EmptyState, LoadingScreen/InlineLoading, StatusScreen
    navigation/     Sidebar, Topbar, NavItem types
    tables/         DataTable (typed columns, client search, loading/error/empty)
  features/     One folder per business area; owns its pages, components, hooks and Firestore access
    auth/  dashboard/{employee,admin}/  attendance/  leave/  employees/
    policies/  calendar/  reports/  settings/  audit/
  services/     Pure, framework-free business logic, unit-tested
    attendance/lateness.ts      late classification, working minutes, attendance doc id
    leave/leaveCalculation.ts   monthly credit / late deduction / carry-forward (for the trusted ledger writer)
    leave/leaveUsage.ts         leave duration, leave days per date, days within a range
    reports/csv.ts              RFC 4180 CSV + Excel BOM download
    reports/monthlyReport.ts    attendance stats and per-employee monthly report
  lib/
    firebase/       config.ts (single init + env validation), auth.ts, firestore.ts, index.ts
    constants/      office timezone, default late cutoff, formats
  hooks/        useLiveQuery (subscription → {data, loading, error}), useOfficeToday
  contexts/     Toast context/provider
  types/        Domain models for every Firestore collection
  utils/        date helpers (dayjs + tz), centralised error messages
  styles/       global.css (design system), forms.css, features.css
tests/unit/     Vitest tests for services and routing helpers
```

### Dependency direction

`app → features → (components, hooks, contexts, services, lib, types, utils)`

- `components/`, `services/`, `utils/` and `types/` never import from `features/` or `app/`.
- Features can import another feature's **hooks or components**. For example, the admin pages use `features/employees/hooks/useEmployees` to map uid to name. The current graph has no cycles.
- Only `lib/firebase` calls `initializeApp`. Feature `services/` files are the only modules that build Firestore queries.

## Data flow

```
Firestore ──onSnapshot──▶ feature service (subscribeX) ──▶ useLiveQuery ──▶ feature hook ──▶ page ──▶ components
                                       ▲
                          writes: feature service (clockIn, clockOut, recordLeave, requestAccess)
                                       │
                          pure services (lateness, leaveUsage) compute values before the write
```

- **Session:** `SessionProvider` subscribes to Auth. For a signed-in user it loads `users/{uid}` and the ID token's `admin` claim. `useSession()` exposes `{user, profile, isAdminClaim, loading, error}`.
- **Errors:** every thrown value goes through `utils/errors.toErrorMessage`, which maps Firebase codes to friendly text. Pages show it in an `Alert`; actions show it in an error toast.
- **Dates:** attendance dates are `YYYY-MM-DD` in `Asia/Kolkata`, computed when needed (`officeToday()`). `useOfficeToday` re-renders when the date rolls over.

## Routing

| Path                                                                                                      | Guard                         | Page                                                                        |
| --------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------- |
| `/`                                                                                                       | —                             | Redirects by session: `/login`, `/employee/dashboard` or `/admin/dashboard` |
| `/login`, `/forgot-password`                                                                              | `PublicOnlyRoute`             | Auth pages; a resolved session is redirected to its role home               |
| `/register`                                                                                               | none                          | Requests access (creates a pending request, then signs out)                 |
| `/employee/{dashboard,attendance,calendar,leave,leave-history,summary}`                                   | `RequireRole role="employee"` | Employee pages                                                              |
| `/admin/{dashboard,employees,attendance,leave-records,leave-policies,office-settings,reports,audit-logs}` | `RequireRole role="admin"`    | Admin pages                                                                 |
| `*`                                                                                                       | —                             | Not-found page (also inside each workspace)                                 |

`RequireRole` shows, in order:

1. A loading screen while the session loads.
2. A redirect to `/login` (remembering `from`) when signed out.
3. A profile-error screen, a "profile setup required" screen, or an "account inactive" screen.
4. A redirect to the user's own area when the role doesn't match.
5. For admins whose token lacks the `admin` claim, a message explaining that the claim is needed.

Every page is lazy-loaded, and vendor code is split into `react`, `firebase` and `charts` chunks.

## Feature boundaries

| Feature                   | Reads                                          | Writes                                                                             |
| ------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| auth                      | `users/{uid}` (own)                            | Auth account; `registrationRequests/{uid}`                                         |
| attendance                | `attendance` (own range / team range)          | `attendance/{uid}_{date}` clock-in (create) and clock-out (update) in transactions |
| leave                     | `leaveRecords` (own / all)                     | `leaveRecords` create (no approval step)                                           |
| employees                 | `users`, `registrationRequests` (pending)      | — (trusted tooling)                                                                |
| policies, settings, audit | `leavePolicies`, `officeSettings`, `auditLogs` | — (trusted tooling)                                                                |
| calendar                  | own attendance + leave, `holidays` in month    | —                                                                                  |
| reports                   | team attendance + leave + users                | CSV download only                                                                  |
| dashboard                 | composes attendance, leave and employees hooks | clock in/out via `useClock`                                                        |

## Design system

Dark navy sidebar (`--navy #151e48`), indigo primary (`--brand #4035bd`), white cards. Status colours: green present, orange late, purple leave, blue holiday. Breakpoints are at 1100, 760 and 440 px. `WorkspaceLayout` is the only place that renders the sidebar and top bar.
