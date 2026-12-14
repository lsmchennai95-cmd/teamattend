import { createHash } from 'node:crypto';

/**
 * Deterministic UUIDv5-style formatter derived from a namespace + legacy key so
 * repeated ETL runs produce identical PostgreSQL primary keys without duplicates.
 */
export function deterministicUuid(namespace, key) {
  const bytes = createHash('sha256').update(`${namespace}:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const toIso = (value) => {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if (typeof value.toDate === 'function') return value.toDate().toISOString();
    if (typeof value._seconds === 'number') return new Date(value._seconds * 1000).toISOString();
    if (typeof value.__timestamp === 'string') return value.__timestamp;
  }
  return null;
};

const toMode = (leaveType) => {
  if (leaveType === 'Half Day') return 'half_day';
  if (leaveType === 'Multiple Days') return 'multiple_days';
  return 'full_day';
};

const toLeaveStatus = (status) => (status === 'cancelled' ? 'cancelled' : 'approved');

/**
 * Pure Firebase-snapshot -> PostgreSQL normalized dataset transformer.
 * Preserves all existing data, reports legacy overlapping leave days cleanly,
 * and prepares an Auth invite/reset list without transferring Firebase password hashes.
 */
export function transformFirebaseSnapshot(snapshot) {
  const report = {
    counts: {},
    overlappingLeaveRecords: [],
    warnings: [],
  };

  const authUsers = snapshot.authUsers ?? [];
  const rawUsers = snapshot.users ?? [];
  const rawPolicies = snapshot.leavePolicies ?? [];
  const rawHolidays = snapshot.holidays ?? [];
  const rawAttendance = snapshot.attendance ?? [];
  const rawLeave = snapshot.leaveRecords ?? [];
  const rawLedger = snapshot.leaveTransactions ?? [];
  const rawSummaries = snapshot.monthlySummaries ?? [];
  const rawAudit = snapshot.auditLogs ?? [];
  const rawRequests = snapshot.registrationRequests ?? [];

  const profileIdByUid = new Map();
  const employeeIdByUid = new Map();
  const policyIdByLegacyId = new Map();
  const policyVersionIdByKey = new Map();

  const authInviteManifest = authUsers.map((u) => ({
    legacyFirebaseUid: u.uid,
    email: String(u.email ?? '').trim().toLowerCase(),
    displayName: u.displayName ?? '',
    disabled: Boolean(u.disabled),
    onboardingAction: 'send_password_reset_or_invite',
  }));

  const profiles = [];
  const employees = [];
  const userRoles = [];
  const employeePolicyAssignments = [];

  for (const p of rawPolicies) {
    const id = deterministicUuid('policy', p.id);
    policyIdByLegacyId.set(p.id, id);
  }

  for (const u of rawUsers) {
    const uid = u.uid || u.id;
    const profileId = deterministicUuid('profile', uid);
    const employeeId = deterministicUuid('employee', uid);
    profileIdByUid.set(uid, profileId);
    employeeIdByUid.set(uid, employeeId);

    const email = String(u.email ?? '').trim().toLowerCase();
    profiles.push({
      id: profileId,
      email,
      full_name: String(u.name ?? email).trim() || 'Employee',
      legacy_firebase_uid: uid,
      created_at: toIso(u.createdAt) ?? new Date().toISOString(),
    });

    const assignedPolicyId = u.assignedPolicyId ? (policyIdByLegacyId.get(u.assignedPolicyId) ?? null) : null;
    employees.push({
      id: employeeId,
      profile_id: profileId,
      employee_code: String(u.employeeId || `TA-MIG-${uid.slice(0, 6).toUpperCase()}`),
      employment_type: u.employmentType === 'Permanent' ? 'Permanent' : 'Trainee',
      department: u.department ?? '',
      joining_date: u.joiningDate ?? '2026-01-01',
      account_status: u.accountStatus === 'active' ? 'active' : 'inactive',
      assigned_policy_id: assignedPolicyId,
      created_at: toIso(u.createdAt) ?? new Date().toISOString(),
    });

    const role = u.role === 'super_admin' || u.role === 'admin' ? u.role : 'employee';
    const authMatch = authUsers.find((a) => a.uid === uid);
    const claims = authMatch?.customClaims ?? {};
    const perms = Array.isArray(claims.perms) ? claims.perms : [];
    userRoles.push({
      id: deterministicUuid('user_role', uid),
      user_id: profileId,
      role,
      permissions: perms,
    });

    const assignments = Array.isArray(u.leavePolicyAssignments)
      ? u.leavePolicyAssignments
      : u.assignedPolicyId
        ? [{ policyId: u.assignedPolicyId, effectiveFrom: u.joiningDate ?? '2026-01-01' }]
        : [];
    const seenDates = new Set();
    for (const a of assignments) {
      const mappedPolicy = policyIdByLegacyId.get(a.policyId);
      if (!mappedPolicy || !a.effectiveFrom || seenDates.has(a.effectiveFrom)) continue;
      seenDates.add(a.effectiveFrom);
      employeePolicyAssignments.push({
        id: deterministicUuid('policy_assignment', `${uid}:${a.effectiveFrom}`),
        employee_id: employeeId,
        policy_id: mappedPolicy,
        effective_from: a.effectiveFrom,
      });
    }
  }

  const leavePolicies = [];
  const leavePolicyVersions = [];
  for (const p of rawPolicies) {
    const policyId = policyIdByLegacyId.get(p.id);
    leavePolicies.push({
      id: policyId,
      slug: p.id,
      name: p.name ?? p.id,
      employment_type: p.employmentType === 'Permanent' ? 'Permanent' : 'Trainee',
      status: p.status === 'inactive' ? 'inactive' : 'active',
      created_at: toIso(p.createdAt) ?? new Date().toISOString(),
    });
    const versions = Array.isArray(p.versions) && p.versions.length
      ? p.versions
      : [{ id: 'v1', ...p }];
    for (const v of versions) {
      const numMatch = /(\d+)/.exec(String(v.id ?? '1'));
      const versionNumber = numMatch ? Number(numMatch[1]) : 1;
      const vid = deterministicUuid('policy_version', `${p.id}:${v.id}`);
      policyVersionIdByKey.set(`${p.id}:${v.id}`, vid);
      leavePolicyVersions.push({
        id: vid,
        policy_id: policyId,
        version_number: versionNumber,
        monthly_leave_credit: Number(v.monthlyLeaveCredit ?? 0),
        allowed_late_count: Number(v.allowedLateCount ?? 0),
        late_deduction: Number(v.lateDeduction ?? 0.5),
        carry_forward_enabled: v.carryForwardEnabled !== false,
        maximum_carry_forward: v.maximumCarryForward ?? null,
        exclude_holidays_from_leave: v.excludeHolidaysFromLeave !== false,
        effective_from: v.effectiveFrom ?? '2026-12-01',
        created_at: toIso(v.createdAt) ?? new Date().toISOString(),
      });
    }
  }

  const holidays = rawHolidays
    .filter((h) => h.date)
    .map((h) => ({
      id: deterministicUuid('holiday', h.date),
      holiday_date: h.date,
      name: h.name ?? 'Holiday',
      holiday_type: h.type ?? 'public',
      is_active: h.active !== false,
    }));

  const attendance = [];
  for (const a of rawAttendance) {
    const empId = employeeIdByUid.get(a.employeeUid);
    if (!empId || !a.attendanceDate || !a.clockInAt) {
      report.warnings.push(`Skipped incomplete attendance record ${a.id ?? `${a.employeeUid}_${a.attendanceDate}`}`);
      continue;
    }
    attendance.push({
      id: deterministicUuid('attendance', `${a.employeeUid}:${a.attendanceDate}`),
      employee_id: empId,
      attendance_date: a.attendanceDate,
      clock_in_at: toIso(a.clockInAt),
      clock_out_at: toIso(a.clockOutAt),
      working_minutes: Number(a.workingMinutes ?? 0),
      is_late: Boolean(a.isLate),
      late_minutes: Number(a.lateMinutes ?? 0),
      status: a.status ?? (a.clockOutAt ? 'Present' : 'In Progress'),
      created_at: toIso(a.createdAt) ?? toIso(a.clockInAt),
    });
  }

  const leaveRequests = [];
  const leaveRequestDays = [];
  const claimedDaySet = new Set();
  for (const l of rawLeave) {
    const empId = employeeIdByUid.get(l.employeeUid);
    if (!empId) {
      report.warnings.push(`Skipped leave record ${l.id} for unknown employee ${l.employeeUid}`);
      continue;
    }
    const reqId = deterministicUuid('leave_request', l.id);
    const status = toLeaveStatus(l.status);
    leaveRequests.push({
      id: reqId,
      employee_id: empId,
      leave_type_code: 'annual',
      start_date: l.startDate,
      end_date: l.endDate || l.startDate,
      duration_mode: toMode(l.leaveType),
      session: l.session ?? null,
      total_days: Number(l.duration ?? 1),
      reason: l.reason ?? '',
      status,
      review_note: l.cancelReason ?? null,
      created_at: toIso(l.createdAt) ?? new Date().toISOString(),
    });

    if (status === 'approved') {
      const dates = Array.isArray(l.dates) && l.dates.length ? l.dates : [l.startDate];
      for (const dateKey of dates) {
        const lockKey = `${empId}:${dateKey}`;
        if (claimedDaySet.has(lockKey)) {
          report.overlappingLeaveRecords.push({
            legacyRecordId: l.id,
            employeeUid: l.employeeUid,
            conflictDate: dateKey,
          });
          continue;
        }
        claimedDaySet.add(lockKey);
        leaveRequestDays.push({
          id: deterministicUuid('leave_day', `${l.id}:${dateKey}`),
          leave_request_id: reqId,
          employee_id: empId,
          leave_date: dateKey,
          portion: l.leaveType === 'Half Day' ? 0.5 : 1.0,
        });
      }
    }
  }

  const leaveTransactions = [];
  const balanceByEmp = new Map();
  for (const tx of rawLedger) {
    const empId = employeeIdByUid.get(tx.employeeUid);
    if (!empId) continue;
    const amt = Number(tx.amount ?? 0);
    const cur = balanceByEmp.get(empId) ?? { available_days: 0, used_days: 0 };
    cur.available_days += amt;
    if (tx.type === 'leave_used') cur.used_days += Math.abs(amt);
    if (tx.type === 'reversal') cur.used_days = Math.max(0, cur.used_days - amt);
    balanceByEmp.set(empId, cur);

    leaveTransactions.push({
      id: deterministicUuid('leave_tx', tx.id),
      employee_id: empId,
      month_key: tx.month,
      tx_type: tx.type,
      amount: amt,
      leave_request_id: tx.refId ? deterministicUuid('leave_request', tx.refId) : null,
      policy_version_id: tx.policyId && tx.version ? (policyVersionIdByKey.get(`${tx.policyId}:${tx.version}`) ?? null) : null,
      reason: tx.reason ?? null,
      idempotency_key: `mig_${tx.id}`,
      created_at: toIso(tx.createdAt) ?? new Date().toISOString(),
    });
  }

  const employeeLeaveBalances = employees.map((e) => ({
    employee_id: e.id,
    available_days: balanceByEmp.get(e.id)?.available_days ?? 0,
    used_days: balanceByEmp.get(e.id)?.used_days ?? 0,
  }));

  const monthlySummaries = rawSummaries
    .filter((s) => employeeIdByUid.has(s.employeeUid))
    .map((s) => ({
      id: deterministicUuid('summary', `${s.employeeUid}:${s.month}`),
      employee_id: employeeIdByUid.get(s.employeeUid),
      month_key: s.month,
      present_days: Number(s.present ?? 0),
      late_days: Number(s.late ?? 0),
      absent_days: Number(s.absent ?? 0),
      half_days: Number(s.halfDay ?? 0),
      leave_used: Number(s.leaveUsed ?? 0),
      late_deduction: Number(s.lateDeduction ?? 0),
      accrual: Number(s.accrual ?? 0),
      opening_balance: Number(s.openingBalance ?? 0),
      closing_balance: Number(s.closingBalance ?? 0),
      closed_at: toIso(s.closedAt) ?? new Date().toISOString(),
    }));

  const registrationRequests = rawRequests.map((r) => ({
    id: deterministicUuid('reg_request', r.uid ?? r.id),
    legacy_uid: r.uid ?? r.id,
    full_name: r.name ?? r.email ?? 'User',
    email: String(r.email ?? '').toLowerCase(),
    status: r.status ?? 'pending',
    created_at: toIso(r.createdAt) ?? new Date().toISOString(),
  }));

  const auditLogs = rawAudit.map((a) => ({
    id: deterministicUuid('audit', a.id ?? JSON.stringify(a)),
    action: a.action ?? 'legacy.audit',
    actor_user_id: a.actorUid ? (profileIdByUid.get(a.actorUid) ?? null) : null,
    target_employee_id: a.targetEmployeeUid ? (employeeIdByUid.get(a.targetEmployeeUid) ?? null) : null,
    before_data: a.before ?? null,
    after_data: a.after ?? null,
    reason: a.reason ?? null,
    created_at: toIso(a.timestamp) ?? new Date().toISOString(),
  }));

  report.counts = {
    authUsers: authInviteManifest.length,
    profiles: profiles.length,
    employees: employees.length,
    leavePolicies: leavePolicies.length,
    leavePolicyVersions: leavePolicyVersions.length,
    holidays: holidays.length,
    attendance: attendance.length,
    leaveRequests: leaveRequests.length,
    leaveRequestDays: leaveRequestDays.length,
    leaveTransactions: leaveTransactions.length,
    monthlySummaries: monthlySummaries.length,
    auditLogs: auditLogs.length,
  };

  return {
    report,
    authInviteManifest,
    officeSettings: snapshot.officeSettings ?? null,
    tables: {
      profiles,
      userRoles,
      employees,
      employeePolicyAssignments,
      leavePolicies,
      leavePolicyVersions,
      holidays,
      attendance,
      leaveRequests,
      leaveRequestDays,
      employeeLeaveBalances,
      leaveTransactions,
      monthlySummaries,
      registrationRequests,
      auditLogs,
    },
  };
}
