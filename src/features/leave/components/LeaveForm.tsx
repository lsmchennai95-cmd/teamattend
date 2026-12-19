import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, CheckCircle2, Leaf } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/contexts/toastContext';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import {
  ALLOW_BACKDATE_DAYS,
  assertEmployeeStartDateAllowed,
  planLeave,
  previewLopSplit,
} from '@/lib/leaveRules';
import { addDays, monthOfKey } from '@/lib/time';
import { submitLeaveRequest } from '@/services/supabase/leave.service';
import type { LeaveType, UserProfile } from '@/types';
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
  const { config, holidays } = useOfficeConfig();
  const leaveTypes = useActiveLeaveTypes();
  const [type, setType] = useState<LeaveType>('Full Day');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [session, setSession] = useState<'am' | 'pm'>('am');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const balance = useLeaveBalance(profile);
  const policy = useEmployeePolicy(profile, monthOfKey(start || today));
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
  const availableModes = useMemo(
    () => (selectedCategory?.allowHalfDay === false ? LEAVE_TYPES.filter((m) => m !== 'Half Day') : LEAVE_TYPES),
    [selectedCategory],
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
        previewError: preview.error,
        lopSplit,
        available,
        selectedCode: dropdownState.selectedCode,
      }),
    [preview.error, lopSplit, available, dropdownState.selectedCode],
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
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
            <div key={row.key} className="m-row-between">
              <span className={`ta-leave-sum-k tone-${row.tone ?? 'default'}`}>{row.label}</span>
              <strong className={`ta-leave-sum-v tone-${row.tone ?? 'default'}`}>{row.value}</strong>
            </div>
          ))}
          {preview.error && (
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#b91c1c' }}>{preview.error}</p>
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
          disabled={busy || leaveTypes.loading || balance.loading || preview.error !== null}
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
