import { useMemo } from 'react';
import { ArrowLeft, CalendarDays, Calculator, CheckCircle2, Sparkles } from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/common/PageHeader';
import { PageHeader as MobilePageHeader } from '@/components/mobile';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/features/auth/hooks/useSession';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { formatShortDisplayDate, tenure } from '@/lib/traineeLeave';

export default function EmployeeExperiencePage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const today = useOfficeToday();

  const ten = useMemo(() => tenure(profile?.joiningDate, today), [profile?.joiningDate, today]);

  if (!profile) return <Navigate to="/employee/profile" replace />;

  const joinedText = ten.joinedDate ? formatShortDisplayDate(ten.joinedDate) : '—';
  const anchorText = ten.anchorDate ? formatShortDisplayDate(ten.anchorDate) : '—';
  const todayText = formatShortDisplayDate(ten.today);
  const nextText = ten.nextAnniversaryDate ? formatShortDisplayDate(ten.nextAnniversaryDate) : '—';

  const body = (
    <div className="m-stack ta-exp-page" data-testid="experience-calc-page">
      <section className="ta-exp-hero" aria-label="Experience summary">
        <div className="ta-exp-hero-kicker">
          <Sparkles size={15} aria-hidden="true" />
          <span>Experience with us</span>
        </div>
        <h2 className="ta-exp-hero-value">{ten.formatted}</h2>
        <p className="ta-exp-hero-sub">
          {ten.kind === 'active'
            ? `${ten.totalDays} ${ten.totalDays === 1 ? 'day' : 'days'} in total · as of ${todayText} (IST)`
            : ten.kind === 'future'
              ? `Upcoming joining date: ${joinedText}`
              : 'Joining date is not set on this profile yet.'}
        </p>

        <div className="ta-exp-hero-tiles">
          <div className="ta-exp-hero-tile">
            <span>Joined</span>
            <strong>{joinedText}</strong>
          </div>
          <div className="ta-exp-hero-tile">
            <span>Next month</span>
            <strong>{nextText}</strong>
          </div>
          <div className="ta-exp-hero-tile">
            <span>Days left</span>
            <strong>
              {ten.daysLeftToNextMonth !== null
                ? `${ten.daysLeftToNextMonth} ${ten.daysLeftToNextMonth === 1 ? 'day' : 'days'}`
                : '—'}
            </strong>
          </div>
        </div>
      </section>

      <section className="m-card ta-exp-steps-card" aria-label="Calculation steps">
        <div className="ta-exp-sec-head">
          <Calculator size={17} aria-hidden="true" />
          <h3>How it is calculated</h3>
        </div>

        {ten.kind === 'active' ? (
          <div className="ta-exp-step-list">
            <div className="ta-exp-step-row">
              <span className="ta-exp-step-num">1</span>
              <div className="ta-exp-step-body">
                <strong>Full calendar months</strong>
                <span>
                  {joinedText} → {anchorText}
                </span>
              </div>
              <strong className="ta-exp-step-val">
                {ten.months} {ten.months === 1 ? 'month' : 'months'}
              </strong>
            </div>

            <div className="ta-exp-step-row">
              <span className="ta-exp-step-num">2</span>
              <div className="ta-exp-step-body">
                <strong>Remaining days</strong>
                <span>
                  {anchorText} → {todayText}
                </span>
              </div>
              <strong className="ta-exp-step-val">
                {ten.days} {ten.days === 1 ? 'day' : 'days'}
              </strong>
            </div>

            <div className="ta-exp-step-row is-result">
              <span className="ta-exp-step-num">
                <CheckCircle2 size={15} aria-hidden="true" />
              </span>
              <div className="ta-exp-step-body">
                <strong>Result</strong>
                <span>Completed calendar months plus remaining days</span>
              </div>
              <strong className="ta-exp-step-val">{ten.formatted}</strong>
            </div>

            <div className="ta-exp-step-row">
              <span className="ta-exp-step-num">
                <CalendarDays size={15} aria-hidden="true" />
              </span>
              <div className="ta-exp-step-body">
                <strong>Total days</strong>
                <span>
                  Calendar days between {joinedText} and {todayText}
                </span>
              </div>
              <strong className="ta-exp-step-val">
                {ten.totalDays} {ten.totalDays === 1 ? 'day' : 'days'}
              </strong>
            </div>
          </div>
        ) : (
          <p className="ta-exp-empty-note">
            {ten.kind === 'future'
              ? `Day-by-day tenure tracking starts on ${joinedText}.`
              : 'Ask your administrator to add a joining date to see the step-by-step calculation.'}
          </p>
        )}
      </section>
    </div>
  );

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader
          title="Experience calculation"
          subtitle="IST calendar breakdown"
          action={
            <Link to="/employee/profile" className="m-pill-btn">
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Profile</span>
            </Link>
          }
        />
        {body}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="PROFILE"
        title="Experience calculation"
        description="Calendar-month tenure breakdown calculated in Asia/Kolkata (IST)."
        actions={
          <Link to="/employee/profile" className="btn ghost">
            <ArrowLeft size={15} /> Back to profile
          </Link>
        }
      />
      <Card>{body}</Card>
    </>
  );
}
