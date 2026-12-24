import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarX2,
  ChevronLeft,
  ChevronRight,
  Download,
  Flame,
  Lightbulb,
  Lock,
  Pencil,
  Percent,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useSession } from '@/features/auth/hooks/useSession';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import {
  DEFAULT_PF_RATE_PCT,
  DEFAULT_TDS_RATE_PCT,
  formatDeductionInr,
  formatInr,
  formatInrDecimal,
  formatSalaryMonthLabel,
  PAY_DAYS_BASIS,
  SALARY_NOT_ENABLED_MESSAGE,
} from '@/lib/salary';
import { addMonths, monthOfKey } from '@/lib/time';
import {
  SalaryNotEnabledError,
  salaryService,
  type SalaryReportResponse,
} from '@/services/supabase/salary.service';
import { AddSalarySheet } from '../components/AddSalarySheet';
import {
  computeEarningLive,
  computeLopDayCost,
  computeWaffleCounts,
  fetchNoLopStreak,
  formatShortMonthYear,
  type StreakMonthStatus,
} from '../utils/salaryDisplayHelpers';

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Animates a numeric display value over 600ms ease-out unless reduced motion is enabled. */
function useAnimatedNumber(target: number, animKey: string): number {
  const [display, setDisplay] = useState(target);
  const reduced = prefersReducedMotion();

  useEffect(() => {
    if (reduced || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setDisplay(target);
      return undefined;
    }

    const durationMs = 600;
    const startTs = performance.now();
    let rafId = 0;

    const step = (nowTs: number) => {
      const t = Math.min(1, Math.max(0, (nowTs - startTs) / durationMs));
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(target * eased));
      if (t < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    setDisplay(0);
    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [target, animKey, reduced]);

  return reduced ? target : display;
}

export default function EmployeeSalaryPage() {
  const { profile } = useSession();
  const today = useOfficeToday();
  const currentMonth = monthOfKey(today);

  const [monthKey, setMonthKey] = useState(currentMonth);
  const [report, setReport] = useState<SalaryReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notEnabled, setNotEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [streakCount, setStreakCount] = useState<number>(0);

  // In-memory visit cache storing ONLY `{ hasSalary, lopDays }` (never salary amounts).
  const streakCacheRef = useRef<Map<string, StreakMonthStatus | null>>(new Map());

  const hasEmployeeRow = Boolean(profile?.employeeRecordId);

  const loadReport = useCallback(async (targetMonth: string) => {
    setLoading(true);
    setError(null);
    setNotEnabled(false);
    try {
      const data = await salaryService.getMySalaryReport(targetMonth);
      setReport(data);
    } catch (err) {
      if (err instanceof SalaryNotEnabledError) {
        setNotEnabled(true);
        setReport(null);
      } else {
        setError('Could not load your salary report right now. Please try again.');
        setReport(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hasEmployeeRow) {
      setLoading(false);
      return;
    }
    void loadReport(monthKey);
  }, [hasEmployeeRow, monthKey, reloadTick, loadReport]);

  // Fetch previous consecutive months with 0 LOP for the Streak tile (read-only, max 6).
  useEffect(() => {
    if (!hasEmployeeRow || !report?.hasSalary) {
      setStreakCount(0);
      return undefined;
    }
    let active = true;
    void fetchNoLopStreak(
      monthKey,
      async (m) => {
        const res = await salaryService.getMySalaryReport(m);
        return { hasSalary: res.hasSalary, lopDays: res.lopDays };
      },
      streakCacheRef.current,
    ).then((count) => {
      if (active) setStreakCount(count);
    });
    return () => {
      active = false;
    };
  }, [hasEmployeeRow, monthKey, report?.hasSalary, reloadTick]);

  const shortMonth = formatShortMonthYear(monthKey);
  const shortMonthUpper = shortMonth.toUpperCase();
  const isCurrentMonth = monthKey === currentMonth;
  const isCurrentOrFuture = monthKey >= currentMonth;

  const employmentType = report?.employmentType ?? profile?.employmentType ?? 'Trainee';
  const isTrainee = employmentType === 'Trainee';
  const tdsRatePct = report?.deductionType === 'TDS' ? report.rate : DEFAULT_TDS_RATE_PCT;
  const pfRatePct = report?.deductionType === 'PF' ? report.rate : DEFAULT_PF_RATE_PCT;
  const dedRate = report?.rate ?? (isTrainee ? DEFAULT_TDS_RATE_PCT : DEFAULT_PF_RATE_PCT);

  const payDaysBasis = report?.payDaysBasis ?? PAY_DAYS_BASIS;
  const lopDays = report?.lopDays ?? 0;
  const paidDays = report?.paidDays ?? Math.max(0, payDaysBasis - Math.min(payDaysBasis, lopDays));
  const salaryAmount = report?.salary ?? 0;
  const totalDeductions = (report?.lopAmount ?? 0) + (report?.deductionAmount ?? 0);

  const earningLive = useMemo(() => {
    if (!report?.hasSalary || !isCurrentMonth) return null;
    return computeEarningLive({
      today,
      dayRate: report.dayRate,
      lopDays: report.lopDays,
      earned: report.earned,
      payDaysBasis,
    });
  }, [report, isCurrentMonth, today, payDaysBasis]);

  const waffle = useMemo(
    () =>
      computeWaffleCounts({
        salary: salaryAmount,
        deductionAmount: report?.deductionAmount ?? 0,
        lopAmount: report?.lopAmount ?? 0,
      }),
    [salaryAmount, report?.deductionAmount, report?.lopAmount],
  );

  const lopDayCost = useMemo(() => {
    if (!report?.hasSalary || salaryAmount <= 0) return 0;
    return computeLopDayCost({
      salary: salaryAmount,
      employmentType: report.employmentType,
      tdsRatePct,
      pfRatePct,
    });
  }, [report?.hasSalary, report?.employmentType, salaryAmount, tdsRatePct, pfRatePct]);

  const waffleSquares = useMemo(() => {
    const arr: Array<'net' | 'ded' | 'lop'> = [];
    for (let i = 0; i < waffle.netSquares; i += 1) arr.push('net');
    for (let i = 0; i < waffle.dedSquares; i += 1) arr.push('ded');
    for (let i = 0; i < waffle.lopSquares; i += 1) arr.push('lop');
    return arr;
  }, [waffle]);

  const animatedNet = useAnimatedNumber(
    report?.hasSalary ? report.net : 0,
    `${monthKey}-${report?.net ?? 0}`,
  );
  const animatedBarPct = useAnimatedNumber(
    earningLive ? Math.round(earningLive.percent) : 0,
    `bar-${monthKey}-${earningLive ? Math.round(earningLive.percent) : 0}`,
  );

  if (!profile || !hasEmployeeRow) {
    return (
      <div className="ta-sal-dark" data-testid="salary-no-employee">
        <div className="ta-sal-dark-inner">
          <header className="ta-sd-header">
            <Link to="/employee/profile" className="ta-sd-back" aria-label="Back to Profile">
              <ChevronLeft size={20} aria-hidden="true" />
            </Link>
            <h1>Salary</h1>
          </header>
          <section className="ta-sd-empty-card">
            <span className="ta-sd-empty-ico" aria-hidden="true">
              <Wallet size={28} />
            </span>
            <h2>Salary unavailable</h2>
            <p>Salary is only available for accounts linked to an employee record.</p>
          </section>
        </div>
      </div>
    );
  }

  const displayName = (report?.employeeName || profile.name || '').trim();
  const displayCode = (report?.employeeCode || profile.employeeId || '').trim().toUpperCase();
  const typePillText = report?.employmentType === 'Permanent' ? 'PERMANENT' : 'TRAINEE';
  const dedLabel = report?.deductionType ?? (isTrainee ? 'TDS' : 'PF');
  const dedWord = report?.deductionType ?? 'Deduction';
  const hasNameOrCode = Boolean(displayName || displayCode);

  return (
    <div className="ta-sal-dark" data-testid="employee-salary-page">
      <div className="ta-sal-dark-inner">
        {/* 1) HEADER */}
        <header className="ta-sd-header">
          <Link to="/employee/profile" className="ta-sd-back" aria-label="Back to Profile">
            <ChevronLeft size={20} aria-hidden="true" />
          </Link>
          <h1>Salary</h1>
          <div className="ta-sd-month-pill" role="group" aria-label="Select salary month">
            <button
              type="button"
              className="ta-sd-month-btn"
              aria-label="Previous month"
              onClick={() => setMonthKey((m) => addMonths(m, -1))}
              data-testid="salary-prev-month"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <span className="ta-sd-month-text">{shortMonth}</span>
            <button
              type="button"
              className="ta-sd-month-btn"
              aria-label="Next month"
              disabled={isCurrentOrFuture}
              onClick={() => setMonthKey((m) => (m < currentMonth ? addMonths(m, 1) : m))}
              data-testid="salary-next-month"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* STATES */}
        {loading ? (
          <div className="ta-sd-stack" aria-busy="true" aria-label="Loading salary report" data-testid="salary-loading-skeleton">
            <div className="ta-sd-skel ta-sd-skel-hero" />
            <div className="ta-sd-skel ta-sd-skel-live" />
            <div className="ta-sd-tiles-row">
              <div className="ta-sd-skel ta-sd-skel-tile" />
              <div className="ta-sd-skel ta-sd-skel-tile" />
              <div className="ta-sd-skel ta-sd-skel-tile" />
            </div>
            <div className="ta-sd-skel ta-sd-skel-card" />
          </div>
        ) : notEnabled ? (
          <section className="ta-sd-empty-card" data-testid="salary-not-enabled">
            <span className="ta-sd-empty-ico" aria-hidden="true">
              <Lock size={26} />
            </span>
            <h2>{SALARY_NOT_ENABLED_MESSAGE}</h2>
            <p>The salary module will be ready once the administrator finishes setup.</p>
          </section>
        ) : error ? (
          <section className="ta-sd-empty-card ta-sd-error-card" role="alert" data-testid="salary-error-state">
            <span className="ta-sd-empty-ico is-red" aria-hidden="true">
              <CalendarX2 size={26} />
            </span>
            <h2>Could not load salary</h2>
            <p>{error}</p>
            <button
              type="button"
              className="ta-sd-btn-primary"
              onClick={() => setReloadTick((n) => n + 1)}
              data-testid="salary-retry-btn"
            >
              Retry
            </button>
          </section>
        ) : !report || !report.hasSalary ? (
          report?.isBeforeFirstSalary ? (
            <section className="ta-sd-empty-card" data-testid="salary-before-first">
              <span className="ta-sd-empty-ico" aria-hidden="true">
                <Wallet size={28} />
              </span>
              <h2>No salary for this month</h2>
              <p>
                {report.firstEffectiveFrom
                  ? `Your salary starts from ${formatSalaryMonthLabel(report.firstEffectiveFrom.slice(0, 7))}.`
                  : 'Add a salary for this month to view your pay card.'}
              </p>
              <button
                type="button"
                className="ta-sd-btn-primary"
                onClick={() => setSheetOpen(true)}
                data-testid="salary-add-btn"
              >
                Add salary
              </button>
              <p className="ta-sd-privacy-note">
                <Lock size={13} aria-hidden="true" />
                <span>Only you and your admin can see this page</span>
              </p>
            </section>
          ) : (
            <section className="ta-sd-empty-card" data-testid="salary-empty-state">
              <span className="ta-sd-empty-ico is-green" aria-hidden="true">
                <Wallet size={30} />
              </span>
              <h2>Add your monthly salary</h2>
              <p>
                See your live take-home pay card, Loss of Pay deductions, and{' '}
                {isTrainee ? `TDS (${dedRate}%)` : `PF (${dedRate}%)`} breakdown for every month.
              </p>
              <button
                type="button"
                className="ta-sd-btn-primary"
                onClick={() => setSheetOpen(true)}
                data-testid="salary-add-btn"
              >
                Add salary
              </button>
              <p className="ta-sd-privacy-note">
                <Lock size={13} aria-hidden="true" />
                <span>Only you and your admin can see this page</span>
              </p>
            </section>
          )
        ) : (
          <div className="ta-sd-stack" data-testid="salary-report-view">
            {/* 2) PAY CARD (HERO) */}
            <section className="ta-sd-paycard" aria-label="TeamAttend Pay Card">
              <span className="ta-sd-pc-circle is-one" aria-hidden="true" />
              <span className="ta-sd-pc-circle is-two" aria-hidden="true" />
              <span className="ta-sd-pc-streak" aria-hidden="true" />

              <div className="ta-sd-pc-top">
                <span className="ta-sd-pc-brand">TEAMATTEND PAY</span>
                <span className="ta-sd-pc-type">{typePillText}</span>
              </div>

              <div className="ta-sd-pc-chip" aria-hidden="true" />

              <div className="ta-sd-pc-mid">
                <span className="ta-sd-pc-label">TAKE-HOME · {shortMonthUpper}</span>
                <strong className="ta-sd-pc-net" data-testid="salary-net-amount">
                  {formatInr(animatedNet)}
                </strong>
              </div>

              <div className="ta-sd-pc-bottom">
                {hasNameOrCode ? (
                  <div className="ta-sd-pc-holder">
                    {displayName && <strong>{displayName.toUpperCase()}</strong>}
                    {displayCode && <span>{displayCode}</span>}
                  </div>
                ) : (
                  <span />
                )}
                {salaryAmount > 0 && (
                  <div className="ta-sd-pc-gross">
                    <span>SALARY</span>
                    <strong>{formatInr(salaryAmount)}</strong>
                  </div>
                )}
              </div>
            </section>

            {/* 3) EARNING LIVE CARD (current month only) */}
            {earningLive && (
              <section className="ta-sd-card ta-sd-live-card" aria-label="Earning live estimate" data-testid="salary-earning-live">
                <div className="ta-sd-live-head">
                  <strong>Earning live</strong>
                  <span className="ta-sd-live-pill">
                    <span className="ta-sd-live-dot" aria-hidden="true" />
                    <span>LIVE</span>
                  </span>
                </div>

                <div className="ta-sd-live-figure">
                  <strong>{formatInr(earningLive.earnedSoFar)}</strong>
                  <span>earned so far</span>
                </div>

                <div
                  className="ta-sd-live-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(earningLive.percent)}
                  aria-label="Estimated earnings so far this month"
                >
                  <div
                    className="ta-sd-live-fill"
                    style={{ width: `${Math.max(4, Math.min(100, animatedBarPct))}%` }}
                  >
                    <span className="ta-sd-live-coin" aria-hidden="true">₹</span>
                  </div>
                </div>

                <div className="ta-sd-live-foot">
                  <span>{earningLive.elapsed} of {earningLive.payDaysBasis} pay days</span>
                  <span>
                    {earningLive.daysRemaining} {earningLive.daysRemaining === 1 ? 'day' : 'days'} · {formatInr(earningLive.remaining)} to go
                  </span>
                </div>
              </section>
            )}

            {/* 4) THREE TILES */}
            <section className="ta-sd-tiles-row" aria-label="Pay summary metrics">
              <div className="ta-sd-tile">
                <span className="ta-sd-tile-label">Paid days</span>
                <strong className="ta-sd-tile-value">{fmtDays(paidDays)}</strong>
                <span className={`ta-sd-tile-sub${lopDays > 0 ? ' is-red' : ' is-green'}`}>
                  / {payDaysBasis} · {lopDays > 0 ? `${fmtDays(lopDays)} LOP ${lopDays === 1 ? 'day' : 'days'}` : 'no LOP'}
                </span>
              </div>

              <div className="ta-sd-tile">
                <span className="ta-sd-tile-label">Per day</span>
                <strong className="ta-sd-tile-value is-sm">{formatInrDecimal(report.dayRate)}</strong>
                <span className="ta-sd-tile-sub">salary ÷ {payDaysBasis}</span>
              </div>

              <div className={`ta-sd-tile${streakCount > 0 ? ' is-amber' : ''}`} data-testid="salary-streak-tile">
                <span className="ta-sd-tile-label">
                  {streakCount > 0 && <Flame size={12} aria-hidden="true" />}
                  Streak
                </span>
                <strong className="ta-sd-tile-value">
                  {streakCount > 0 ? `${streakCount} mo` : '0'}
                </strong>
                <span className="ta-sd-tile-sub">
                  {streakCount > 0 ? 'no LOP, keep going' : 'start this month'}
                </span>
              </div>
            </section>

            {/* 5) WHERE EVERY ₹100 GOES */}
            <section className="ta-sd-card" aria-label="Where every 100 rupees goes" data-testid="salary-waffle-card">
              <div className="ta-sd-card-head">
                <strong>Where every ₹100 goes</strong>
                <span className="ta-sd-card-sub">Each square is ₹1 out of every ₹100 you earn</span>
              </div>

              <p className="sr-only">
                Out of every 100 rupees earned: {waffle.netSquares} rupees go to you, {waffle.dedSquares} rupees go to {dedLabel}, and {waffle.lopSquares} rupees go to LOP.
              </p>

              <div className="ta-sd-waffle" aria-hidden="true">
                {waffleSquares.map((kind, idx) => (
                  <span key={idx} className={`ta-sd-sq is-${kind}`} />
                ))}
              </div>

              <div className="ta-sd-waffle-legend">
                <span>
                  <i className="is-net" aria-hidden="true" />
                  ₹{waffle.netSquares} to you
                </span>
                <span>
                  <i className="is-ded" aria-hidden="true" />
                  ₹{waffle.dedSquares} {dedLabel}
                </span>
                <span>
                  <i className="is-lop" aria-hidden="true" />
                  ₹{waffle.lopSquares} LOP
                </span>
              </div>
            </section>

            {/* 6) DEDUCTIONS */}
            <section className="ta-sd-card" aria-label="Deductions" data-testid="salary-deductions-card">
              <div className="ta-sd-ded-head">
                <strong>Deductions</strong>
                <strong className={totalDeductions > 0 ? 'is-red' : 'is-muted'}>
                  {formatDeductionInr(totalDeductions)}
                </strong>
              </div>

              <div className="ta-sd-ded-list">
                <Link
                  to={`/employee/attendance?month=${monthKey}`}
                  className="ta-sd-ded-row is-link"
                  data-testid="salary-see-day-by-day"
                >
                  <span className="ta-sd-ded-ico is-red" aria-hidden="true">
                    <CalendarX2 size={16} />
                  </span>
                  <div className="ta-sd-ded-copy">
                    <strong>Loss of pay</strong>
                    <span>
                      {fmtDays(lopDays)} {lopDays === 1 ? 'day' : 'days'} × {formatInrDecimal(report.dayRate)}
                    </span>
                  </div>
                  <strong className={`ta-sd-ded-val${report.lopAmount > 0 ? ' is-red' : ''}`}>
                    {formatDeductionInr(report.lopAmount)}
                  </strong>
                </Link>

                <div className="ta-sd-ded-row" data-testid="salary-tax-row">
                  <span className="ta-sd-ded-ico is-amber" aria-hidden="true">
                    <Percent size={16} />
                  </span>
                  <div className="ta-sd-ded-copy">
                    <strong>
                      {report.deductionType ? `${report.deductionType} · ${report.rate}%` : 'No deduction'}
                    </strong>
                    <span>
                      {report.deductionType
                        ? `On earned pay ${formatInr(report.earned)}`
                        : 'No deduction applies'}
                    </span>
                  </div>
                  <strong className={`ta-sd-ded-val${report.deductionAmount > 0 ? ' is-amber' : ''}`}>
                    {formatDeductionInr(report.deductionAmount)}
                  </strong>
                </div>
              </div>
            </section>

            {/* 7) TIP CARD */}
            {salaryAmount > 0 && lopDayCost > 0 && (
              <section className="ta-sd-tip-card" aria-label="Salary tip" data-testid="salary-tip-card">
                <span className="ta-sd-tip-ico" aria-hidden="true">
                  <Lightbulb size={18} />
                </span>
                <div>
                  <strong>Every LOP day costs about {formatInr(lopDayCost)}</strong>
                  <span>Use your leave balance first to stay fully paid.</span>
                </div>
              </section>
            )}

            {/* 8) PAYSLIP CARD (cream receipt with zig-zag bottom edge) */}
            <section className="ta-sd-slip-wrap" aria-label={`Pay slip for ${shortMonth}`} data-testid="salary-payslip-card">
              <div className="ta-sd-slip">
                {report.isEstimate && (
                  <span className="ta-sd-slip-stamp" data-testid="salary-estimate-stamp">
                    ESTIMATE
                  </span>
                )}

                <div className="ta-sd-slip-head">
                  <strong>PAY SLIP · {shortMonthUpper}</strong>
                  <span>
                    {[displayName, displayCode, typePillText].filter(Boolean).join(' · ')}
                  </span>
                </div>

                <div className="ta-sd-slip-rule" aria-hidden="true" />

                <div className="ta-sd-slip-rows">
                  <div className="ta-sd-slip-row">
                    <span>Monthly salary</span>
                    <span>{formatInr(salaryAmount)}</span>
                  </div>
                  <div className="ta-sd-slip-row">
                    <span>Loss of pay ({fmtDays(lopDays)} d)</span>
                    <span className={report.lopAmount > 0 ? 'is-slip-red' : undefined}>
                      {formatDeductionInr(report.lopAmount)}
                    </span>
                  </div>
                  <div className="ta-sd-slip-row is-bold">
                    <span>Earned pay</span>
                    <span>{formatInr(report.earned)}</span>
                  </div>
                  <div className="ta-sd-slip-row">
                    <span>{report.deductionType ? `${report.deductionType} ${report.rate}%` : 'Deduction'}</span>
                    <span className={report.deductionAmount > 0 ? 'is-slip-red' : undefined}>
                      {formatDeductionInr(report.deductionAmount)}
                    </span>
                  </div>
                </div>

                <div className="ta-sd-slip-rule" aria-hidden="true" />

                <div className="ta-sd-slip-net">
                  <span>NET PAY</span>
                  <strong>{formatInr(report.net)}</strong>
                </div>
              </div>
              <div className="ta-sd-slip-zigzag" aria-hidden="true" />
            </section>

            {/* 9) HOW IT IS CALCULATED */}
            <section className="ta-sd-card" aria-label="How it is calculated" data-testid="salary-how-calculated">
              <strong className="ta-sd-calc-title">How it is calculated</strong>
              <div className="ta-sd-calc-lines">
                <div>
                  <span>Per day</span>
                  <span>{formatInr(salaryAmount)} ÷ {payDaysBasis} = {formatInrDecimal(report.dayRate)}</span>
                </div>
                <div>
                  <span>LOP</span>
                  <span>{fmtDays(lopDays)} × {formatInrDecimal(report.dayRate)} = {formatInr(report.lopAmount)}</span>
                </div>
                {report.lopAmount > 0 && (
                  <div>
                    <span>Earned</span>
                    <span>{formatInr(salaryAmount)} − {formatInr(report.lopAmount)} = {formatInr(report.earned)}</span>
                  </div>
                )}
                <div>
                  <span>{dedWord}</span>
                  <span>
                    {report.deductionType
                      ? `${report.rate}% of ${formatInr(report.earned)} = ${formatInr(report.deductionAmount)}`
                      : formatInr(0)}
                  </span>
                </div>
                <div className="is-net">
                  <span>Net</span>
                  <span>{formatInr(report.earned)} − {formatInr(report.deductionAmount)} = {formatInr(report.net)}</span>
                </div>
              </div>
              <p className="ta-sd-calc-note">
                Earning live is an estimate based on today&apos;s date. Sundays and holidays are paid.
              </p>
            </section>

            {/* 10) BUTTONS */}
            <div className="ta-sd-actions">
              <button
                type="button"
                className="ta-sd-btn-edit"
                onClick={() => setSheetOpen(true)}
                data-testid="salary-edit-btn"
              >
                <Pencil size={15} aria-hidden="true" />
                <span>Edit salary</span>
              </button>
              <button
                type="button"
                className="ta-sd-btn-soon"
                disabled
                aria-disabled="true"
                data-testid="salary-payslip-disabled"
              >
                <Download size={15} aria-hidden="true" />
                <span>Payslip · Soon</span>
              </button>
            </div>

            <p className="ta-sd-privacy-note">
              <Lock size={13} aria-hidden="true" />
              <span>Only you and your admin can see this page</span>
            </p>
          </div>
        )}
      </div>

      <AddSalarySheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        employmentType={employmentType}
        tdsRatePct={tdsRatePct}
        pfRatePct={pfRatePct}
        currentMonth={currentMonth}
        initialAmount={report?.hasSalary ? report.salary : null}
        initialMonth={monthKey}
        previewWorkingDays={PAY_DAYS_BASIS}
        onSaved={(savedMonth) => {
          setSheetOpen(false);
          streakCacheRef.current.clear();
          if (savedMonth !== monthKey) {
            setMonthKey(savedMonth);
          } else {
            setReloadTick((n) => n + 1);
          }
        }}
      />
    </div>
  );
}
