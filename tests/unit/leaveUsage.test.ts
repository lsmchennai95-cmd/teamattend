import { describe, expect, it } from 'vitest';
import { eachDate, leaveDaysByDate, leaveDaysInRange, leaveDuration } from '@/services/leave/leaveUsage';
import type { LeaveRecord } from '@/types';

const rec = (startDate: string, endDate: string, leaveType: LeaveRecord['leaveType'] = 'Multiple Days') => ({
  startDate,
  endDate,
  leaveType,
  duration: 0,
});

describe('leave duration', () => {
  it('counts a half day as 0.5', () => expect(leaveDuration('Half Day', '2026-12-01', '2026-12-05')).toBe(0.5));
  it('counts a full day as 1', () => expect(leaveDuration('Full Day', '2026-12-01', '2026-12-01')).toBe(1));
  it('counts multiple days inclusively', () =>
    expect(leaveDuration('Multiple Days', '2026-12-30', '2027-01-02')).toBe(4));
  it('rejects an end before the start', () =>
    expect(() => leaveDuration('Multiple Days', '2026-12-05', '2026-12-01')).toThrow());
});

describe('leave days by date', () => {
  it('enumerates dates across month boundaries', () =>
    expect(eachDate('2026-02-27', '2026-03-01')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']));
  it('maps half-day leave to 0.5', () =>
    expect(leaveDaysByDate([rec('2026-12-03', '2026-12-03', 'Half Day')]).get('2026-12-03')).toBe(0.5));
  it('caps overlapping entries at one day', () =>
    expect(
      leaveDaysByDate([rec('2026-12-03', '2026-12-04'), rec('2026-12-04', '2026-12-04', 'Full Day')]).get('2026-12-04'),
    ).toBe(1));
  it('clips multi-day leave to the month range', () =>
    expect(leaveDaysInRange([rec('2026-11-29', '2026-12-02')], '2026-12-01', '2026-12-31')).toBe(2));
  it('ignores malformed dates instead of throwing', () =>
    expect(leaveDaysInRange([rec('bad', 'bad')], '2026-12-01', '2026-12-31')).toBe(0));
});
