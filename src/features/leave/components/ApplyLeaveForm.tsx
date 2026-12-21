import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { useToast } from '@/contexts/toastContext';
import { useActiveLeaveTypes } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useCompanyLeavePolicy } from '@/features/policies/hooks/useCompanyLeavePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import {
  isSaturdayDateKey,
  planSundaySandwichClient,
  rangeIncludesSaturday,
} from '@/lib/companyLeavePolicy';
import {
  ALLOW_BACKDATE_DAYS,
  assertEmployeeStartDateAllowed,
  planLeave,
  previewLopSplit,
} from '@/lib/leaveRules';
import { addDays, monthOfKey } from '@/lib/time';
import { setAppInteractionBusy } from '@/services/pwa/appUpdateStore';
import { supabaseReady } from '@/services/supabase/client';
import { previewLeavePolicy, submitLeaveRequest } from '@/services/supabase/leave.service';
import type { LeavePolicyPreview, LeaveType, UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { LeaveTypeDropdown } from './LeaveTypeDropdown';
import {
  buildLeaveApplyPresentation,
  resolveLeaveDropdownState,
} from '../utils/leaveApplyPresentation';

export interface ApplyLeaveFormFooterState {
  busy: boolean;
  canSubmit: boolean;
  submitLabel: string;
  submitTone: 'primary' | 'danger-gradient';
}

export function ApplyLeaveForm({
  profile,
  today,
  formId = 'm-apply-leave-form',
  resetToken,
  initialStartDate,
  initialEndDate,
  initialHalfDay = false,
  reasonRequired = false,
  showInlineActions = false,
  cancelLabel = 'Cancel',
  onCancel,
  onApplied,
  onFooterStateChange,
}: {
  profile: UserProfile;
  today: string;
  formId?: string;
  resetToken?: unknown;
  initialStartDate?: string;
  initialEndDate?: string;
  initialHalfDay?: boolean;
  reasonRequired?: boolean;
  showInlineActions?: boolean;
  cancelLabel?: string;
  onCancel?: () => void;
  onApplied?: () => void;
  onFooterStateChange?: (state: ApplyLeaveFormFooterState) => void;
}) {
  const { notify } = useToast();
  const { config, holidays, holidayRows } = useOfficeConfig();
  const leaveTypes = useActiveLeaveTypes();
  const balance = useLeaveBalance(profile);
  const [startDate, setStartDate] = useState(initialStartDate ?? today);
  const [endDate, setEndDate] = useState(initialEndDate ?? today);
  const [halfDay, setHalfDay] = useState(initialHalfDay);
  const [session, setSession] = useState<'am' | 'pm'>('am');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAppInteractionBusy('apply-leave', busy);
    return () => setAppInteractionBusy('apply-leave', false);
  }, [busy]);

  useEffect(() => {
    if (resetToken) {
      setError(null);
      setStartDate((prev) => (prev < today ? today : prev));
      setEndDate((prev) => (prev < today ? today : prev));
    }
  }, [resetToken, today]);

  const policy = useEmployeePolicy(profile, monthOfKey(startDate || today));
  const companyPolicy = useCompanyLeavePolicy(startDate || today);
  const excludeHolidays = policy.resolved?.version.excludeHolidaysFromLeave ?? true;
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
  const startIsSaturday = useMemo(() => isSaturdayDateKey(startDate), [startDate]);
  const hasSaturday = useMemo(
    () => (halfDay ? startIsSaturday : rangeIncludesSaturday(startDate, endDate)),
    [halfDay, startIsSaturday, startDate, endDate],
  );
  const allowHalf =
    selectedCategory?.allowHalfDay !== false && (!startIsSaturday || saturdayHalfAllowed);
  useEffect(() => {
    if (!allowHalf && halfDay) setHalfDay(false);
  }, [allowHalf, halfDay]);

  const effectiveType: LeaveType = halfDay
    ? 'Half Day'
    : endDate && startDate && endDate > startDate
      ? 'Multiple Days'
      : 'Full Day';

  const preview = useMemo(() => {
    try {
      assertEmployeeStartDateAllowed(startDate, today, false);
      const plan = planLeave(
        { type: effectiveType, startDate, endDate: halfDay ? startDate : endDate, excludeHolidays },
        config,
        holidays,
      );
      return { days: plan.days, duration: plan.duration, error: null as string | null };
    } catch (err) {
      return { days: [] as Array<{ date: string; portion: number }>, duration: 0, error: toErrorMessage(err) };
    }
  }, [effectiveType, startDate, endDate, halfDay, today, excludeHolidays, config, holidays]);

  const countsTowardBalance = selectedCategory
    ? selectedCategory.countsTowardBalance !== false
    : dropdownState.selectedCode !== 'unpaid';

  const clientFallbackPreview = useMemo<LeavePolicyPreview | null>(() => {
    if (preview.error || preview.days.length === 0) return null;
    try {
      const mode =
        effectiveType === 'Half Day'
          ? 'half_day'
          : effectiveType === 'Multiple Days'
            ? 'multiple_days'
            : 'full_day';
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
    effectiveType,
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
    const endTarget = halfDay ? startDate : endDate;
    if (
      preview.error ||
      !dropdownState.selectedTypeId ||
      !startDate ||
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
      effectiveType === 'Half Day'
        ? 'half_day'
        : effectiveType === 'Multiple Days'
          ? 'multiple_days'
          : 'full_day';

    const timer = window.setTimeout(() => {
      previewLeavePolicy({
        leaveTypeId: dropdownState.selectedTypeId,
        startDate,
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
    startDate,
    endDate,
    halfDay,
    effectiveType,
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

  const submitLabel = presentation.getSubmitLabel(busy);
  const submitTone = presentation.submitTone;
  const canSubmit =
    !busy &&
    !previewBusy &&
    !leaveTypes.loading &&
    !balance.loading &&
    config.employeesCanRecordOwnLeave &&
    !effectivePreviewError &&
    (!supabaseReady || serverPreview !== null);

  useEffect(() => {
    onFooterStateChange?.({ busy, canSubmit, submitLabel, submitTone });
  }, [onFooterStateChange, busy, canSubmit, submitLabel, submitTone]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || submittingRef.current) return;
    setError(null);
    if (!config.employeesCanRecordOwnLeave) {
      setError('Leave requests are recorded by your administrator.');
      return;
    }
    if (reasonRequired && reason.trim().length === 0) {
      setError('Please enter a reason for your leave.');
      return;
    }
    if (effectivePreviewError || (supabaseReady && serverPreview === null)) {
      setError(effectivePreviewError ?? 'Waiting for server leave calculation. Please try again.');
      return;
    }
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
            type: effectiveType,
            leaveTypeId: dropdownState.selectedTypeId || undefined,
            startDate,
            endDate: halfDay ? startDate : endDate,
            reason,
            session: halfDay ? session : undefined,
          },
        },
        { config, holidays, excludeHolidays },
      );
      notify('Leave applied');
      setReason('');
      onApplied?.();
    } catch (err) {
      setError(toErrorMessage(err, 'Could not apply leave.'));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <form id={formId} className="m-stack" onSubmit={submit}>
      {!config.employeesCanRecordOwnLeave && (
        <div className="m-info-banner">Your administrator records leave for your workspace.</div>
      )}

      <LeaveTypeDropdown
        selectedCode={dropdownState.selectedCode}
        options={dropdownState.options}
        disabled={busy}
        onSelect={() => {
          // Leave type is strictly governed by current balance (casual when > 0, LOP when 0).
        }}
      />

      <div className="m-grid-2">
        <label className="m-field">
          From
          <input
            type="date"
            min={minAllowedDate}
            value={startDate}
            onChange={(e) => {
              const v = e.target.value;
              setStartDate(v);
              if (endDate < v || halfDay) setEndDate(v);
            }}
            required
            data-testid="apply-leave-from"
          />
        </label>
        <label className="m-field">
          To
          <input
            type="date"
            value={halfDay ? startDate : endDate}
            min={startDate || minAllowedDate}
            disabled={halfDay}
            onChange={(e) => setEndDate(e.target.value)}
            required
            data-testid="apply-leave-to"
          />
        </label>
      </div>

      <div className="m-segmented" role="group" aria-label="Leave duration">
        <button
          type="button"
          className={`m-seg-btn ${!halfDay ? 'is-active' : ''}`}
          onClick={() => setHalfDay(false)}
          data-testid="apply-leave-full-btn"
        >
          Full day
        </button>
        <button
          type="button"
          className={`m-seg-btn ${halfDay ? 'is-active' : ''}`}
          disabled={!allowHalf}
          onClick={() => {
            setHalfDay(true);
            setEndDate(startDate);
          }}
          data-testid="apply-leave-half-btn"
        >
          Half day
        </button>
      </div>

      {!saturdayHalfAllowed && hasSaturday && (
        <p style={{ margin: '-4px 0 0', fontSize: 12, color: '#64748b' }}>
          Saturday is a short workday (full-day leave only under company policy).
        </p>
      )}

      {halfDay && allowHalf && (
        <div className="m-segmented" role="group" aria-label="Half-day session">
          <button
            type="button"
            className={`m-seg-btn ${session === 'am' ? 'is-active' : ''}`}
            onClick={() => setSession('am')}
          >
            Morning ({companyPolicy.policy.settings.half_day_sessions.first.start}–{companyPolicy.policy.settings.half_day_sessions.first.end})
          </button>
          <button
            type="button"
            className={`m-seg-btn ${session === 'pm' ? 'is-active' : ''}`}
            onClick={() => setSession('pm')}
          >
            Afternoon ({companyPolicy.policy.settings.half_day_sessions.second.start}–{companyPolicy.policy.settings.half_day_sessions.second.end})
          </button>
        </div>
      )}

      <label className="m-field">
        {reasonRequired ? 'Reason *' : 'Reason'}
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={reasonRequired ? 'Enter reason for leave' : 'Brief note (optional)'}
          maxLength={300}
          required={reasonRequired}
          aria-required={reasonRequired || undefined}
          data-testid="apply-leave-reason"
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

      <div className="m-leave-instant-note">
        <CheckCircle2 size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
        <span>
          No approval needed. Your leave is applied instantly and shows in your calendar. Your manager is notified.
        </span>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {showInlineActions && (
        <div className="m-row-between" style={{ gap: 10, marginTop: 4 }}>
          {onCancel && (
            <button
              type="button"
              className="m-pill-btn"
              style={{ flex: 1 }}
              onClick={onCancel}
              disabled={busy}
            >
              {cancelLabel}
            </button>
          )}
          <button
            type="submit"
            className={`m-pill-btn ${submitTone === 'danger-gradient' ? 'is-lop-danger' : 'primary'}`}
            style={{ flex: 1 }}
            disabled={!canSubmit}
            data-testid="submit-apply-leave-btn"
          >
            {submitLabel}
          </button>
        </div>
      )}
    </form>
  );
}
