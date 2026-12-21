import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarClock, CheckCircle2, Clock3, MinusCircle } from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/common/PageHeader';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { StatTile } from '@/components/mobile';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/features/auth/hooks/useSession';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { buildTraineeCreditsPageModel } from '@/lib/traineeLeave';
import { formatDate } from '@/utils/date';
import { useActiveLeaveTypes, useMyLeave } from '../hooks/useLeave';

const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

export default function LeaveCreditsPage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const today = useOfficeToday();
  const balance = useLeaveBalance(profile);
  const leave = useMyLeave(profile?.uid);
  const leaveTypes = useActiveLeaveTypes();

  const nonCountingIds = useMemo(
    () => new Set(leaveTypes.data.filter((lt) => !lt.countsTowardBalance).map((lt) => lt.id)),
    [leaveTypes.data],
  );

  const traineeCredit = balance.balance?.traineeCredit ?? null;

  const model = useMemo(() => {
    if (!traineeCredit) return null;
    return buildTraineeCreditsPageModel({
      credit: traineeCredit,
      leaveRequests: leave.data,
      derivedDays: balance.derivedDays,
      nonCountingLeaveTypeIds: nonCountingIds,
      today,
    });
  }, [traineeCredit, leave.data, balance.derivedDays, nonCountingIds, today]);

  const currentYear = Number(today.slice(0, 4));
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);

  useEffect(() => {
    if (model && !model.availableYears.includes(selectedYear)) {
      setSelectedYear(model.availableYears[0] ?? currentYear);
    }
  }, [model, selectedYear, currentYear]);

  if (!profile) return <Navigate to="/employee/leave" replace />;

  const activeYearData = model?.byYear[selectedYear] ?? {
    summary: model?.summary ?? { earned: 0, used: 0, left: 0 },
    history: [],
    comingUp: [],
  };
  const comingUpList =
    activeYearData.comingUp.length > 0
      ? activeYearData.comingUp
      : model?.nextCredit
        ? [model.nextCredit]
        : [];

  const body = (
    <div className="m-stack ta-credits-page" data-testid="leave-credits-page">
      {(balance.error || leave.error) && (
        <InlineError
          message={balance.error ?? leave.error ?? 'Could not load leave credits.'}
          onRetry={() => {
            balance.retry();
            leave.retry();
          }}
        />
      )}

      {balance.loading || leave.loading ? (
        <div className="m-card">
          <SkeletonRows rows={4} />
        </div>
      ) : !traineeCredit || !model ? (
        <div className="m-card">
          <EmptyState text="Anniversary credit history is only shown for Trainee leave policies." />
          <div style={{ marginTop: 12 }}>
            <Link to="/employee/leave" className="m-pill-btn primary">
              Back to Leave
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="m-credits-year-tabs" role="tablist" aria-label="Credit year">
            {model.availableYears.map((yr) => {
              const active = yr === selectedYear;
              return (
                <button
                  key={yr}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`m-credits-year-tab${active ? ' is-active' : ''}`}
                  onClick={() => setSelectedYear(yr)}
                >
                  {yr}
                </button>
              );
            })}
          </div>

          <section className="m-card" aria-label="Leave credits summary">
            <div className="m-grid-3">
              <StatTile label="Earned" value={`${fmtDays(activeYearData.summary.earned)}d`} tone="green" />
              <StatTile label="Used" value={`${fmtDays(activeYearData.summary.used)}d`} tone="indigo" />
              <StatTile label="Left" value={`${fmtDays(activeYearData.summary.left)}d`} tone="amber" />
            </div>
          </section>

          <section className="m-card m-leave-timeline-card" aria-label="History">
            <div className="m-leave-timeline-head">
              <strong>History</strong>
              <span className="m-chip tone-indigo">{selectedYear}</span>
            </div>

            {activeYearData.history.length === 0 ? (
              <EmptyState text={`No credit or leave events recorded in ${selectedYear} yet.`} />
            ) : (
              <div className="m-leave-timeline-list">
                {activeYearData.history.map((item) => (
                  <div
                    key={item.id}
                    className={`m-leave-tl-row is-history-${item.kind}`}
                    data-testid={`credits-history-${item.kind}`}
                  >
                    <span className="m-leave-tl-icon" aria-hidden="true">
                      {item.kind === 'credit' ? (
                        <CheckCircle2 size={16} />
                      ) : item.kind === 'debit' ? (
                        <MinusCircle size={16} />
                      ) : (
                        <CalendarClock size={16} />
                      )}
                    </span>
                    <div className="m-leave-tl-copy">
                      <strong>{item.title}</strong>
                      <span>{item.subtitle}</span>
                    </div>
                    <span className={`m-credits-amount is-${item.kind}`}>
                      {item.amountText}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="m-card m-leave-timeline-card" aria-label="Coming up">
            <div className="m-leave-timeline-head">
              <strong>Coming up</strong>
              <span className="m-chip tone-amber">Scheduled</span>
            </div>

            {comingUpList.length === 0 ? (
              <EmptyState text={`No remaining credits scheduled in ${selectedYear}.`} />
            ) : (
              <div className="m-leave-timeline-list">
                {comingUpList.map((step) => (
                  <div key={step.id} className={`m-leave-tl-row is-${step.status}`}>
                    <span className="m-leave-tl-icon" aria-hidden="true">
                      <Clock3 size={16} />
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
            )}
          </section>
        </>
      )}
    </div>
  );

  if (isMobile) {
    return (
      <div className="m-stack">
        <header className="m-credits-header">
          <Link to="/employee/leave" className="m-att-icon-btn" aria-label="Back to Leave">
            <ArrowLeft size={18} aria-hidden="true" />
          </Link>
          <div>
            <h1 className="m-credits-title">Leave credits</h1>
            <p className="m-credits-sub">Trainee 1st-of-month accrual &amp; yearly usage history</p>
          </div>
        </header>
        {body}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="LEAVE"
        title="Leave credits"
        description="Read-only history of monthly credits and leave deductions."
        actions={
          <Link to="/employee/leave" className="btn ghost">
            <ArrowLeft size={15} /> Back to Leave
          </Link>
        }
      />
      <Card>{body}</Card>
    </>
  );
}
