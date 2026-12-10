import type { Timestamp } from 'firebase/firestore';

/** super_admin and admin both use the admin area; authority comes from the `admin` custom claim. */
export type Role = 'super_admin' | 'admin' | 'employee';
export type EmploymentType = 'Trainee' | 'Permanent';
export type AccountStatus = 'active' | 'inactive';

/**
 * `users/{firebaseUid}`. Admin/super_admin profiles: Admin SDK only (scripts/admin).
 * Employee profiles: created/updated by an admin under firestore.rules validation.
 */
export interface UserProfile {
  uid: string;
  employeeId: string;
  name: string;
  email: string;
  role: Role;
  employmentType: EmploymentType;
  joiningDate: string;
  assignedPolicyId: string;
  accountStatus: AccountStatus;
  /** v2: policy history. Legacy profiles get `[{assignedPolicyId, joiningDate}]` from normalizeProfile(). */
  leavePolicyAssignments?: { policyId: string; effectiveFrom: string }[];
  department?: string;
  createdAt?: Timestamp;
  createdBy?: string;
  updatedAt?: Timestamp;
  updatedBy?: string;
}

/** `registrationRequests/{uid}` — created by the signed-up user, reviewed by an admin. */
export interface RegistrationRequest {
  uid: string;
  name: string;
  email: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt?: Timestamp;
}

export type AttendanceStatus =
  'Present' | 'Late' | 'Half Day' | 'Absent' | 'On Leave' | 'Holiday' | 'Incomplete' | 'In Progress';

export interface AttendanceCorrection {
  at: Timestamp;
  by: string;
  reason: string;
  before: { clockInAt: Timestamp | null; clockOutAt: Timestamp | null };
  after: { clockInAt: Timestamp | null; clockOutAt: Timestamp | null };
}

/**
 * `attendance/{uid}_{YYYY-MM-DD}`. Stored facts: employeeUid, employeeId, attendanceDate, clockInAt, clockOutAt.
 * `status`, `isLate`, `lateMinutes` and `workingMinutes` are DERIVED: attendanceView() (src/lib/normalize.ts)
 * recomputes them on read. v2 writes never store them; legacy documents may, and those values are ignored.
 */
export interface Attendance {
  employeeUid: string;
  employeeId?: string;
  attendanceDate: string;
  clockInAt?: Timestamp;
  clockOutAt?: Timestamp | null;
  status: AttendanceStatus;
  isLate: boolean;
  lateMinutes: number;
  workingMinutes: number;
  corrections?: AttendanceCorrection[];
  lastAuditId?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  updatedBy?: string;
}

/** `leavePolicies/{policyId}` */
export interface LeavePolicy {
  name: string;
  employmentType: EmploymentType;
  monthlyLeaveCredit: number;
  allowedLateCount: number;
  lateDeduction: number;
  carryForwardEnabled: boolean;
  /** Days; omitted = no cap. */
  maximumCarryForward?: number;
  effectiveFrom: string;
  effectiveUntil?: string;
  status: 'active' | 'inactive';
}

export type LeaveType = 'Full Day' | 'Half Day' | 'Multiple Days';

/** `leaveRecords/{leaveId}` */
export interface LeaveRecord {
  employeeUid: string;
  startDate: string;
  endDate: string;
  leaveType: LeaveType;
  duration: number;
  reason: string;
  /** `cancelled` = withdrawn by an admin correction; its calendar days are released. */
  status: 'recorded' | 'cancelled';
  /** Half day only. */
  session?: 'am' | 'pm';
  /** v2: the exact leave days (YYYY-MM-DD, ascending). Legacy records without it are expanded on read. */
  dates?: string[];
  createdBy?: string;
  createdAt?: Timestamp;
  cancelReason?: string;
  updatedAt?: Timestamp;
  updatedBy?: string;
  lastAuditId?: string;
}

/**
 * `leaveCalendars/{uid}`: every leave day of one employee, date → recordId. A day can be added only once,
 * which makes duplicate or overlapping leave impossible (firestore.rules).
 */
export interface LeaveCalendar {
  employeeUid: string;
  days: Record<string, string>;
  /** The record whose change was written last (the rules use it to check that change). */
  lastRecordId: string;
}

/** `leaveTransactions/{id}`: append-only ledger. The balance is the sum of `amount`. */
export interface LedgerTransaction {
  employeeUid: string;
  month: string;
  type: 'accrual' | 'leave_used' | 'late_deduction' | 'adjustment' | 'reversal';
  amount: number;
  policyId?: string;
  version?: string;
  refId?: string;
  reason?: string;
  createdBy: string;
  createdAt?: Timestamp;
}

/** `monthlySummaries/{uid}_{YYYY-MM}`: written once at month close. */
export interface MonthlySummary {
  employeeUid: string;
  month: string;
  present: number;
  late: number;
  absent: number;
  halfDay: number;
  leaveUsed: number;
  lateDeduction: number;
  accrual: number;
  openingBalance: number;
  closingBalance: number;
  policyId: string;
  version: string;
  closedBy: string;
  closedAt?: Timestamp;
}

/** `holidays/{id}` */
export interface Holiday {
  name: string;
  date: string;
  type?: string;
  /** Missing on legacy docs = active. */
  active?: boolean;
  updatedBy?: string;
  updatedAt?: Timestamp;
}

/** `auditLogs/{id}` — append-only; written by Admin SDK scripts or by an admin as themselves. */
export interface AuditLog {
  action: string;
  actorUid?: string;
  targetEmployeeUid?: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
  timestamp?: Timestamp;
}

/** `officeSettings/{id}` — free-form until a trusted settings writer exists. */
export type OfficeSettings = Record<string, unknown>;
