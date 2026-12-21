import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarHeart,
  Check,
  Clock3,
  History,
  Lock,
  Minus,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { BottomSheet, PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useActiveLeaveTypes } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import {
  cloneCompanyLeavePolicySettings,
  DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
  diffCompanyLeavePolicySettings,
  validateCompanyLeavePolicySave,
  type CompanyLeavePolicySettings,
  type CompanyLeavePolicyVersion,
} from '@/lib/companyLeavePolicy';
import {
  fetchActiveCompanyLeavePolicy,
  saveCompanyLeavePolicy,
} from '@/services/supabase/company-leave-policy.service';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

function ToggleSwitch({
  label,
  subtitle,
  checked,
  disabled,
  lockedLabel,
  onChange,
  testId,
}: {
  label: string;
  subtitle?: string;
  checked: boolean;
  disabled?: boolean;
  lockedLabel?: string;
  onChange?: (next: boolean) => void;
  testId?: string;
}) {
  return (
    <div className={`ta-lp-toggle-row${disabled ? ' is-disabled' : ''}`}>
      <div className="ta-lp-toggle-copy">
        <span className="ta-lp-toggle-title">{label}</span>
        {subtitle && <span className="ta-lp-toggle-sub">{subtitle}</span>}
      </div>
      <div className="ta-lp-toggle-right">
        {lockedLabel && (
          <span className="ta-lp-lock-pill">
            <Lock size={11} aria-hidden="true" />
            <span>{lockedLabel}</span>
          </span>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={label}
          disabled={disabled}
          className={`ta-lp-switch${checked ? ' is-on' : ''}`}
          onClick={() => onChange?.(!checked)}
          data-testid={testId}
        >
          <span className="ta-lp-switch-thumb" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export default function CompanyLeavePolicySettingsPage() {
  const isMobile = useIsMobile();
  const isSuperAdmin = useCan('editOfficeSettings');
  const today = useOfficeToday();
  const { config, holidayRows } = useOfficeConfig();
  const leaveTypes = useActiveLeaveTypes();
  const { notify } = useToast();

  const [policy, setPolicy] = useState<CompanyLeavePolicyVersion | null>(null);
  const [draft, setDraft] = useState<CompanyLeavePolicySettings>(() =>
    cloneCompanyLeavePolicySettings(DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS),
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [changeReason, setChangeReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const active = await fetchActiveCompanyLeavePolicy(today);
      setPolicy(active);
      setDraft(cloneCompanyLeavePolicySettings(active.settings));
    } catch (err) {
      setError(toErrorMessage(err, 'Could not load company leave policy settings.'));
    } finally {
      setLoading(false);
    }
  }, [today]);

  useEffect(() => {
    void load();
  }, [load]);

  const baseSettings = policy?.settings ?? DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS;
  const diffs = useMemo(
    () => diffCompanyLeavePolicySettings(baseSettings, draft),
    [baseSettings, draft],
  );
  const hasChanges = diffs.length > 0;

  const upcomingApprovedHolidays = useMemo(
    () =>
      holidayRows
        .filter(
          (h) =>
            h.active !== false &&
            h.approvalStatus !== 'pending' &&
            h.approvalStatus !== 'rejected' &&
            !h.isOptional &&
            h.date >= today,
        )
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 4),
    [holidayRows, today],
  );

  const selectablePaidLeaveTypes = useMemo(() => {
    const paid = leaveTypes.data.filter((lt) => lt.countsTowardBalance !== false);
    if (paid.length > 0) return paid;
    return [
      { id: 'casual', code: 'casual', name: 'Casual Leave', description: '', countsTowardBalance: true, allowHalfDay: true, isActive: true },
      { id: 'sick', code: 'sick', name: 'Sick Leave', description: '', countsTowardBalance: true, allowHalfDay: true, isActive: true },
      { id: 'annual', code: 'annual', name: 'Annual Leave', description: '', countsTowardBalance: true, allowHalfDay: true, isActive: true },
    ];
  }, [leaveTypes.data]);

  const toggleCoveredType = (code: string) => {
    if (!isSuperAdmin) return;
    setDraft((prev) => {
      const exists = prev.leave_types_covered.includes(code);
      if (exists && prev.leave_types_covered.length <= 1) return prev;
      const next = exists
        ? prev.leave_types_covered.filter((c) => c !== code)
        : [...prev.leave_types_covered, code];
      return { ...prev, leave_types_covered: next };
    });
  };

  const openConfirmModal = () => {
    setSaveError(null);
    setEffectiveFrom(today);
    setChangeReason('');
    setConfirmOpen(true);
  };

  const handleConfirmSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    const errors = validateCompanyLeavePolicySave({
      settings: draft,
      effectiveFrom,
      reason: changeReason,
      today,
      lastClosedMonth: config.lastClosedMonth,
    });
    if (errors.length > 0) {
      setSaveError(errors[0]);
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      const created = await saveCompanyLeavePolicy({
        settings: draft,
        effectiveFrom,
        reason: changeReason,
        today,
        lastClosedMonth: config.lastClosedMonth,
      });
      notify(`Leave policy v${created.versionLabel} saved.`);
      setConfirmOpen(false);
      await load();
    } catch (err) {
      setSaveError(toErrorMessage(err, 'Could not save leave policy settings.'));
    } finally {
      setSaving(false);
    }
  };

  const nextVersionLabel = `${(policy?.versionNumber ?? 1) + 1}.0`;

  const confirmBody = (
    <form id="ta-save-company-policy-form" className="m-stack" onSubmit={handleConfirmSave}>
      <div className="ta-lp-confirm-version-banner">
        <span>Version</span>
        <strong>
          v{policy?.versionLabel ?? '1.0'} → v{nextVersionLabel}
        </strong>
      </div>

      <div className="m-stack" style={{ gap: 6 }}>
        <span className="m-field-label">Summary of changes ({diffs.length})</span>
        <div className="ta-lp-diff-list" data-testid="policy-confirm-diffs">
          {diffs.map((d) => (
            <div key={d.key} className="ta-lp-diff-item">
              <span className="ta-lp-diff-label">{d.label}</span>
              <div className="ta-lp-diff-vals">
                <span className="ta-lp-diff-before">{d.before}</span>
                <span aria-hidden="true">→</span>
                <span className="ta-lp-diff-after">{d.after}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <label className="m-field">
        Effective from (IST)
        <input
          type="date"
          min={today}
          value={effectiveFrom}
          onChange={(e) => setEffectiveFrom(e.target.value)}
          required
          data-testid="policy-confirm-effective-date"
        />
      </label>

      <label className="m-field">
        <span className="m-row-between" style={{ width: '100%' }}>
          <span>Change reason *</span>
          <span className="m-leave-char-counter">{changeReason.trim().length} / 300</span>
        </span>
        <textarea
          rows={3}
          maxLength={300}
          value={changeReason}
          onChange={(e) => setChangeReason(e.target.value)}
          placeholder="Explain why these leave policy rules are being updated (3–300 chars)"
          required
          data-testid="policy-confirm-reason"
        />
      </label>

      {saveError && <Alert tone="error">{saveError}</Alert>}
    </form>
  );

  const cards = (
    <div className="ta-lp-sections">
      {!isSuperAdmin && (
        <Alert tone="error">
          Viewing only. Only the Super Admin can modify or publish new company leave policy versions.
        </Alert>
      )}

      {/* M10A: Status Card */}
      <section className="ta-lp-card ta-lp-status-card" aria-label="Policy status" data-testid="lp-status-card">
        <div className="ta-lp-status-top">
          <div className="ta-lp-status-title-wrap">
            <span className="ta-lp-ico is-purple" aria-hidden="true">
              <ShieldCheck size={18} />
            </span>
            <div>
              <h2 className="ta-lp-card-title">Company Leave Policy</h2>
              <p className="ta-lp-card-sub">
                Version {policy?.versionLabel ?? '1.0'} · Effective{' '}
                {policy ? formatDate(policy.effectiveFrom, 'D MMM YYYY') : '21 Dec 2026'}
              </p>
            </div>
          </div>
          <StatusChip label={policy?.isActive !== false ? 'Active' : 'Inactive'} tone="green" />
        </div>

        <div className="ta-lp-status-meta-grid">
          <div className="ta-lp-meta-pill">
            <span>Version</span>
            <strong>v{policy?.versionLabel ?? '1.0'}</strong>
          </div>
          <div className="ta-lp-meta-pill">
            <span>Applies to</span>
            <strong>{policy?.appliesTo ?? 'All employees'}</strong>
          </div>
        </div>

        {policy?.latestVersion && (
          <div className="ta-lp-scheduled-note" role="status">
            Scheduled next: <strong>v{policy.latestVersion.versionLabel}</strong> starting{' '}
            {formatDate(policy.latestVersion.effectiveFrom, 'D MMM YYYY')}.
          </div>
        )}
      </section>

      {/* M10B: Sunday Sandwich */}
      <section className="ta-lp-card" aria-label="Sunday sandwich settings" data-testid="lp-sunday-card">
        <div className="ta-lp-card-head">
          <span className="ta-lp-ico is-indigo" aria-hidden="true">
            <Sun size={18} />
          </span>
          <div>
            <h2 className="ta-lp-card-title">Sunday sandwich</h2>
            <p className="ta-lp-card-sub">Controls when leave counts the adjacent Sunday</p>
          </div>
        </div>

        <div className="ta-lp-toggle-list">
          <ToggleSwitch
            label="Enable Sunday sandwich"
            subtitle="Applies active rules for dates on or after effective date"
            checked={draft.sunday_sandwich.enabled}
            disabled={!isSuperAdmin}
            testId="lp-toggle-sunday-enabled"
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                sunday_sandwich: { ...s.sunday_sandwich, enabled: v },
              }))
            }
          />
          <ToggleSwitch
            label="Saturday leave"
            subtitle="Full-day Saturday leave includes the Sunday after"
            checked={draft.sunday_sandwich.saturday_leave}
            disabled={!isSuperAdmin || !draft.sunday_sandwich.enabled}
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                sunday_sandwich: { ...s.sunday_sandwich, saturday_leave: v },
              }))
            }
          />
          <ToggleSwitch
            label="Monday full day"
            subtitle="Full-day Monday leave includes the Sunday before"
            checked={draft.sunday_sandwich.monday_full}
            disabled={!isSuperAdmin || !draft.sunday_sandwich.enabled}
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                sunday_sandwich: { ...s.sunday_sandwich, monday_full: v },
              }))
            }
          />
          <ToggleSwitch
            label="Monday first half"
            subtitle={`${draft.half_day_sessions.first.start}–${draft.half_day_sessions.first.end} session`}
            checked={draft.sunday_sandwich.monday_first_half}
            disabled={!isSuperAdmin || !draft.sunday_sandwich.enabled}
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                sunday_sandwich: { ...s.sunday_sandwich, monday_first_half: v },
              }))
            }
          />
          <ToggleSwitch
            label="Monday second half"
            subtitle={`${draft.half_day_sessions.second.start}–${draft.half_day_sessions.second.end} session`}
            checked={draft.sunday_sandwich.monday_second_half}
            disabled={!isSuperAdmin || !draft.sunday_sandwich.enabled}
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                sunday_sandwich: { ...s.sunday_sandwich, monday_second_half: v },
              }))
            }
          />
          <ToggleSwitch
            label="Count Sunday only once"
            subtitle="Prevents duplicate charges if both Saturday & Monday are leave"
            checked
            disabled
            lockedLabel="Locked ON"
          />
        </div>
      </section>

      {/* M10B: Government Holiday Sandwich */}
      <section className="ta-lp-card" aria-label="Government holiday sandwich settings" data-testid="lp-holiday-card">
        <div className="ta-lp-card-head">
          <span className="ta-lp-ico is-pink" aria-hidden="true">
            <CalendarHeart size={18} />
          </span>
          <div>
            <h2 className="ta-lp-card-title">Government holiday sandwich</h2>
            <p className="ta-lp-card-sub">Reads approved dates from the Holiday calendar</p>
          </div>
        </div>

        <div className="ta-lp-toggle-list">
          <ToggleSwitch
            label="Enable government holiday sandwich"
            subtitle="Holiday is treated as leave when adjacent working days have leave"
            checked={draft.holiday_sandwich.enabled}
            disabled={!isSuperAdmin}
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                holiday_sandwich: { ...s.holiday_sandwich, enabled: v },
              }))
            }
          />
          <ToggleSwitch
            label="Leave on day before holiday"
            subtitle="Working day immediately before the holiday"
            checked={draft.holiday_sandwich.day_before}
            disabled={!isSuperAdmin || !draft.holiday_sandwich.enabled}
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                holiday_sandwich: { ...s.holiday_sandwich, day_before: v },
              }))
            }
          />
          <ToggleSwitch
            label="Leave on day after holiday"
            subtitle="Working day immediately after the holiday"
            checked={draft.holiday_sandwich.day_after}
            disabled={!isSuperAdmin || !draft.holiday_sandwich.enabled}
            onChange={(v) =>
              setDraft((s) => ({
                ...s,
                holiday_sandwich: { ...s.holiday_sandwich, day_after: v },
              }))
            }
          />
        </div>

        <div className="ta-lp-holiday-preview">
          <div className="m-row-between">
            <span className="ta-lp-mini-label">Holiday calendar preview</span>
            <Link to="/admin/holidays" className="ta-lp-inline-link">
              Manage holidays
            </Link>
          </div>
          {upcomingApprovedHolidays.length === 0 ? (
            <span className="ta-lp-toggle-sub">No upcoming approved non-optional holidays found.</span>
          ) : (
            <div className="ta-lp-chip-wrap">
              {upcomingApprovedHolidays.map((h) => (
                <span key={h.id} className="ta-lp-holiday-pill">
                  {formatDate(h.date, 'D MMM')}: {h.name}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* M10C: Saturday & Sessions Card */}
      <section className="ta-lp-card" aria-label="Saturday and half-day session settings" data-testid="lp-saturday-card">
        <div className="ta-lp-card-head">
          <span className="ta-lp-ico is-teal" aria-hidden="true">
            <Clock3 size={18} />
          </span>
          <div>
            <h2 className="ta-lp-card-title">Saturday &amp; sessions</h2>
            <p className="ta-lp-card-sub">Saturday working hours and half-day rules</p>
          </div>
        </div>

        <div className="m-grid-2">
          <label className="m-field">
            Saturday start
            <input
              type="time"
              aria-label="Saturday shift start"
              value={draft.saturday.start}
              disabled={!isSuperAdmin}
              onChange={(e) =>
                setDraft((s) => ({ ...s, saturday: { ...s.saturday, start: e.target.value } }))
              }
            />
          </label>
          <label className="m-field">
            Saturday end
            <input
              type="time"
              aria-label="Saturday shift end"
              value={draft.saturday.end}
              disabled={!isSuperAdmin}
              onChange={(e) =>
                setDraft((s) => ({ ...s, saturday: { ...s.saturday, end: e.target.value } }))
              }
            />
          </label>
        </div>

        <label className="m-field">
          Saturday full-day leave counts as (days)
          <select
            aria-label="Saturday full-day leave weight"
            value={String(draft.saturday.full_day_leave_counts_as)}
            disabled={!isSuperAdmin}
            onChange={(e) =>
              setDraft((s) => ({
                ...s,
                saturday: { ...s.saturday, full_day_leave_counts_as: Number(e.target.value) },
              }))
            }
          >
            <option value="0.5">0.5 day</option>
            <option value="1">1.0 day</option>
            <option value="1.5">1.5 days</option>
            <option value="2">2.0 days</option>
          </select>
        </label>

        <ToggleSwitch
          label="Allow half-day leave on Saturday"
          subtitle="When off, Saturday leave is always treated as a full day"
          checked={draft.saturday.allow_half_day}
          disabled={!isSuperAdmin}
          onChange={(v) =>
            setDraft((s) => ({ ...s, saturday: { ...s.saturday, allow_half_day: v } }))
          }
        />

        <div className="m-grid-2">
          <label className="m-field">
            First half start
            <input
              type="time"
              aria-label="First half session start"
              value={draft.half_day_sessions.first.start}
              disabled={!isSuperAdmin}
              onChange={(e) =>
                setDraft((s) => ({
                  ...s,
                  half_day_sessions: {
                    ...s.half_day_sessions,
                    first: { ...s.half_day_sessions.first, start: e.target.value },
                  },
                }))
              }
            />
          </label>
          <label className="m-field">
            First half end
            <input
              type="time"
              aria-label="First half session end"
              value={draft.half_day_sessions.first.end}
              disabled={!isSuperAdmin}
              onChange={(e) =>
                setDraft((s) => ({
                  ...s,
                  half_day_sessions: {
                    ...s.half_day_sessions,
                    first: { ...s.half_day_sessions.first, end: e.target.value },
                  },
                }))
              }
            />
          </label>
        </div>

        <div className="m-grid-2">
          <label className="m-field">
            Second half start
            <input
              type="time"
              aria-label="Second half session start"
              value={draft.half_day_sessions.second.start}
              disabled={!isSuperAdmin}
              onChange={(e) =>
                setDraft((s) => ({
                  ...s,
                  half_day_sessions: {
                    ...s.half_day_sessions,
                    second: { ...s.half_day_sessions.second, start: e.target.value },
                  },
                }))
              }
            />
          </label>
          <label className="m-field">
            Second half end
            <input
              type="time"
              aria-label="Second half session end"
              value={draft.half_day_sessions.second.end}
              disabled={!isSuperAdmin}
              onChange={(e) =>
                setDraft((s) => ({
                  ...s,
                  half_day_sessions: {
                    ...s.half_day_sessions,
                    second: { ...s.half_day_sessions.second, end: e.target.value },
                  },
                }))
              }
            />
          </label>
        </div>
      </section>

      {/* M10C: Late Penalty Card */}
      <section className="ta-lp-card" aria-label="Late penalty settings" data-testid="lp-late-card">
        <div className="ta-lp-card-head">
          <span className="ta-lp-ico is-amber" aria-hidden="true">
            <Clock3 size={18} />
          </span>
          <div>
            <h2 className="ta-lp-card-title">Late penalty</h2>
            <p className="ta-lp-card-sub">Monthly late threshold &amp; automatic leave charge</p>
          </div>
        </div>

        <ToggleSwitch
          label="Enable late penalty"
          subtitle="Applies from count-from date onwards"
          checked={draft.late_penalty.enabled}
          disabled={!isSuperAdmin}
          onChange={(v) =>
            setDraft((s) => ({ ...s, late_penalty: { ...s.late_penalty, enabled: v } }))
          }
        />

        <div className="ta-lp-stepper-row">
          <div className="ta-lp-toggle-copy">
            <span className="ta-lp-toggle-title">Start penalty at late #</span>
            <span className="ta-lp-toggle-sub">Lates before this number are count-only</span>
          </div>
          <div className="ta-lp-stepper">
            <button
              type="button"
              className="ta-lp-step-btn"
              aria-label="Decrease late threshold"
              disabled={!isSuperAdmin || !draft.late_penalty.enabled || draft.late_penalty.starts_at <= 1}
              onClick={() =>
                setDraft((s) => ({
                  ...s,
                  late_penalty: { ...s.late_penalty, starts_at: Math.max(1, s.late_penalty.starts_at - 1) },
                }))
              }
            >
              <Minus size={16} aria-hidden="true" />
            </button>
            <strong className="ta-lp-step-val" data-testid="lp-late-starts-at">
              {draft.late_penalty.starts_at}
            </strong>
            <button
              type="button"
              className="ta-lp-step-btn"
              aria-label="Increase late threshold"
              disabled={!isSuperAdmin || !draft.late_penalty.enabled || draft.late_penalty.starts_at >= 31}
              onClick={() =>
                setDraft((s) => ({
                  ...s,
                  late_penalty: { ...s.late_penalty, starts_at: Math.min(31, s.late_penalty.starts_at + 1) },
                }))
              }
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="m-grid-2">
          <label className="m-field">
            Deduction per late (days)
            <select
              aria-label="Deduction per late"
              value={String(draft.late_penalty.deduction_per_late)}
              disabled={!isSuperAdmin || !draft.late_penalty.enabled}
              onChange={(e) =>
                setDraft((s) => ({
                  ...s,
                  late_penalty: { ...s.late_penalty, deduction_per_late: Number(e.target.value) },
                }))
              }
            >
              <option value="0.5">0.5 day</option>
              <option value="1">1.0 day</option>
            </select>
          </label>
          <label className="m-field">
            Count lates from date
            <input
              type="date"
              aria-label="Count lates from date"
              value={draft.late_penalty.count_from}
              disabled={!isSuperAdmin || !draft.late_penalty.enabled}
              onChange={(e) =>
                setDraft((s) => ({
                  ...s,
                  late_penalty: { ...s.late_penalty, count_from: e.target.value },
                }))
              }
            />
          </label>
        </div>

        <ToggleSwitch
          label="Resets monthly"
          subtitle="Late count starts back at 0 on the 1st of each month"
          checked={draft.late_penalty.resets_monthly}
          disabled={!isSuperAdmin || !draft.late_penalty.enabled}
          onChange={(v) =>
            setDraft((s) => ({ ...s, late_penalty: { ...s.late_penalty, resets_monthly: v } }))
          }
        />

        <ToggleSwitch
          label="Sat or Mon morning late adds Sunday"
          subtitle="Penalty on Saturday or Monday first half includes adjacent Sunday"
          checked={draft.late_penalty.adds_sunday_on_sat_or_mon_morning}
          disabled={!isSuperAdmin || !draft.late_penalty.enabled}
          onChange={(v) =>
            setDraft((s) => ({
              ...s,
              late_penalty: { ...s.late_penalty, adds_sunday_on_sat_or_mon_morning: v },
            }))
          }
        />
      </section>

      {/* M10D: Deduction Order & Covered Types */}
      <section className="ta-lp-card" aria-label="Deduction order and leave types covered" data-testid="lp-deduction-card">
        <div className="ta-lp-card-head">
          <div>
            <h2 className="ta-lp-card-title">Deduction order</h2>
            <p className="ta-lp-card-sub">Determines how leave &amp; penalty days consume balance</p>
          </div>
        </div>

        <div className="ta-lp-order-options" role="radiogroup" aria-label="Deduction order">
          {[
            {
              value: ['balance', 'lop'] as const,
              key: 'balance-first',
              title: '1. Leave Balance → 2. Loss of Pay (LOP)',
              sub: 'Uses available eligible leave balance first; uncovered days become LOP.',
            },
            {
              value: ['lop', 'balance'] as const,
              key: 'lop-first',
              title: '1. Loss of Pay (LOP) → 2. Leave Balance',
              sub: 'Applies extra days directly as unpaid LOP before drawing balance.',
            },
          ].map((opt) => {
            const active =
              draft.deduction_order[0] === opt.value[0] && draft.deduction_order[1] === opt.value[1];
            return (
              <button
                key={opt.key}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={!isSuperAdmin}
                className={`ta-lp-order-btn${active ? ' is-active' : ''}`}
                onClick={() =>
                  setDraft((s) => ({ ...s, deduction_order: [...opt.value] }))
                }
              >
                <div className="ta-lp-toggle-copy">
                  <span className="ta-lp-toggle-title">{opt.title}</span>
                  <span className="ta-lp-toggle-sub">{opt.sub}</span>
                </div>
                {active && <Check size={16} strokeWidth={2.5} className="ta-lp-order-check" aria-hidden="true" />}
              </button>
            );
          })}
        </div>

        <div className="ta-lp-divider" />

        <div className="ta-lp-card-head" style={{ marginBottom: 4 }}>
          <div>
            <h3 className="ta-lp-card-title" style={{ fontSize: 15 }}>Leave types covered</h3>
            <p className="ta-lp-card-sub">Select which leave types trigger sandwich &amp; policy rules</p>
          </div>
        </div>

        <div className="ta-lp-types-grid" role="group" aria-label="Leave types covered">
          {selectablePaidLeaveTypes.map((lt) => {
            const checked = draft.leave_types_covered.includes(lt.code);
            return (
              <button
                key={lt.code}
                type="button"
                aria-pressed={checked}
                disabled={!isSuperAdmin}
                className={`ta-lp-type-chip${checked ? ' is-selected' : ''}`}
                onClick={() => toggleCoveredType(lt.code)}
                data-testid={`lp-type-${lt.code}`}
              >
                {checked && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
                <span>{lt.name}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );

  const saveBar = isSuperAdmin && hasChanges && (
    <div className="ta-lp-save-bar" role="region" aria-label="Unsaved policy changes" data-testid="lp-save-bar">
      <div className="ta-lp-save-bar-copy">
        <strong>
          {diffs.length} unsaved {diffs.length === 1 ? 'change' : 'changes'}
        </strong>
        <span>Saves as immutable v{nextVersionLabel}</span>
      </div>
      <div className="ta-lp-save-bar-actions">
        <button
          type="button"
          className="ta-lp-bar-discard"
          onClick={() => setDraft(cloneCompanyLeavePolicySettings(baseSettings))}
          aria-label="Discard unsaved changes"
        >
          <RotateCcw size={15} aria-hidden="true" />
          <span>Discard</span>
        </button>
        <button
          type="button"
          className="ta-lp-bar-save"
          onClick={openConfirmModal}
          aria-label="Review and save policy changes"
          data-testid="lp-open-confirm-btn"
        >
          <span>Save changes</span>
        </button>
      </div>
    </div>
  );

  if (isMobile) {
    return (
      <div className={`m-stack${hasChanges && isSuperAdmin ? ' ta-lp-has-savebar' : ''}`}>
        <MobilePageHeader
          backTo="/admin/more"
          backLabel="Back to More"
          title="Leave policy"
          subtitle="Sandwich & late penalty rules"
          action={
            <Link
              to="/admin/settings/leave-policy/history"
              className="m-icon-pill"
              aria-label="View policy history"
              data-testid="lp-history-link"
            >
              <History size={18} aria-hidden="true" />
            </Link>
          }
        />

        {error && <InlineError message={error} onRetry={() => void load()} />}
        {loading ? (
          <div className="m-card">
            <SkeletonRows rows={5} />
          </div>
        ) : (
          cards
        )}

        {saveBar}

        <BottomSheet
          open={confirmOpen}
          title="Save leave policy"
          subtitle={`Creates immutable version v${nextVersionLabel}`}
          onClose={() => {
            if (!saving) setConfirmOpen(false);
          }}
          footer={
            <>
              <button
                type="button"
                className="m-pill-btn"
                disabled={saving}
                onClick={() => setConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="ta-save-company-policy-form"
                className="m-pill-btn primary"
                disabled={saving}
                data-testid="lp-confirm-save-btn"
              >
                {saving ? 'Saving…' : 'Confirm & save'}
              </button>
            </>
          }
        >
          {confirmBody}
        </BottomSheet>
      </div>
    );
  }

  return (
    <div className="ta-lp-desktop-wrap">
      <PageHeader
        eyebrow="SETTINGS"
        title="Leave policy"
        description="Configure Sunday sandwich, government holiday sandwich, Saturday & late penalty rules. Each save creates a new immutable version."
        actions={
          <div className="action-row">
            <Link to="/admin/office-settings" className="btn ghost">
              <ArrowLeft size={15} /> Office settings
            </Link>
            <Link to="/admin/settings/leave-policy/history" className="btn ghost" aria-label="View policy history">
              <History size={15} /> History
            </Link>
          </div>
        }
      />

      {error && <InlineError message={error} onRetry={() => void load()} />}
      {loading ? <SkeletonRows rows={6} /> : cards}
      {saveBar}

      <Dialog
        open={confirmOpen}
        title="Save leave policy"
        description={`Creates immutable version v${nextVersionLabel}. Existing past dates are never rewritten.`}
        onClose={() => {
          if (!saving) setConfirmOpen(false);
        }}
        footer={
          <>
            <button type="button" className="btn ghost" disabled={saving} onClick={() => setConfirmOpen(false)}>
              Cancel
            </button>
            <button
              type="submit"
              form="ta-save-company-policy-form"
              className="btn primary"
              disabled={saving}
              data-testid="lp-confirm-save-btn"
            >
              {saving ? 'Saving…' : 'Confirm & save'}
            </button>
          </>
        }
      >
        {confirmBody}
      </Dialog>
    </div>
  );
}
