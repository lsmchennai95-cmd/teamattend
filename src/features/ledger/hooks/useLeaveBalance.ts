import { useCallback, useEffect, useMemo, useState } from 'react';
import { subscribeEmployeeAttendanceRange } from '@/services/supabase/attendance.service';
import { useActiveLeaveTypes, useMyLeave } from '@/features/leave/hooks/useLeave';
import { loadAllPolicies } from '@/services/supabase/leave-policy.service';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { computeBalance, type BalanceView } from '@/lib/balance';
import type { WithId } from '@/services/supabase/realtime';
import { addMonths, monthFirst, monthOfKey } from '@/lib/time';
import { attendanceFacts, policyAssignments } from '@/lib/normalize';
import type { Policy } from '@/lib/policies';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
import type {
  Attendance,
  DerivedLeaveDay,
  EmployeeLeaveBalanceRpcResult,
  LedgerTransaction,
  UserProfile,
} from '@/types';
import { toErrorMessage } from '@/utils/errors';
import {
  subscribeDerivedLeaveDays,
  subscribeEmployeeLeaveBalance,
  subscribeLedger,
} from '@/services/supabase/leave.service';

/** Every leave policy with its versions, loaded once per mount. */
export function usePolicies() {
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => {
    setError(null);
    setNonce((n) => n + 1);
  }, []);
  useEffect(() => {
    let active = true;
    loadAllPolicies()
      .then((p) => {
        if (!active) return;
        setPolicies(p);
        setError(null);
      })
      .catch((e) => {
        if (active) setError(toErrorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [nonce]);
  return { policies, loading: policies === null && !error, error, reload };
}

/**
 * Live leave balance for one employee (the signed-in employee, or any employee for an admin).
 * Uses `get_employee_leave_balance` RPC as the authoritative source of truth and subscribes to
 * both `leave_requests` and `derived_leave_days` (`subscribeDerivedLeaveDays`) so every screen
 * stays in sync after apply, cancel, or derived-day updates.
 */
export function useLeaveBalance(profile: UserProfile | null | undefined) {
  const uid = profile?.uid;
  const { config, holidays, loading: configLoading, error: configError, retry: retryConfig } = useOfficeConfig();
  const today = useOfficeToday();
  const { policies, loading: policiesLoading, error: policyError, reload: reloadPolicies } = usePolicies();

  const ledgerSub = useCallback(
    (onData: (rows: WithId<LedgerTransaction>[]) => void, onError: (e: Error) => void) =>
      subscribeLedger(uid!, onData, onError),
    [uid],
  );
  const ledger = useLiveQuery<WithId<LedgerTransaction>[]>(uid ? ledgerSub : null, []);

  // Attendance from the first open month (or the joining month) to today.
  const first = useMemo(() => {
    const join = profile?.joiningDate ? monthOfKey(profile.joiningDate) : monthOfKey(today);
    const open = config.lastClosedMonth ? addMonths(config.lastClosedMonth, 1) : join;
    return monthFirst(open > join ? open : join);
  }, [profile?.joiningDate, config.lastClosedMonth, today]);
  const attendanceSub = useCallback(
    (onData: (rows: WithId<Attendance>[]) => void, onError: (e: Error) => void) =>
      subscribeEmployeeAttendanceRange(uid!, first, today, onData, onError),
    [uid, first, today],
  );
  const attendance = useLiveQuery<WithId<Attendance>[]>(uid && first <= today ? attendanceSub : null, []);
  const leave = useMyLeave(uid);
  const leaveTypes = useActiveLeaveTypes();

  const derivedSub = useCallback(
    (onData: (rows: WithId<DerivedLeaveDay>[]) => void, onError: (e: Error) => void) =>
      subscribeDerivedLeaveDays(uid!, onData, onError),
    [uid],
  );
  const derived = useLiveQuery<WithId<DerivedLeaveDay>[]>(uid ? derivedSub : null, []);

  const rpcBalanceSub = useCallback(
    (onData: (row: EmployeeLeaveBalanceRpcResult | null) => void, onError: (e: Error) => void) =>
      subscribeEmployeeLeaveBalance(uid!, onData, onError),
    [uid],
  );
  const rpcBalance = useLiveQuery<EmployeeLeaveBalanceRpcResult | null>(uid ? rpcBalanceSub : null, null);

  const nonCountingLeaveTypeIds = useMemo(
    () => new Set(leaveTypes.data.filter((lt) => !lt.countsTowardBalance).map((lt) => lt.id)),
    [leaveTypes.data],
  );

  const error =
    ledger.error ??
    attendance.error ??
    leave.error ??
    rpcBalance.error ??
    policyError ??
    configError;
  const anyLoading =
    policiesLoading ||
    configLoading ||
    ledger.loading ||
    attendance.loading ||
    leave.loading ||
    (derived.loading && !derived.error) ||
    rpcBalance.loading;

  const balance = useMemo<BalanceView | null>(() => {
    if (!profile?.joiningDate || !policies || anyLoading || error) return null;
    const computed = computeBalance({
      joiningDate: profile.joiningDate,
      employmentType: profile.employmentType,
      assignments: policyAssignments(profile),
      entries: ledger.data,
      policies,
      attendance: new Map(attendance.data.map((a) => [a.attendanceDate, attendanceFacts(a)])),
      leave: leaveDaysByDate(leave.data),
      leaveRequests: leave.data,
      derivedDays: derived.data,
      nonCountingLeaveTypeIds,
      config,
      holidays,
      today,
    });

    const rpc = rpcBalance.data;
    if (!rpc) return computed;

    return {
      ...computed,
      balance: rpc.available,
      used: rpc.used,
      earned: rpc.earned,
      lopUsed: rpc.lopUsed,
      projectedAccrual: rpc.isTraineePolicy ? rpc.earned : computed.projectedAccrual,
      traineeCredit: computed.traineeCredit
        ? {
            ...computed.traineeCredit,
            policyName: rpc.policyName ?? computed.traineeCredit.policyName,
            monthlyCredit: rpc.monthlyCredit || computed.traineeCredit.monthlyCredit,
            completedMonths: rpc.completedMonths ?? computed.traineeCredit.completedMonths,
            earned: rpc.earned,
            approvedUsed: rpc.approvedUsed,
            pendingUsed: rpc.pendingUsed,
            used: rpc.used,
            lopUsed: rpc.lopUsed,
            rawAvailable: Math.round((rpc.earned - rpc.used) * 100) / 100,
            available: rpc.available,
            nextCreditDate: rpc.nextCreditDate ?? computed.traineeCredit.nextCreditDate,
            daysUntilNextCredit: rpc.daysUntilNextCredit ?? computed.traineeCredit.daysUntilNextCredit,
          }
        : computed.traineeCredit,
    };
  }, [
    profile,
    policies,
    anyLoading,
    error,
    ledger.data,
    attendance.data,
    leave.data,
    derived.data,
    rpcBalance.data,
    nonCountingLeaveTypeIds,
    config,
    holidays,
    today,
  ]);

  const currentMonth = monthOfKey(today);
  const hasPolicy = Boolean(
    rpcBalance.data?.policyId ||
      (balance &&
        !balance.missingPolicy.includes(currentMonth) &&
        (balance.current === null || balance.current.policyName)),
  );
  const noPolicyAssigned = Boolean(
    !anyLoading && !error && profile && (!profile.joiningDate || (balance && !hasPolicy)),
  );

  const retryLedger = ledger.retry;
  const retryAttendance = attendance.retry;
  const retryLeave = leave.retry;
  const retryDerived = derived.retry;
  const retryRpcBalance = rpcBalance.retry;
  const retry = useCallback(() => {
    reloadPolicies();
    retryConfig();
    retryLedger();
    retryAttendance();
    retryLeave();
    retryDerived();
    retryRpcBalance();
  }, [reloadPolicies, retryConfig, retryLedger, retryAttendance, retryLeave, retryDerived, retryRpcBalance]);

  return {
    balance,
    rpcBalance: rpcBalance.data,
    derivedDays: derived.error ? [] : derived.data,
    derivedReadable: !derived.error,
    ledger: ledger.data,
    leaveRequests: leave.data,
    nonCountingLeaveTypeIds,
    loading: Boolean(profile?.joiningDate) && !error && anyLoading,
    error,
    noPolicyAssigned,
    retry,
  };
}
