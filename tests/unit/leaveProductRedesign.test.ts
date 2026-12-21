import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  buildLeaveRequestCardModel,
  computeMonthLeaveBreakdown,
  groupLeaveCardsByMonth,
  partitionLeaveCards,
} from '@/features/leave/utils/leavePageModel';
import { LeaveDetailSheet, MobileLeaveProductView } from '@/features/leave/pages/RecordLeavePage';
import type { DerivedLeaveDay, LeaveRecord, LeaveTypeOption, UserProfile } from '@/types';
import type { WithId } from '@/services/supabase/realtime';

const DEFAULT_TYPES = new Map<string, LeaveTypeOption>([
  [
    'casual',
    {
      id: 'casual',
      code: 'CL',
      name: 'Casual Leave',
      description: 'Standard paid casual leave',
      countsTowardBalance: true,
      allowHalfDay: true,
      isActive: true,
    },
  ],
  [
    'lop',
    {
      id: 'lop',
      code: 'LOP',
      name: 'Loss of Pay',
      description: 'Unpaid leave',
      countsTowardBalance: false,
      allowHalfDay: true,
      isActive: true,
    },
  ],
]);

function makeLeave(overrides: Partial<WithId<LeaveRecord>> & { id: string }): WithId<LeaveRecord> {
  return {
    employeeUid: 'emp-1',
    leaveType: 'Full Day',
    leaveTypeId: 'casual',
    leaveTypeName: 'Casual Leave',
    startDate: '2026-12-26',
    endDate: '2026-12-26',
    duration: 1,
    reason: 'Family function',
    status: 'approved',
    paidDays: 1,
    lopDays: 0,
    ...overrides,
  };
}

function makeDerived(
  overrides: Partial<WithId<DerivedLeaveDay>> & { id: string; chargeDate: string },
): WithId<DerivedLeaveDay> {
  return {
    employeeId: 'emp-1',
    policyVersionId: 'pol-v1',
    chargeKind: 'sunday_sandwich',
    portion: 1,
    paidPortion: 0,
    lopPortion: 1,
    isLop: true,
    sourceRequestIds: ['req-1'],
    sourceAttendanceIds: [],
    reasonCode: 'sunday_sandwich_after_sat',
    reasonText: 'Sunday sandwich triggered by Saturday leave',
    monthKey: overrides.chargeDate.slice(0, 7),
    status: 'active',
    ...overrides,
  };
}

const SAMPLE_PROFILE: UserProfile = {
  uid: 'emp-1',
  name: 'Madhan',
  email: 'madhan@example.com',
  employeeId: 'TA-0015',
  role: 'employee',
  employmentType: 'Trainee',
  joiningDate: '2026-10-01',
  assignedPolicyId: 'trainee-default',
  accountStatus: 'active',
};

describe('Leave page redesign — model, grouping & component', () => {
  it('excludes cancelled requests from Upcoming and Past, and partitions correctly', () => {
    const today = '2026-12-21';
    const requests: WithId<LeaveRecord>[] = [
      makeLeave({ id: 'req-past', startDate: '2026-12-10', endDate: '2026-12-10' }),
      makeLeave({ id: 'req-upcoming', startDate: '2026-12-26', endDate: '2026-12-26' }),
      makeLeave({
        id: 'req-cancelled',
        startDate: '2026-12-24',
        endDate: '2026-12-24',
        status: 'cancelled',
        cancelReason: 'Plan changed',
      }),
    ];

    const cards = requests.map((record) =>
      buildLeaveRequestCardModel({
        record,
        derivedDays: [],
        today,
        leaveTypeById: DEFAULT_TYPES,
      }),
    );

    const { upcoming, past, cancelled } = partitionLeaveCards({ cards, today });
    expect(upcoming.map((c) => c.record.id)).toEqual(['req-upcoming']);
    expect(past.map((c) => c.record.id)).toEqual(['req-past']);
    expect(cancelled.map((c) => c.record.id)).toEqual(['req-cancelled']);
    expect(cancelled[0].refundedDays).toBe(1);
    expect(past[0].statusLabel).toBe('Completed');
    expect(upcoming[0].statusLabel).toBe('Approved');
  });

  it('groups cards by month heading and adds next-month empty dashed card only under Upcoming', () => {
    const today = '2026-12-21';
    const decCard = buildLeaveRequestCardModel({
      record: makeLeave({ id: 'req-dec', startDate: '2026-12-26', endDate: '2026-12-26' }),
      derivedDays: [],
      today,
      leaveTypeById: DEFAULT_TYPES,
    });

    const upcomingGroups = groupLeaveCardsByMonth({
      cards: [decCard],
      filter: 'upcoming',
      today,
      nextMonthEmptyMessage: 'No leave planned. Next credit +1 day on 1 Jan.',
    });

    expect(upcomingGroups.map((g) => g.monthHeading)).toEqual(['DECEMBER 2026', 'JANUARY 2027']);
    expect(upcomingGroups[0].cards).toHaveLength(1);
    expect(upcomingGroups[1].isEmptyNextMonth).toBe(true);
    expect(upcomingGroups[1].emptyMessage).toBe('No leave planned. Next credit +1 day on 1 Jan.');

    const cancelledGroups = groupLeaveCardsByMonth({
      cards: [],
      filter: 'cancelled',
      today,
      nextMonthEmptyMessage: 'No leave planned. Next credit +1 day on 1 Jan.',
    });
    expect(cancelledGroups).toEqual([]);
  });

  it('builds 3 day rows (requested + 2 derived days) totaling 1 paid + 2 LOP with correct tile tones & subtitles', () => {
    const today = '2026-12-21';
    const satReq = makeLeave({
      id: 'req-sat',
      startDate: '2026-12-26',
      endDate: '2026-12-26',
      paidDays: 1,
      lopDays: 0,
    });
    const derivedDays: WithId<DerivedLeaveDay>[] = [
      makeDerived({
        id: 'der-fri',
        chargeDate: '2026-12-25',
        chargeKind: 'holiday_sandwich',
        paidPortion: 0,
        lopPortion: 1,
        sourceRequestIds: ['req-sat'],
        reasonCode: 'holiday_sandwich',
        reasonText: 'Holiday sandwich (Christmas) triggered by Sat 26 Dec leave',
      }),
      makeDerived({
        id: 'der-sun',
        chargeDate: '2026-12-27',
        chargeKind: 'sunday_sandwich',
        paidPortion: 0,
        lopPortion: 1,
        sourceRequestIds: ['req-sat'],
        reasonCode: 'sunday_sandwich_after_sat',
        reasonText: 'Sunday sandwich triggered by Sat 26 Dec leave',
      }),
      makeDerived({
        id: 'der-rev',
        chargeDate: '2026-12-20',
        chargeKind: 'sunday_sandwich',
        status: 'reversed',
        paidPortion: 1,
        lopPortion: 0,
        sourceRequestIds: ['req-sat'],
      }),
    ];

    const card = buildLeaveRequestCardModel({
      record: satReq,
      derivedDays,
      today,
      leaveTypeById: DEFAULT_TYPES,
    });

    expect(card.rangeTitle).toBe('Fri 25 - Sun 27 Dec');
    expect(card.requestedDays).toBe(1);
    expect(card.addedByPolicyDays).toBe(2);
    expect(card.totalDays).toBe(3);
    expect(card.paidDays).toBe(1);
    expect(card.lopDays).toBe(2);
    expect(card.summarySubtitle).toBe('3 days · 1 paid + 2 LOP');

    expect(card.dayRows.map((r) => [r.dateKey, r.source, r.tileTone, r.chipLabel, r.subtitle])).toEqual([
      ['2026-12-25', 'holiday_sandwich', 'holiday_sandwich_lop', 'LOP · 1d', 'Holiday sandwich · auto-added'],
      ['2026-12-26', 'requested', 'paid_leave', 'Paid · 1d', 'Full day · requested'],
      ['2026-12-27', 'sunday_sandwich', 'sandwich_lop', 'LOP · 1d', 'Sunday sandwich · auto-added'],
    ]);
  });

  it('builds a clean single-day row for a request with no derived days', () => {
    const card = buildLeaveRequestCardModel({
      record: makeLeave({
        id: 'req-wed',
        startDate: '2026-12-16',
        endDate: '2026-12-16',
        leaveType: 'Half Day',
        session: 'pm',
        duration: 0.5,
        paidDays: 0.5,
        lopDays: 0,
      }),
      derivedDays: [],
      today: '2026-12-21',
      leaveTypeById: DEFAULT_TYPES,
    });

    expect(card.rangeTitle).toBe('Wed 16 Dec');
    expect(card.totalDays).toBe(0.5);
    expect(card.addedByPolicyDays).toBe(0);
    expect(card.summarySubtitle).toBe('0.5 days · 0.5 paid');
    expect(card.dayRows).toEqual([
      expect.objectContaining({
        dateKey: '2026-12-16',
        source: 'requested',
        tileTone: 'paid_leave',
        chipLabel: 'Paid · 0.5d',
        subtitle: 'Afternoon (PM) · requested',
      }),
    ]);
  });

  it('computes month breakdown totals and hides derived split when derivedReadable is false', () => {
    const requests: WithId<LeaveRecord>[] = [
      makeLeave({
        id: 'req-1',
        startDate: '2026-12-17',
        endDate: '2026-12-17',
        paidDays: 1,
        lopDays: 0,
      }),
      makeLeave({
        id: 'req-2',
        startDate: '2026-12-26',
        endDate: '2026-12-26',
        paidDays: 1,
        lopDays: 0,
      }),
      makeLeave({
        id: 'req-canc',
        startDate: '2026-12-22',
        endDate: '2026-12-22',
        status: 'cancelled',
      }),
    ];
    const derivedDays: WithId<DerivedLeaveDay>[] = [
      makeDerived({
        id: 'd-paid-hol',
        chargeDate: '2026-12-25',
        chargeKind: 'holiday_sandwich',
        paidPortion: 1,
        lopPortion: 0,
        sourceRequestIds: ['req-2'],
      }),
      makeDerived({
        id: 'd-lop-sun',
        chargeDate: '2026-12-27',
        chargeKind: 'sunday_sandwich',
        paidPortion: 0,
        lopPortion: 1,
        sourceRequestIds: ['req-2'],
      }),
    ];

    const readable = computeMonthLeaveBreakdown({
      monthKey: '2026-12',
      leaveRequests: requests,
      derivedDays,
      leaveTypeById: DEFAULT_TYPES,
      derivedReadable: true,
    });
    expect(readable.paidLeaveDays).toBe(2);
    expect(readable.sandwichDays).toBe(1);
    expect(readable.lopDays).toBe(1);
    expect(readable.totalDaysOff).toBe(4);
    expect(readable.paidPct).toBe(50);
    expect(readable.sandwichPct).toBe(25);
    expect(readable.lopPct).toBe(25);

    const hidden = computeMonthLeaveBreakdown({
      monthKey: '2026-12',
      leaveRequests: requests,
      derivedDays,
      leaveTypeById: DEFAULT_TYPES,
      derivedReadable: false,
    });
    expect(hidden.paidLeaveDays).toBe(2);
    expect(hidden.sandwichDays).toBe(0);
    expect(hidden.lopDays).toBe(0);
    expect(hidden.totalDaysOff).toBe(2);
  });

  it('renders MobileLeaveProductView M05AT/M05AU/M05AO markup and LeaveDetailSheet breakdown', () => {
    const reqSat = makeLeave({
      id: 'req-sat',
      startDate: '2026-12-26',
      endDate: '2026-12-26',
      reason: 'Festival travel',
      paidDays: 1,
      lopDays: 0,
    });
    const reqCanc = makeLeave({
      id: 'req-canc',
      startDate: '2026-12-22',
      endDate: '2026-12-22',
      status: 'cancelled',
      paidDays: 1,
      reason: 'Urgent',
      cancelReason: 'Plan changed',
    });
    const derivedDays: WithId<DerivedLeaveDay>[] = [
      makeDerived({
        id: 'd-fri',
        chargeDate: '2026-12-25',
        chargeKind: 'holiday_sandwich',
        paidPortion: 0,
        lopPortion: 1,
        sourceRequestIds: ['req-sat'],
        reasonText: 'Holiday sandwich added',
      }),
      makeDerived({
        id: 'd-sun',
        chargeDate: '2026-12-27',
        chargeKind: 'sunday_sandwich',
        paidPortion: 0,
        lopPortion: 1,
        sourceRequestIds: ['req-sat'],
        reasonText: 'Sunday sandwich added',
      }),
    ];

    const noop = vi.fn();
    const topHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(MobileLeaveProductView, {
          today: '2026-12-21',
          currentYear: 2026,
          avail: 1,
          usedTotal: 2,
          earnedTotal: 3,
          trainee: {
            joinedDate: '2026-10-01',
            monthlyCredit: 1,
            nextCreditDate: '2027-01-01',
            latestTimeline: [],
          },
          leaveRequests: [reqSat, reqCanc],
          derivedDays,
          derivedReadable: true,
          leaveTypeById: DEFAULT_TYPES,
          canApply: true,
          loading: false,
          balanceLoading: false,
          noPolicyAssigned: false,
          error: null,
          balanceError: null,
          onRetry: noop,
          onRetryBalance: noop,
          onRefresh: noop,
          onOpenApply: noop,
          onSelectDetail: noop,
          onSelectCancel: noop,
          forceScrolled: true,
        }),
      ),
    );

    expect(topHtml).toContain('Casual leave · 2026');
    expect(topHtml).toContain('AVAILABLE NOW');
    expect(topHtml).toContain('Used 2 of 3 earned days');
    expect(topHtml).toContain('Next credit +1 day on 1 Jan');
    expect(topHtml).toContain('m-leave-sticky-bar is-visible');
    expect(topHtml).toContain('Fri 25 - Sun 27 Dec');
    expect(topHtml).toContain('Holiday sandwich · auto-added');
    expect(topHtml).toContain('Sunday sandwich · auto-added');
    expect(topHtml).toContain('Reason · Festival travel');
    expect(topHtml).toContain('No leave planned. Next credit +1 day on 1 Jan.');
    expect(topHtml).not.toContain('req-canc');
    // Only one active filter tablist is exposed at a time (no duplicate filter bar)
    expect(topHtml.match(/role="tablist" aria-label="Filter leave requests"/g)).toHaveLength(1);
    expect(topHtml).toContain('leave-sticky-filter-upcoming');
    expect(topHtml).toContain('m-leave-filter-anchor is-docked');

    const unscrolledHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(MobileLeaveProductView, {
          today: '2026-12-21',
          currentYear: 2026,
          avail: 1,
          usedTotal: 2,
          earnedTotal: 3,
          trainee: null,
          leaveRequests: [reqSat, reqCanc],
          derivedDays,
          derivedReadable: true,
          leaveTypeById: DEFAULT_TYPES,
          canApply: true,
          loading: false,
          balanceLoading: false,
          noPolicyAssigned: false,
          error: null,
          balanceError: null,
          onRetry: noop,
          onRetryBalance: noop,
          onRefresh: noop,
          onOpenApply: noop,
          onSelectDetail: noop,
          onSelectCancel: noop,
        }),
      ),
    );
    expect(unscrolledHtml.match(/role="tablist" aria-label="Filter leave requests"/g)).toHaveLength(1);
    expect(unscrolledHtml).not.toContain('leave-sticky-filter-upcoming');
    expect(unscrolledHtml).toContain('leave-filter-upcoming');

    const cancelledHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(MobileLeaveProductView, {
          today: '2026-12-21',
          currentYear: 2026,
          avail: 1,
          usedTotal: 2,
          earnedTotal: 3,
          trainee: null,
          leaveRequests: [reqSat, reqCanc],
          derivedDays,
          derivedReadable: true,
          leaveTypeById: DEFAULT_TYPES,
          canApply: true,
          loading: false,
          balanceLoading: false,
          noPolicyAssigned: false,
          error: null,
          balanceError: null,
          onRetry: noop,
          onRetryBalance: noop,
          onRefresh: noop,
          onOpenApply: noop,
          onSelectDetail: noop,
          onSelectCancel: noop,
          initialFilter: 'cancelled',
        }),
      ),
    );

    expect(cancelledHtml).toContain('1 day refunded to your balance');
    expect(cancelledHtml).toContain('Reason · Plan changed');

    const detailHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(LeaveDetailSheet, {
          record: reqSat,
          derivedDays,
          today: '2026-12-21',
          leaveTypeById: DEFAULT_TYPES,
          profile: SAMPLE_PROFILE,
          onClose: noop,
          onRequestCancel: noop,
        }),
      ),
    );

    expect(detailHtml).toContain('Requested');
    expect(detailHtml).toContain('Added by policy');
    expect(detailHtml).toContain('Total counted');
    expect(detailHtml).toContain('From balance');
    expect(detailHtml).toContain('Loss of pay (LOP)');
    expect(detailHtml).toContain('leave-detail-sandwich-list');
  });
});
