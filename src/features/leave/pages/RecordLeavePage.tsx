import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CalendarClock, CheckCircle2, ChevronRight, Clock3, Leaf, Plus } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { ListRow, PageHeader as MobilePageHeader, PullToRefresh, StatTile, StatusChip } from '@/components/mobile';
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
import { formatTraineeLeaveDisplay } from '@/lib/traineeLeave';
import { ApplyLeaveSheet } from '../components/ApplyLeaveSheet';
import { LeaveForm } from '../components/LeaveForm';
import { useActiveLeaveTypes, useMyLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '@/services/supabase/leave.service';

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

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

  const usedByType = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of data) {
      if (r.status === 'approved' || r.status === 'recorded' || r.status === 'pending') {
        const key = r.leaveTypeId || r.leaveTypeName || r.leaveType;
        map.set(key, (map.get(key) ?? 0) + (r.duration ?? 0));
      }
    }
    return map;
  }, [data]);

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
    const totalPool = Math.max(earnedTotal, avail, 1);
    const currentYear = Number(today.slice(0, 4));
    const leaveDisplay = formatTraineeLeaveDisplay(
      trainee ?? { used: usedTotal, earned: earnedTotal, available: avail },
      currentYear,
    );
    const barPct = Math.min(100, Math.max(0, (usedTotal / totalPool) * 100));

    return (
      <>
        <PullToRefresh onRefresh={handleRefreshLeave} className="m-stack">
          <MobilePageHeader
            title="Leave"
            subtitle="Balances & history"
            action={
              <button
                type="button"
                className="m-pill-btn primary"
                onClick={() => setApplyOpen(true)}
                disabled={!profile || !config.employeesCanRecordOwnLeave}
              >
                <Plus size={15} aria-hidden="true" />
                <span>Apply for leave</span>
              </button>
            }
          />

          {balance.error && <InlineError message={balance.error} onRetry={balance.retry} />}

          {balance.loading ? (
            <div className="m-card">
              <SkeletonRows rows={2} />
            </div>
          ) : balance.noPolicyAssigned ? (
            <div className="m-card">
              <EmptyState text="No leave policy assigned yet. Ask your administrator." />
            </div>
          ) : (
            <div className="m-stack">
              <div className="m-card" data-testid="leave-balance-summary">
                <div className="m-row-between" style={{ marginBottom: 8 }}>
                  <strong style={{ fontSize: 14 }}>{leaveDisplay.leaveCardLabel}</strong>
                  <strong style={{ fontSize: 15, color: 'var(--ta-m-accent)' }}>
                    {leaveDisplay.leaveCardValue}
                  </strong>
                </div>
                <div style={{ marginBottom: 10 }}>
                  <StatusChip label={leaveDisplay.chipLabel} tone={leaveDisplay.chipTone} />
                </div>
                <div className="m-progress-bar" aria-hidden="true" style={{ marginBottom: 12 }}>
                  <div
                    className="m-progress-fill"
                    style={{ width: `${barPct}%` }}
                  />
                </div>
                <div className="m-grid-3">
                  <StatTile
                    label="Earned"
                    value={`${fmt(earnedTotal)}d`}
                    tone="green"
                  />
                  <StatTile
                    label="Used"
                    value={`${fmt(usedTotal)}d`}
                    tone="indigo"
                  />
                  <StatTile
                    label="Next credit"
                    value={trainee ? formatDate(trainee.nextCreditDate, 'D MMM') : '1st / mo'}
                    tone="amber"
                  />
                </div>
              </div>

              {trainee && (
                <section className="m-card m-leave-timeline-card" aria-label="Leave credit timeline">
                  <div className="m-leave-timeline-head">
                    <strong>Leave credit timeline</strong>
                    <span className="m-chip tone-indigo">Latest 3</span>
                  </div>
                  <p className="m-leave-timeline-note">
                    Trainees earn {fmt(trainee.monthlyCredit)} day{trainee.monthlyCredit === 1 ? '' : 's'} on the 1st of
                    each calendar month after the joining month (fresh balance every 1 Jan).
                  </p>
                  <div className="m-leave-timeline-list">
                    {trainee.latestTimeline.map((step) => (
                      <div key={step.id} className={`m-leave-tl-row is-${step.status}`}>
                        <span className="m-leave-tl-icon" aria-hidden="true">
                          {step.status === 'credited' ? (
                            <CheckCircle2 size={16} />
                          ) : step.status === 'next' ? (
                            <Clock3 size={16} />
                          ) : (
                            <CalendarClock size={16} />
                          )}
                        </span>
                        <div className="m-leave-tl-copy">
                          <strong>{step.title}</strong>
                          <span>
                            {formatDate(step.date, 'D MMM YYYY')} · {step.subtitle}
                          </span>
                        </div>
                        <span className={`m-leave-tl-pill is-${step.status}`}>
                          {step.badgeText}
                        </span>
                      </div>
                    ))}
                  </div>
                  <Link
                    to="/employee/leave/credits"
                    className="m-leave-see-all-btn"
                    data-testid="see-all-credits-link"
                  >
                    <span>See all credits</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </section>
              )}

              {leaveTypes.data.length > 0 && (
                <div className="m-grid-2">
                  {leaveTypes.data.map((lt) => {
                    const used = usedByType.get(lt.id) ?? usedByType.get(lt.name) ?? 0;
                    const rem = lt.countsTowardBalance ? avail : Math.max(0, earnedTotal - used);
                    const denom = Math.max(earnedTotal, rem + used, 1);
                    const pct = Math.min(100, Math.max(0, (rem / denom) * 100));
                    return (
                      <div key={lt.id} className="m-card" style={{ padding: 12 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>{lt.name}</div>
                        <div style={{ fontSize: 12, color: 'var(--ta-m-muted)', marginBottom: 8 }}>
                          {lt.countsTowardBalance ? `${fmt(rem)} / ${fmt(earnedTotal)} days` : `${fmt(used)}d used`}
                        </div>
                        <div className="m-progress-bar" aria-hidden="true">
                          <div className="m-progress-fill" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="m-section-label">Leave history</div>
          {error && <InlineError message={error} onRetry={retry} />}
          {loading ? (
            <div className="m-card">
              <SkeletonRows rows={3} />
            </div>
          ) : allSorted.length === 0 ? (
            <div className="m-card">
              <EmptyState text="No leave requests yet." />
            </div>
          ) : (
            <div className="m-list">
              {allSorted.map((r) => {
                const statusText =
                  r.status === 'pending'
                    ? 'Pending'
                    : r.status === 'rejected'
                      ? 'Rejected'
                      : r.status === 'cancelled'
                        ? 'Cancelled'
                        : 'Approved';
                return (
                  <ListRow
                    key={r.id}
                    title={`${r.leaveTypeName || r.leaveType} · ${fmt(r.duration)}d`}
                    subtitle={`${formatDate(r.startDate, 'D MMM YYYY')}${
                      r.endDate !== r.startDate ? ` – ${formatDate(r.endDate, 'D MMM')}` : ''
                    }${r.reason ? ` · ${r.reason}` : ''}`}
                    trailing={<StatusChip label={statusText} />}
                  />
                );
              })}
            </div>
          )}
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
