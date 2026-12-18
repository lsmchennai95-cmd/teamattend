import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronRight, Leaf, Plus } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { PageHeader as MobilePageHeader, PullToRefresh, StatusChip } from '@/components/mobile';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { clearHolidayYearCache } from '@/services/supabase/office-settings.service';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/features/auth/hooks/useSession';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { formatDate } from '@/utils/date';
import { BalanceFigures } from '@/features/ledger/components/BalanceFigures';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { diffCalendarDays, formatLeavePageHeroDisplay } from '@/lib/traineeLeave';
import type { LeaveTypeOption } from '@/types';
import { ApplyLeaveSheet } from '../components/ApplyLeaveSheet';
import { LeaveForm } from '../components/LeaveForm';
import { useActiveLeaveTypes, useMyLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '@/services/supabase/leave.service';

const fmt = (n: number) => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

function leaveTypeToneClass(lt: Pick<LeaveTypeOption, 'code' | 'name' | 'countsTowardBalance'>): string {
  const code = lt.code.trim().toLowerCase();
  const name = lt.name.trim().toLowerCase();
  if (code === 'casual' || name.includes('casual')) return 'tone-casual';
  if (code === 'sick' || name.includes('sick')) return 'tone-sick';
  if (code === 'unpaid' || !lt.countsTowardBalance || name.includes('loss of pay') || name.includes('unpaid')) {
    return 'tone-lop';
  }
  return 'tone-annual';
}

const LEAVE_HERO_RING_SIZE = 92;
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
  const allSorted = useMemo(() => sortByStartDesc(data), [data]);
  const recent = allSorted.slice(0, 5);
  const balance = useLeaveBalance(profile);
  const currentYear = Number(today.slice(0, 4));
  const currentYearPrefix = `${currentYear}-`;

  const usedByType = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of data) {
      if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') continue;
      const inYear =
        r.dates && r.dates.length > 0
          ? r.dates.some((d) => d.startsWith(currentYearPrefix))
          : r.startDate.startsWith(currentYearPrefix);
      if (!inYear) continue;
      const dur =
        r.dates && r.dates.length > 0 && r.leaveType !== 'Half Day'
          ? r.dates.filter((d) => d.startsWith(currentYearPrefix)).length
          : r.duration ?? 0;
      const key = r.leaveTypeId || r.leaveTypeName || r.leaveType;
      map.set(key, (map.get(key) ?? 0) + dur);
    }
    return map;
  }, [data, currentYearPrefix]);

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
    const earnedTotal = trainee ? trainee.earned : Math.max(avail + usedTotal, avail, 0);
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
    const latestRequest = allSorted[0] ?? null;
    const latestStatusText = latestRequest
      ? latestRequest.status === 'pending'
        ? 'Pending'
        : latestRequest.status === 'rejected'
          ? 'Rejected'
          : latestRequest.status === 'cancelled'
            ? 'Cancelled'
            : 'Approved'
      : '';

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
            <>
              <section
                className="m-leave-hero-card"
                data-testid="leave-balance-summary"
                aria-label="Leave balance summary"
              >
                <div className="m-leave-hero-top">
                  <div
                    className="m-leave-hero-ring"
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
                    <span className="m-leave-hero-kicker">{hero.yearLabel}</span>
                    <strong className="m-leave-hero-headline" data-testid="leave-hero-headline">
                      {hero.headline}
                    </strong>
                    <span className="m-leave-hero-sub">{hero.subline}</span>
                    {hero.amberChip && (
                      <span className="m-leave-hero-amber-chip" data-testid="leave-hero-amber-chip">
                        {hero.amberChip}
                      </span>
                    )}
                  </div>
                </div>

                <div className="m-leave-hero-tiles">
                  <div className="m-leave-hero-tile">
                    <span>Earned</span>
                    <strong>{hero.earnedTile}</strong>
                  </div>
                  <div className="m-leave-hero-tile">
                    <span>Used</span>
                    <strong>{hero.usedTile}</strong>
                  </div>
                  <div className="m-leave-hero-tile">
                    <span>Next credit</span>
                    <strong>{nextCreditShort ?? '1st / mo'}</strong>
                  </div>
                </div>
              </section>

              {trainee && (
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

              {leaveTypes.data.length > 0 && (
                <section className="m-leave-used-section" aria-label={trainee ? 'Used this year' : 'Leave types'}>
                  <h2 className="m-leave-subhead">{trainee ? 'Used this year' : 'Leave balances'}</h2>
                  <div
                    className={`m-leave-type-row ${leaveTypes.data.length > 3 ? 'is-scrollable' : 'is-fit'}`}
                  >
                    {leaveTypes.data.map((lt) => {
                      const used = usedByType.get(lt.id) ?? usedByType.get(lt.name) ?? 0;
                      const rem = lt.countsTowardBalance ? avail : Math.max(0, earnedTotal - used);
                      const tone = leaveTypeToneClass(lt);
                      return (
                        <div key={lt.id} className={`m-leave-type-tile ${tone}`}>
                          <span className="m-leave-type-name">{lt.name}</span>
                          <strong className="m-leave-type-val">
                            {trainee
                              ? `${fmt(used)} ${used === 1 ? 'day' : 'days'}`
                              : lt.countsTowardBalance
                                ? `${fmt(rem)} / ${fmt(earnedTotal)} days`
                                : `${fmt(used)}d used`}
                          </strong>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}

          <section className="m-card m-leave-history-card" aria-label="Latest leave history">
            <div className="m-leave-card-head">
              <strong>History</strong>
              <Link
                to="/employee/leave-history"
                className="m-leave-card-link"
                data-testid="see-all-history-link"
              >
                <span>All</span>
                <ChevronRight size={14} aria-hidden="true" />
              </Link>
            </div>

            {error && <InlineError message={error} onRetry={retry} />}

            {loading ? (
              <SkeletonRows rows={1} />
            ) : !latestRequest ? (
              <p className="m-leave-history-empty">No leave requests yet</p>
            ) : (
              <div className="m-leave-history-row" data-testid="leave-latest-history-row">
                <div className="m-leave-date-badge" aria-hidden="true">
                  <strong>{formatDate(latestRequest.startDate, 'D')}</strong>
                  <span>{formatDate(latestRequest.startDate, 'MMM')}</span>
                </div>
                <div className="m-leave-history-copy">
                  <strong>
                    {latestRequest.leaveTypeName || latestRequest.leaveType} · {fmt(latestRequest.duration)}{' '}
                    {latestRequest.duration === 1 ? 'day' : 'days'}
                  </strong>
                  <span>{latestRequest.reason || 'No reason provided'}</span>
                </div>
                <StatusChip label={latestStatusText} />
              </div>
            )}
          </section>
        </PullToRefresh>

        {profile && <ApplyLeaveSheet open={applyOpen} onClose={() => setApplyOpen(false)} profile={profile} today={today} />}
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Request leave"
        description={
          config.employeesCanRecordOwnLeave
            ? 'Submit a leave request for admin review and approval.'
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
        <Card title="Recent leave" subtitle="Your latest recorded entries" className="activity-card">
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
                    </small>
                  </span>
                  <Badge
                    tone={
                      r.status === 'pending'
                        ? 'orange'
                        : r.status === 'rejected'
                          ? 'danger'
                          : r.status === 'cancelled'
                            ? 'grey'
                            : 'purple'
                    }
                  >
                    {r.status === 'pending'
                      ? `Pending (${r.duration}d)`
                      : r.status === 'rejected'
                        ? 'Rejected'
                        : r.status === 'cancelled'
                          ? 'Cancelled'
                          : `${r.duration}d`}
                  </Badge>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text="Leave entries you record will appear here." />
          )}
          <Link className="inline-link" to="/employee/leave-history">
            View leave history <ArrowRight size={14} />
          </Link>
        </Card>
      </div>
      <Card title="Leave balance" subtitle="From the leave ledger, plus this month's projected figures">
        <BalanceFigures
          balance={balance.balance}
          loading={balance.loading}
          error={balance.error}
          noPolicyAssigned={balance.noPolicyAssigned}
          onRetry={balance.retry}
        />
      </Card>
    </>
  );
}
