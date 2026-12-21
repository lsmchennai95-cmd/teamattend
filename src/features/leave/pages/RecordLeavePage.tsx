import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, Check, ChevronRight, Leaf, Plus } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { BottomSheet, PullToRefresh, StatusChip } from '@/components/mobile';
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
  type TraineeTimelineStep,
} from '@/lib/traineeLeave';
import type { DerivedLeaveDay, LeaveRecord, LeaveTypeOption, UserProfile } from '@/types';
import type { WithId } from '@/services/supabase/realtime';
import { canCancelLeaveOnDate, isPastLeaveCancelLocked } from '@/lib/leaveRules';
import { addMonths, monthFirst, monthOfKey } from '@/lib/time';
import { ApplyLeaveSheet } from '../components/ApplyLeaveSheet';
import { CancelLeaveSheet } from '../components/CancelLeaveSheet';
import { LeaveForm } from '../components/LeaveForm';
import { PastLeaveCancelNotice } from '../components/PastLeaveCancelNotice';
import { useActiveLeaveTypes, useMyLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '@/services/supabase/leave.service';
import {
  buildLeaveRequestCardModel,
  computeMonthLeaveBreakdown,
  fmtLeaveNum,
  groupLeaveCardsByMonth,
  partitionLeaveCards,
  type LeaveFilterTab,
  type LeaveRequestCardModel,
} from '../utils/leavePageModel';

const fmt = fmtLeaveNum;

function leaveDateSubline(r: Pick<LeaveRecord, 'startDate' | 'endDate' | 'leaveType' | 'session'>): string {
  const datePart =
    r.endDate !== r.startDate
      ? `${formatDate(r.startDate, 'ddd, D MMM')} – ${formatDate(r.endDate, 'ddd, D MMM')}`
      : formatDate(r.startDate, 'ddd, D MMM YYYY');
  const modePart =
    r.leaveType === 'Half Day' ? (r.session === 'pm' ? 'Afternoon' : 'Morning') : 'Full day';
  return `${datePart} · ${modePart}`;
}

const LEAVE_HERO_RING_SIZE = 84;
const LEAVE_HERO_RING_STROKE = 8;
const LEAVE_HERO_RING_RADIUS = (LEAVE_HERO_RING_SIZE - LEAVE_HERO_RING_STROKE) / 2;
const LEAVE_HERO_RING_CIRC = 2 * Math.PI * LEAVE_HERO_RING_RADIUS;

export interface MobileLeaveViewProps {
  today: string;
  currentYear: number;
  avail: number;
  usedTotal: number;
  earnedTotal: number;
  trainee: {
    joinedDate: string;
    monthlyCredit: number;
    nextCreditDate: string;
    latestTimeline: TraineeTimelineStep[];
  } | null;
  leaveRequests: WithId<LeaveRecord>[];
  derivedDays: WithId<DerivedLeaveDay>[];
  derivedReadable: boolean;
  leaveTypeById: ReadonlyMap<string, LeaveTypeOption>;
  canApply: boolean;
  loading: boolean;
  balanceLoading: boolean;
  noPolicyAssigned: boolean;
  error: string | null;
  balanceError: string | null;
  onRetry: () => void;
  onRetryBalance: () => void;
  onRefresh: () => void;
  onOpenApply: () => void;
  onSelectDetail: (r: WithId<LeaveRecord>) => void;
  onSelectCancel: (r: WithId<LeaveRecord>) => void;
  companyPolicySection?: React.ReactNode;
  initialFilter?: LeaveFilterTab;
  forceScrolled?: boolean;
}

export function MobileLeaveProductView({
  today,
  currentYear,
  avail,
  usedTotal,
  earnedTotal,
  trainee,
  leaveRequests,
  derivedDays,
  derivedReadable,
  leaveTypeById,
  canApply,
  loading,
  balanceLoading,
  noPolicyAssigned,
  error,
  balanceError,
  onRetry,
  onRetryBalance,
  onRefresh,
  onOpenApply,
  onSelectDetail,
  onSelectCancel,
  companyPolicySection,
  initialFilter = 'upcoming',
  forceScrolled = false,
}: MobileLeaveViewProps) {
  const [activeTab, setActiveTab] = useState<'applied' | 'credits'>('applied');
  const [activeFilter, setActiveFilter] = useState<LeaveFilterTab>(initialFilter);
  const [isScrolled, setIsScrolled] = useState(forceScrolled);
  const [isFiltersDocked, setIsFiltersDocked] = useState(forceScrolled);
  const heroWrapRef = useRef<HTMLDivElement | null>(null);
  const filterWrapRef = useRef<HTMLDivElement | null>(null);
  const stickyTopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (forceScrolled) {
      setIsScrolled(true);
      setIsFiltersDocked(true);
      return;
    }
    const checkScroll = () => {
      const heroEl = heroWrapRef.current;
      if (heroEl) {
        const rect = heroEl.getBoundingClientRect();
        setIsScrolled(rect.bottom <= 16);
      } else {
        setIsScrolled(window.scrollY > 190);
      }

      const filterEl = filterWrapRef.current;
      if (filterEl) {
        const stickyBottom = stickyTopRef.current?.getBoundingClientRect().bottom ?? 58;
        const dockThreshold = Math.max(52, stickyBottom + 6);
        setIsFiltersDocked(filterEl.getBoundingClientRect().top <= dockThreshold);
      } else {
        setIsFiltersDocked(false);
      }
    };
    checkScroll();
    window.addEventListener('scroll', checkScroll, { passive: true, capture: true });
    window.addEventListener('resize', checkScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', checkScroll, { capture: true });
      window.removeEventListener('resize', checkScroll);
    };
  }, [forceScrolled, activeTab]);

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

  const allSorted = useMemo(() => sortByStartDesc(leaveRequests), [leaveRequests]);
  const allCards = useMemo(
    () =>
      allSorted
        .filter(
          (r) =>
            r.status === 'approved' ||
            r.status === 'recorded' ||
            r.status === 'pending' ||
            r.status === 'cancelled',
        )
        .map((record) =>
          buildLeaveRequestCardModel({
            record,
            derivedDays: derivedReadable ? derivedDays : [],
            today,
            leaveTypeById,
          }),
        ),
    [allSorted, derivedDays, derivedReadable, today, leaveTypeById],
  );

  const buckets = useMemo(() => partitionLeaveCards({ cards: allCards, today }), [allCards, today]);

  const activeCards =
    activeFilter === 'upcoming'
      ? buckets.upcoming
      : activeFilter === 'past'
        ? buckets.past
        : buckets.cancelled;

  const focusMonthKey = useMemo(() => {
    const currentMonth = monthOfKey(today);
    if (activeFilter === 'past') {
      return buckets.past[0]?.monthKey ?? currentMonth;
    }
    const hasCurrentMonth = leaveRequests.some(
      (r) =>
        r.status !== 'cancelled' &&
        (r.startDate.startsWith(`${currentMonth}-`) || (r.endDate || r.startDate).startsWith(`${currentMonth}-`)),
    );
    if (!hasCurrentMonth && buckets.upcoming[0]) {
      return buckets.upcoming[0].monthKey;
    }
    return currentMonth;
  }, [activeFilter, buckets.past, buckets.upcoming, leaveRequests, today]);

  const monthBreakdown = useMemo(
    () =>
      computeMonthLeaveBreakdown({
        monthKey: focusMonthKey,
        leaveRequests,
        derivedDays,
        leaveTypeById,
        derivedReadable,
      }),
    [focusMonthKey, leaveRequests, derivedDays, leaveTypeById, derivedReadable],
  );

  const nextMonthEmptyMessage = useMemo(() => {
    const nextMonthFirst = monthFirst(addMonths(monthOfKey(today), 1));
    const nextCreditDate = trainee?.nextCreditDate ?? nextMonthFirst;
    const nextMonthKey = monthOfKey(nextMonthFirst);
    if (trainee && trainee.nextCreditDate.startsWith(`${nextMonthKey}-`)) {
      return `No leave planned. Next credit +${fmt(trainee.monthlyCredit)} ${
        trainee.monthlyCredit === 1 ? 'day' : 'days'
      } on ${formatDate(nextCreditDate, 'D MMM')}.`;
    }
    return 'No leave planned.';
  }, [trainee, today]);

  const monthGroups = useMemo(
    () =>
      groupLeaveCardsByMonth({
        cards: activeCards,
        filter: activeFilter,
        today,
        nextMonthEmptyMessage,
      }),
    [activeCards, activeFilter, today, nextMonthEmptyMessage],
  );

  const availChipLabel = `${fmt(avail)} ${Math.abs(avail) === 1 ? 'day' : 'days'} left`;

  const renderFilterChips = (idPrefix: string, inactive = false) => (
    <div
      className="m-leave-filter-row"
      role={inactive ? undefined : 'tablist'}
      aria-label={inactive ? undefined : 'Filter leave requests'}
    >
      {(
        [
          { key: 'upcoming', label: 'Upcoming', count: buckets.upcoming.length },
          { key: 'past', label: 'Past', count: buckets.past.length },
          { key: 'cancelled', label: 'Cancelled', count: buckets.cancelled.length },
        ] as const
      ).map((tab) => {
        const selected = activeFilter === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            role={inactive ? undefined : 'tab'}
            aria-selected={inactive ? undefined : selected}
            tabIndex={inactive ? -1 : undefined}
            className={`m-leave-filter-chip ${selected ? 'is-active' : ''}`}
            onClick={() => setActiveFilter(tab.key)}
            data-testid={`${idPrefix}-${tab.key}`}
          >
            <span>{tab.label}</span>
            <span className="m-leave-filter-count">{tab.count}</span>
          </button>
        );
      })}
    </div>
  );

  const renderActiveCard = (card: LeaveRequestCardModel) => {
    const r = card.record;
    const canSelfCancel = canCancelLeaveOnDate(r, today);
    const pillTone =
      card.statusLabel === 'Completed'
        ? 'indigo'
        : card.statusLabel === 'Pending'
          ? 'amber'
          : 'green';

    return (
      <article
        key={r.id}
        className="m-leave-prod-card"
        data-testid={`leave-item-card-${r.id}`}
      >
        <button
          type="button"
          className="m-leave-prod-card-btn"
          onClick={() => onSelectDetail(r)}
          aria-label={`View leave details for ${card.rangeTitle}, ${card.summarySubtitle}`}
          data-testid={`leave-item-details-btn-${r.id}`}
        >
          <div className="m-leave-prod-card-head">
            <div className="m-leave-prod-card-titles">
              <strong>{card.rangeTitle}</strong>
              <span>{card.summarySubtitle}</span>
            </div>
            <StatusChip label={card.statusLabel} tone={pillTone} />
          </div>

          <div className="m-leave-day-rows">
            {card.dayRows.map((row, idx) => (
              <div key={`${r.id}-${row.source}-${row.dateKey}`} className="m-leave-day-row">
                <div className="m-leave-tile-col" aria-hidden="true">
                  <div className={`m-leave-day-tile tone-${row.tileTone}`}>
                    <span className="m-leave-tile-wd">{row.weekdayShort}</span>
                    <strong className="m-leave-tile-num">{row.dayNum}</strong>
                  </div>
                  {idx < card.dayRows.length - 1 && <span className="m-leave-day-connector" />}
                </div>

                <div className="m-leave-day-copy">
                  <strong>{row.fullDateLabel}</strong>
                  <span>{row.subtitle}</span>
                </div>

                <span className={`m-leave-day-chip tone-${row.chipTone}`}>{row.chipLabel}</span>
              </div>
            ))}
          </div>
        </button>

        <div className="m-leave-prod-footer">
          <span className="m-leave-prod-reason">Reason · {r.reason || '—'}</span>
          {canSelfCancel && (
            <button
              type="button"
              className="m-leave-prod-cancel"
              onClick={() => onSelectCancel(r)}
              data-testid={`cancel-leave-btn-${r.id}`}
            >
              Cancel
            </button>
          )}
        </div>
      </article>
    );
  };

  const renderCancelledCard = (card: LeaveRequestCardModel) => {
    const r = card.record;
    const cancelNote = r.cancelReason || r.reviewNote;
    const firstTile = card.dayRows[0];
    const refundText =
      card.refundedDays > 0
        ? `${fmt(card.refundedDays)} ${card.refundedDays === 1 ? 'day' : 'days'} refunded to your balance`
        : 'LOP · no balance deducted';

    return (
      <article
        key={r.id}
        className="m-leave-cancelled-card"
        data-testid={`leave-item-card-${r.id}`}
      >
        <button
          type="button"
          className="m-leave-cancelled-trigger"
          onClick={() => onSelectDetail(r)}
          aria-label={`View cancelled leave details for ${card.rangeTitle}`}
          data-testid={`leave-item-details-btn-${r.id}`}
        >
          <div className="m-leave-day-tile tone-cancelled" aria-hidden="true">
            <span className="m-leave-tile-wd">{firstTile?.weekdayShort ?? ''}</span>
            <strong className="m-leave-tile-num">{firstTile?.dayNum ?? ''}</strong>
          </div>

          <div className="m-leave-cancelled-copy">
            <strong>{card.rangeTitle}</strong>
            <span>
              {r.leaveTypeName || r.leaveType} · {fmt(r.duration)} {r.duration === 1 ? 'day' : 'days'}
            </span>
          </div>

          <StatusChip label="Cancelled" tone="grey" />
        </button>

        <div className="m-leave-cancelled-meta">
          <span className="m-leave-refund-line">{refundText}</span>
          {cancelNote && <span className="m-leave-cancelled-note">Reason · {cancelNote}</span>}
        </div>
      </article>
    );
  };

  return (
    <PullToRefresh onRefresh={onRefresh} className="m-leave-page m-leave-prod-page">
      {!balanceLoading && !noPolicyAssigned && (!trainee || activeTab === 'applied') && (
        <div
          className={`m-leave-sticky-bar ${isScrolled ? 'is-visible' : ''}`}
          aria-hidden={!isScrolled}
          data-testid="leave-sticky-bar"
        >
          <div className="m-leave-sticky-inner">
            <div ref={stickyTopRef} className="m-leave-sticky-top">
              <strong className="m-leave-sticky-title">Leave</strong>
              <span className="m-leave-sticky-pill" data-testid="leave-sticky-avail">
                {availChipLabel}
              </span>
            </div>
            {isScrolled && isFiltersDocked && renderFilterChips('leave-sticky-filter', false)}
          </div>
        </div>
      )}

      <header className="m-leave-prod-header">
        <div>
          <h1 className="m-leave-prod-title">Leave</h1>
          <p className="m-leave-prod-sub">Casual leave · {currentYear}</p>
        </div>
        <button
          type="button"
          className="m-leave-dark-pill-btn"
          onClick={onOpenApply}
          disabled={!canApply}
          data-testid="leave-apply-btn"
        >
          <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
          <span>Apply leave</span>
        </button>
      </header>

      {balanceError && <InlineError message={balanceError} onRetry={onRetryBalance} />}

      <div ref={heroWrapRef}>
        {balanceLoading ? (
          <div className="m-card">
            <SkeletonRows rows={3} />
          </div>
        ) : noPolicyAssigned ? (
          <div className="m-card">
            <EmptyState text="No leave policy assigned yet. Ask your administrator." />
          </div>
        ) : (
          <section
            className="m-leave-hero-card m-leave-hero-m05at"
            data-testid="leave-balance-summary"
            aria-label="Leave balance summary"
          >
            <span className="m-leave-hero-circle-a" aria-hidden="true" />
            <span className="m-leave-hero-circle-b" aria-hidden="true" />

            <div className="m-leave-hero-row">
              <div className="m-leave-hero-copy">
                <span className="m-leave-hero-kicker-caps">AVAILABLE NOW</span>
                <div className="m-leave-hero-big-row" data-testid="leave-hero-headline">
                  <strong className="m-leave-hero-big-num">{fmt(avail)}</strong>
                  <span className="m-leave-hero-big-unit">
                    {Math.abs(avail) === 1 ? 'day left' : 'days left'}
                  </span>
                </div>
                <span className="m-leave-hero-sub">{hero.subline}</span>
                {hero.amberChip && earnedTotal <= 0 && (
                  <span className="m-leave-hero-amber-chip" data-testid="leave-hero-amber-chip">
                    {hero.amberChip}
                  </span>
                )}
              </div>

              <div
                className="m-leave-hero-ring m-leave-hero-ring-84"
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
            </div>

            {trainee && cycle && (
              <div className="m-leave-hero-footer" data-testid="leave-hero-credit-strip">
                <span>
                  Next credit +{fmt(trainee.monthlyCredit)}{' '}
                  {trainee.monthlyCredit === 1 ? 'day' : 'days'} on {formatDate(trainee.nextCreditDate, 'D MMM')}
                </span>
                <strong>
                  {cycle.daysRemaining === 0
                    ? 'Today'
                    : `in ${cycle.daysRemaining} ${cycle.daysRemaining === 1 ? 'day' : 'days'}`}
                </strong>
              </div>
            )}
          </section>
        )}
      </div>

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
          <article className="m-leave-month-card" data-testid="leave-month-card">
            <div className="m-leave-month-head">
              <h2>{monthBreakdown.monthLabel}</h2>
              <span>
                {fmt(monthBreakdown.totalDaysOff)}{' '}
                {monthBreakdown.totalDaysOff === 1 ? 'day' : 'days'} off
              </span>
            </div>

            <div className="m-leave-month-bar" role="presentation">
              {monthBreakdown.totalDaysOff > 0 ? (
                <>
                  {monthBreakdown.paidLeaveDays > 0 && (
                    <span
                      className="m-leave-bar-seg seg-paid"
                      style={{ width: `${monthBreakdown.paidPct}%` }}
                    />
                  )}
                  {derivedReadable && monthBreakdown.sandwichDays > 0 && (
                    <span
                      className="m-leave-bar-seg seg-sandwich"
                      style={{ width: `${monthBreakdown.sandwichPct}%` }}
                    />
                  )}
                  {derivedReadable && monthBreakdown.lopDays > 0 && (
                    <span
                      className="m-leave-bar-seg seg-lop"
                      style={{ width: `${monthBreakdown.lopPct}%` }}
                    />
                  )}
                </>
              ) : (
                <span className="m-leave-bar-empty" />
              )}
            </div>

            <div className="m-leave-month-stats">
              <div className="m-leave-month-stat">
                <span className="m-leave-stat-dot dot-paid" aria-hidden="true" />
                <span className="m-leave-stat-label">Paid leave</span>
                <strong>{fmt(monthBreakdown.paidLeaveDays)}d</strong>
              </div>
              {derivedReadable && (
                <>
                  <div className="m-leave-month-stat">
                    <span className="m-leave-stat-dot dot-sandwich" aria-hidden="true" />
                    <span className="m-leave-stat-label">Sandwich</span>
                    <strong>{fmt(monthBreakdown.sandwichDays)}d</strong>
                  </div>
                  <div className="m-leave-month-stat">
                    <span className="m-leave-stat-dot dot-lop" aria-hidden="true" />
                    <span className="m-leave-stat-label">Loss of pay</span>
                    <strong>{fmt(monthBreakdown.lopDays)}d</strong>
                  </div>
                </>
              )}
            </div>
          </article>

          <div
            ref={filterWrapRef}
            className={`m-leave-filter-anchor ${isScrolled && isFiltersDocked ? 'is-docked' : ''}`}
            aria-hidden={isScrolled && isFiltersDocked}
          >
            {renderFilterChips('leave-filter', isScrolled && isFiltersDocked)}
          </div>

          {error && <InlineError message={error} onRetry={onRetry} />}

          {loading ? (
            <div className="m-card">
              <SkeletonRows rows={3} />
            </div>
          ) : monthGroups.length === 0 ? (
            <div className="m-card">
              <EmptyState text="No leave applied yet" />
            </div>
          ) : (
            <div className="m-leave-groups-stack">
              {monthGroups.map((group) => (
                <div
                  key={group.monthKey}
                  className="m-leave-group"
                  data-testid={`leave-month-group-${group.monthKey}`}
                >
                  <h2 className="m-leave-group-heading">{group.monthHeading}</h2>
                  {group.isEmptyNextMonth ? (
                    <div
                      className="m-leave-empty-month-card"
                      data-testid="leave-empty-next-month"
                    >
                      <CalendarDays size={16} aria-hidden="true" />
                      <span>{group.emptyMessage}</span>
                    </div>
                  ) : (
                    <div className="m-list">
                      {group.cards.map((card) =>
                        activeFilter === 'cancelled'
                          ? renderCancelledCard(card)
                          : renderActiveCard(card),
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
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
                    <span className={`m-leave-htl-circle is-${step.status}`} aria-hidden="true">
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

      {companyPolicySection}
    </PullToRefresh>
  );
}

export function LeaveDetailSheet({
  record,
  derivedDays,
  today,
  leaveTypeById,
  profile,
  onClose,
  onRequestCancel,
}: {
  record: WithId<LeaveRecord> | null;
  derivedDays: readonly WithId<DerivedLeaveDay>[];
  today: string;
  leaveTypeById: ReadonlyMap<string, LeaveTypeOption>;
  profile: UserProfile | null;
  onClose: () => void;
  onRequestCancel: (r: WithId<LeaveRecord>) => void;
}) {
  const card = useMemo(
    () =>
      record
        ? buildLeaveRequestCardModel({
            record,
            derivedDays,
            today,
            leaveTypeById,
          })
        : null,
    [record, derivedDays, today, leaveTypeById],
  );

  if (!profile) return null;

  return (
    <BottomSheet
      open={record !== null}
      title="Leave details"
      subtitle={record ? leaveDateSubline(record) : undefined}
      onClose={onClose}
    >
      {record && card && (
        <div className="m-stack" data-testid="leave-details-sheet">
          <div className="m-row-between">
            <strong style={{ fontSize: 16 }}>
              {card.rangeTitle} · {record.leaveTypeName || record.leaveType}
            </strong>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {card.lopDays > 0 && <StatusChip label="LOP" tone="red" />}
              <StatusChip
                label={card.isCancelled ? 'Cancelled' : card.statusLabel}
                tone={card.isCancelled ? 'grey' : card.statusLabel === 'Completed' ? 'indigo' : 'green'}
              />
            </div>
          </div>

          <div className="m-list-card">
            <div className="m-list-row">
              <div className="m-list-row-body">
                <div className="m-list-row-title">Requested</div>
                <div className="m-list-row-sub">{fmt(card.requestedDays)}d</div>
              </div>
            </div>
            <div className="m-list-row">
              <div className="m-list-row-body">
                <div className="m-list-row-title">Added by policy</div>
                <div className="m-list-row-sub">{fmt(card.addedByPolicyDays)}d</div>
              </div>
            </div>
            <div className="m-list-row">
              <div className="m-list-row-body">
                <div className="m-list-row-title">Total counted</div>
                <div className="m-list-row-sub">{fmt(card.totalDays)}d</div>
              </div>
            </div>
            <div className="m-list-row">
              <div className="m-list-row-body">
                <div className="m-list-row-title">From balance</div>
                <div className="m-list-row-sub">{fmt(card.paidDays)}d</div>
              </div>
            </div>
            <div className="m-list-row">
              <div className="m-list-row-body">
                <div className="m-list-row-title">Loss of pay (LOP)</div>
                <div className="m-list-row-sub">{fmt(card.lopDays)}d</div>
              </div>
            </div>
            <div className="m-list-row">
              <div className="m-list-row-body">
                <div className="m-list-row-title">Reason</div>
                <div className="m-list-row-sub">{record.reason || '—'}</div>
              </div>
            </div>
            {card.isCancelled && (record.cancelReason || record.reviewNote) && (
              <div className="m-list-row">
                <div className="m-list-row-body">
                  <div className="m-list-row-title">Cancellation reason</div>
                  <div className="m-list-row-sub">{record.cancelReason || record.reviewNote}</div>
                </div>
              </div>
            )}
          </div>

          {card.linkedDerivedDays.length > 0 && (
            <div className="m-list-card" data-testid="leave-detail-sandwich-list">
              {card.linkedDerivedDays.map((d) => (
                <div key={d.id} className="m-list-row">
                  <div className="m-list-row-body">
                    <div className="m-list-row-title">{formatDerivedChargeSummaryLine(d)}</div>
                    <div className="m-list-row-sub">{d.reasonText}</div>
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {d.paidPortion > 0 && (
                      <StatusChip
                        label={`${fmt(d.paidPortion)}d leave`}
                        tone={
                          d.chargeKind === 'holiday_sandwich'
                            ? 'pink'
                            : d.chargeKind === 'late_penalty'
                              ? 'late'
                              : 'orange'
                        }
                      />
                    )}
                    {d.lopPortion > 0 && <StatusChip label={`${fmt(d.lopPortion)}d LOP`} tone="red" />}
                  </div>
                </div>
              ))}
            </div>
          )}

          {canCancelLeaveOnDate(record, today) && (
            <button
              type="button"
              className="m-leave-item-cancel-btn"
              onClick={() => {
                const target = record;
                onClose();
                onRequestCancel(target);
              }}
            >
              Cancel leave
            </button>
          )}

          {isPastLeaveCancelLocked(record, today) && <PastLeaveCancelNotice />}
        </div>
      )}
    </BottomSheet>
  );
}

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
  const allSorted = useMemo(() => sortByStartDesc(data), [data]);
  const recent = allSorted.slice(0, 5);
  const balance = useLeaveBalance(profile);
  const companyPolicy = useCompanyLeavePolicy(today);
  const currentYear = Number(today.slice(0, 4));

  const leaveTypeById = useMemo(() => {
    const map = new Map<string, LeaveTypeOption>();
    for (const lt of leaveTypes.data) map.set(lt.id, lt);
    return map;
  }, [leaveTypes.data]);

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

    const policySection = (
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
        <ul
          style={{
            margin: 0,
            paddingLeft: 18,
            fontSize: 12.5,
            color: 'var(--ta-m-muted)',
            display: 'grid',
            gap: 4,
          }}
        >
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
    );

    return (
      <>
        <MobileLeaveProductView
          today={today}
          currentYear={currentYear}
          avail={avail}
          usedTotal={usedTotal}
          earnedTotal={earnedTotal}
          trainee={trainee}
          leaveRequests={data}
          derivedDays={balance.derivedDays}
          derivedReadable={balance.derivedReadable}
          leaveTypeById={leaveTypeById}
          canApply={Boolean(profile && config.employeesCanRecordOwnLeave)}
          loading={loading}
          balanceLoading={balance.loading}
          noPolicyAssigned={balance.noPolicyAssigned}
          error={error}
          balanceError={balance.error}
          onRetry={retry}
          onRetryBalance={balance.retry}
          onRefresh={handleRefreshLeave}
          onOpenApply={() => setApplyOpen(true)}
          onSelectDetail={setDetailRecord}
          onSelectCancel={setCancellingRecord}
          companyPolicySection={policySection}
        />

        {profile && (
          <>
            <ApplyLeaveSheet
              open={applyOpen}
              onClose={() => setApplyOpen(false)}
              profile={profile}
              today={today}
              onApplied={handleRefreshLeave}
            />
            <LeaveDetailSheet
              record={detailRecord}
              derivedDays={balance.derivedDays}
              today={today}
              leaveTypeById={leaveTypeById}
              profile={profile}
              onClose={() => setDetailRecord(null)}
              onRequestCancel={setCancellingRecord}
            />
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
