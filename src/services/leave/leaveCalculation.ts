export interface LeaveCalculationInput {
  openingBalanceHalfDays: number;
  monthlyCreditDays: number;
  manualCreditHalfDays?: number;
  leaveUsedHalfDays: number;
  lateCount: number;
  allowedLateCount: number;
  lateDeductionHalfDays: number;
  carryForwardEnabled: boolean;
  maximumCarryForwardDays?: number;
}

export interface LeaveCalculation {
  grossAvailableHalfDays: number;
  monthlyCreditHalfDays: number;
  lateDeductionHalfDays: number;
  leaveUsedHalfDays: number;
  closingBalanceHalfDays: number;
  carryForwardHalfDays: number;
}

const assertHalfDays = (n: number, field: string) => {
  if (!Number.isInteger(n) || n < 0) throw new Error(`${field} must be a non-negative integer in half-day units.`);
};

/**
 * Pure monthly calculation (credit, late deduction, carry-forward).
 * Persist a single result/ledger entry per employee and month from a trusted writer.
 */
export function calculateLeave(input: LeaveCalculationInput): LeaveCalculation {
  assertHalfDays(input.openingBalanceHalfDays, 'Opening balance');
  assertHalfDays(input.manualCreditHalfDays ?? 0, 'Manual credit');
  assertHalfDays(input.leaveUsedHalfDays, 'Leave used');
  assertHalfDays(input.lateDeductionHalfDays, 'Late deduction');
  if (
    !Number.isFinite(input.monthlyCreditDays) ||
    input.monthlyCreditDays < 0 ||
    !Number.isInteger(input.monthlyCreditDays * 2)
  )
    throw new Error('Monthly credit must be in half-day increments.');
  if (
    !Number.isInteger(input.lateCount) ||
    input.lateCount < 0 ||
    !Number.isInteger(input.allowedLateCount) ||
    input.allowedLateCount < 0
  )
    throw new Error('Late counts must be non-negative integers.');
  const excessLate = Math.max(0, input.lateCount - input.allowedLateCount);
  const monthlyCreditHalfDays = input.monthlyCreditDays * 2;
  const lateDeductionHalfDays = excessLate * input.lateDeductionHalfDays;
  const grossAvailableHalfDays =
    input.openingBalanceHalfDays + monthlyCreditHalfDays + (input.manualCreditHalfDays ?? 0);
  const rawBalance = grossAvailableHalfDays - input.leaveUsedHalfDays - lateDeductionHalfDays;
  const balance = Math.max(0, rawBalance);
  const cap =
    input.maximumCarryForwardDays === undefined
      ? Number.MAX_SAFE_INTEGER
      : Math.floor(input.maximumCarryForwardDays * 2);
  const carryForwardHalfDays = input.carryForwardEnabled ? Math.min(balance, cap) : 0;
  return {
    grossAvailableHalfDays,
    monthlyCreditHalfDays,
    lateDeductionHalfDays,
    leaveUsedHalfDays: input.leaveUsedHalfDays,
    closingBalanceHalfDays: balance,
    carryForwardHalfDays,
  };
}

/** Deterministic id gives each employee-month one credit calculation/ledger reference. */
export function monthlyCalculationId(employeeUid: string, month: string): string {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Month must use YYYY-MM format.');
  return `${employeeUid}_${month}`;
}
