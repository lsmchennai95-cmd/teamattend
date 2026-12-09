import { describe, expect, it } from 'vitest';
import { attendanceDocId, classifyClockIn, workingMinutesBetween } from '@/services/attendance/lateness';
import { timeToMinutes } from '@/utils/date';

const cutoff = timeToMinutes('10:15');

describe('clock-in classification', () => {
  it('is on time exactly at the cutoff minute', () =>
    expect(classifyClockIn(cutoff, cutoff)).toEqual({ isLate: false, lateMinutes: 0 }));
  it('is late one minute after the cutoff', () =>
    expect(classifyClockIn(cutoff + 1, cutoff)).toEqual({ isLate: true, lateMinutes: 1 }));
  it('reports late minutes from the cutoff', () =>
    expect(classifyClockIn(timeToMinutes('11:00'), cutoff).lateMinutes).toBe(45));
  it('rejects non-integer minutes', () => expect(() => classifyClockIn(615.5, cutoff)).toThrow());
});

describe('working minutes', () => {
  it('floors to whole minutes', () =>
    expect(workingMinutesBetween(new Date('2026-12-01T04:00:00Z'), new Date('2026-12-01T12:30:59Z'))).toBe(510));
  it('never returns negative values', () =>
    expect(workingMinutesBetween(new Date('2026-12-01T12:00:00Z'), new Date('2026-12-01T11:00:00Z'))).toBe(0));
});

describe('attendance document id', () => {
  it('matches the uid_date format required by firestore.rules', () =>
    expect(attendanceDocId('u1', '2026-12-09')).toBe('u1_2026-12-09'));
  it('rejects malformed dates', () => expect(() => attendanceDocId('u1', '09-12-2026')).toThrow());
});

describe('timeToMinutes', () => {
  it('parses HH:mm', () => expect(timeToMinutes('10:15')).toBe(615));
  it('rejects invalid input', () => expect(() => timeToMinutes('10.15')).toThrow());
});
