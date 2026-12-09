# Firestore schema

- Dates are ISO `YYYY-MM-DD` strings in the `Asia/Kolkata` office timezone.
- Event times are Firestore `Timestamp`s written with `serverTimestamp()`.
- TypeScript models live in `src/types/models.ts`; collection names live in `src/lib/firebase/firestore.ts` (`COLLECTIONS`).
- Firestore creates a collection when its first document is written. See [FIREBASE_SETUP.md](FIREBASE_SETUP.md) for initialising an empty database.

## Identity and roles

| Concept         | Where it lives                                                                                         | Trusted by rules?             |
| --------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------- |
| Identity        | Firebase Auth UID                                                                                      | yes                           |
| Admin authority | Custom claims `admin: true` (and `role: "super_admin"` for the super admin), set only by the Admin SDK | **yes, the only admin check** |
| Role for the UI | `users/{uid}.role`: `super_admin` \| `admin` \| `employee`                                             | no (selects the UI area)      |
| Account status  | `users/{uid}.accountStatus`: `active` \| `inactive`                                                    | yes (employee data access)    |

`super_admin` and `admin` both use the `/admin/*` area. Only the Admin SDK can create either; client code can only create `employee` profiles.

## Collections

### `users/{firebaseUid}`: profile, looked up by Auth UID at sign-in

| Field                     | Type               | Notes                                                                  |
| ------------------------- | ------------------ | ---------------------------------------------------------------------- |
| `uid`                     | string             | Must equal the document id                                             |
| `employeeId`              | string             | ≤40 chars, stored upper-case, unique (checked by the app)              |
| `name`                    | string             | 1–100 chars                                                            |
| `email`                   | string             | Lower-case                                                             |
| `role`                    | string             | `super_admin` \| `admin` \| `employee`                                 |
| `employmentType`          | string             | `Trainee` \| `Permanent`                                               |
| `joiningDate`             | string             | `YYYY-MM-DD`                                                           |
| `assignedPolicyId`        | string             | `leavePolicies` id, or `''`                                            |
| `accountStatus`           | string             | `active` \| `inactive`                                                 |
| `createdAt` / `createdBy` | Timestamp / string | Set on creation; `createdBy` is the admin's uid, or `system:bootstrap` |
| `updatedAt` / `updatedBy` | Timestamp / string | Set on each admin update                                               |

**Write access:**

- `super_admin` and `admin` profiles: Admin SDK only (`scripts/admin/bootstrap-super-admin.mjs`).
- `employee` profiles:
  - An admin (claim) may **create** one with exactly the fields above, `role == 'employee'`, `createdAt == request.time` and `createdBy == auth.uid`.
  - An admin may **update** only `name`, `employmentType`, `joiningDate`, `assignedPolicyId` and `accountStatus` (plus `updatedAt`/`updatedBy`). `role`, `uid`, `email` and `employeeId` are immutable.
  - No one can delete a profile.

**Read access:** the user, or an admin.

### `registrationRequests/{uid}`

Fields: `uid`, `name`, `email`, `status` (`pending` → `approved`), `createdAt`.

- Created by the signed-in user only: `status` must be `pending`, the email must match their Auth token, and no other keys are allowed.
- Admins may read, update and delete. Approving a request creates the matching `users/{uid}` profile.
- In-app employee creation also files one (as the new account) so a failed profile write can be retried.

### `attendance/{uid}_{YYYY-MM-DD}`

Fields: `employeeUid`, `employeeId`, `attendanceDate`, `clockInAt`, `clockOutAt?`, `status` (`Present`|`Late` on create), `isLate`, `lateMinutes`, `workingMinutes`, `createdAt`, `updatedAt`.

- Writes: an active employee creates their own record at clock-in, then updates it once at clock-out (`clockOutAt`, `workingMinutes`, `updatedAt`).
- Reads: the owner (if active), or an admin.

### `leaveRecords/{autoId}`: leave requests

Fields: `employeeUid`, `startDate`, `endDate`, `leaveType` (`Full Day`|`Half Day`|`Multiple Days`), `duration` (0.5–366 days), `reason` (≤300 chars), `status` (`recorded`), `createdAt`.

- Leave is **recorded directly, with no approval workflow**. This collection is TeamAttend's "leave requests" store.
- Writes: an active employee creates their own records. Nobody can update or delete them from the client.

### `leavePolicies/{policyId}`

Fields: `name`, `employmentType`, `monthlyLeaveCredit` (days, half-day steps), `allowedLateCount`, `lateDeduction` (days per excess late), `carryForwardEnabled`, `maximumCarryForward?` (days; omitted means no cap), `effectiveFrom`, `effectiveUntil?`, `status`, `updatedAt`.

- Seeded by `npm run admin:seed` with `trainee-default` and `permanent-default`.
- Readable by any signed-in user. Writes: Admin SDK only.

### `officeSettings/active`

Fields: `timezone` (`Asia/Kolkata`), `lateAfter` (`HH:mm`, `10:15`), `updatedAt`. Further keys may be added.

- Seeded by `npm run admin:seed`. Readable by any signed-in user. Writes: Admin SDK only.
- The web client currently uses the same default constants (`src/lib/constants`) for clock-in.

### `holidays/{id}`

Fields: `name`, `date` (`YYYY-MM-DD`), `type?`.

- Seeded from `seed-config.json`; empty by default. Readable by any signed-in user. Writes: Admin SDK only.

### `auditLogs/{autoId}`

Fields: `action`, `actorUid`, `targetEmployeeUid?`, `before?`, `after?`, `timestamp`.

- Append-only, written by the Admin SDK scripts or by an admin as themselves (`actorUid == auth.uid`, `timestamp == request.time`).
- Readable by admins. Never updated or deleted.

| `action`                                    | Written by                       |
| ------------------------------------------- | -------------------------------- |
| `super_admin.bootstrap`                     | Bootstrap script                 |
| `config.seed`                               | Seed script                      |
| `employee.create`                           | Admin → Employees → Add employee |
| `employee.approve_request`                  | Admin → Employees → Approve      |
| `employee.activate` / `employee.deactivate` | Admin → Employees                |

### `leaveTransactions/{id}`, `monthlySummaries/{uid}_{YYYY-MM}`

Reserved for the monthly leave ledger (output of `services/leave/leaveCalculation.ts`). Written by trusted code only; readable by the owner (if active) or an admin. Nothing writes them yet.

## Relationships

```
Auth user (uid) ── users/{uid} ─┬─< attendance        (employeeUid; id = uid_date)
                                ├─< leaveRecords      (employeeUid)
                                ├─< leaveTransactions (employeeUid)
                                ├─< monthlySummaries  (employeeUid; id = uid_YYYY-MM)
                                ├── leavePolicies/{assignedPolicyId}
                                └── registrationRequests/{uid}
auditLogs.targetEmployeeUid → users/{uid}
```

## Queries and indexes

| Query (client)                                                                | Index                                           |
| ----------------------------------------------------------------------------- | ----------------------------------------------- |
| `attendance` where `employeeUid ==` and `attendanceDate` between month bounds | Composite `employeeUid ASC, attendanceDate ASC` |
| `attendance` where `attendanceDate` between bounds (admin)                    | Single-field (automatic)                        |
| `leaveRecords` where `employeeUid ==` / `startDate <= today`                  | Single-field (automatic)                        |
| `registrationRequests` where `status == 'pending'`                            | Single-field (automatic)                        |
| `holidays` where `date` between month bounds                                  | Single-field (automatic)                        |
| `users` where `role == 'super_admin'` (bootstrap script, Admin SDK)           | Single-field (automatic)                        |

`firestore.indexes.json` also declares `attendance(attendanceDate, status)` and `leaveRecords(employeeUid, startDate DESC)`.
