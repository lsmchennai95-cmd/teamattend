# TeamAttend schema: current state and v2 target

Phase 1 of the v2 upgrade (branch `upgrade/teamattend-v2`), written 2026-12-10.

**Source of the "current" columns.** Field usage comes from the code: `src/types/models.ts`, every Firestore write in `src/features/**/services`, `scripts/admin/*.mjs`, `scripts/admin/seed-config.json` and `firestore.rules`. Production data was **not** read, under the brief's rule 2. Production documents may hold fields the code never wrote; the migration scripts in Phase 2 and 3 report anything unexpected in dry-run mode before they change anything.

**Naming rule.** The brief says the existing code wins for naming. Where the brief's target model uses a different name for an existing field, v2 keeps the existing name. The mapping table at the end lists every case.

---

## 1. Current collections and field usage

### `users/{uid}`

| Field                    | Type                                   | Written by                                              | Notes                                                                                |
| ------------------------ | -------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `uid`                    | string                                 | admin UI, bootstrap script                              | equals doc id (rule-enforced)                                                        |
| `employeeId`             | string                                 | admin UI (typed by hand, upper-cased), bootstrap        | ≤40 chars. Uniqueness is checked by the app only, not by the rules. No fixed format. |
| `name`                   | string                                 | admin UI, bootstrap                                     | 1–100 chars                                                                          |
| `email`                  | string                                 | admin UI, bootstrap                                     | lower-case                                                                           |
| `role`                   | `super_admin` \| `admin` \| `employee` | admin UI (always `employee`), bootstrap (`super_admin`) | **Display/UI-area only.** Rules never trust it for privilege.                        |
| `employmentType`         | `Trainee` \| `Permanent`               | admin UI                                                |                                                                                      |
| `joiningDate`            | `YYYY-MM-DD`                           | admin UI                                                |                                                                                      |
| `assignedPolicyId`       | string (`''` allowed)                  | admin UI                                                | single policy, no effective date                                                     |
| `accountStatus`          | `active` \| `inactive`                 | admin UI, bootstrap                                     | gates every employee data read in the rules                                          |
| `createdAt`, `createdBy` | Timestamp, string                      | admin UI, bootstrap                                     | `createdBy` may be `system:bootstrap`                                                |
| `updatedAt`, `updatedBy` | Timestamp, string                      | admin UI (status toggle)                                |                                                                                      |

### `registrationRequests/{uid}`

`uid`, `name`, `email`, `status` (`pending` → `approved`; type also allows `rejected`), `createdAt`. Created by the account itself (self sign-up, or the secondary provisioning app). Admins read, update and delete.

### `attendance/{uid}_{YYYY-MM-DD}`

| Field                    | Type                | Notes                                                                                                         |
| ------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------- |
| `employeeUid`            | string              | owner                                                                                                         |
| `employeeId`             | string              | copied from the profile at clock-in                                                                           |
| `attendanceDate`         | `YYYY-MM-DD`        | **chosen by the client**; the rule ties it to the doc id but not to today                                     |
| `clockInAt`              | Timestamp           | `== request.time` (rule-enforced)                                                                             |
| `clockOutAt`             | Timestamp, optional | `== request.time` on the single allowed update                                                                |
| `status`                 | `Present` \| `Late` | **client-computed** at clock-in                                                                               |
| `isLate`, `lateMinutes`  | bool, int           | **client-computed** from the device clock against a fixed `10:15`; `lateMinutes` counts from 10:15, not 10:00 |
| `workingMinutes`         | int                 | `0` at clock-in; **client-computed** at clock-out; no break deduction                                         |
| `createdAt`, `updatedAt` | Timestamp           |                                                                                                               |

### `leaveRecords/{autoId}`

`employeeUid`, `startDate`, `endDate`, `leaveType` (`Full Day` \| `Half Day` \| `Multiple Days`), `duration` (client-computed: calendar days, **Sundays included**), `reason` (≤300 chars, client-trimmed), `status` (`recorded`), `createdAt`. Created by the employee for themselves. No updates or deletes.

### `leavePolicies/{policyId}`

Seeded ids `trainee-default` and `permanent-default`. Fields: `name`, `employmentType`, `monthlyLeaveCredit`, `allowedLateCount`, `lateDeduction`, `carryForwardEnabled`, `maximumCarryForward?`, `effectiveFrom`, `effectiveUntil?`, `status`, `updatedAt`. Admin SDK writes only.

### `officeSettings/active`

`timezone` (`Asia/Kolkata`), `lateAfter` (`10:15`), `updatedAt`. The web client **does not read it**; it uses the constants in `src/lib/constants`.

### `holidays/{id}`

`name`, `date`, `type?`. Free-form ids. Seed file contains none. Admin SDK writes only.

### `auditLogs/{autoId}`

`action` (≤60 chars), `actorUid`, `targetEmployeeUid?`, `before?`, `after?`, `timestamp`. Actions in use: `super_admin.bootstrap`, `config.seed`, `employee.create`, `employee.approve_request`, `employee.activate`, `employee.deactivate`.

### `leaveTransactions`, `monthlySummaries`

Declared in the rules (owner or admin read, no client writes). **Nothing writes them.**

### Custom claims (Firebase Auth)

`admin: true` on every administrator; `role: 'super_admin'` additionally on the Super Admin. Set only by `scripts/admin/bootstrap-super-admin.mjs`. There is no script for promoting a regular admin and no permission list.

### Indexes (`firestore.indexes.json`)

- `attendance(employeeUid ASC, attendanceDate ASC)`
- `attendance(attendanceDate ASC, status ASC)`
- `leaveRecords(employeeUid ASC, startDate DESC)`

---

## 2. v2 target, expressed in existing names

New fields are optional. Legacy documents keep loading: one normalisation module (`src/lib/normalize.ts`, Phase 2) fills defaults on read.

### `users/{uid}`: extended

All current fields kept. Added (optional):

| Field                    | Type                                    | Default for legacy docs                                                                                                                                 |
| ------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leavePolicyAssignments` | `{policyId, version?, effectiveFrom}[]` | `[{policyId: assignedPolicyId, effectiveFrom: joiningDate}]` when `assignedPolicyId` is set; otherwise the active policy whose `employmentType` matches |
| `department`             | string                                  | absent                                                                                                                                                  |

`assignedPolicyId` stays and mirrors the latest assignment, so older code paths keep working. Employees can write none of `role`, `employmentType`, `employeeId`, `accountStatus`, `leavePolicyAssignments`.

**Employee ID.** New employees get `TA-0001`, `TA-0002`… allocated from `counters/employeeId` inside the same batch as the profile. Existing hand-typed IDs are left as they are. The rules check that a new profile's ID is the counter's next value. That makes new IDs unique without an extra index collection.

### Custom claims: extended, names kept

| Claim                 | Meaning                                                               |
| --------------------- | --------------------------------------------------------------------- |
| `admin: true`         | any administrator (unchanged; still the base admin check)             |
| `role: 'super_admin'` | Super Admin (unchanged)                                               |
| `role: 'admin'`       | regular admin (new; written by the new `set-role` script for clarity) |
| `perms: string[]`     | optional, admins only; `'policies'` = may edit leave policies         |

The brief's `role: superAdmin` claim maps to the existing `role: 'super_admin'`. The existing name is kept so the bootstrap script, existing tokens and existing rules tests stay valid.

### `officeSettings/active`: extended (existing doc id kept, not `main`)

| Field                        | Type                                                                                  | Default                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `timezone`                   | string                                                                                | `Asia/Kolkata` (fixed; the app does not support other zones)                                                      |
| `schedule`                   | map keyed `0`–`6` (0 = Sunday) of `{working, start, end, breakMinutes, graceMinutes}` | Mon–Fri `{true,'10:00','19:00',60,15}`, Sat `{true,'10:00','15:00',0,15}`, Sun `{false}`                          |
| `halfDayMaxHours`            | number \| null                                                                        | `4` (null disables Half Day)                                                                                      |
| `breakDeductAfterHours`      | number                                                                                | `5`                                                                                                               |
| `employeesCanRecordOwnLeave` | bool                                                                                  | `true` (owner decision 2026-12-10: keeps the employee "Record leave" page working; a Super Admin can turn it off) |
| `prorateFirstMonth`          | bool                                                                                  | `false`                                                                                                           |
| `lastClosedMonth`            | `YYYY-MM` \| null                                                                     | null                                                                                                              |
| `lateAfter`                  | `HH:mm`                                                                               | **legacy**. Read only if `schedule` is absent: grace = `lateAfter − start`.                                       |
| `updatedBy`, `updatedAt`     | string, Timestamp                                                                     |                                                                                                                   |

### `holidays/{YYYY-MM-DD}`

New holidays use the date as the doc id (rule-enforced on create), which prevents duplicates. Fields: `date`, `name`, `type?`, `active?` (default `true`). Legacy holidays with other ids still load, because every read queries by the `date` field.

### `attendance/{uid}_{YYYY-MM-DD}`: raw facts only for new writes

New clock-ins write exactly `employeeUid`, `employeeId`, `attendanceDate`, `clockInAt`, `createdAt`. Clock-out writes `clockOutAt` and `updatedAt`. Corrections append to `corrections[]` (`{at, by, reason, before, after}`) and may change `clockInAt` and `clockOutAt`.

Legacy `status`, `isLate`, `lateMinutes` and `workingMinutes` are **ignored on read**. Everything is recomputed by `src/lib/attendanceRules.ts` from the raw times, the office settings, holidays and leave days. They are not deleted.

### `leaveRecords/{autoId}`: extended

Kept: `employeeUid`, `startDate`, `endDate`, `leaveType`, `duration`, `reason`, `status`, `createdAt`. Added: `dates` (the exact leave days, `YYYY-MM-DD` ascending, 1–27 entries; optional on legacy records, which the normaliser expands from the range and the migration fills in), `session?` (`am` \| `pm`, half day only), `createdBy`, `cancelReason?`, `updatedAt?`, `updatedBy?`, `lastAuditId?`. Status adds `cancelled`, used when an admin corrects a record: the original is cancelled with a reason, its calendar days are released and its charge reversed; a replacement is recorded separately. `duration` counts working days (brief section 6): number of `dates`, or 0.5 for a half day. One entry spans at most 31 calendar days.

### `leaveCalendars/{uid}`: new (Phase 3, replaces the Phase 2 `leaveDays` markers)

`employeeUid`, `days` (map `YYYY-MM-DD` → recordId), `lastRecordId`. Written in the same batch as each leave record (adds exactly its `dates`) and each admin cancellation (removes exactly its `dates`). A day already in the map can never be changed, so duplicate and overlapping leave is impossible. One document per employee (about 300 entries a year) keeps the rules lookups constant; `days` is excluded from indexing (`firestore.indexes.json` field override). The Phase 2 `leaveDays` collection was never deployed and is gone.

### `leavePolicies/{policyId}`: header kept, versions added

The existing flat fields stay on the header. Legacy readers keep working, and the normaliser treats them as the implicit `v1` when no versions exist. The header adds `latestVersion?` (id of the newest version, which may be future-dated) and `createdBy?`.

`leavePolicies/{policyId}/versions/v{n}` (new, **immutable**) uses the existing field names: `monthlyLeaveCredit`, `allowedLateCount`, `lateDeduction`, `carryForwardEnabled`, `maximumCarryForward?`, plus `excludeHolidaysFromLeave` (default `true`), `effectiveFrom` (first of a month, never inside a closed month), `createdBy`, `createdAt`. `scripts/admin/migrate-v2.mjs` (dry-run by default) materialises `v1` from each header and sets `latestVersion`.

### `leaveTransactions/{id}`: first real writer (append-only)

`employeeUid`, `month` (`YYYY-MM`), `type` (`accrual` \| `leave_used` \| `late_deduction` \| `adjustment` \| `reversal`), `amount` (signed days, half-day steps), `policyId`, `version`, `refId?`, `reason?`, `createdBy`, `createdAt`. Deterministic ids where idempotency matters: `{uid}_{YYYY-MM}_accrual`, `{uid}_{YYYY-MM}_late`, `{recordId}_used`, `{recordId}_reversal`. Adjustments use auto ids and a mandatory reason.

### `monthlySummaries/{uid}_{YYYY-MM}`: first real writer

`employeeUid`, `month`, `present`, `late`, `absent`, `halfDay`, `leaveUsed`, `lateDeduction`, `accrual`, `openingBalance`, `closingBalance`, `policyId`, `version`, `closedAt`, `closedBy`. Create only.

### `auditLogs/{autoId}`: extended

Kept: `action`, `actorUid`, `targetEmployeeUid`, `before`, `after`, `timestamp`. Added: `reason?`. Create only, never updated or deleted.

### `counters/employeeId`: new

`next` (int): the number the next generated id takes. Moves by exactly +1, in the same transaction as the profile that uses it. The migration creates it at `max(existing TA-n) + 1` when profiles already use that format.

---

## 3. Brief name → kept name

| Brief target                                                                                | v2 uses (existing)                                                                                          |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `users.active` (bool)                                                                       | `users.accountStatus == 'active'`                                                                           |
| `users.role` `superAdmin`                                                                   | `super_admin`                                                                                               |
| `employmentType` `trainee` / `permanent`                                                    | `Trainee` / `Permanent`                                                                                     |
| claim `role: superAdmin` / `admin`                                                          | `admin: true` + `role: 'super_admin'` / `'admin'`                                                           |
| `officeSettings/main`                                                                       | `officeSettings/active`                                                                                     |
| `attendance.uid` / `dateKey` / `clockIn` / `clockOut`                                       | `employeeUid` / `attendanceDate` / `clockInAt` / `clockOutAt`                                               |
| `leaveRecords.uid` / `type` (`full`, `half`, `multi`) / `days`                              | `employeeUid` / `leaveType` (`Full Day`, `Half Day`, `Multiple Days`) / `duration`                          |
| version `monthlyEntitlement` / `freeLates` / `lateDeductionDays` / `carryForward{mode,cap}` | `monthlyLeaveCredit` / `allowedLateCount` / `lateDeduction` / `carryForwardEnabled` + `maximumCarryForward` |
| `leaveCalendars` id, `leaveTransactions.uid`, `monthlySummaries` uid                        | `employeeUid`                                                                                               |
| `auditLogs.targetUid` / `createdAt`                                                         | `targetEmployeeUid` / `timestamp`                                                                           |
