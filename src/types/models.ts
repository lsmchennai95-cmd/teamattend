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

export type AttendanceStatus = 'Present' | 'Late' | 'Half Day' | 'Absent' | 'On Leave' | 'Holiday' | 'Incomplete';

/** `attendance/{uid}_{YYYY-MM-DD}` */
export interface Attendance {
  employeeUid: string;
  employeeId?: string;
  attendanceDate: string;
  clockInAt?: Timestamp;
  clockOutAt?: Timestamp;
  status: AttendanceStatus;
  isLate: boolean;
  lateMinutes: number;
  workingMinutes: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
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
  status: 'recorded';
  createdAt?: Timestamp;
}

/** `holidays/{id}` */
export interface Holiday {
  name: string;
  date: string;
  type?: string;
}

/** `auditLogs/{id}` — append-only; written by Admin SDK scripts or by an admin as themselves. */
export interface AuditLog {
  action: string;
  actorUid?: string;
  targetEmployeeUid?: string;
  before?: unknown;
  after?: unknown;
  timestamp?: Timestamp;
}

/** `officeSettings/{id}` — free-form until a trusted settings writer exists. */
export type OfficeSettings = Record<string, unknown>;
