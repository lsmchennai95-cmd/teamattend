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
import type { Attendance, LedgerTransaction, UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { subscribeLedger } from '@/services/supabase/leave.service';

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
 * Live leave balance for one employee (the signed-in employee, or any employee for an admin): ledger
 * entries + projected accrual and late deductions for months not yet closed. Real data only; null while
 * loading or when an error prevents computation.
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

  const nonCountingLeaveTypeIds = useMemo(
    () => new Set(leaveTypes.data.filter((lt) => !lt.countsTowardBalance).map((lt) => lt.id)),
    [leaveTypes.data],
  );

  const error = ledger.error ?? attendance.error ?? leave.error ?? policyError ?? configError;
  const anyLoading =
    policiesLoading || configLoading || ledger.loading || attendance.loading || leave.loading;

  const balance = useMemo<BalanceView | null>(() => {
    if (!profile?.joiningDate || !policies || anyLoading || error) return null;
    return computeBalance({
      joiningDate: profile.joiningDate,
      employmentType: profile.employmentType,
      assignments: policyAssignments(profile),
      entries: ledger.data,
      policies,
      attendance: new Map(attendance.data.map((a) => [a.attendanceDate, attendanceFacts(a)])),
      leave: leaveDaysByDate(leave.data),
      leaveRequests: leave.data,
      nonCountingLeaveTypeIds,
      config,
      holidays,
      today,
    });
  }, [
    profile,
    policies,
    anyLoading,
    error,
    ledger.data,
    attendance.data,
    leave.data,
    nonCountingLeaveTypeIds,
    config,
    holidays,
    today,
  ]);

  const currentMonth = monthOfKey(today);
  const hasPolicy = Boolean(
    balance && !balance.missingPolicy.includes(currentMonth) && (balance.current === null || balance.current.policyName),
  );
  const noPolicyAssigned = Boolean(
    !anyLoading && !error && profile && (!profile.joiningDate || (balance && !hasPolicy)),
  );

  const retryLedger = ledger.retry;
  const retryAttendance = attendance.retry;
  const retryLeave = leave.retry;
  const retry = useCallback(() => {
    reloadPolicies();
    retryConfig();
    retryLedger();
    retryAttendance();
    retryLeave();
  }, [reloadPolicies, retryConfig, retryLedger, retryAttendance, retryLeave]);

  return {
    balance,
    ledger: ledger.data,
    leaveRequests: leave.data,
    nonCountingLeaveTypeIds,
    loading: Boolean(profile?.joiningDate) && !error && anyLoading,
    error,
    noPolicyAssigned,
    retry,
  };
}
