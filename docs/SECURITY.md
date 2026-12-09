# Security model

## Authentication

- Firebase Authentication with email and password. The "Remember me" checkbox chooses local persistence (default) or session persistence.
- Sign-up (`/register`) creates an Auth account and a `registrationRequests/{uid}` document with `status: 'pending'`, then signs the user out. **It grants no access.**

## Authorization

- **Firestore Security Rules (`firestore.rules`) are the enforcement point.** UI guards (`RequireRole`) and hidden navigation items are conveniences, not security.
- Admin rights come from the Auth **custom claim `admin == true`**. The `users/{uid}.role` field selects which UI is shown. Both must be set for an administrator. The UI explains when the claim is missing.
- Employee access requires `users/{uid}.accountStatus == 'active'`. Inactive users are blocked by the rules and by the UI.
- Rules summary:
  - Default deny for everything.
  - Users can never write `users`, policies, settings, holidays, leave transactions, monthly summaries or audit logs.
  - Employees can create their own attendance (deterministic id `uid_date`, server timestamps, exact key set) and update it once to clock out. They can create leave records with a constrained shape.
  - Nobody can delete attendance or leave records from the client.

## Admin provisioning

- **Super admin:** created only by `scripts/admin/bootstrap-super-admin.mjs`, which uses the Firebase Admin SDK with a service-account key kept outside the repository.
  - It sets custom claims `{admin: true, role: "super_admin"}` and writes `users/{uid}` with `role: "super_admin"` and `accountStatus: "active"`.
  - It refuses to create a second super admin and never sets passwords; new accounts get a one-time password-setup link.
  - Exact steps: [FIREBASE_SETUP.md](FIREBASE_SETUP.md#6-admin-sdk-credentials-trusted-machine-only).
  - Before touching a live project, the script requires `--yes`, refuses `demo-*` project ids, and refuses a key file located inside the repo.
- **Other administrators:** promote with Admin SDK code in the same way (claims plus profile). The browser can never create or promote an admin, because the rules only allow `role == 'employee'` profile writes.
- **Employees** (Admin → Employees, Spark-compatible, no Cloud Functions):
  1. The browser creates the Auth account on a separate in-memory Firebase app instance, so the admin stays signed in. The password is random and never shown.
  2. As that new account, it files a pending `registrationRequests/{uid}`, then emails a "set your password" link and signs the new account out.
  3. In one batch, the admin writes the `users/{uid}` profile (always `role: 'employee'`), approves the request, and appends an `auditLogs` entry. The rules validate every field.
  4. If the profile write fails, the pending request remains and can be approved later. No orphaned accounts.
- **Self-registration** (`/register`) creates only a pending request. An admin verifies the person out of band and clicks **Approve**, which creates an employee profile. Registration can never produce an admin.
- **Deactivation:** admins set `accountStatus: 'inactive'`. The rules then deny that employee's data access, and the UI blocks the workspace. The Auth account itself remains; disable it in the console if required.
- Policy, office-settings and holiday changes, attendance corrections and ledger entries remain Admin SDK only.

## Known limitations

- **Client-computed attendance values.** Lateness (`isLate`, `lateMinutes`) uses the client clock against the default 10:15 IST cutoff, and `workingMinutes` is computed on the client at clock-out. The rules enforce server timestamps and the document id but cannot verify these derived values. A modified client could misreport them. The fix is a trusted Cloud Function (Blaze) or Admin SDK job that recomputes them from `clockInAt` / `clockOutAt`.
- **Attendance date.** The client chooses the `attendanceDate` in the id. The rules tie the id to the date but don't check that it is today.
- **Leave records.** The rules don't validate `startDate`/`endDate` format, that `duration` matches the range, or the `reason` length. The client enforces these.
- **Leave balance.** Balance, late deductions and carry-forward are not computed in the browser. `services/leave/leaveCalculation.ts` implements the calculation for a trusted writer to persist into `monthlySummaries` / `leaveTransactions`.
- **Rules tests need Java.** `tests/security/firestore.rules.test.ts` and `tests/integration/adminBootstrap.test.ts` run with `npm run test:emulator`, which requires Java 11+ for the Firestore emulator.
- **Employee IDs.** Uniqueness of `employeeId` is checked by the app, not enforced by the rules.
