import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Lock,
  Pencil,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { StatusChip } from '@/components/mobile';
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

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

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
  const [calcOpen, setCalcOpen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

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
        setError(err instanceof Error ? err.message : 'Could not load salary report.');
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

  const monthLabel = formatSalaryMonthLabel(monthKey);
  const isCurrentOrFuture = monthKey >= currentMonth;

  const employmentType = report?.employmentType ?? profile?.employmentType ?? 'Trainee';
  const tdsRatePct =
    report?.deductionType === 'TDS' ? report.rate : DEFAULT_TDS_RATE_PCT;
  const pfRatePct =
    report?.deductionType === 'PF' ? report.rate : DEFAULT_PF_RATE_PCT;

  const splitWidths = useMemo(() => {
    if (!report || !report.salary || report.salary <= 0) {
      return { netPct: 100, dedPct: 0, lopPct: 0 };
    }
    const base = report.salary;
    const netPct = Math.max(0, Math.min(100, Math.round((report.net / base) * 100)));
    const lopPct = Math.max(0, Math.min(100, Math.round((report.lopAmount / base) * 100)));
    const dedPct = Math.max(0, 100 - netPct - lopPct);
    return { netPct, dedPct, lopPct };
  }, [report]);

  if (!profile || !hasEmployeeRow) {
    return (
      <div className="ta-sal-page" data-testid="salary-no-employee">
        <div className="ta-sal-topbar">
          <Link to="/employee/profile" className="ta-sal-back" aria-label="Back to Profile">
            <ChevronLeft size={20} aria-hidden="true" />
          </Link>
          <h1>Salary</h1>
        </div>
        <section className="ta-sal-empty-card">
          <span className="ta-sal-empty-ico" aria-hidden="true">
            <Wallet size={28} />
          </span>
          <h2>Salary unavailable</h2>
          <p>Salary is only available for accounts linked to an employee record.</p>
        </section>
      </div>
    );
  }

  const payDaysBasis = report?.payDaysBasis ?? PAY_DAYS_BASIS;
  const paidDays = report
    ? Math.max(
        0,
        Math.round((payDaysBasis - Math.min(payDaysBasis, Math.max(0, report.lopDays))) * 100) / 100,
      )
    : payDaysBasis;
  const isTrainee = employmentType === 'Trainee';
  const dedRate = report?.rate ?? (isTrainee ? DEFAULT_TDS_RATE_PCT : DEFAULT_PF_RATE_PCT);

  return (
    <div className="ta-sal-page" data-testid="employee-salary-page">
      <header className="ta-sal-topbar">
        <Link to="/employee/profile" className="ta-sal-back" aria-label="Back to Profile">
          <ChevronLeft size={20} aria-hidden="true" />
        </Link>
        <h1>Salary</h1>
        {report?.hasSalary ? (
          <button
            type="button"
            className="ta-sal-edit-btn"
            onClick={() => setSheetOpen(true)}
            data-testid="salary-edit-btn"
          >
            <Pencil size={13} aria-hidden="true" />
            <span>Edit salary</span>
          </button>
        ) : (
          <span className="ta-sal-topbar-spacer" aria-hidden="true" />
        )}
      </header>

      {/* Month picker (cannot move into future months) */}
      <div className="ta-sal-month-bar" role="group" aria-label="Select salary month">
        <button
          type="button"
          className="ta-sal-month-arrow"
          aria-label="Previous month"
          onClick={() => setMonthKey((m) => addMonths(m, -1))}
          data-testid="salary-prev-month"
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <div className="ta-sal-month-label">
          <strong>{monthLabel}</strong>
          {report && (
            <StatusChip
              label={report.isEstimate ? 'Estimate' : 'Closed'}
              tone={report.isEstimate ? 'amber' : 'green'}
            />
          )}
        </div>
        <button
          type="button"
          className="ta-sal-month-arrow"
          aria-label="Next month"
          disabled={isCurrentOrFuture}
          onClick={() => setMonthKey((m) => (m < currentMonth ? addMonths(m, 1) : m))}
          data-testid="salary-next-month"
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>

      {loading ? (
        <section className="ta-sal-card" aria-busy="true" aria-label="Loading salary report">
          <SkeletonRows rows={4} />
        </section>
      ) : notEnabled ? (
        <section className="ta-sal-empty-card" data-testid="salary-not-enabled">
          <span className="ta-sal-empty-ico" aria-hidden="true">
            <Lock size={26} />
          </span>
          <h2>{SALARY_NOT_ENABLED_MESSAGE}</h2>
          <p>The salary module will be ready once the administrator finishes setup.</p>
        </section>
      ) : error ? (
        <section className="ta-sal-card">
          <InlineError message={error} onRetry={() => setReloadTick((n) => n + 1)} />
        </section>
      ) : !report || !report.hasSalary ? (
        report?.isBeforeFirstSalary ? (
          <section className="ta-sal-empty-card" data-testid="salary-before-first">
            <span className="ta-sal-empty-ico" aria-hidden="true">
              <Wallet size={28} />
            </span>
            <h2>No salary for this month</h2>
            <p>
              {report.firstEffectiveFrom
                ? `Your salary starts from ${formatSalaryMonthLabel(report.firstEffectiveFrom.slice(0, 7))}.`
                : 'Add a salary for this month to view its estimate.'}
            </p>
            <button
              type="button"
              className="m-pill-btn primary ta-sal-cta"
              onClick={() => setSheetOpen(true)}
              data-testid="salary-add-btn"
            >
              Add salary
            </button>
          </section>
        ) : (
          <section className="ta-sal-empty-card" data-testid="salary-empty-state">
            <span className="ta-sal-empty-ico is-green" aria-hidden="true">
              <Wallet size={30} />
            </span>
            <h2>Add your monthly salary</h2>
            <p>
              See your live net pay estimate, Loss of Pay deductions, and{' '}
              {isTrainee ? `TDS (${dedRate}%)` : `PF (${dedRate}%)`} breakdown for every month.
            </p>
            <button
              type="button"
              className="m-pill-btn primary ta-sal-cta"
              onClick={() => setSheetOpen(true)}
              data-testid="salary-add-btn"
            >
              Add salary
            </button>
            <div className="ta-sal-privacy-note">
              <Lock size={13} aria-hidden="true" />
              <span>Only you can edit your salary. Admins have view-only access.</span>
            </div>
          </section>
        )
      ) : (
        <div className="ta-sal-stack" data-testid="salary-report-view">
          {/* Net pay hero card with split bar and legend */}
          <section className="ta-sal-hero-card" aria-label="Net pay summary">
            <div className="ta-sal-hero-top">
              <span className="ta-sal-hero-eyebrow">
                {report.isEstimate ? 'Estimated net pay' : 'Net pay'}
              </span>
              <span className={`ta-sal-type-pill ${report.deductionType === 'TDS' ? 'is-tds' : 'is-pf'}`}>
                {report.employmentType === 'Trainee' ? 'Trainee · TDS' : 'Employee · PF'}
              </span>
            </div>

            <div className="ta-sal-hero-amount" data-testid="salary-net-amount">
              {formatInr(report.net)}
            </div>
            <div className="ta-sal-hero-sub">
              out of {formatInr(report.salary ?? 0)} monthly salary
            </div>

            <div className="ta-sal-split-bar" aria-label="Salary split bar">
              <span className="is-net" style={{ width: `${splitWidths.netPct}%` }} />
              {splitWidths.dedPct > 0 && (
                <span className="is-ded" style={{ width: `${splitWidths.dedPct}%` }} />
              )}
              {splitWidths.lopPct > 0 && (
                <span className="is-lop" style={{ width: `${splitWidths.lopPct}%` }} />
              )}
            </div>

            <div className="ta-sal-legend">
              <span>
                <i className="is-net" aria-hidden="true" />
                Net {formatInr(report.net)}
              </span>
              <span>
                <i className="is-ded" aria-hidden="true" />
                {report.deductionType} {formatInr(report.deductionAmount)}
              </span>
              <span>
                <i className="is-lop" aria-hidden="true" />
                LOP {formatInr(report.lopAmount)}
              </span>
            </div>
          </section>

          {/* 3 day tiles */}
          <section className="ta-sal-days-grid" aria-label="Month day summary">
            <div className="ta-sal-day-tile">
              <span>Pay days</span>
              <strong>{payDaysBasis}</strong>
              <small>days</small>
            </div>
            <div className="ta-sal-day-tile is-paid">
              <span>Paid days</span>
              <strong>{fmtDays(paidDays)}</strong>
              <small>days</small>
            </div>
            <div className={`ta-sal-day-tile${report.lopDays > 0 ? ' is-lop' : ''}`}>
              <span>LOP days</span>
              <strong>{fmtDays(report.lopDays)}</strong>
              <small>days</small>
            </div>
          </section>

          {/* Deductions section */}
          <div className="m-section-label">DEDUCTIONS</div>
          <section className="ta-sal-stack-tight" aria-label="Deductions">
            <div className="ta-sal-ded-card" data-testid="salary-lop-card">
              <div className="ta-sal-ded-head">
                <div>
                  <strong>Loss of pay (LOP)</strong>
                  <span>
                    {formatInr(report.salary ?? 0)} ÷ {payDaysBasis} days = {formatInrDecimal(report.dayRate)}/day
                  </span>
                  <span>
                    {fmtDays(report.lopDays)} {report.lopDays === 1 ? 'day' : 'days'} × {formatInrDecimal(report.dayRate)}/day
                  </span>
                </div>
                <strong className="ta-sal-ded-amt is-lop">{formatDeductionInr(report.lopAmount)}</strong>
              </div>
              <p className="ta-sal-calc-note">
                Full month present = full salary. Sundays and holidays are paid.
              </p>
              <Link
                to={`/employee/attendance?month=${monthKey}`}
                className="ta-sal-day-link"
                data-testid="salary-see-day-by-day"
              >
                <span>See day by day</span>
                <ChevronRight size={15} aria-hidden="true" />
              </Link>
            </div>

            <div className="ta-sal-ded-card" data-testid="salary-tax-card">
              <div className="ta-sal-ded-head">
                <div>
                  <span className="ta-sal-ded-title-row">
                    <strong>{report.deductionType ?? 'No deduction'} {report.deductionType ? `(${report.rate}%)` : ''}</strong>
                    {report.deductionType && (
                      <span className={`ta-sal-mini-chip ${report.deductionType === 'TDS' ? 'is-tds' : 'is-pf'}`}>
                        {report.employmentType === 'Trainee' ? 'Trainee' : 'Employee'}
                      </span>
                    )}
                  </span>
                  <span>
                    {report.deductionType
                      ? `Calculated on earned pay (${formatInr(report.earned)})`
                      : 'No deduction applies to this employee type.'}
                  </span>
                </div>
                <strong className="ta-sal-ded-amt is-ded">{formatDeductionInr(report.deductionAmount)}</strong>
              </div>
            </div>
          </section>

          {/* Where your pay goes ladder */}
          <section className="ta-sal-card" aria-label="Where your pay goes" data-testid="salary-ladder">
            <strong className="ta-sal-card-title">Where your pay goes</strong>
            <div className="ta-sal-ladder">
              <div className="ta-sal-ladder-row">
                <span>Monthly salary</span>
                <strong>{formatInr(report.salary ?? 0)}</strong>
              </div>
              <div className="ta-sal-ladder-row is-sub">
                <span>Less: Loss of pay ({fmtDays(report.lopDays)}d)</span>
                <strong className="is-lop">{formatDeductionInr(report.lopAmount)}</strong>
              </div>
              <div className="ta-sal-ladder-row is-subtotal">
                <span>Earned pay</span>
                <strong>{formatInr(report.earned)}</strong>
              </div>
              <div className="ta-sal-ladder-row is-sub">
                <span>Less: {report.deductionType ?? 'Deduction'}{report.deductionType ? ` (${report.rate}%)` : ''}</span>
                <strong className="is-ded">{formatDeductionInr(report.deductionAmount)}</strong>
              </div>
              <div className="ta-sal-ladder-row is-total">
                <span>{report.isEstimate ? 'Estimated net pay' : 'Net pay'}</span>
                <strong>{formatInr(report.net)}</strong>
              </div>
            </div>
          </section>

          {/* How it is calculated */}
          <section className="ta-sal-card">
            <button
              type="button"
              className="ta-pf-calc-toggle"
              aria-expanded={calcOpen}
              aria-controls="ta-sal-calc-panel"
              onClick={() => setCalcOpen((v) => !v)}
              data-testid="salary-calc-toggle"
            >
              <span>How it is calculated</span>
              <ChevronDown size={16} className={calcOpen ? 'is-open' : undefined} aria-hidden="true" />
            </button>

            {calcOpen && (
              <div id="ta-sal-calc-panel" className="ta-pf-calc-details">
                <div className="ta-pf-calc-row">
                  <span>One day pay</span>
                  <strong>{formatInr(report.salary ?? 0)} ÷ {payDaysBasis} days</strong>
                </div>
                <div className="ta-pf-calc-row">
                  <span>LOP deduction</span>
                  <strong>round(day pay × {fmtDays(Math.min(payDaysBasis, report.lopDays))})</strong>
                </div>
                <div className="ta-pf-calc-row">
                  <span>Earned pay</span>
                  <strong>salary − LOP</strong>
                </div>
                <div className="ta-pf-calc-row">
                  <span>{report.deductionType ?? 'Deduction'}</span>
                  <strong>
                    {report.deductionType ? `round(${report.rate}% × earned pay)` : formatInr(0)}
                  </strong>
                </div>
                <p className="ta-sal-calc-note">
                  Full month present = full salary. Sundays and holidays are paid. Rounded to whole rupees (half up). Late penalties affect leave balance, not salary.
                </p>
              </div>
            )}
          </section>

          {/* Payslip button (disabled — no PDF generation) */}
          <button
            type="button"
            className="m-pill-btn ta-sal-payslip-btn"
            disabled
            aria-disabled="true"
            data-testid="salary-payslip-disabled"
          >
            <Download size={16} aria-hidden="true" />
            <span>Payslip · Coming soon</span>
          </button>
        </div>
      )}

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
