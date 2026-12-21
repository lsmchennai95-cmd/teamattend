import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, CheckCircle2, Leaf } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/contexts/toastContext';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useCompanyLeavePolicy } from '@/features/policies/hooks/useCompanyLeavePolicy';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import {
  isSaturdayDateKey,
  planSundaySandwichClient,
} from '@/lib/companyLeavePolicy';
import {
  ALLOW_BACKDATE_DAYS,
  assertEmployeeStartDateAllowed,
  planLeave,
  previewLopSplit,
} from '@/lib/leaveRules';
import { addDays, monthOfKey } from '@/lib/time';
import { supabaseReady } from '@/services/supabase/client';
import { previewLeavePolicy, submitLeaveRequest } from '@/services/supabase/leave.service';
import type { LeavePolicyPreview, LeaveType, UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { useActiveLeaveTypes } from '../hooks/useLeave';
import { LeaveTypeDropdown } from './LeaveTypeDropdown';
import {
  buildLeaveApplyPresentation,
  resolveLeaveDropdownState,
} from '../utils/leaveApplyPresentation';

const LEAVE_TYPES: LeaveType[] = ['Full Day', 'Half Day', 'Multiple Days'];

/** Employee leave application form (instant apply + server-synced LOP split). */
export function LeaveForm({ profile, today }: { profile: UserProfile; today: string }) {
  const { notify } = useToast();
  const { config, holidays, holidayRows } = useOfficeConfig();
  const leaveTypes = useActiveLeaveTypes();
  const [type, setType] = useState<LeaveType>('Full Day');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [session, setSession] = useState<'am' | 'pm'>('am');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const balance = useLeaveBalance(profile);
  const policy = useEmployeePolicy(profile, monthOfKey(start || today));
  const companyPolicy = useCompanyLeavePolicy(start || today);
  const excludeHolidays = policy.resolved?.version.excludeHolidaysFromLeave ?? true;
  const ctx = { config, holidays, excludeHolidays };
  const minAllowedDate = useMemo(() => addDays(today, -ALLOW_BACKDATE_DAYS), [today]);

  const available = balance.balance?.balance ?? null;
  const dropdownState = useMemo(
    () =>
      resolveLeaveDropdownState({
        available,
        leaveTypes: leaveTypes.data,
      }),
    [available, leaveTypes.data],
  );

  const selectedCategory = leaveTypes.data.find((t) => t.code === dropdownState.selectedCode);
  const saturdayHalfAllowed = companyPolicy.policy.settings.saturday.allow_half_day;
  const startIsSaturday = useMemo(() => isSaturdayDateKey(start), [start]);
  const availableModes = useMemo(
    () =>
      selectedCategory?.allowHalfDay === false || (startIsSaturday && !saturdayHalfAllowed)
        ? LEAVE_TYPES.filter((m) => m !== 'Half Day')
        : LEAVE_TYPES,
    [selectedCategory, startIsSaturday, saturdayHalfAllowed],
  );
  useEffect(() => {
    if (!availableModes.includes(type)) setType('Full Day');
  }, [availableModes, type]);

  const preview = useMemo(() => {
    try {
      assertEmployeeStartDateAllowed(start, today, false);
      const plan = planLeave({ type, startDate: start, endDate: end, excludeHolidays }, config, holidays);
      return {
        days: plan.days,
        duration: plan.duration,
        error: null as string | null,
      };
    } catch (err) {
      return {
        days: [] as Array<{ date: string; portion: number }>,
        duration: 0,
        error: toErrorMessage(err),
      };
    }
  }, [type, start, end, today, config, holidays, excludeHolidays]);

  const countsTowardBalance = selectedCategory
    ? selectedCategory.countsTowardBalance !== false
    : dropdownState.selectedCode !== 'unpaid';

  const clientFallbackPreview = useMemo<LeavePolicyPreview | null>(() => {
    if (preview.error || preview.days.length === 0) return null;
    try {
      const mode =
        type === 'Half Day' ? 'half_day' : type === 'Multiple Days' ? 'multiple_days' : 'full_day';
      const localPlan = planSundaySandwichClient({
        workingDays: preview.days,
        durationMode: mode,
        session: mode === 'half_day' ? session : null,
        availableBalance: available,
        countsTowardBalance,
        policyVersions: [companyPolicy.policy],
        holidayDates: holidayRows.map((h) => ({
          date: h.date,
          name: h.name,
          isOptional: h.isOptional,
          isActive: h.active,
          approvalStatus: h.approvalStatus,
        })),
        lastClosedMonth: config.lastClosedMonth,
      });
      return {
        employeeId: profile.employeeRecordId ?? profile.uid,
        leaveTypeId: dropdownState.selectedTypeId,
        leaveTypeCode: dropdownState.selectedCode,
        countsTowardBalance,
        requestedDays: localPlan.requestedDays,
        additionalSundayDays: localPlan.additionalSundayDays,
        additionalHolidayDays: localPlan.additionalHolidayDays,
        totalDays: localPlan.totalDays,
        availableBefore: available ?? 0,
        paidDays: localPlan.paidDays,
        requestedPaidDays: localPlan.requestedPaidDays,
        derivedPaidDays: localPlan.derivedPaidDays,
        lopDays: localPlan.lopDays,
        requestedLopDays: localPlan.requestedLopDays,
        derivedLopDays: localPlan.derivedLopDays,
        balanceAfter: localPlan.balanceAfter ?? 0,
        hasSandwich: localPlan.hasSandwich,
        hasConflict: false,
        conflictMessage: null,
        conflictKind: null,
        policyVersionLabel: localPlan.policyVersionLabel,
        policyEffectiveFrom: localPlan.policyEffectiveFrom,
        days: localPlan.days,
        sundays: localPlan.sundays.map((s) => ({
          ...s,
          existingDerivedId: null,
          existingSourceIds: [],
        })),
        holidays: localPlan.holidays.map((h) => ({
          ...h,
          existingDerivedId: null,
          existingSourceIds: [],
        })),
      };
    } catch {
      return null;
    }
  }, [
    preview.error,
    preview.days,
    type,
    session,
    available,
    countsTowardBalance,
    companyPolicy.policy,
    holidayRows,
    config.lastClosedMonth,
    profile.employeeRecordId,
    profile.uid,
    dropdownState.selectedTypeId,
    dropdownState.selectedCode,
  ]);

  const [serverPreview, setServerPreview] = useState<LeavePolicyPreview | null>(null);
  const [serverPreviewError, setServerPreviewError] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  useEffect(() => {
    const endTarget = type === 'Multiple Days' ? end : start;
    if (
      preview.error ||
      !dropdownState.selectedTypeId ||
      !start ||
      !supabaseReady ||
      leaveTypes.loading ||
      balance.loading
    ) {
      setServerPreview(null);
      setServerPreviewError(null);
      setPreviewBusy(false);
      return;
    }
    let cancelled = false;
    setPreviewBusy(true);
    setServerPreviewError(null);
    const mode =
      type === 'Half Day' ? 'half_day' : type === 'Multiple Days' ? 'multiple_days' : 'full_day';
    const timer = window.setTimeout(() => {
      previewLeavePolicy({
        leaveTypeId: dropdownState.selectedTypeId,
        startDate: start,
        endDate: endTarget,
        durationMode: mode,
        session: mode === 'half_day' ? session : null,
        excludeHolidays,
      })
        .then((res) => {
          if (!cancelled) {
            setServerPreview(res);
            setServerPreviewError(null);
            setPreviewBusy(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setServerPreview(null);
            setServerPreviewError(
              toErrorMessage(err, 'Could not calculate leave preview from the server. Please try again.'),
            );
            setPreviewBusy(false);
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    preview.error,
    dropdownState.selectedTypeId,
    start,
    end,
    type,
    session,
    excludeHolidays,
    leaveTypes.loading,
    balance.loading,
    available,
  ]);

  // Never silently fall back to local calculation when Supabase is configured —
  // screen and database must never disagree.
  const activePolicyPreview = supabaseReady ? serverPreview : clientFallbackPreview;
  const effectivePreviewError =
    preview.error ??
    serverPreviewError ??
    (activePolicyPreview?.hasConflict ? activePolicyPreview.conflictMessage : null);

  const lopSplit = useMemo(
    () =>
      previewLopSplit({
        days: preview.days,
        available,
        countsTowardBalance,
      }),
    [preview.days, available, countsTowardBalance],
  );

  const presentation = useMemo(
    () =>
      buildLeaveApplyPresentation({
        previewError: effectivePreviewError,
        lopSplit,
        available,
        selectedCode: dropdownState.selectedCode,
        policyPreview: activePolicyPreview,
      }),
    [effectivePreviewError, lopSplit, available, dropdownState.selectedCode, activePolicyPreview],
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || submittingRef.current) return;
    if (effectivePreviewError || (supabaseReady && serverPreview === null)) {
      setMessage({
        tone: 'error',
        text: effectivePreviewError ?? 'Waiting for server leave calculation. Please try again.',
      });
      return;
    }
    setMessage(null);
    submittingRef.current = true;
    setBusy(true);
    try {
      await submitLeaveRequest(
        {
          employeeUid: profile.uid,
          employeeRecordId: profile.employeeRecordId,
          actorUid: profile.uid,
          byAdmin: false,
          input: {
            type,
            leaveTypeId: dropdownState.selectedTypeId || undefined,
            startDate: start,
            endDate: end,
            reason,
            session: type === 'Half Day' ? session : undefined,
          },
        },
        ctx,
      );
      setReason('');
      notify('Leave applied');
      setMessage({ tone: 'success', text: 'Leave applied.' });
    } catch (err) {
      setMessage({ tone: 'error', text: toErrorMessage(err, 'Could not apply leave.') });
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Card
      title="Leave details"
      subtitle="Enter the dates and a short note."
      className="leave-form-card"
      action={
        <div className="round-icon purple">
          <Leaf size={17} />
        </div>
      }
    >
      <form className="leave-form" onSubmit={submit}>
        <div className="form-two">
          <LeaveTypeDropdown
            selectedCode={dropdownState.selectedCode}
            options={dropdownState.options}
            disabled={busy}
            onSelect={() => {
              // Leave type is strictly governed by current balance (casual when > 0, LOP when 0).
            }}
          />
          <label>
            Duration
            <select value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
              {availableModes.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Start date
            <input
              type="date"
              min={minAllowedDate}
              value={start}
              onChange={(e) => {
                setStart(e.target.value);
                if (type !== 'Multiple Days') setEnd(e.target.value);
              }}
              required
            />
          </label>
          {type === 'Multiple Days' && (
            <label>
              End date
              <input
                type="date"
                min={start || minAllowedDate}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                required
              />
            </label>
          )}
        </div>
        {type === 'Half Day' && (
          <label>
            Session
            <select value={session} onChange={(e) => setSession(e.target.value as 'am' | 'pm')}>
              <option value="am">Morning</option>
              <option value="pm">Afternoon</option>
            </select>
          </label>
        )}
        <label>
          Reason
          <textarea
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            placeholder="Add a brief note (optional)"
          />
        </label>

        <div className="m-leave-summary-box" data-testid="apply-leave-summary">
          {presentation.rows.map((row) => (
            <div key={row.key} className="m-stack" style={{ gap: 2 }}>
              <div className="m-row-between">
                <span className={`ta-leave-sum-k tone-${row.tone ?? 'default'}`}>{row.label}</span>
                <strong className={`ta-leave-sum-v tone-${row.tone ?? 'default'}`}>{row.value}</strong>
              </div>
              {row.note && (
                <span style={{ fontSize: 11.5, lineHeight: 1.35, color: '#64748b' }}>{row.note}</span>
              )}
            </div>
          ))}
          {effectivePreviewError && (
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#b91c1c' }}>{effectivePreviewError}</p>
          )}
        </div>

        {presentation.amberMessage && (
          <div className="m-leave-lop-warning" role="status" data-testid="apply-leave-lop-warning">
            {presentation.amberMessage}
          </div>
        )}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <button
          type="submit"
          className={`btn ${presentation.submitTone === 'danger-gradient' ? 'is-lop-danger' : 'primary'}`}
          disabled={
            busy ||
            previewBusy ||
            leaveTypes.loading ||
            balance.loading ||
            effectivePreviewError !== null ||
            (supabaseReady && serverPreview === null)
          }
          data-testid="submit-apply-leave-btn"
        >
          {presentation.getSubmitLabel(busy)}
          <ArrowRight size={15} />
        </button>
      </form>
      <div className="leave-footnote">
        <CheckCircle2 size={14} /> No approval needed. Your leave is applied instantly and your manager is notified.
      </div>
    </Card>
  );
}
