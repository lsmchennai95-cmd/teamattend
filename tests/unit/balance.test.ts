import { describe, expect, it } from 'vitest';
import { computeBalance, type BalanceInput } from '@/lib/balance';
import type { AttendanceFacts } from '@/lib/attendanceRules';
import type { LedgerEntry } from '@/lib/ledger';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { normalizePolicy } from '@/lib/policies';
import { istInstant } from '@/lib/time';

const permanent = normalizePolicy('perm', { name: 'Permanent', employmentType: 'Permanent', status: 'active' }, [
  { id: 'v1', data: { monthlyLeaveCredit: 2, allowedLateCount: 4, lateDeduction: 0.5, effectiveFrom: '2026-01-01' } },
]);
const lateDay = (date: string): [string, AttendanceFacts] => [
  date,
  { clockInAt: istInstant(date, '10:30'), clockOutAt: istInstant(date, '19:00') },
];
// Five late arrivals in November (Mon–Fri, Nov 2–6), none in December.
const attendance = new Map(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].map(lateDay));
const base: BalanceInput = {
  joiningDate: '2026-11-01',
  employmentType: 'Permanent',
  assignments: [],
  entries: [{ employeeUid: 'u', month: '2026-11', type: 'leave_used', amount: -1 }],
  policies: [permanent],
  attendance,
  leave: new Map([['2026-11-10', 1]]),
  config: DEFAULT_OFFICE_CONFIG,
  holidays: new Map(),
  today: '2026-12-10',
};

describe('computeBalance (ledger + open-month projection)', () => {
  it('projects every open month since joining when nothing is closed', () => {
    const b = computeBalance(base);
    expect(b.months.map((m) => [m.month, m.accrual, m.lateDeduction, m.lateCount])).toEqual([
      ['2026-11', 2, 0.5, 5],
      ['2026-12', 2, 0, 0],
    ]);
    // −1 used + 2 + 2 accrued − 0.5 late = 2.5
    expect(b.balance).toBe(2.5);
    expect(b.used).toBe(1);
    expect(b.carriedForward).toBe(0.5);
    expect(b.current).toMatchObject({ month: '2026-12', freeLates: 4, policyName: 'Permanent' });
  });

  it('closing November into the ledger leaves the live balance unchanged', () => {
    const closedEntries: LedgerEntry[] = [
      ...base.entries,
      { employeeUid: 'u', month: '2026-11', type: 'accrual', amount: 2 },
      { employeeUid: 'u', month: '2026-11', type: 'late_deduction', amount: -0.5 },
    ];
    const after = computeBalance({
      ...base,
      entries: closedEntries,
      config: { ...DEFAULT_OFFICE_CONFIG, lastClosedMonth: '2026-11' },
    });
    expect(after.months.map((m) => m.month)).toEqual(['2026-12']);
    expect(after.balance).toBe(computeBalance(base).balance);
    expect(after.carriedForward).toBe(0.5);
  });

  it('reports months with no applicable policy instead of inventing an accrual', () => {
    const b = computeBalance({ ...base, policies: [] });
    expect(b.missingPolicy).toEqual(['2026-11', '2026-12']);
    expect(b.balance).toBe(-1);
  });

  it('shows nothing before the joining month', () => {
    const b = computeBalance({ ...base, joiningDate: '2027-01-05', entries: [] });
    expect(b.months).toEqual([]);
    expect(b.current).toBeNull();
    expect(b.balance).toBe(0);
  });
});
