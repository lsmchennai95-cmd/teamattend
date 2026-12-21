import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronRight, Leaf, Plus } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { PageHeader as MobilePageHeader, PullToRefresh, StatusChip } from '@/components/mobile';
import { BottomSheet } from '@/components/mobile';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { clearHolidayYearCache } from '@/services/supabase/office-settings.service';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/features/auth/hooks/useSession';
import { useCompanyLeavePolicy } from '@/features/policies/hooks/useCompanyLeavePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { formatDate } from '@/utils/date';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import {
  computeNextCreditCycleProgress,
  diffCalendarDays,
  formatDerivedChargeSummaryLine,
  formatLeavePageHeroDisplay,
} from '@/lib/traineeLeave';
import type { LeaveRecord, LeaveTypeOption } from '@/types';
import type { WithId } from '@/services/supabase/realtime';
import { canCancelLeaveOnDate, computeRefundablePaidDays, isPastLeaveCancelLocked } from '@/lib/leaveRules';
import { ApplyLeaveSheet } from '../components/ApplyLeaveSheet';
import { CancelLeaveSheet } from '../components/CancelLeaveSheet';
import { LeaveForm } from '../components/LeaveForm';
import { PastLeaveCancelNotice } from '../components/PastLeaveCancelNotice';
import { useActiveLeaveTypes, useMyLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '@/services/supabase/leave.service';

const fmt = (n: number) => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

function shortLeaveTypeChipLabel(name?: string, fallback?: string): string {
  const raw = (name || fallback || 'Leave').trim();
  const stripped = raw.replace(/\s+leave$/i, '').trim();
  if (/loss\s*of\s*pay|unpaid/i.test(stripped)) return 'LOP';
  return stripped || raw;
}

function leaveDateSubline(r: Pick<LeaveRecord, 'startDate' | 'endDate' | 'leaveType' | 'session'>): string {
  const datePart =
    r.endDate !== r.startDate
      ? `${formatDate(r.startDate, 'ddd, D MMM')} – ${formatDate(r.endDate, 'ddd, D MMM')}`
      : formatDate(r.startDate, 'ddd, D MMM YYYY');
  const modePart =
    r.leaveType === 'Half Day' ? (r.session === 'pm' ? 'Afternoon' : 'Morning') : 'Full day';
  return `${datePart} · ${modePart}`;
}

const LEAVE_HERO_RING_SIZE = 98;
const LEAVE_HERO_RING_STROKE = 9;
const LEAVE_HERO_RING_RADIUS = (LEAVE_HERO_RING_SIZE - LEAVE_HERO_RING_STROKE) / 2;
const LEAVE_HERO_RING_CIRC = 2 * Math.PI * LEAVE_HERO_RING_RADIUS;

export default function RecordLeavePage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const { config } = useOfficeConfig();
  const today = useOfficeToday();
  const { data, loading, error, retry } = useMyLeave(profile?.uid);
  const leaveTypes = useActiveLeaveTypes();
  const [applyOpen, setApplyOpen] = useState(false);
  const [detailRecord, setDetailRecord] = useState<WithId<LeaveRecord> | null>(null);
  const [cancellingRecord, setCancellingRecord] = useState<WithId<LeaveRecord> | null>(null);
  const [activeTab, setActiveTab] = useState<'applied' | 'credits'>('applied');
  const allSorted = useMemo(() => sortByStartDesc(data), [data]);
  const recent = allSorted.slice(0, 5);
  const balance = useLeaveBalance(profile);
  const companyPolicy = useCompanyLeavePolicy(today);
  const currentYear = Number(today.slice(0, 4));
  const currentYearPrefix = `${currentYear}-`;

  const leaveTypeById = useMemo(() => {
    const map = new Map<string, LeaveTypeOption>();
    for (const lt of leaveTypes.data) map.set(lt.id, lt);
    return map;
  }, [leaveTypes.data]);

  // Used chips per leave type for types the employee actually has used this year (including LOP split)
  const usedTypeChips = useMemo(() => {
    const totals = new Map<string, number>();
    for (const r of data) {
      if (r.status !== 'approved' && r.status !== 'recorded') continue;
      const inYear =
        r.dates && r.dates.length > 0
          ? r.dates.some((d) => d.startsWith(currentYearPrefix))
          : r.startDate.startsWith(currentYearPrefix);
      if (!inYear) continue;

      const lt = r.leaveTypeId ? leaveTypeById.get(r.leaveTypeId) : undefined;
      const isExplicitLop =
        lt?.countsTowardBalance === false ||
        Boolean(r.leaveTypeName && /loss\s*of\s*pay|unpaid/i.test(r.leaveTypeName));

      if (r.dayDetails && r.dayDetails.length > 0) {
        let paidInYear = 0;
        let lopInYear = 0;
        for (const d of r.dayDetails) {
          if (!d.date.startsWith(currentYearPrefix)) continue;
          if (isExplicitLop || d.isLop) lopInYear += d.portion;
          else paidInYear += d.portion;
        }
        if (paidInYear > 0) {
          const label = shortLeaveTypeChipLabel(r.leaveTypeName, r.leaveType);
          totals.set(label, (totals.get(label) ?? 0) + paidInYear);
        }
        if (lopInYear > 0) {
          totals.set('LOP', (totals.get('LOP') ?? 0) + lopInYear);
        }
        continue;
      }

      const yearDays =
        r.dates && r.dates.length > 0 && r.leaveType !== 'Half Day'
          ? r.dates.filter((d) => d.startsWith(currentYearPrefix)).length
          : r.duration ?? 0;

      if (isExplicitLop) {
        totals.set('LOP', (totals.get('LOP') ?? 0) + yearDays);
      } else {
        const paid = typeof r.paidDays === 'number' ? r.paidDays : yearDays;
        const lop = typeof r.lopDays === 'number' ? r.lopDays : 0;
        if (paid > 0) {
          const label = shortLeaveTypeChipLabel(r.leaveTypeName, r.leaveType);
          totals.set(label, (totals.get(label) ?? 0) + paid);
        }
        if (lop > 0) {
          totals.set('LOP', (totals.get('LOP') ?? 0) + lop);
        }
      }
    }
    for (const d of balance.derivedDays) {
      if (d.status !== 'active' || !d.chargeDate.startsWith(currentYearPrefix)) continue;
      if (d.paidPortion > 0) {
        const derivedChipLabel =
          d.chargeKind === 'holiday_sandwich'
            ? 'Holiday sandwich'
            : d.chargeKind === 'late_penalty'
              ? 'Late penalty'
              : 'Sunday sandwich';
        totals.set(derivedChipLabel, (totals.get(derivedChipLabel) ?? 0) + d.paidPortion);
      }
      if (d.lopPortion > 0) {
        totals.set('LOP', (totals.get('LOP') ?? 0) + d.lopPortion);
      }
    }
    return [...totals.entries()]
      .filter(([, amt]) => amt > 0)
      .map(([label, amt]) => ({ label, amount: Math.round(amt * 100) / 100 }));
  }, [data, balance.derivedDays, currentYearPrefix, leaveTypeById]);

  const appliedAndCancelled = useMemo(
    () =>
      allSorted.filter(
        (r) => r.status === 'approved' || r.status === 'recorded' || r.status === 'cancelled',
      ),
    [allSorted],
  );

  const upcomingList = useMemo(
    () =>
      appliedAndCancelled
        .filter((r) => (r.endDate || r.startDate) >= today)
        .sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [appliedAndCancelled, today],
  );

  const earlierList = useMemo(
    () => appliedAndCancelled.filter((r) => (r.endDate || r.startDate) < today),
    [appliedAndCancelled, today],
  );

  const leaveTypesRetry = leaveTypes.retry;
  const balanceRetry = balance.retry;
  const handleRefreshLeave = useCallback(() => {
    clearHolidayYearCache();
    invalidateCalendarCache('all');
    retry();
    leaveTypesRetry();
    balanceRetry();
  }, [retry, leaveTypesRetry, balanceRetry]);

  if (isMobile) {
    const avail = balance.balance?.balance ?? 0;
    const usedTotal = balance.balance?.used ?? 0;
    const trainee = balance.balance?.traineeCredit ?? null;
    const earnedTotal =
      balance.balance?.earned ?? (trainee ? trainee.earned : Math.max(avail + usedTotal, avail, 0));
    const nextCreditShort = trainee ? formatDate(trainee.nextCreditDate, 'D MMM') : null;
    const hero = formatLeavePageHeroDisplay({
      used: usedTotal,
      earned: earnedTotal,
      available: avail,
      year: currentYear,
      monthlyCredit: trainee?.monthlyCredit ?? 1,
      nextCreditDateShort: nextCreditShort,
    });
    const ringOffset = LEAVE_HERO_RING_CIRC * (1 - hero.progress);
    const cycle = trainee
      ? computeNextCreditCycleProgress({
          joinedDate: trainee.joinedDate,
          today,
          nextCreditDate: trainee.nextCreditDate,
        })
      : null;

    const renderLeaveCard = (r: WithId<LeaveRecord>) => {
      const isCancelled = r.status === 'cancelled';
      const canSelfCancel = canCancelLeaveOnDate(r, today);
      const isLop = (r.lopDays ?? 0) > 0 || computeRefundablePaidDays(r) < r.duration;
      const cancelNote = r.cancelReason || r.reviewNote;

      return (
        <article
          key={r.id}
          className={`m-leave-item-card ${isCancelled ? 'is-cancelled' : 'is-applied'}`}
          data-testid={`leave-item-card-${r.id}`}
        >
          <button
            type="button"
            className="m-leave-item-main m-leave-item-trigger"
            onClick={() => setDetailRecord(r)}
            aria-label={`View leave details for ${r.leaveTypeName || r.leaveType} on ${formatDate(r.startDate, 'D MMM YYYY')}`}
            data-testid={`leave-item-details-btn-${r.id}`}
          >
            <div className={`m-leave-date-badge ${isCancelled ? 'is-muted' : ''}`} aria-hidden="true">
              <strong>{formatDate(r.startDate, 'D')}</strong>
              <span>{formatDate(r.startDate, 'MMM')}</span>
            </div>

            <div className="m-leave-item-copy">
              <div className="m-leave-item-title-row">
                <strong>
                  {r.leaveTypeName || r.leaveType} · {fmt(r.duration)} {r.duration === 1 ? 'day' : 'days'}
                </strong>
                {isLop && <StatusChip label="LOP" tone="red" />}
              </div>
              <span className="m-leave-item-sub">{leaveDateSubline(r)}</span>
            </div>

            <StatusChip label={isCancelled ? 'Cancelled' : 'Applied'} tone={isCancelled ? 'grey' : 'green'} />
          </button>

          {!isCancelled && r.reason && (
            <p className="m-leave-item-note">{r.reason}</p>
          )}

          {isCancelled && cancelNote && (
            <div className="m-leave-cancel-reason-box" data-testid="leave-cancelled-reason-box">
              <strong>Reason:</strong> {cancelNote}
            </div>
          )}

          {canSelfCancel && (
            <button
              type="button"
              className="m-leave-item-cancel-btn"
              onClick={() => setCancellingRecord(r)}
              data-testid={`cancel-leave-btn-${r.id}`}
            >
              Cancel leave
            </button>
          )}
        </article>
      );
    };

    return (
      <>
        <PullToRefresh onRefresh={handleRefreshLeave} className="m-leave-page">
          <MobilePageHeader
            title="Leave"
            action={
              <button
                type="button"
                className="m-leave-apply-btn"
                onClick={() => setApplyOpen(true)}
                disabled={!profile || !config.employeesCanRecordOwnLeave}
              >
                <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
                <span>Apply</span>
              </button>
            }
          />

          {balance.error && <InlineError message={balance.error} onRetry={balance.retry} />}

          {balance.loading ? (
            <div className="m-card">
              <SkeletonRows rows={3} />
            </div>
          ) : balance.noPolicyAssigned ? (
            <div className="m-card">
              <EmptyState text="No leave policy assigned yet. Ask your administrator." />
            </div>
          ) : (
            <section
              className="m-leave-hero-card m-leave-hero-m05y"
              data-testid="leave-balance-summary"
              aria-label="Leave balance summary"
            >
              <span className="m-leave-hero-circle-a" aria-hidden="true" />
              <span className="m-leave-hero-circle-b" aria-hidden="true" />

              <div className="m-leave-hero-top">
                <div
                  className="m-leave-hero-ring m-leave-hero-ring-98"
                  role="img"
                  aria-label={`${hero.ringRatioText} used (${Math.round(hero.progress * 100)}%)`}
                >
                  <svg
                    width={LEAVE_HERO_RING_SIZE}
                    height={LEAVE_HERO_RING_SIZE}
                    viewBox={`0 0 ${LEAVE_HERO_RING_SIZE} ${LEAVE_HERO_RING_SIZE}`}
                    aria-hidden="true"
                  >
                    <circle
                      cx={LEAVE_HERO_RING_SIZE / 2}
                      cy={LEAVE_HERO_RING_SIZE / 2}
                      r={LEAVE_HERO_RING_RADIUS}
                      fill="none"
                      stroke="rgba(255, 255, 255, 0.22)"
                      strokeWidth={LEAVE_HERO_RING_STROKE}
                    />
                    {hero.progress > 0 && (
                      <circle
                        cx={LEAVE_HERO_RING_SIZE / 2}
                        cy={LEAVE_HERO_RING_SIZE / 2}
                        r={LEAVE_HERO_RING_RADIUS}
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth={LEAVE_HERO_RING_STROKE}
                        strokeLinecap="round"
                        strokeDasharray={LEAVE_HERO_RING_CIRC}
                        strokeDashoffset={ringOffset}
                        transform={`rotate(-90 ${LEAVE_HERO_RING_SIZE / 2} ${LEAVE_HERO_RING_SIZE / 2})`}
                      />
                    )}
                  </svg>
                  <div className="m-leave-hero-ring-center">
                    <strong data-testid="leave-hero-ratio">{hero.ringRatioText}</strong>
                    <span>used</span>
                  </div>
                </div>

                <div className="m-leave-hero-copy">
                  <span className="m-leave-hero-kicker">Leave balance · {currentYear}</span>
                  <strong className="m-leave-hero-headline" data-testid="leave-hero-headline">
                    {hero.headline}
                  </strong>
                  <span className="m-leave-hero-sub">{hero.subline}</span>
                  {hero.amberChip && earnedTotal <= 0 && (
                    <span className="m-leave-hero-amber-chip" data-testid="leave-hero-amber-chip">
                      {hero.amberChip}
                    </span>
                  )}
                </div>
              </div>

              {usedTypeChips.length > 0 && (
                <div className="m-leave-glass-chips" data-testid="leave-hero-type-chips">
                  {usedTypeChips.map((chip) => (
                    <span key={chip.label} className="m-leave-glass-chip">
                      {chip.label} · {fmt(chip.amount)}d
                    </span>
                  ))}
                </div>
              )}

              {trainee && cycle && (
                <div className="m-leave-hero-bottom-strip" data-testid="leave-hero-credit-strip">
                  <div className="m-row-between" style={{ fontSize: 12.5 }}>
                    <span>
                      Next credit +{fmt(trainee.monthlyCredit)}{' '}
                      {trainee.monthlyCredit === 1 ? 'day' : 'days'} · {formatDate(trainee.nextCreditDate, 'D MMM')}
                    </span>
                    <strong>
                      {cycle.daysRemaining} {cycle.daysRemaining === 1 ? 'day' : 'days'}
                    </strong>
                  </div>
                  <div className="m-leave-credit-track" aria-hidden="true">
                    <div
                      className="m-leave-credit-fill"
                      style={{ width: `${Math.round(cycle.progressRatio * 100)}%` }}
                    />
                  </div>
                </div>
              )}
            </section>
          )}

          {trainee && (
            <div className="m-segmented" role="tablist" aria-label="Leave sections">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'applied'}
                className={`m-seg-btn ${activeTab === 'applied' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('applied')}
                data-testid="tab-applied-leave"
              >
                Applied leave
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'credits'}
                className={`m-seg-btn ${activeTab === 'credits' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('credits')}
                data-testid="tab-leave-credits"
              >
                Leave credits
              </button>
            </div>
          )}

          {(!trainee || activeTab === 'applied') && (
            <section className="m-stack" aria-label="Applied leave">
              {error && <InlineError message={error} onRetry={retry} />}

              {loading ? (
                <div className="m-card">
                  <SkeletonRows rows={3} />
                </div>
              ) : appliedAndCancelled.length === 0 ? (
                <div className="m-card">
                  <EmptyState text="No leave applied yet" />
                </div>
              ) : (
                <>
                  {upcomingList.length > 0 && (
                    <div className="m-leave-group" data-testid="leave-group-upcoming">
                      <h2 className="m-leave-group-heading">UPCOMING</h2>
                      <div className="m-list">{upcomingList.map(renderLeaveCard)}</div>
                    </div>
                  )}

                  {earlierList.length > 0 && (
                    <div className="m-leave-group" data-testid="leave-group-earlier">
                      <h2 className="m-leave-group-heading">EARLIER</h2>
                      <div className="m-list">{earlierList.map(renderLeaveCard)}</div>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {trainee && activeTab === 'credits' && (
            <section
              className="m-card m-leave-credits-card"
              data-testid="leave-credits-timeline-card"
              aria-label="Leave credits timeline"
            >
              <div className="m-leave-card-head">
                <strong>Leave credits</strong>
                <Link
                  to="/employee/leave/credits"
                  className="m-leave-card-link"
                  data-testid="see-all-credits-link"
                >
                  <span>See all</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </Link>
              </div>

              <div className="m-leave-htl">
                {trainee.latestTimeline.map((step, idx) => {
                  const daysAway = Math.max(0, diffCalendarDays(today, step.date));
                  const monthShort = formatDate(step.date, 'MMM');
                  const amt = step.creditAmount || trainee.monthlyCredit;
                  const amtLabel =
                    step.status === 'joined'
                      ? 'Joined'
                      : `+${fmt(amt)} ${amt === 1 ? 'day' : 'days'}`;
                  const connectorGreen = step.status === 'credited';

                  return (
                    <div key={step.id} className="m-leave-htl-step-wrap">
                      <div className="m-leave-htl-node-col">
                        <span
                          className={`m-leave-htl-circle is-${step.status}`}
                          aria-hidden="true"
                        >
                          {step.status === 'credited' ? (
                            <Check size={16} strokeWidth={3} />
                          ) : step.status === 'next' ? (
                            `${daysAway}d`
                          ) : step.status === 'joined' ? (
                            '0d'
                          ) : (
                            `+${fmt(amt)}`
                          )}
                        </span>
                        <strong className="m-leave-htl-month">{monthShort}</strong>
                        <span className="m-leave-htl-amt">{amtLabel}</span>
                      </div>
                      {idx < trainee.latestTimeline.length - 1 && (
                        <span
                          className={`m-leave-htl-line ${connectorGreen ? 'is-green' : ''}`}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              <p className="m-leave-credits-caption">
                {fmt(trainee.monthlyCredit)} {trainee.monthlyCredit === 1 ? 'day' : 'days'} is added on the 1st of
                every month. Balance starts fresh each 1 Jan.
              </p>
            </section>
          )}

          <section
            className="m-card m-stack"
            style={{ gap: 8 }}
            data-testid="employee-leave-policy-rules-card"
            aria-label="Company leave policy rules"
          >
            <div className="m-row-between">
              <strong style={{ fontSize: 14 }}>Company leave rules</strong>
              <StatusChip
                label={`v${companyPolicy.policy.versionLabel} · from ${formatDate(companyPolicy.policy.effectiveFrom, 'D MMM YYYY')}`}
                tone="indigo"
              />
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--ta-m-muted)', display: 'grid', gap: 4 }}>
              <li>
                Sunday sandwich:{' '}
                {companyPolicy.policy.settings.sunday_sandwich.enabled
                  ? [
                      companyPolicy.policy.settings.sunday_sandwich.saturday_leave ? 'Saturday leave' : null,
                      companyPolicy.policy.settings.sunday_sandwich.monday_full ? 'Monday full day' : null,
                      companyPolicy.policy.settings.sunday_sandwich.monday_first_half ? 'Monday morning (AM)' : null,
                      companyPolicy.policy.settings.sunday_sandwich.monday_second_half ? 'Monday afternoon (PM)' : null,
                    ]
                      .filter(Boolean)
                      .join(', ')
                  : 'Off'}
                {companyPolicy.policy.settings.sunday_sandwich.enabled ? ' (Sunday counted once)' : ''}
              </li>
              <li>
                Saturday ({companyPolicy.policy.settings.saturday.start}–{companyPolicy.policy.settings.saturday.end}):{' '}
                {companyPolicy.policy.settings.saturday.full_day_leave_counts_as} day ·{' '}
                {companyPolicy.policy.settings.saturday.allow_half_day ? 'Half-day allowed' : 'Full day only'}
              </li>
              <li>
                Deduction order:{' '}
                {companyPolicy.policy.settings.deduction_order
                  .map((s) => (s === 'balance' ? 'Available balance' : 'Loss of Pay (LOP)'))
                  .join(' → ')}
              </li>
            </ul>
          </section>
        </PullToRefresh>

        {profile && (
          <>
            <ApplyLeaveSheet
              open={applyOpen}
              onClose={() => setApplyOpen(false)}
              profile={profile}
              today={today}
              onApplied={handleRefreshLeave}
            />
            <BottomSheet
              open={detailRecord !== null}
              title="Leave details"
              subtitle={detailRecord ? leaveDateSubline(detailRecord) : undefined}
              onClose={() => setDetailRecord(null)}
            >
              {detailRecord && (() => {
                const isCancelledDetail = detailRecord.status === 'cancelled';
                const canCancelDetail = canCancelLeaveOnDate(detailRecord, today);
                const pastCancelLockedDetail = isPastLeaveCancelLocked(detailRecord, today);
                const cancelNoteDetail = detailRecord.cancelReason || detailRecord.reviewNote;
                const isLopDetail =
                  (detailRecord.lopDays ?? 0) > 0 || computeRefundablePaidDays(detailRecord) < detailRecord.duration;
                const linkedDerivedDetail = !isCancelledDetail
                  ? balance.derivedDays.filter(
                      (d) => d.status === 'active' && d.sourceRequestIds.includes(detailRecord.id),
                    )
                  : [];
                return (
                  <div className="m-stack" data-testid="leave-details-sheet">
                    <div className="m-row-between">
                      <strong style={{ fontSize: 16 }}>
                        {detailRecord.leaveTypeName || detailRecord.leaveType}
                      </strong>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {isLopDetail && <StatusChip label="LOP" tone="red" />}
                        <StatusChip
                          label={isCancelledDetail ? 'Cancelled' : 'Applied'}
                          tone={isCancelledDetail ? 'grey' : 'green'}
                        />
                      </div>
                    </div>

                    <div className="m-list-card">
                      <div className="m-list-row">
                        <div className="m-list-row-body">
                          <div className="m-list-row-title">Duration</div>
                          <div className="m-list-row-sub">
                            {fmt(detailRecord.duration)} {detailRecord.duration === 1 ? 'day' : 'days'}
                          </div>
                        </div>
                      </div>
                      <div className="m-list-row">
                        <div className="m-list-row-body">
                          <div className="m-list-row-title">Reason</div>
                          <div className="m-list-row-sub">{detailRecord.reason || '—'}</div>
                        </div>
                      </div>
                      {isCancelledDetail && cancelNoteDetail && (
                        <div className="m-list-row">
                          <div className="m-list-row-body">
                            <div className="m-list-row-title">Cancellation reason</div>
                            <div className="m-list-row-sub">{cancelNoteDetail}</div>
                          </div>
                        </div>
                      )}
                    </div>

                    {linkedDerivedDetail.length > 0 && (
                      <div className="m-list-card" data-testid="leave-detail-sandwich-list">
                        {linkedDerivedDetail.map((d) => (
                          <div key={d.id} className="m-list-row">
                            <div className="m-list-row-body">
                              <div className="m-list-row-title">{formatDerivedChargeSummaryLine(d)}</div>
                              <div className="m-list-row-sub">{d.reasonText}</div>
                            </div>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              {d.paidPortion > 0 && (
                                <StatusChip
                                  label={`${fmt(d.paidPortion)}d leave`}
                                  tone={d.chargeKind === 'holiday_sandwich' ? 'pink' : d.chargeKind === 'late_penalty' ? 'late' : 'orange'}
                                />
                              )}
                              {d.lopPortion > 0 && (
                                <StatusChip label={`${fmt(d.lopPortion)}d LOP`} tone="red" />
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {canCancelDetail && (
                      <button
                        type="button"
                        className="m-leave-item-cancel-btn"
                        onClick={() => {
                          const target = detailRecord;
                          setDetailRecord(null);
                          setCancellingRecord(target);
                        }}
                      >
                        Cancel leave
                      </button>
                    )}

                    {pastCancelLockedDetail && <PastLeaveCancelNotice />}
                  </div>
                );
              })()}
            </BottomSheet>
            <CancelLeaveSheet
              open={cancellingRecord !== null}
              record={cancellingRecord}
              availableBalance={balance.balance?.balance ?? null}
              lastClosedMonth={config.lastClosedMonth}
              actorUid={profile.uid}
              onClose={() => setCancellingRecord(null)}
              onCancelled={handleRefreshLeave}
            />
          </>
        )}
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Leave"
        description={
          config.employeesCanRecordOwnLeave
            ? 'Apply leave instantly and view your upcoming or past entries.'
            : 'Your leave balance and recent leave. Your administrator records leave for you.'
        }
      />
      <div className="content-grid">
        {profile && config.employeesCanRecordOwnLeave && <LeaveForm profile={profile} today={today} />}
        {!config.employeesCanRecordOwnLeave && (
          <Card title="Leave is recorded by your administrator" className="leave-form-card">
            <EmptyState text="Contact your administrator to add or change leave. Your entries appear here and in leave history." />
          </Card>
        )}
        <Card title="Applied leave" subtitle="Your latest entries" className="activity-card">
          {error ? (
            <InlineError message={error} onRetry={retry} />
          ) : recent.length ? (
            <div className="activity-list">
              {recent.map((r) => (
                <div className="activity-row" key={r.id}>
                  <div className="activity-icon">
                    <Leaf size={15} />
                  </div>
                  <span className="activity-copy">
                    <b>
                      {formatDate(r.startDate, 'MMM D, YYYY')}
                      {r.endDate !== r.startDate ? ` – ${formatDate(r.endDate, 'MMM D')}` : ''}
                    </b>
                    <small>
                      {r.leaveTypeName ? `${r.leaveTypeName} · ` : ''}
                      {r.reason || r.leaveType}
                      {(r.lopDays ?? 0) > 0 ? ' · LOP' : ''}
                    </small>
                  </span>
                  <div className="action-row" style={{ gap: 6 }}>
                    <Badge tone={r.status === 'cancelled' ? 'grey' : 'green'}>
                      {r.status === 'cancelled' ? 'Cancelled' : `Applied (${fmt(r.duration)}d)`}
                    </Badge>
                    {canCancelLeaveOnDate(r, today) && (
                      <button
                        type="button"
                        className="btn subtle table-action"
                        onClick={() => setCancellingRecord(r)}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text="No leave applied yet." />
          )}
        </Card>
      </div>
      {profile && (
        <CancelLeaveSheet
          open={cancellingRecord !== null}
          record={cancellingRecord}
          availableBalance={balance.balance?.balance ?? null}
          lastClosedMonth={config.lastClosedMonth}
          actorUid={profile.uid}
          onClose={() => setCancellingRecord(null)}
          onCancelled={handleRefreshLeave}
        />
      )}
    </>
  );
}
