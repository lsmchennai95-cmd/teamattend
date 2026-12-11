# TeamAttend – Firebase to Supabase Migration Plan

**Status:** Phase 1 Audit Complete  
**Target Branch:** `upgrade/teamattend-v2` (or dedicated migration branch upon approval)  
**Office Timezone:** `Asia/Kolkata` (`Mon–Fri 10:00–19:00`, `Sat 10:00–15:00`, `Sun` weekly off)

---

## 1. Existing Firebase Implementation Audit

### 1.1 Dependencies & Configuration

| Area | Current Firebase Usage | Files |
|---|---|---|
| Frontend SDK | `firebase@^11.0.2` (`firebase/app`, `firebase/auth`, `firebase/firestore`) | `package.json`, `src/lib/firebase/*` |
| Admin / Tooling | `firebase-admin@^13.10.0`, `firebase-tools@^14.27.0`, `@firebase/rules-unit-testing@^4.0.1` | `package.json`, `scripts/admin/*`, `tests/*` |
| Environment Vars | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_FIREBASE_USE_EMULATORS` | `.env`, `.env.example`, `src/lib/firebase/config.ts`, `vite.config.ts` |
| Emulator Config | Auth `9099`, Firestore `8080`, `demo-teamattend`, live-dev safety guard | `firebase.json`, `firestore.indexes.json`, `scripts/dev/*` |

### 1.2 Authentication, Sessions & RBAC

- **Core files:** `src/lib/firebase/auth.ts`, `src/lib/firebase/provisioning.ts`, `src/features/auth/services/authService.ts`, `src/features/auth/components/SessionProvider.tsx`, `src/features/auth/types.ts`, `src/lib/permissions.ts`, `src/app/router/ProtectedRoute.tsx`.
- **Current mechanism:**
  - Email/Password sign-in with `browserLocalPersistence` ("Remember me") vs `browserSessionPersistence`.
  - Self-registration (`/register`) calls `createUserWithEmailAndPassword`, writes `registrationRequests/{uid}`, and immediately signs out.
  - Password reset via `sendPasswordResetEmail`.
  - Admin employee creation uses a secondary in-memory Firebase app (`teamattend-provisioning`) to create an Auth user with a random password, file `registrationRequests/{uid}`, trigger a password-reset email, and sign out without disrupting the admin's session.
  - Authorization authority comes from Firebase custom claims (`admin: true`, `role: 'super_admin' | 'admin'`, `perms: string[]` such as `'policies'`) verified by `firestore.rules`. `SessionProvider` reads claims via `getIdTokenResult()` and loads `users/{uid}`.
- **Capabilities matrix (`src/lib/permissions.ts`):**
  - `super_admin`: `manageAdmins`, `manageEmployees`, `editOfficeSettings`, `editPolicies`, `assignPolicies`, `correctAttendance`, `manageLeave`, `manageHolidays`, `viewAuditLogs`, `closeMonth`, `exportAll`.
  - `admin`: all above except `manageAdmins`, `editOfficeSettings`, `viewAuditLogs`; `editPolicies` only if `'policies'` permission is assigned.
  - `employee` (Trainee / Permanent): self clock-in/out, read own profile/attendance/leave/ledger/summaries, read shared office settings/holidays/policies, record own leave (when `employeesCanRecordOwnLeave` is true).

### 1.3 Firestore Collections, Subcollections & Indexes

| Collection | Document Key / Scope | Purpose & Constraints |
|---|---|---|
| `users/{uid}` | Firebase UID | Profile + embedded `leavePolicyAssignments[]`, `role`, `employeeId`, `employmentType`, `joiningDate`, `accountStatus` |
| `registrationRequests/{uid}` | Firebase UID | Pending self-registrations (`status: 'pending' \| 'approved' \| 'rejected'`) |
| `attendance/{uid}_{YYYY-MM-DD}` | Composite string | Raw `clockInAt`, `clockOutAt`, `corrections[]`; derived fields recomputed client-side (`attendanceView`) |
| `leavePolicies/{policyId}` + `versions/{vN}` | Policy ID + immutable `v1`, `v2`… | Leave entitlements, late allowances, deductions, carry-forward settings, `excludeHolidaysFromLeave` |
| `leaveRecords/{leaveId}` | 20-char random ID | `startDate`, `endDate`, `leaveType`, `duration`, `dates[]`, `status: 'recorded' \| 'cancelled'`, `session`, `reason`, `cancelReason` |
| `leaveCalendars/{uid}` | Employee UID | `{ days: Record<YYYY-MM-DD, recordId>, lastRecordId }` used by Firestore rules to block duplicate/overlapping leave |
| `leaveTransactions/{id}` | Deterministic or random ID | Append-only ledger (`accrual`, `leave_used`, `late_deduction`, `adjustment`, `reversal`) |
| `monthlySummaries/{uid}_{YYYY-MM}` | Composite string | Closed-month frozen totals (`present`, `late`, `absent`, `halfDay`, `leaveUsed`, `lateDeduction`, `accrual`, `openingBalance`, `closingBalance`) |
| `officeSettings/active` | Singleton doc `active` | Weekly Mon–Sun schedule (`0`–`6`), `timezone: 'Asia/Kolkata'`, grace, half-day, break thresholds, `lastClosedMonth` |
| `holidays/{YYYY-MM-DD}` | ISO date key | Office holidays with soft-retirement (`active: false`) |
| `auditLogs/{id}` | Auto ID | Append-only audit trail (`action`, `actorUid`, `targetEmployeeUid`, `before`, `after`, `reason`, `timestamp`) |
| `counters/employeeId` | Singleton doc | Sequential `TA-0001`, `TA-0002`… allocation inside Firestore transactions |

### 1.4 Feature Modules, Hooks, Services & Pure Domain Logic

- **Pure domain logic (reusable directly with zero Firebase SDK coupling, once `Timestamp` type refs are replaced with ISO strings/`Date`):**
  - `src/lib/attendanceRules.ts`, `src/lib/leaveRules.ts`, `src/lib/ledger.ts`, `src/lib/balance.ts`, `src/lib/officeSettings.ts`, `src/lib/policies.ts`, `src/lib/time.ts`, `src/lib/permissions.ts`
  - `src/services/attendance/lateness.ts`, `src/services/employees/employeeValidation.ts`, `src/services/leave/leaveCalculation.ts`, `src/services/leave/leaveUsage.ts`, `src/services/reports/monthlyReport.ts`, `src/services/reports/csv.ts`
- **Firebase-coupled services & hooks to migrate:**
  - `src/lib/firebase/*` (`config.ts`, `auth.ts`, `firestore.ts`, `provisioning.ts`, `index.ts`)
  - `src/lib/firestoreWrites.ts`, `src/lib/normalize.ts`, `src/utils/date.ts`, `src/types/models.ts`, `src/types/index.ts`
  - `src/hooks/useLiveQuery.ts` (currently Firestore `onSnapshot` wrapper → migrate to async query + Supabase Realtime subscription)
  - Feature services: `authService.ts`, `attendanceService.ts`, `employeeService.ts`, `leaveRecordService.ts`, `policyService.ts`, `ledgerService.ts`, `settingsService.ts`, `holidayService.ts`, `auditService.ts`
  - Feature providers/hooks/pages referencing `WithId` or Firebase types/copy: `SessionProvider.tsx`, `OfficeConfigProvider.tsx`, `ProtectedRoute.tsx`, `AuthCard.tsx`, `AdminDashboardPage.tsx`, etc.
- **Obsolete scripts & rules to remove in Phase 9 (after full verification):**
  - `scripts/admin/*`, `scripts/test/build-test-rules.mjs`, `firestore.rules`, `firestore.indexes.json`, `firebase.json`

### 1.5 Existing Test Suite Inventory

- **Unit (`tests/unit/`, 11 files, 147 tests):** pure rules (`v2Rules`, `balance`, `leaveCalculation`, `leaveUsage`, `lateness`, `employees`, `reports`, `routing`), `designTokens`, `adminScripts`, `devSafety`.
  - Keep all pure business-logic unit tests; replace `adminScripts.test.ts` / Firebase-coupled helpers with Supabase service, export, and RBAC/policy unit tests.
- **Emulator security & integration (`tests/security/*`, `tests/integration/*`, 8 files, 186 tests):** will be superseded by PostgreSQL pgTAP / RLS integration tests and Vitest Supabase integration suites.
- **Playwright E2E (`scripts/dev/verify-ui.mjs`, `scripts/dev/e2e-flows.mjs`):** update seeding/auth setup to target Supabase local/staging test environment and expand assertions to cover leave approval workflow and Excel/PDF exports.

---

## 2. Firebase-to-Supabase Architecture & Mapping

### 2.1 Service Layer (`src/services/supabase/`)

| Module | Responsibility | Replaces |
|---|---|---|
| `client.ts` | Singleton `@supabase/supabase-js` client from `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY`, env validation, helper error normalization | `src/lib/firebase/config.ts`, `firestore.ts`, `index.ts` |
| `auth.service.ts` | Email/password login, session restore (`onAuthStateChange`), password reset, logout, registration request insert, load `profiles` + `employees` + `user_roles` | `src/lib/firebase/auth.ts`, `authService.ts` |
| `employees.service.ts` | List/subscribe employees, create employee via `admin-provision` Edge Function, approve `registration_requests`, update employee, activate/deactivate status | `src/features/employees/services/employeeService.ts`, `provisioning.ts` |
| `attendance.service.ts` | Read/subscribe own or team attendance, `clock_in()` & `clock_out()` server-timestamp RPCs, admin `correct_attendance()` RPC + correction history | `src/features/attendance/services/attendanceService.ts` |
| `leave.service.ts` | Manage `leave_types`, submit/preview `leave_requests`, approve/reject/cancel `leave_requests` via transactional RPCs, inspect `leave_request_days`, read `leave_transactions` & `employee_leave_balances` | `src/features/leave/services/leaveRecordService.ts`, `ledgerService.ts` |
| `leave-policy.service.ts` | Load policies + versions, create policy, create version, toggle policy status, assign effective-dated policy to employee | `src/features/policies/services/policyService.ts` |
| `office-settings.service.ts` | Read/save `office_settings`, manage `holidays` (create, toggle active), subscribe via Realtime | `src/features/settings/services/settingsService.ts`, `holidayService.ts` |
| `reports.service.ts` | Monthly/annual & date-range attendance/leave queries, `close_month()` RPC, Excel (`.xlsx`) & PDF (`.pdf`) generation | `monthlyReport.ts`, `csv.ts`, new export utilities |
| `admin.service.ts` | Read filterable `audit_logs`, invoke privileged Edge Functions (`admin-provision`, role updates, `add_leave_adjustment`) | `src/features/audit/services/auditService.ts`, `scripts/admin/*` |

---

## 3. Normalized PostgreSQL Schema (`supabase/migrations/`)

All tables live in `public`, use `UUID` primary keys (`gen_random_uuid()` or `auth.users.id`), `timestamptz` timestamps, office local calendar `DATE` columns (`Asia/Kolkata`), foreign-key constraints, and Row Level Security enabled.

| Table | Key Columns & Relationships | Integrity & Security Highlights |
|---|---|---|
| `profiles` | `id UUID PK REFERENCES auth.users(id)`, `email TEXT UNIQUE`, `full_name TEXT`, `created_at`, `updated_at` | Minimal identity record linked 1:1 with Auth |
| `employees` | `id UUID PK`, `profile_id UUID UNIQUE REFERENCES profiles(id)`, `employee_code TEXT UNIQUE` (auto `TA-000n` via sequence), `employment_type` (`Trainee`/`Permanent`), `department`, `joining_date DATE`, `account_status` (`active`/`inactive`), `assigned_policy_id UUID`, `created_by`, `updated_by` | Separates HR attributes cleanly from auth identity; sequence guarantees unique employee codes |
| `user_roles` | `id UUID PK`, `user_id UUID REFERENCES profiles(id) UNIQUE`, `role` (`super_admin`/`admin`/`employee`), `permissions TEXT[]` (`'policies'`, etc.), `granted_by` | Never editable by non-super-admins; authoritative source for `is_admin()`, `is_super_admin()`, `has_permission(text)` |
| `registration_requests` | `id UUID PK`, `user_id UUID UNIQUE REFERENCES auth.users(id)`, `full_name`, `email`, `status` (`pending`/`approved`/`rejected`), `reviewed_by`, `created_at` | Self-insert allowed only for `auth.uid() = user_id` with `status = 'pending'` |
| `office_settings` | `id TEXT PK DEFAULT 'active'`, `timezone TEXT DEFAULT 'Asia/Kolkata'`, `schedule JSONB` (Mon–Fri `10:00–19:00`, Sat `10:00–15:00`, Sun `working: false`), `half_day_max_hours`, `break_deduct_after_hours`, `employees_can_record_own_leave`, `prorate_first_month`, `last_closed_month TEXT`, `updated_by`, `updated_at` | Constraint enforces `timezone = 'Asia/Kolkata'` and Sunday non-working schedule |
| `holidays` | `id UUID PK`, `holiday_date DATE UNIQUE`, `name`, `holiday_type`, `is_active BOOLEAN DEFAULT true`, `updated_by`, `updated_at` | Unique `holiday_date`; soft-retirement preserves historical day classification |
| `leave_types` | `id UUID PK`, `code TEXT UNIQUE`, `name`, `counts_toward_balance BOOLEAN DEFAULT true`, `allow_half_day BOOLEAN DEFAULT true`, `is_active BOOLEAN DEFAULT true`, `created_by`, `updated_at` | Admins can add/edit/deactivate leave types dynamically |
| `leave_policies` | `id UUID PK`, `name`, `employment_type`, `status` (`active`/`inactive`), `created_by`, `created_at` | Policy header |
| `leave_policy_versions` | `id UUID PK`, `policy_id UUID REFERENCES leave_policies(id)`, `version_number INT`, `monthly_leave_credit NUMERIC(4,2)`, `allowed_late_count INT`, `late_deduction NUMERIC(4,2)`, `carry_forward_enabled BOOLEAN`, `maximum_carry_forward NUMERIC(5,2)`, `exclude_holidays_from_leave BOOLEAN`, `effective_from DATE`, `created_by`, `created_at`, `UNIQUE (policy_id, version_number)` | Immutable policy versions |
| `employee_policy_assignments` | `id UUID PK`, `employee_id UUID REFERENCES employees(id)`, `policy_id UUID REFERENCES leave_policies(id)`, `effective_from DATE`, `assigned_by`, `created_at` | Normalized effective-dated assignment history |
| `attendance` | `id UUID PK`, `employee_id UUID REFERENCES employees(id)`, `attendance_date DATE`, `clock_in_at TIMESTAMPTZ NOT NULL`, `clock_out_at TIMESTAMPTZ`, `updated_by`, `updated_at`, `UNIQUE (employee_id, attendance_date)` | Employees insert/update only via `clock_in()` / `clock_out()` RPCs (using `now()` + `Asia/Kolkata`, checking Sunday/holiday) |
| `attendance_corrections` | `id UUID PK`, `attendance_id UUID REFERENCES attendance(id)`, `corrected_by UUID REFERENCES profiles(id)`, `reason TEXT`, `before_clock_in`, `before_clock_out`, `after_clock_in`, `after_clock_out`, `created_at` | Relational correction history paired with `audit_logs` |
| `leave_requests` | `id UUID PK`, `employee_id UUID REFERENCES employees(id)`, `leave_type_id UUID REFERENCES leave_types(id)`, `start_date DATE`, `end_date DATE`, `duration_mode` (`full_day`/`half_day`/`multiple_days`), `session` (`am`/`pm`), `total_days NUMERIC(4,2)`, `reason TEXT`, `status` (`pending`/`approved`/`rejected`/`cancelled`), `reviewed_by`, `reviewed_at`, `review_note`, `created_by`, `created_at` | Supports request lifecycle (`pending` → `approved` / `rejected` / `cancelled`) |
| `leave_request_days` | `id UUID PK`, `leave_request_id UUID REFERENCES leave_requests(id) ON DELETE CASCADE`, `employee_id UUID REFERENCES employees(id)`, `leave_date DATE`, `portion NUMERIC(3,2) CHECK (portion IN (0.5, 1.0))`, `UNIQUE (employee_id, leave_date)` | Database-level uniqueness blocks duplicate/overlapping active leave; released on reject/cancel |
| `employee_leave_balances` | `employee_id UUID PK REFERENCES employees(id)`, `available_days NUMERIC(6,2) NOT NULL DEFAULT 0`, `used_days NUMERIC(6,2) NOT NULL DEFAULT 0`, `updated_at` | Updated solely inside `SECURITY DEFINER` ledger functions; read-only to employees |
| `leave_transactions` | `id UUID PK`, `employee_id UUID REFERENCES employees(id)`, `month_key TEXT`, `tx_type` (`accrual`/`leave_used`/`late_deduction`/`adjustment`/`reversal`), `amount NUMERIC(5,2)`, `leave_request_id UUID`, `policy_version_id UUID`, `reason TEXT`, `idempotency_key TEXT UNIQUE`, `created_by`, `created_at` | Append-only ledger; `idempotency_key` prevents duplicate accruals/deductions/reversals |
| `monthly_summaries` | `id UUID PK`, `employee_id UUID REFERENCES employees(id)`, `month_key TEXT`, `present_days INT`, `late_days INT`, `absent_days INT`, `half_days INT`, `leave_used NUMERIC(5,2)`, `late_deduction NUMERIC(5,2)`, `accrual NUMERIC(5,2)`, `opening_balance NUMERIC(6,2)`, `closing_balance NUMERIC(6,2)`, `policy_version_id UUID`, `closed_by`, `closed_at`, `UNIQUE (employee_id, month_key)` | Frozen snapshot per closed month |
| `audit_logs` | `id UUID PK`, `action TEXT NOT NULL`, `actor_user_id UUID`, `target_employee_id UUID`, `before_data JSONB`, `after_data JSONB`, `reason TEXT`, `created_at TIMESTAMPTZ DEFAULT now()` | Append-only; readable only by `super_admin` |

---

## 4. Security, RLS & Server-Side Execution Model

1. **RLS Helper Functions (`SECURITY DEFINER`, `SET search_path = public`):**
   - `current_employee_id()` → returns `employees.id` for active user `auth.uid()`.
   - `is_active_employee()` → checks `employees.account_status = 'active'` for `auth.uid()`.
   - `is_admin()` → checks `user_roles.role IN ('admin', 'super_admin')` AND active account.
   - `is_super_admin()` → checks `user_roles.role = 'super_admin'` AND active account.
   - `has_permission(perm text)` → `is_super_admin() OR (is_admin() AND perm = ANY(permissions))`.
2. **RLS Enforcement:**
   - RLS enabled on **100% of tables**. No permissive `USING (true)` policies on employee/attendance/leave/financial tables.
   - Employees may only `SELECT` their own `profiles`, `employees`, `attendance`, `attendance_corrections`, `leave_requests`, `leave_request_days`, `employee_leave_balances`, `leave_transactions`, `monthly_summaries`, plus read-only shared reference tables (`office_settings`, `holidays`, `leave_types`, `leave_policies`, `leave_policy_versions`).
   - Direct client `INSERT`/`UPDATE`/`DELETE` on `attendance`, `leave_transactions`, `employee_leave_balances`, `monthly_summaries`, `user_roles`, `audit_logs` is denied by RLS; mutations go through audited `SECURITY DEFINER` PostgreSQL RPCs (`clock_in`, `clock_out`, `correct_attendance`, `submit_leave_request`, `review_leave_request`, `cancel_leave_request`, `add_leave_adjustment`, `close_month`) or Supabase Edge Functions (`admin-provision`).
3. **Privileged Operations (`supabase/functions/`):**
   - `admin-provision`: uses `SUPABASE_SERVICE_ROLE_KEY` (server-side secret only, never `VITE_`) to invite/create new employee Auth accounts (`supabase.auth.admin.inviteUserByEmail` or create + recovery link), bootstrap/update admin roles (`super_admin` only), and keep the admin's active session intact.

---

## 5. Firebase Users & Data Migration Strategy (No Password Transfer)

1. **Authentication onboarding:** Firebase Scrypt password hashes are not migrated client-side. Existing employees/admins from Firebase Auth are imported into Supabase Auth (`admin.createUser({ email, email_confirm: true })` preserving mapping `firebase_uid -> supabase_user_id`), and sent a secure password-reset / account-invite email before production cutover.
2. **Data migration (non-destructive, idempotent):**
   - Export read-only snapshot from Firebase (`users`, `leavePolicies` + `versions`, `officeSettings`, `holidays`, `attendance`, `leaveRecords`, `leaveTransactions`, `monthlySummaries`, `auditLogs`).
   - Run an idempotent ETL script mapping legacy IDs → Postgres UUIDs via a temporary `firebase_uid` lookup, populating normalized tables, verifying row counts, balances (`SUM(amount)`), and closed-month totals before switching DNS/traffic.

---

## 6. Reports & Exports

- **Formats:** Client-side `.xlsx` (`exceljs`) and `.pdf` (`jspdf` + `jspdf-autotable`) plus optional `.csv` export.
- **Scopes & Filters:**
  - Employees can download their own Attendance and Leave reports with date-range, monthly, and yearly presets (`RLS` ensures `employee_id = current_employee_id()` even if query parameters are modified).
  - Admins (`exportAll`) can download organization-wide reports filtered by employee, department, date range/month/year, and status.

---

## 7. Phased Migration Roadmap

1. **Phase 1 — Audit & Migration Plan:** Audit Firebase footprint and create `docs/SUPABASE_MIGRATION_PLAN.md` *(Complete)*.
2. **Phase 2 — Schema & SQL Migrations:** Author normalized PostgreSQL tables, indexes, constraints, seed SQL (`leave_types`, default `office_settings`, default policies), and security helper functions in `supabase/migrations/`.
3. **Phase 3 — Auth, RBAC & RLS:** Configure RLS policies for every table, transactional RPCs (`clock_in`, `clock_out`, `correct_attendance`, `submit_leave_request`, `review_leave_request`, `cancel_leave_request`, `add_leave_adjustment`, `close_month`), and Edge Function `admin-provision`.
4. **Phase 4 — Service Layer (`src/services/supabase/`):** Build `client.ts`, `auth.service.ts`, `employees.service.ts`, `attendance.service.ts`, `leave.service.ts`, `leave-policy.service.ts`, `office-settings.service.ts`, `reports.service.ts`, `admin.service.ts`.
5. **Phase 5 — Feature & Auth Migration:** Wire `SessionProvider`, `ProtectedRoute`, `OfficeConfigProvider`, hooks (`useAttendance`, `useLeave`, `useEmployees`, `useLeaveBalance`, `useEmployeePolicy`), and pages to Supabase services (adapting Timestamp/ID shapes cleanly).
6. **Phase 6 — UI Integration & Leave/Schedule Controls:** Add admin UI for `leave_types`, leave request approval/rejection (`pending` / `approved` / `rejected` / `cancelled`), and verify role-based responsive sidebar/mobile drawer/cards.
7. **Phase 7 — Excel (`.xlsx`) & PDF Exports:** Implement employee & admin attendance/leave report downloads with date-range, monthly, and yearly filters.
8. **Phase 8 — Testing & Verification:** Run Vitest unit/RLS/integration tests and Playwright E2E flows covering auth, isolation, clock-in/out, holidays/Sunday/Saturday, leave approval & balances, policies, and `.xlsx`/`.pdf` exports; pass `lint`, `typecheck`, `test`, `build`.
9. **Phase 9 — Complete Firebase Removal:** Remove `firebase`, `firebase-admin`, `firebase-tools`, `@firebase/rules-unit-testing`, `src/lib/firebase/`, `firestore.rules`, `firestore.indexes.json`, `firebase.json`, `scripts/admin/*`, and update `.env.example`, `package.json`, and `package-lock.json`.
10. **Phase 10 — Documentation & Final Audit:** Update `README.md`, `docs/DEPLOY.md`, `docs/DATABASE_SCHEMA.md`, `docs/SECURITY.md`, and `docs/ARCHITECTURE.md`; grep repo for zero remaining Firebase runtime code.
