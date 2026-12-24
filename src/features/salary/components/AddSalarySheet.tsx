import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Lock } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet } from '@/components/mobile';
import {
  computeSalaryBreakdown,
  deductionForEmploymentType,
  formatInr,
  formatSalaryMonthLabel,
  SALARY_MAX_DIGITS,
  SALARY_NOT_ENABLED_MESSAGE,
  validateSalaryForm,
} from '@/lib/salary';
import { SalaryNotEnabledError, salaryService } from '@/services/supabase/salary.service';
import type { EmploymentType } from '@/types';

export interface AddSalarySheetProps {
  open: boolean;
  onClose: () => void;
  employmentType: EmploymentType;
  tdsRatePct?: number;
  pfRatePct?: number;
  currentMonth: string;
  initialAmount?: number | null;
  initialMonth: string;
  previewWorkingDays: number;
  onSaved: (savedMonth: string) => void;
}

export function AddSalarySheet({
  open,
  onClose,
  employmentType,
  tdsRatePct,
  pfRatePct,
  currentMonth,
  initialAmount,
  initialMonth,
  previewWorkingDays,
  onSaved,
}: AddSalarySheetProps) {
  const isEditing = Boolean(initialAmount && initialAmount > 0);
  const [amountText, setAmountText] = useState('');
  const [effectiveMonth, setEffectiveMonth] = useState(initialMonth);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [monthError, setMonthError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setAmountText(initialAmount && initialAmount > 0 ? String(Math.round(initialAmount)) : '');
      setEffectiveMonth(initialMonth <= currentMonth ? initialMonth : currentMonth);
      setAmountError(null);
      setMonthError(null);
      setSubmitError(null);
      setBusy(false);
    }
  }, [open, initialAmount, initialMonth, currentMonth]);

  const dedMeta = useMemo(
    () => deductionForEmploymentType(employmentType, { tdsRatePct, pfRatePct }),
    [employmentType, tdsRatePct, pfRatePct],
  );

  const preview = useMemo(() => {
    const cleaned = amountText.replace(/[\s,₹]/g, '').trim();
    const numeric = /^\d+$/.test(cleaned) ? Number(cleaned) : 0;
    if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 9_999_999) return null;
    return computeSalaryBreakdown({
      salary: numeric,
      workingDays: Math.max(1, previewWorkingDays),
      lopDays: 0,
      employmentType,
      tdsRatePct,
      pfRatePct,
    });
  }, [amountText, previewWorkingDays, employmentType, tdsRatePct, pfRatePct]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setSubmitError(null);

    const check = validateSalaryForm(amountText, effectiveMonth, currentMonth);
    setAmountError(check.amountError);
    setMonthError(check.monthError);
    if (!check.ok || check.amount === null || !check.effectiveMonth) return;

    setBusy(true);
    try {
      await salaryService.setMySalary(check.amount, check.effectiveMonth);
      onSaved(check.effectiveMonth);
    } catch (err) {
      if (err instanceof SalaryNotEnabledError) {
        setSubmitError(SALARY_NOT_ENABLED_MESSAGE);
      } else {
        setSubmitError(err instanceof Error ? err.message : 'Could not save salary. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      title={isEditing ? 'Edit salary' : 'Add salary'}
      subtitle="Only you can enter or update your monthly salary."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            form="ta-sal-form"
            className="m-pill-btn primary"
            disabled={busy}
            data-testid="salary-save-btn"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form id="ta-sal-form" className="ta-sal-form" onSubmit={(e) => void handleSubmit(e)} noValidate data-testid="salary-add-sheet">
        <div className="ta-sal-field">
          <label htmlFor="ta-sal-amount-input">Monthly salary (INR)</label>
          <div className={`ta-sal-input-wrap${amountError ? ' is-invalid' : ''}`}>
            <span className="ta-sal-rupee" aria-hidden="true">₹</span>
            <input
              id="ta-sal-amount-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={SALARY_MAX_DIGITS}
              placeholder="25000"
              value={amountText}
              onChange={(e) => {
                const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, SALARY_MAX_DIGITS);
                setAmountText(digitsOnly);
                setAmountError(null);
                setSubmitError(null);
              }}
              aria-invalid={Boolean(amountError)}
              data-testid="salary-amount-input"
            />
          </div>
          {amountError ? (
            <span className="ta-sal-error" role="alert" data-testid="salary-amount-error">
              {amountError}
            </span>
          ) : (
            <span className="ta-sal-hint">Whole rupees, up to 7 digits.</span>
          )}
        </div>

        <div className="ta-sal-field">
          <span className="ta-sal-field-label">Deduction (locked by employee type)</span>
          <div
            className={`ta-sal-ded-chip${dedMeta.deductionType === 'TDS' ? ' is-tds' : ' is-pf'}`}
            aria-label={`${dedMeta.deductionType} ${dedMeta.ratePct} percent, locked for ${employmentType}`}
            data-testid="salary-deduction-locked"
          >
            <Lock size={14} aria-hidden="true" />
            <strong>{dedMeta.deductionType} · {dedMeta.ratePct}%</strong>
            <span>{employmentType === 'Trainee' ? 'Trainee' : 'Employee'}</span>
          </div>
        </div>

        <div className="ta-sal-field">
          <label htmlFor="ta-sal-month-input">From month</label>
          <input
            id="ta-sal-month-input"
            type="month"
            className={`ta-sal-month-input${monthError ? ' is-invalid' : ''}`}
            value={effectiveMonth}
            max={currentMonth}
            onChange={(e) => {
              setEffectiveMonth(e.target.value);
              setMonthError(null);
              setSubmitError(null);
            }}
            aria-invalid={Boolean(monthError)}
            data-testid="salary-month-input"
          />
          {monthError && (
            <span className="ta-sal-error" role="alert" data-testid="salary-month-error">
              {monthError}
            </span>
          )}
        </div>

        <div className="ta-sal-preview" aria-live="polite" data-testid="salary-full-month-preview">
          <div className="ta-sal-preview-head">
            <strong>Full-month preview</strong>
            <span>{formatSalaryMonthLabel(effectiveMonth)} · 0 LOP</span>
          </div>
          {preview ? (
            <div className="ta-sal-preview-rows">
              <div>
                <span>Monthly salary</span>
                <strong>{formatInr(preview.salary)}</strong>
              </div>
              <div>
                <span>{preview.deductionType} ({preview.rate}%)</span>
                <strong className="is-minus">−{formatInr(preview.deductionAmount)}</strong>
              </div>
              <div className="is-net">
                <span>Estimated net pay</span>
                <strong>{formatInr(preview.net)}</strong>
              </div>
            </div>
          ) : (
            <p className="ta-sal-preview-empty">Enter a salary amount to preview your net pay.</p>
          )}
        </div>

        {submitError && <Alert tone="error">{submitError}</Alert>}
      </form>
    </BottomSheet>
  );
}
