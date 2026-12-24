export type Role = 'super_admin' | 'admin' | 'employee';
export type EmploymentType = 'Trainee' | 'Permanent';
export type AccountStatus = 'active' | 'inactive';

export type TimestampValue = string | Date | { toDate(): Date };

export interface UserProfile {
  uid: string;
  /** Database row UUID in `public.employees` (equals `uid` in legacy Firebase test fixtures). */
  employeeRecordId?: string;
  employeeId: string;
  name: string;
  email: string;
  role: Role;
  perms?: string[];
  employmentType: EmploymentType;
  joiningDate: string;
  assignedPolicyId: string;
  accountStatus: AccountStatus;
  leavePolicyAssignments?: { policyId: string; effectiveFrom: string }[];
  department?: string;
  locationId?: string;
  createdAt?: TimestampValue;
  createdBy?: string;
  updatedAt?: TimestampValue;
  updatedBy?: string;
}

export interface RegistrationRequest {
  uid: string;
  id?: string;
  name: string;
  email: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt?: TimestampValue;
}

export type AttendanceStatus =
  | 'Present'
  | 'Late'
  | 'Half Day'
  | 'Absent'
  | 'On Leave'
  | 'Holiday'
  | 'Incomplete'
  | 'In Progress'
  | 'Needs review';

export interface AttendanceCorrection {
  at: TimestampValue;
  by: string;
  reason: string;
  before: { clockInAt: TimestampValue | null; clockOutAt: TimestampValue | null };
  after: { clockInAt: TimestampValue | null; clockOutAt: TimestampValue | null };
}

export type CheckOutSource = 'manual' | 'auto' | 'admin';

export interface Attendance {
  employeeUid: string;
  employeeId?: string;
  attendanceDate: string;
  clockInAt?: TimestampValue;
  clockOutAt?: TimestampValue | null;
  checkOutSource?: CheckOutSource;
  autoCheckedOut?: boolean;
  checkInEdited?: boolean;
  checkInOriginal?: TimestampValue | null;
  checkOutEdited?: boolean;
  checkOutOriginal?: TimestampValue | null;
  status: AttendanceStatus;
  isLate: boolean;
  lateMinutes: number;
  workingMinutes: number;
  corrections?: AttendanceCorrection[];
  lastAuditId?: string;
  createdAt?: TimestampValue;
  updatedAt?: TimestampValue;
  updatedBy?: string;
}

export interface LeavePolicy {
  name: string;
  employmentType: EmploymentType;
  monthlyLeaveCredit: number;
  allowedLateCount: number;
  lateDeduction: number;
  carryForwardEnabled: boolean;
  maximumCarryForward?: number;
  effectiveFrom: string;
  effectiveUntil?: string;
  status: 'active' | 'inactive';
}

export interface LeaveTypeOption {
  id: string;
  code: string;
  name: string;
  description: string;
  countsTowardBalance: boolean;
  allowHalfDay: boolean;
  isActive: boolean;
}

export type LeaveType = 'Full Day' | 'Half Day' | 'Multiple Days';

export type LeaveRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'recorded';

export interface LeaveRequestDayDetail {
  date: string;
  portion: number;
  isLop: boolean;
}

export interface LeaveRecord {
  employeeUid: string;
  startDate: string;
  endDate: string;
  leaveType: LeaveType;
  leaveTypeId?: string;
  leaveTypeName?: string;
  duration: number;
  paidDays?: number;
  lopDays?: number;
  reason: string;
  status: LeaveRequestStatus;
  session?: 'am' | 'pm';
  dates?: string[];
  dayDetails?: LeaveRequestDayDetail[];
  reviewedBy?: string | null;
  reviewedAt?: TimestampValue | null;
  reviewNote?: string | null;
  createdBy?: string;
  createdAt?: TimestampValue;
  cancelReason?: string;
  cancelledAt?: TimestampValue | null;
  cancelledBy?: string | null;
  updatedAt?: TimestampValue;
  updatedBy?: string;
  lastAuditId?: string;
}

export type DerivedChargeKind =
  | 'sunday_sandwich'
  | 'holiday_sandwich'
  | 'late_penalty'
  | 'auto_half_day'
  | 'absent_leave';

export interface DerivedLeaveDay {
  id: string;
  employeeId: string;
  employeeUid?: string;
  policyVersionId: string | null;
  chargeDate: string;
  chargeKind: DerivedChargeKind;
  portion: number;
  paidPortion: number;
  lopPortion: number;
  isLop: boolean;
  sourceRequestIds: string[];
  sourceAttendanceIds: string[];
  reasonCode: string;
  reasonText: string;
  monthKey: string;
  status: 'active' | 'reversed';
  reversedAt?: TimestampValue | null;
  reversedReason?: string | null;
  createdAt?: TimestampValue;
}

export interface EmployeeLeaveBalanceRpcResult {
  employeeId: string;
  isTraineePolicy: boolean;
  policyId: string | null;
  policyName: string | null;
  monthlyCredit: number;
  joinedDate: string;
  asOfDate: string;
  calendarYear: number;
  completedMonths: number | null;
  earned: number;
  approvedUsed: number;
  pendingUsed: number;
  used: number;
  lopUsed: number;
  available: number;
  nextCreditDate: string | null;
  daysUntilNextCredit: number | null;
}

export interface LeavePolicyPreviewDay {
  date: string;
  kind: 'requested';
  portion: number;
  paidPortion: number;
  lopPortion: number;
  isLop: boolean;
}

export interface LeavePolicyPreviewSunday {
  date: string;
  portion: number;
  paidPortion: number;
  lopPortion: number;
  isLop: boolean;
  alreadyCharged: boolean;
  policyVersionId: string | null;
  reasonCode: string;
  reasonText: string;
  existingDerivedId: string | null;
  existingSourceIds: string[];
}

export interface LeavePolicyPreview {
  employeeId: string;
  leaveTypeId: string;
  leaveTypeCode: string;
  countsTowardBalance: boolean;
  requestedDays: number;
  additionalSundayDays: number;
  additionalHolidayDays?: number;
  totalDays: number;
  availableBefore: number;
  paidDays: number;
  requestedPaidDays: number;
  derivedPaidDays: number;
  lopDays: number;
  requestedLopDays: number;
  derivedLopDays: number;
  balanceAfter: number;
  hasSandwich: boolean;
  hasConflict: boolean;
  conflictMessage: string | null;
  conflictKind: 'CHECKIN_ALREADY_RECORDED' | 'DATE_CONFLICT' | null;
  policyVersionLabel: string;
  policyEffectiveFrom: string;
  days: LeavePolicyPreviewDay[];
  sundays: LeavePolicyPreviewSunday[];
  holidays?: LeavePolicyPreviewSunday[];
}

export interface LeaveCalendar {
  employeeUid: string;
  days: Record<string, string>;
  lastRecordId: string;
}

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
  createdAt?: TimestampValue;
}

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
  closedAt?: TimestampValue;
}

export type HolidayCategory = 'national' | 'state' | 'religious' | 'optional' | 'company';
export type HolidayApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface Holiday {
  name: string;
  nameTa?: string;
  date: string;
  type?: string;
  category?: HolidayCategory;
  state?: string;
  description?: string;
  sourceNotification?: string;
  year?: number;
  isOptional?: boolean;
  needsVerification?: boolean;
  approvalStatus?: HolidayApprovalStatus;
  applicableLocations?: string[];
  theme?: 'diwali' | 'christmas' | null;
  active?: boolean;
  updatedBy?: string;
  updatedAt?: TimestampValue;
}

export interface OfficeLocation {
  id: string;
  code: string;
  name: string;
  state: string;
  officeType?: 'normal' | 'bank';
  isActive: boolean;
  updatedAt?: TimestampValue;
}

export interface TamilCalendarDay {
  date: string;
  tamilMonth: string;
  tamilMonthTa: string;
  tamilDay: number;
  tamilYearName?: string | null;
  tithi?: string | null;
  source?: string;
  approvalStatus?: HolidayApprovalStatus;
  active?: boolean;
}

export interface AuditLog {
  action: string;
  actorUid?: string;
  targetEmployeeUid?: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
  timestamp?: TimestampValue;
}

export type NotificationKind =
  | 'leave_applied'
  | 'leave_cancelled'
  | 'auto_half_day'
  | 'auto_absent_leave';

export interface AppNotification {
  id: string;
  recipientUserId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  leaveRequestId?: string | null;
  actorEmployeeId?: string | null;
  derivedLeaveDayId?: string | null;
  isRead: boolean;
  readAt?: TimestampValue | null;
  createdAt: TimestampValue;
}

export type OfficeSettings = Record<string, unknown>;
