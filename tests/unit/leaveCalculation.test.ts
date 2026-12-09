import { describe, expect, it } from 'vitest';
import { isLateArrival } from '@/services/attendance/lateness';
import { calculateLeave, monthlyCalculationId } from '@/services/leave/leaveCalculation';

const calc = (o: Partial<Parameters<typeof calculateLeave>[0]> = {}) =>
  calculateLeave({
    openingBalanceHalfDays: 0,
    monthlyCreditDays: 1,
    leaveUsedHalfDays: 0,
    lateCount: 0,
    allowedLateCount: 2,
    lateDeductionHalfDays: 1,
    carryForwardEnabled: true,
    ...o,
  });

describe('monthly leave calculation in half-day units', () => {
  it('credits a trainee one day each month', () => expect(calc().monthlyCreditHalfDays).toBe(2));
  it('adds monthly credit to previous unused balance', () =>
    expect(calc({ openingBalanceHalfDays: 2 }).grossAvailableHalfDays).toBe(4));
  it('does not deduct the two allowed trainee late arrivals', () =>
    expect(calc({ lateCount: 2 }).lateDeductionHalfDays).toBe(0));
  it('deducts half a day for the third trainee late arrival', () =>
    expect(calc({ lateCount: 3 }).lateDeductionHalfDays).toBe(1));
  it('deducts one day for the fourth trainee late arrival', () =>
    expect(calc({ lateCount: 4 }).lateDeductionHalfDays).toBe(2));
  it('does not deduct the four allowed permanent late arrivals', () =>
    expect(calc({ lateCount: 4, allowedLateCount: 4, monthlyCreditDays: 2 }).lateDeductionHalfDays).toBe(0));
  it('deducts half a day for the fifth permanent late arrival', () =>
    expect(calc({ lateCount: 5, allowedLateCount: 4, monthlyCreditDays: 2 }).lateDeductionHalfDays).toBe(1));
  it('caps carry-forward at the policy maximum', () =>
    expect(calc({ openingBalanceHalfDays: 7, maximumCarryForwardDays: 2 }).carryForwardHalfDays).toBe(4));
  it('does not carry forward when policy disables it', () =>
    expect(calc({ openingBalanceHalfDays: 2, carryForwardEnabled: false }).carryForwardHalfDays).toBe(0));
  it('includes manual credits and leave usage in closing balance', () =>
    expect(calc({ manualCreditHalfDays: 1, leaveUsedHalfDays: 1 }).closingBalanceHalfDays).toBe(2));
  it('does not return a negative balance', () => expect(calc({ leaveUsedHalfDays: 8 }).closingBalanceHalfDays).toBe(0));
  it('rejects fractional half-day units', () => expect(() => calc({ leaveUsedHalfDays: 0.25 })).toThrow());
  it('recomputes idempotently for the same monthly inputs', () =>
    expect(calc({ lateCount: 4 })).toEqual(calc({ lateCount: 4 })));
  it('uses stable employee-month keys to avoid duplicate monthly credits', () =>
    expect(monthlyCalculationId('u1', '2026-12')).toBe('u1_2026-12'));
  it('rejects invalid month keys', () => expect(() => monthlyCalculationId('u1', 'Dec-26')).toThrow());
});

describe('late arrival boundary', () => {
  it('treats clock-in before threshold as on time', () => expect(isLateArrival(600, 615)).toBe(false));
  it('treats clock-in exactly at threshold as on time', () => expect(isLateArrival(615, 615)).toBe(false));
  it('treats clock-in after threshold as late', () => expect(isLateArrival(616, 615)).toBe(true));
});
