import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
  computeLatePenaltyClient,
  planSundaySandwichClient,
  rangeIncludesSaturday,
  type ClientPolicyVersionInput,
} from '@/lib/companyLeavePolicy';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { buildLeaveApplyPresentation } from '@/features/leave/utils/leaveApplyPresentation';
import { previewLopSplit } from '@/lib/leaveRules';
import {
  SANDWICH_HOLIDAY_STYLES,
  SANDWICH_SUNDAY_STYLES,
  buildMobileAttendanceMonthMap,
  computeMonthlyAttendanceSummary,
  getCalendarCellMarker,
  getCalendarCellPresentation,
} from '@/features/attendance/utils/mobileCalendarMap';
import {
  AttendanceCalendarLegend,
  MobileAttendanceCalendar,
} from '@/features/attendance/components/MobileAttendanceCalendar';
import { computeBalance } from '@/lib/balance';
import {
  computeTraineeLeaveCredit,
  formatAttendanceSummaryCards,
  formatDerivedChargeSummaryLine,
} from '@/lib/traineeLeave';
import { dayjs } from '@/utils/date';
import type { DerivedLeaveDay, LeaveRecord } from '@/types';
import type { WithId } from '@/services/supabase/realtime';

const V1_POLICY: ClientPolicyVersionInput = {
  id: 'pol-v1',
  versionLabel: '1.0',
  effectiveFrom: '2026-12-21',
  isActive: true,
  settings: DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
};

const V2_POLICY: ClientPolicyVersionInput = {
  id: 'pol-v2',
  versionLabel: '2.0',
  effectiveFrom: '2027-01-01',
  isActive: true,
  settings: {
    ...DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
    sunday_sandwich: {
      ...DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS.sunday_sandwich,
      monday_second_half: true,
    },
  },
};

describe('Sunday sandwich engine, effective dates, chronological split & calendar presentation', () => {
  it('charges Sat + Sun (2.0 paid) when balance is 2.0 (Scenario 1)', () => {
    const res = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    expect(res.requestedDays).toBe(1);
    expect(res.additionalSundayDays).toBe(1);
    expect(res.totalDays).toBe(2);
    expect(res.paidDays).toBe(2);
    expect(res.lopDays).toBe(0);
    expect(res.balanceAfter).toBe(0);
    expect(res.sundays[0]?.reasonCode).toBe('sat_leave');
  });

  it('triggers Sunday sandwich on unpaid/LOP leave too (Scenario 2: Sat LOP -> Sat + Sun = 2 LOP)', () => {
    const res = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 0,
      countsTowardBalance: false,
      policyVersions: [V1_POLICY],
    });
    expect(res.requestedDays).toBe(1);
    expect(res.additionalSundayDays).toBe(1);
    expect(res.totalDays).toBe(2);
    expect(res.paidDays).toBe(0);
    expect(res.lopDays).toBe(2);
    expect(res.sundays[0]?.lopPortion).toBe(1);
    expect(res.sundays[0]?.isLop).toBe(true);
  });

  it('allocates balance chronologically when applying Sat with 1.0 balance (Scenario 3: Sat paid, Sun LOP)', () => {
    const res = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 1,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    expect(res.totalDays).toBe(2);
    expect(res.paidDays).toBe(1);
    expect(res.lopDays).toBe(1);
    expect(res.days[0]).toMatchObject({ date: '2026-12-26', paidPortion: 1, lopPortion: 0, isLop: false });
    expect(res.sundays[0]).toMatchObject({ date: '2026-12-27', paidPortion: 0, lopPortion: 1, isLop: true });
  });

  it('rejects half-day leave on Saturday when saturday.allow_half_day is false (Scenario 4)', () => {
    expect(rangeIncludesSaturday('2026-12-26', '2026-12-26')).toBe(true);
    expect(() =>
      planSundaySandwichClient({
        workingDays: [{ date: '2026-12-26' }],
        durationMode: 'half_day',
        session: 'am',
        availableBalance: 2,
        countsTowardBalance: true,
        policyVersions: [V1_POLICY],
      }),
    ).toThrow(/Half-day leave is not allowed on Saturdays/);
  });

  it('allocates Monday BEFORE Sunday when applying Mon full leave with 1.0 balance (Option B, Scenario 5)', () => {
    const res = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-28' }],
      durationMode: 'full_day',
      availableBalance: 1,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    expect(res.totalDays).toBe(2);
    expect(res.paidDays).toBe(1);
    expect(res.lopDays).toBe(1);
    expect(res.days[0]).toMatchObject({
      date: '2026-12-28',
      paidPortion: 1,
      lopPortion: 0,
      isLop: false,
    });
    expect(res.sundays[0]).toMatchObject({
      date: '2026-12-27',
      paidPortion: 0,
      lopPortion: 1,
      isLop: true,
      reasonCode: 'mon_full_leave',
    });
  });

  it('triggers Sunday for Mon first-half (AM) and skips Sunday for Mon second-half (PM) in v1.0 (Scenarios 10 & 11)', () => {
    const amRes = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-28' }],
      durationMode: 'half_day',
      session: 'am',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    expect(amRes.additionalSundayDays).toBe(1);
    expect(amRes.totalDays).toBe(1.5);
    expect(amRes.sundays[0]?.reasonCode).toBe('mon_am_leave');

    const pmRes = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-28' }],
      durationMode: 'half_day',
      session: 'pm',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    expect(pmRes.additionalSundayDays).toBe(0);
    expect(pmRes.totalDays).toBe(0.5);
    expect(pmRes.sundays).toHaveLength(0);
  });

  it('counts Sunday only once across Sat-Mon multi-day OR two separate requests (Scenario 12 + count_once)', () => {
    const multiRes = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }, { date: '2026-12-28' }],
      durationMode: 'multiple_days',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    expect(multiRes.requestedDays).toBe(2);
    expect(multiRes.additionalSundayDays).toBe(1);
    expect(multiRes.totalDays).toBe(3);
    expect(multiRes.sundays).toHaveLength(1);

    const secondReq = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-28' }],
      durationMode: 'full_day',
      availableBalance: 0,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      alreadyChargedSundays: new Set(['2026-12-27']),
    });
    expect(secondReq.additionalSundayDays).toBe(0);
    expect(secondReq.totalDays).toBe(1);
    expect(secondReq.sundays[0]?.alreadyCharged).toBe(true);
  });

  it('switches behavior strictly by Sunday policy effective_from date (2026-12-20 uncharged vs v1 vs v2)', () => {
    const beforeEffective = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-19' }],
      durationMode: 'full_day',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY, V2_POLICY],
    });
    expect(beforeEffective.additionalSundayDays).toBe(0);
    expect(beforeEffective.totalDays).toBe(1);

    const monPmDec = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-28' }],
      durationMode: 'half_day',
      session: 'pm',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY, V2_POLICY],
    });
    expect(monPmDec.additionalSundayDays).toBe(0);

    const monPmJan = planSundaySandwichClient({
      workingDays: [{ date: '2027-01-04' }],
      durationMode: 'half_day',
      session: 'pm',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY, V2_POLICY],
    });
    expect(monPmJan.additionalSundayDays).toBe(1);
    expect(monPmJan.sundays[0]?.date).toBe('2027-01-03');
    expect(monPmJan.policyVersionLabel).toBe('2.0');
  });

  it('formats sandwich breakdown & dynamic CTA in buildLeaveApplyPresentation (M05AG/M05AH)', () => {
    const preview = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 1,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    const pres = buildLeaveApplyPresentation({
      previewError: null,
      lopSplit: previewLopSplit({ days: [{ portion: 1 }], available: 1, countsTowardBalance: true }),
      available: 1,
      selectedCode: 'casual',
      policyPreview: {
        ...preview,
        availableBefore: 1,
        balanceAfter: preview.balanceAfter ?? 0,
        sundays: preview.sundays.map((s) => ({
          ...s,
          existingDerivedId: null,
          existingSourceIds: [],
        })),
        holidays: preview.holidays.map((h) => ({
          ...h,
          existingDerivedId: null,
          existingSourceIds: [],
        })),
      },
    });

    expect(pres.hasSandwich).toBe(true);
    expect(pres.getSubmitLabel(false)).toBe('Apply 2 days (1 leave + 1 LOP)');
    expect(pres.amberMessage).toContain('Your leave request includes additional sandwich leave');
    expect(pres.rows.map((r) => [r.key, r.value])).toEqual([
      ['requested', '1 day'],
      ['sunday-sandwich', '+1 day'],
      ['total', '2 days'],
      ['available-before', '1 day left'],
      ['deducted', '1 day'],
      ['lop', '1 day'],
      ['balance-after', '0 days left'],
    ]);
  });

  it('renders striped sandwich tones on calendar cells & legend (M06Q)', () => {
    const derived: WithId<DerivedLeaveDay>[] = [
      {
        id: 'der-20',
        employeeId: 'emp-1',
        policyVersionId: 'pol-v1',
        chargeDate: '2026-12-27',
        chargeKind: 'sunday_sandwich',
        portion: 1,
        paidPortion: 0,
        lopPortion: 1,
        isLop: true,
        sourceRequestIds: ['req-1'],
        sourceAttendanceIds: [],
        reasonCode: 'sat_leave',
        reasonText: 'Saturday leave applied — Sunday counted under company leave policy.',
        monthKey: '2026-12',
        status: 'active',
      },
    ];
    const satLeave: WithId<LeaveRecord> = {
      id: 'req-1',
      employeeUid: 'u1',
      startDate: '2026-12-26',
      endDate: '2026-12-26',
      leaveType: 'Full Day',
      leaveTypeName: 'Casual Leave',
      duration: 1,
      paidDays: 1,
      lopDays: 0,
      reason: 'Personal',
      status: 'approved',
      dates: ['2026-12-26'],
    };

    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-21',
      attendanceRows: [],
      leaveRows: [satLeave],
      allLeaveRows: [satLeave],
      derivedDays: derived,
      earnedBalance: 2,
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });

    const sunEntry = model.byDate.get('2026-12-27');
    expect(sunEntry?.cellTone).toBe('sandwich_lop');
    expect(sunEntry?.isLopDay).toBe(true);
    expect(sunEntry?.derivedCharge?.reasonCode).toBe('sat_leave');
    expect(sunEntry?.relatedLeaves?.[0]?.id).toBe('req-1');

    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(MobileAttendanceCalendar, {
          profile: null,
          month: dayjs('2026-12-01'),
          onChangeMonth: () => {},
          today: '2026-12-21',
          attendanceRows: [],
          leaveRows: [satLeave],
          derivedDays: derived,
          holidayRows: [],
          holidaysMap: new Map(),
          config: DEFAULT_OFFICE_CONFIG,
          balanceAvailable: 1,
          leaveUsed: 1,
          leaveEarned: 2,
          loading: false,
          error: null,
          onRetry: () => {},
        }),
      ),
    );

    expect(html).toContain('is-cell-sandwich_lop');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('See more');
    const expandedLegendHtml = renderToStaticMarkup(
      createElement(AttendanceCalendarLegend, { initialExpanded: true }),
    );
    expect(expandedLegendHtml).toContain('aria-expanded="true"');
    expect(expandedLegendHtml).toContain('See less');
    expect(expandedLegendHtml).toContain('Sandwich Sunday (leave)');
    expect(expandedLegendHtml).toContain('Sandwich Sunday (LOP)');
    expect(SANDWICH_SUNDAY_STYLES.sandwich_leave).toMatchObject({
      background: '#F97316',
      color: '#431407',
      border: 'none',
      outlineStyle: 'none',
      chipTone: 'orange',
    });
    expect(SANDWICH_SUNDAY_STYLES.sandwich_lop).toMatchObject({
      background: '#FEE2E2',
      color: '#B91C1C',
      border: '2px dashed #DC2626',
      outlineStyle: 'dashed',
      chipTone: 'red',
    });
    expect(SANDWICH_HOLIDAY_STYLES.holiday_sandwich_leave).toMatchObject({
      background: '#FCE7F3',
      color: '#9D174D',
      border: '2px solid #DB2777',
      outlineStyle: 'solid',
      chipTone: 'pink',
      markerLabel: 'Hol',
    });
    expect(SANDWICH_HOLIDAY_STYLES.holiday_sandwich_lop).toMatchObject({
      background: '#FEE2E2',
      color: '#B91C1C',
      border: '2px dashed #DC2626',
      outlineStyle: 'dashed',
      chipTone: 'red',
      markerLabel: 'Hol',
    });

    const mobileCss = readFileSync(resolve(process.cwd(), 'src/styles/mobile.css'), 'utf8');
    expect(mobileCss).not.toContain('sq-sandwich-leave {\n  background: repeating-linear-gradient');
    expect(mobileCss).not.toContain('sq-sandwich-lop {\n  background: repeating-linear-gradient');
    expect(mobileCss).toContain('var(--ta-sandwich-leave-bg)');
    expect(mobileCss).toContain('var(--ta-sandwich-lop-bg)');
    expect(mobileCss).toMatch(/\.m-att-day-cell\.is-cell-sandwich_leave\s*\{[^}]*border:\s*none;/);
    expect(mobileCss).toMatch(/\.m-att-legend-sq\.sq-sandwich-leave\s*\{[^}]*border:\s*none;/);
    expect(mobileCss).toContain('2px dashed var(--ta-sandwich-lop-border)');
  });

  it('verifies SQL migration safety invariants (zero backfill, single-place accounting, cutover guard)', () => {
    const sql = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/202612210002_sunday_sandwich_and_preview.sql'),
      'utf8',
    );
    expect(sql).toContain('CONSTRAINT chk_derived_leave_days_portion_sum CHECK (paid_portion + lop_portion = portion)');
    expect(sql).toContain('is_lop BOOLEAN GENERATED ALWAYS AS (lop_portion > 0) STORED');
    expect(sql).toContain('sandwich_cutover_at');
    expect(sql).toContain('lr.created_at >= v_cutover');
    expect(sql).toContain("'derived_' || v_derived_id::TEXT || '_debit'");
    expect(sql).toContain("'derived_' || v_new_id::TEXT || '_debit'");
    expect(sql).toContain("'derived_' || v_existing.id::TEXT || '_reversal'");
    // Zero backfill: no single INSERT INTO derived_leave_days statement reads from leave_requests.
    expect(sql).not.toMatch(/INSERT INTO public\.derived_leave_days[^;]*?FROM public\.leave_requests/i);
    // Partial balance + complete policy rules in SQL migration
    expect(sql).toContain('uq_derived_sandwich_date');
    expect(sql).toContain('chk_leave_request_days_portion_sum');
    expect(sql).toContain('_lock_employee_policy_scope');
    expect(sql).toContain('_holiday_adjacent_working_days');
    expect(sql).toContain('_recompute_employee_policy_charges');
    expect(sql).toContain('leave.derived_reallocate');
    expect(sql).toContain('_realloc_rev_');
    expect(sql).toContain('_realloc_deb_');
    expect(sql).toContain('FOR EACH STATEMENT');
    expect(sql).toContain('trg_attendance_policy_recompute_ins');
    expect(sql).toContain('trg_attendance_policy_recompute_upd');
    expect(sql).toContain('trg_attendance_policy_recompute_del');
    expect(sql).toContain('trg_leave_requests_policy_recompute_upd');
    expect(sql).toContain('trg_holidays_policy_recompute');
    expect(sql).toContain('OLD.holiday_date');
    expect(sql).toContain('NEW.holiday_date');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.review_leave_request(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.correct_attendance(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.import_historical_attendance(');
    expect(sql).toContain('late_penalty_sunday_sandwich');
    expect(sql).toContain('migration_tag TEXT NOT NULL,');
    expect(sql).not.toContain("migration_tag TEXT NOT NULL DEFAULT '202612210002_step2b'");
    expect(sql).toContain("SET migration_tag = 'pre_step2b'");
    expect(sql).toContain('ALTER COLUMN migration_tag DROP DEFAULT');
    expect(sql).toContain("d.migration_tag = '202612210002_step2b'");
  });

  it('keeps Saturday full day = 1.0 even if config sets 0.5, and supports 0.5 partial balance allocation without losing 0.5 balance (Corrections 1 & 6)', () => {
    const customSatWeight: ClientPolicyVersionInput = {
      ...V1_POLICY,
      settings: {
        ...V1_POLICY.settings,
        saturday: { ...V1_POLICY.settings.saturday, full_day_leave_counts_as: 0.5 },
      },
    };
    const res = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 0.5,
      countsTowardBalance: true,
      policyVersions: [customSatWeight],
    });
    expect(res.requestedDays).toBe(1);
    expect(res.additionalSundayDays).toBe(1);
    expect(res.paidDays).toBe(0.5);
    expect(res.lopDays).toBe(1.5);
    expect(res.balanceAfter).toBe(0);
    expect(res.days[0]).toMatchObject({ date: '2026-12-26', paidPortion: 0.5, lopPortion: 0.5, isLop: true });
    expect(res.sundays[0]).toMatchObject({ date: '2026-12-27', paidPortion: 0, lopPortion: 1, isLop: true });

    const monSplit = previewLopSplit({ days: [{ portion: 1 }], available: 0.5, countsTowardBalance: true });
    expect(monSplit).toEqual({ totalDays: 1, paidDays: 0.5, lopDays: 0.5, hasLop: true, balanceAfter: 0 });
  });

  it('calculates Admin Holiday Calendar sandwiches on either adjacent working day, deduplicates consecutive holidays & Sunday overlap (Corrections 7, 8 & 9)', () => {
    const holidays = [
      { date: '2026-12-24', name: 'Holiday Eve', approvalStatus: 'approved', isActive: true, isOptional: false },
      { date: '2026-12-25', name: 'Christmas', approvalStatus: 'approved', isActive: true, isOptional: false },
    ];
    // Wed 23 leave -> triggers consecutive holidays Thu 24 + Fri 25
    const beforeRes = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-23' }],
      durationMode: 'full_day',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: holidays,
    });
    expect(beforeRes.additionalHolidayDays).toBe(2);
    expect(beforeRes.totalDays).toBe(3);
    expect(beforeRes.holidays.map((h) => h.date)).toEqual(['2026-12-24', '2026-12-25']);

    // Later Sat 26 leave when 24 & 25 already active -> 0 duplicate holiday days, only Sat + Sun
    const satAfter = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: holidays,
      alreadyChargedHolidays: new Set(['2026-12-24', '2026-12-25']),
    });
    expect(satAfter.additionalHolidayDays).toBe(0);
    expect(satAfter.additionalSundayDays).toBe(1);
    expect(satAfter.totalDays).toBe(2);

    // Holiday on Sunday 2026-12-27 alongside Sat leave -> counted ONCE total across Sunday & Holiday rules
    const overlapRes = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: [{ date: '2026-12-27', name: 'Sunday Holiday', approvalStatus: 'approved', isActive: true, isOptional: false }],
    });
    expect(overlapRes.additionalSundayDays + overlapRes.additionalHolidayDays).toBe(1);
    expect(overlapRes.totalDays).toBe(2);
  });

  it('implements 3rd late 0.5d penalty, Sat/Mon AM Sunday trigger, Mon PM no trigger, & Option A leave suppression (Corrections 10, 11 & 12)', () => {
    // 3rd late on Sat 26 Dec -> 0.5d late penalty + Sun 27 Dec sandwich
    const satThird = computeLatePenaltyClient({
      attendances: [
        { date: '2026-12-21', isLate: true, clockInTimeIst: '10:30' },
        { date: '2026-12-23', isLate: true, clockInTimeIst: '10:25' },
        { date: '2026-12-26', isLate: true, clockInTimeIst: '10:22' },
      ],
      policyVersions: [V1_POLICY],
    });
    expect(satThird.latePenalties).toEqual([
      { date: '2026-12-26', lateRank: 3, portion: 0.5, triggersSunday: true, sundayDate: '2026-12-27' },
    ]);
    expect(satThird.triggeredSundays).toEqual(['2026-12-27']);

    // 3rd late on Mon AM (< 15:00) triggers Sun 27; Mon PM (>= 15:00) does NOT trigger Sun 27
    const monAmThird = computeLatePenaltyClient({
      attendances: [
        { date: '2026-12-21', isLate: true, clockInTimeIst: '10:30' },
        { date: '2026-12-23', isLate: true, clockInTimeIst: '10:25' },
        { date: '2026-12-28', isLate: true, clockInTimeIst: '10:30' },
      ],
      policyVersions: [V1_POLICY],
    });
    expect(monAmThird.triggeredSundays).toEqual(['2026-12-27']);

    const monPmThird = computeLatePenaltyClient({
      attendances: [
        { date: '2026-12-21', isLate: true, clockInTimeIst: '10:30' },
        { date: '2026-12-23', isLate: true, clockInTimeIst: '10:25' },
        { date: '2026-12-28', isLate: true, clockInTimeIst: '15:15' },
      ],
      policyVersions: [V1_POLICY],
    });
    expect(monPmThird.latePenalties[0]).toMatchObject({ date: '2026-12-28', portion: 0.5, triggersSunday: false });
    expect(monPmThird.triggeredSundays).toEqual([]);

    // Option A suppression: half-day leave on 2026-12-21 suppresses that late -> Sat 26 drops to rank 2 -> 0 penalty
    const suppressed = computeLatePenaltyClient({
      attendances: [
        { date: '2026-12-21', isLate: true, clockInTimeIst: '10:30' },
        { date: '2026-12-23', isLate: true, clockInTimeIst: '10:25' },
        { date: '2026-12-26', isLate: true, clockInTimeIst: '10:22' },
      ],
      approvedLeaveDates: new Set(['2026-12-21']),
      policyVersions: [V1_POLICY],
    });
    expect(suppressed.latePenalties).toEqual([]);
    expect(suppressed.triggeredSundays).toEqual([]);
  });

  it('resets monthly late ranking on Jan 1 and respects mid-month policy version thresholds (Issue 6)', () => {
    const midMonthV2: ClientPolicyVersionInput = {
      id: 'pol-mid',
      versionLabel: '2.0',
      effectiveFrom: '2027-01-15',
      isActive: true,
      settings: {
        ...DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
        late_penalty: {
          ...DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS.late_penalty,
          starts_at: 4,
          deduction_per_late: 1.0,
          count_from: '2026-12-21',
        },
      },
    };

    const res = computeLatePenaltyClient({
      attendances: [
        // Dec 2026: 3 lates -> 3rd on 2026-12-29 penalized 0.5
        { date: '2026-12-21', isLate: true, clockInTimeIst: '10:30' },
        { date: '2026-12-23', isLate: true, clockInTimeIst: '10:25' },
        { date: '2026-12-29', isLate: true, clockInTimeIst: '10:25' },
        // Jan 2027 resets to 1; mid-month v2 raises threshold to 4 on 2027-01-15
        { date: '2027-01-05', isLate: true, clockInTimeIst: '10:30' },
        { date: '2027-01-08', isLate: true, clockInTimeIst: '10:30' },
        { date: '2027-01-16', isLate: true, clockInTimeIst: '10:30' }, // rank 3 < starts_at 4 -> NO penalty
        { date: '2027-01-20', isLate: true, clockInTimeIst: '10:30' }, // rank 4 >= starts_at 4 -> 1.0 penalty
      ],
      policyVersions: [V1_POLICY, midMonthV2],
    });

    expect(res.latePenalties).toEqual([
      { date: '2026-12-29', lateRank: 3, portion: 0.5, triggersSunday: false, sundayDate: null },
      { date: '2027-01-20', lateRank: 4, portion: 1.0, triggersSunday: false, sundayDate: null },
    ]);
  });

  it('counts active derived_leave_days in balance, LOP, tiles & calendar colours, and resets cleanly on cancel', () => {
    const leaveDec17: WithId<LeaveRecord> = {
      id: 'req-dec17',
      employeeUid: 'emp-ta0015',
      leaveType: 'Full Day',
      leaveTypeId: 'lt-paid',
      leaveTypeName: 'Paid Leave',
      startDate: '2026-12-17',
      endDate: '2026-12-17',
      dates: ['2026-12-17'],
      dayDetails: [{ date: '2026-12-17', portion: 1, isLop: false }],
      duration: 1,
      paidDays: 1,
      lopDays: 0,
      reason: 'Personal',
      status: 'approved',
    };

    const leaveDec28: WithId<LeaveRecord> = {
      id: 'req-dec28',
      employeeUid: 'emp-ta0015',
      leaveType: 'Full Day',
      leaveTypeId: 'lt-paid',
      leaveTypeName: 'Paid Leave',
      startDate: '2026-12-28',
      endDate: '2026-12-28',
      dates: ['2026-12-28'],
      dayDetails: [{ date: '2026-12-28', portion: 1, isLop: true }],
      duration: 1,
      paidDays: 0,
      lopDays: 1,
      reason: 'Travel',
      status: 'approved',
    };

    const activeDerivedSun27: WithId<DerivedLeaveDay> = {
      id: 'der-sun27',
      employeeUid: 'emp-ta0015',
      employeeId: 'TA-0015',
      policyVersionId: 'pol-v1',
      chargeDate: '2026-12-27',
      monthKey: '2026-12',
      chargeKind: 'sunday_sandwich',
      portion: 1,
      paidPortion: 1,
      lopPortion: 0,
      isLop: false,
      sourceRequestIds: ['req-dec28'],
      sourceAttendanceIds: [],
      reasonCode: 'mon_full_leave',
      reasonText: 'Sunday 27 Dec counted due to leave on Mon 28 Dec',
      status: 'active',
    };

    const traineeActive = computeTraineeLeaveCredit({
      joinedDate: '2026-10-15',
      today: '2026-12-21',
      monthlyCredit: 1,
      leaveRequests: [leaveDec17, leaveDec28],
      derivedDays: [activeDerivedSun27],
    });
    expect(traineeActive.earned).toBe(2);
    expect(traineeActive.used).toBe(2);
    expect(traineeActive.available).toBe(0);
    expect(traineeActive.lopUsed).toBe(1);

    const traineePolicy = {
      id: 'trainee-default',
      name: 'Trainee Leave Policy',
      employmentType: 'Trainee',
      status: 'active' as const,
      versions: [
        {
          id: 'v1',
          monthlyLeaveCredit: 1,
          allowedLateCount: 2,
          lateDeduction: 0.5,
          carryForwardEnabled: true,
          maximumCarryForward: 12,
          excludeHolidaysFromLeave: true,
          effectiveFrom: '2026-01-01',
        },
      ],
    };

    const balanceActive = computeBalance({
      joiningDate: '2026-10-15',
      employmentType: 'Trainee',
      today: '2026-12-21',
      assignments: [],
      entries: [],
      policies: [traineePolicy],
      attendance: new Map(),
      leave: new Map(),
      leaveRequests: [leaveDec17, leaveDec28],
      derivedDays: [activeDerivedSun27],
      config: DEFAULT_OFFICE_CONFIG,
      holidays: new Map(),
    });
    expect(balanceActive.earned).toBe(2);
    expect(balanceActive.used).toBe(2);
    expect(balanceActive.balance).toBe(0);
    expect(balanceActive.lopUsed).toBe(1);

    const monthModelActive = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-31',
      joiningDate: '2026-10-15',
      attendanceRows: [],
      leaveRows: [leaveDec17, leaveDec28],
      allLeaveRows: [leaveDec17, leaveDec28],
      derivedDays: [activeDerivedSun27],
      earnedBalance: 2,
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(monthModelActive.summary.leave).toBe(2);
    expect(monthModelActive.lopDays).toBe(1);

    const cardsActive = formatAttendanceSummaryCards({
      used: balanceActive.used,
      earned: balanceActive.earned ?? null,
      lopDays: monthModelActive.lopDays,
    });
    expect(cardsActive.leaveText).toBe('2/2');
    expect(cardsActive.lopText).toBe('1');

    // Cell classes: requested paid -> leave purple; requested LOP -> LOP red; sandwich paid -> purple/slate stripe
    const dec17Cell = monthModelActive.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-17')!;
    const dec27Cell = monthModelActive.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-27')!;
    const dec28Cell = monthModelActive.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-28')!;
    expect(getCalendarCellPresentation(dec17Cell).toneClass).toBe('is-cell-leave');
    expect(getCalendarCellPresentation(dec27Cell).toneClass).toBe('is-cell-sandwich_leave');
    expect(getCalendarCellPresentation(dec28Cell).toneClass).toBe('is-cell-lop');
    expect(monthModelActive.byDate.get('2026-12-28')?.linkedDerivedCharges?.map((d) => d.id)).toEqual(['der-sun27']);

    // Also verify Sunday sandwich short of balance renders red/slate stripe & "Sunday 27 Dec: LOP (sandwich)"
    const lopDerivedSun27: WithId<DerivedLeaveDay> = {
      ...activeDerivedSun27,
      paidPortion: 0,
      lopPortion: 1,
      isLop: true,
    };
    const monthModelLopSandwich = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-31',
      joiningDate: '2026-10-15',
      attendanceRows: [],
      leaveRows: [leaveDec17, leaveDec28],
      allLeaveRows: [leaveDec17, leaveDec28],
      derivedDays: [lopDerivedSun27],
      earnedBalance: 1,
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(monthModelLopSandwich.summary.leave).toBe(1);
    expect(monthModelLopSandwich.lopDays).toBe(2);
    const dec27LopCell = monthModelLopSandwich.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-27')!;
    expect(getCalendarCellPresentation(dec27LopCell).toneClass).toBe('is-cell-sandwich_lop');
    expect(formatDerivedChargeSummaryLine(lopDerivedSun27)).toBe('Sunday 27 Dec: LOP (sandwich)');
    expect(formatDerivedChargeSummaryLine(activeDerivedSun27)).toBe('Sunday 27 Dec: 1 day paid (sandwich)');

    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(MobileAttendanceCalendar, {
          profile: null,
          month: dayjs('2026-12-01'),
          onChangeMonth: () => {},
          today: '2026-12-31',
          attendanceRows: [],
          leaveRows: [leaveDec17, leaveDec28],
          allLeaveRows: [leaveDec17, leaveDec28],
          derivedDays: [lopDerivedSun27],
          earnedBalanceForLop: 1,
          holidayRows: [],
          holidaysMap: new Map(),
          config: DEFAULT_OFFICE_CONFIG,
          balanceAvailable: 0,
          leaveUsed: 1,
          leaveEarned: 1,
          loading: false,
          error: null,
          onRetry: () => {},
        }),
      ),
    );
    expect(html).toContain('is-cell-leave');
    expect(html).toContain('is-cell-lop');
    expect(html).toContain('is-cell-sandwich_lop');

    // After cancelling Mon 28 Dec (derived Sun 27 reversed) -> used 1, available 1, LOP 0
    const leaveDec28Cancelled: WithId<LeaveRecord> = { ...leaveDec28, status: 'cancelled' };
    const reversedDerivedSun27: WithId<DerivedLeaveDay> = { ...activeDerivedSun27, status: 'reversed' };

    const traineeCancelled = computeTraineeLeaveCredit({
      joinedDate: '2026-10-15',
      today: '2026-12-21',
      monthlyCredit: 1,
      leaveRequests: [leaveDec17, leaveDec28Cancelled],
      derivedDays: [reversedDerivedSun27],
    });
    expect(traineeCancelled.earned).toBe(2);
    expect(traineeCancelled.used).toBe(1);
    expect(traineeCancelled.available).toBe(1);
    expect(traineeCancelled.lopUsed).toBe(0);

    const summaryAfterCancel = computeMonthlyAttendanceSummary({
      month: '2026-12',
      today: '2026-12-31',
      joiningDate: '2026-10-15',
      attendanceRows: [],
      leaveRows: [leaveDec17, leaveDec28Cancelled],
      allLeaveRows: [leaveDec17, leaveDec28Cancelled],
      derivedDays: [reversedDerivedSun27],
      earnedBalance: 2,
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(summaryAfterCancel.summary.leave).toBe(1);
    expect(summaryAfterCancel.lopDays).toBe(0);

    const cardsAfterCancel = formatAttendanceSummaryCards({
      used: traineeCancelled.used,
      earned: traineeCancelled.earned,
      lopDays: summaryAfterCancel.lopDays,
    });
    expect(cardsAfterCancel.leaveText).toBe('1/2');
    expect(cardsAfterCancel.lopText).toBe('0');

    // Confirm DayDetailSheet uses teal chip for paid sandwich leave and renders summary line
    const daySheetSrc = readFileSync(
      resolve(__dirname, '../../src/features/attendance/components/DayDetailSheet.tsx'),
      'utf8',
    );
    const leavePageSrc = readFileSync(
      resolve(__dirname, '../../src/features/leave/pages/RecordLeavePage.tsx'),
      'utf8',
    );
    expect(daySheetSrc).toContain('formatDerivedChargeSummaryLine');
    expect(daySheetSrc).toContain('day-detail-linked-sandwich');
    expect(daySheetSrc).toContain("'orange'");
    expect(daySheetSrc).toContain("'pink'");
    expect(leavePageSrc).toContain('formatDerivedChargeSummaryLine');
    expect(leavePageSrc).toContain('leave-detail-sandwich-list');

    // Split Sunday (0.5 paid + 0.5 LOP) uses red-dashed LOP style on calendar cell + preserves Sun marker
    const splitDerivedSun27: WithId<DerivedLeaveDay> = {
      ...activeDerivedSun27,
      paidPortion: 0.5,
      lopPortion: 0.5,
      isLop: true,
    };
    const monthModelSplit = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-31',
      joiningDate: '2026-10-15',
      attendanceRows: [],
      leaveRows: [leaveDec17, leaveDec28],
      allLeaveRows: [leaveDec17, leaveDec28],
      derivedDays: [splitDerivedSun27],
      earnedBalance: 1,
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });
    const splitSunCell = monthModelSplit.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-27')!;
    expect(getCalendarCellPresentation(splitSunCell)).toEqual({
      isOutside: false,
      toneClass: 'is-cell-sandwich_lop',
      showSundayMarker: true,
    });
  });

  it('matches Step 3 unified consecutive non-working chain rules across holidays and half-days', () => {
    const monHol = [{ date: '2026-12-28', name: 'Mon Holiday', approvalStatus: 'approved', isActive: true, isOptional: false }];
    const tueHol = [{ date: '2026-12-29', name: 'Tue Holiday', approvalStatus: 'approved', isActive: true, isOptional: false }];
    const satHol = [{ date: '2026-12-26', name: 'Sat Holiday', approvalStatus: 'approved', isActive: true, isOptional: false }];

    // Fri full + Sat holiday -> Fri + Sat holiday + Sun sandwich = 3 days
    const friSatHol = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-25' }],
      durationMode: 'full_day',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: satHol,
    });
    expect(friSatHol.additionalHolidayDays).toBe(1);
    expect(friSatHol.additionalSundayDays).toBe(1);
    expect(friSatHol.totalDays).toBe(3);

    // Sat full + Mon holiday -> Sat + Sun sandwich + Mon holiday = 3 days
    const satMonHol = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-26' }],
      durationMode: 'full_day',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: monHol,
    });
    expect(satMonHol.additionalSundayDays).toBe(1);
    expect(satMonHol.additionalHolidayDays).toBe(1);
    expect(satMonHol.totalDays).toBe(3);

    // Mon PM + Tue holiday -> Tue holiday charged (1.5 days), Sun NOT charged
    const monPmTueHol = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-28' }],
      durationMode: 'half_day',
      session: 'pm',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: tueHol,
    });
    expect(monPmTueHol.additionalSundayDays).toBe(0);
    expect(monPmTueHol.additionalHolidayDays).toBe(1);
    expect(monPmTueHol.totalDays).toBe(1.5);

    // Tue AM + Mon holiday -> chains across Mon holiday into Sun -> 2.5 days
    const tueAmMonHol = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-29' }],
      durationMode: 'half_day',
      session: 'am',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: monHol,
    });
    expect(tueAmMonHol.additionalHolidayDays).toBe(1);
    expect(tueAmMonHol.additionalSundayDays).toBe(1);
    expect(tueAmMonHol.totalDays).toBe(2.5);

    // Holiday sandwich disabled in later version still walks chain across Sat holiday into Sun
    const v2NoHol: ClientPolicyVersionInput = {
      id: 'pol-v2-no-hol',
      versionLabel: '2.1',
      effectiveFrom: '2027-01-01',
      isActive: true,
      settings: {
        ...DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
        holiday_sandwich: {
          ...DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS.holiday_sandwich,
          enabled: false,
        },
      },
    };
    const disabledHolChain = planSundaySandwichClient({
      workingDays: [{ date: '2027-01-01' }], // Fri 1 Jan -> Sat 2 Jan holiday -> Sun 3 Jan
      durationMode: 'full_day',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY, v2NoHol],
      holidayDates: [{ date: '2027-01-02', name: 'Sat Jan Hol', approvalStatus: 'approved', isActive: true, isOptional: false }],
    });
    expect(disabledHolChain.additionalHolidayDays).toBe(0);
    expect(disabledHolChain.additionalSundayDays).toBe(1);
    expect(disabledHolChain.totalDays).toBe(2);
  });

  it('renders Holiday sandwich cells (paid pink Hol / LOP red-dashed Hol), plain grey Sundays, late_penalty formatting, and counts both in monthly Leave/LOP tiles', () => {
    const leaveDec26: WithId<LeaveRecord> = {
      id: 'req-dec26',
      employeeUid: 'emp-ta0015',
      leaveType: 'Full Day',
      leaveTypeId: 'lt-paid',
      leaveTypeName: 'Paid Leave',
      startDate: '2026-12-26',
      endDate: '2026-12-26',
      dates: ['2026-12-26'],
      dayDetails: [{ date: '2026-12-26', portion: 1, isLop: false }],
      duration: 1,
      paidDays: 1,
      lopDays: 0,
      reason: 'Holiday bridge',
      status: 'approved',
    };
    const holidayPaid25: WithId<DerivedLeaveDay> = {
      id: 'der-hol25',
      employeeUid: 'emp-ta0015',
      employeeId: 'TA-0015',
      policyVersionId: 'pol-v1',
      chargeDate: '2026-12-25',
      monthKey: '2026-12',
      chargeKind: 'holiday_sandwich',
      portion: 1,
      paidPortion: 1,
      lopPortion: 0,
      isLop: false,
      sourceRequestIds: ['req-dec26'],
      sourceAttendanceIds: [],
      reasonCode: 'holiday_day_before',
      reasonText: 'Leave after Christmas — holiday counted under company leave policy.',
      status: 'active',
    };
    const holidayLop29: WithId<DerivedLeaveDay> = {
      id: 'der-hol29',
      employeeUid: 'emp-ta0015',
      employeeId: 'TA-0015',
      policyVersionId: 'pol-v1',
      chargeDate: '2026-12-29',
      monthKey: '2026-12',
      chargeKind: 'holiday_sandwich',
      portion: 1,
      paidPortion: 0,
      lopPortion: 1,
      isLop: true,
      sourceRequestIds: ['req-dec26'],
      sourceAttendanceIds: [],
      reasonCode: 'holiday_day_after',
      reasonText: 'Holiday LOP under company leave policy.',
      status: 'active',
    };
    const latePenalty22: WithId<DerivedLeaveDay> = {
      id: 'der-late22',
      employeeUid: 'emp-ta0015',
      employeeId: 'TA-0015',
      policyVersionId: 'pol-v1',
      chargeDate: '2026-12-22',
      monthKey: '2026-12',
      chargeKind: 'late_penalty',
      portion: 0.5,
      paidPortion: 0.5,
      lopPortion: 0,
      isLop: false,
      sourceRequestIds: [],
      sourceAttendanceIds: ['att-1'],
      reasonCode: 'late_penalty_3',
      reasonText: 'Late #3 on 22 Dec 2026 — 0.5 day deduction under company leave policy.',
      status: 'active',
    };

    expect(formatDerivedChargeSummaryLine(holidayPaid25)).toBe('Friday 25 Dec: 1 day paid (holiday sandwich)');
    expect(formatDerivedChargeSummaryLine(latePenalty22)).toBe('Tuesday 22 Dec: 0.5d paid (late penalty)');

    const map = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-31',
      joiningDate: '2026-10-15',
      attendanceRows: [],
      leaveRows: [leaveDec26],
      allLeaveRows: [leaveDec26],
      derivedDays: [holidayPaid25, holidayLop29, latePenalty22],
      earnedBalance: 2.5,
      holidayRows: [],
      holidaysMap: new Map([
        ['2026-12-25', 'Christmas'],
        ['2026-12-29', 'Company Holiday'],
      ]),
      config: DEFAULT_OFFICE_CONFIG,
    });

    // Tiles: 1.0 (Dec 26 req) + 1.0 (Dec 25 holiday paid) + 0.5 (Dec 22 late_penalty paid) = 2.5 leave, 1.0 LOP
    expect(map.summary.leave).toBe(2.5);
    expect(map.lopDays).toBe(1);

    const cell25 = map.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-25')!;
    const cell29 = map.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-29')!;
    const cell20Sun = map.gridCells.find((c) => c.inCurrentMonth && c.dateKey === '2026-12-20')!;
    expect(getCalendarCellPresentation(cell25)).toMatchObject({
      toneClass: 'is-cell-holiday_sandwich_leave',
      showSundayMarker: false,
    });
    expect(getCalendarCellMarker(cell25)).toBe('Hol');
    expect(getCalendarCellPresentation(cell29)).toMatchObject({
      toneClass: 'is-cell-holiday_sandwich_lop',
      showSundayMarker: false,
    });
    expect(getCalendarCellMarker(cell29)).toBe('Hol');
    expect(getCalendarCellPresentation(cell20Sun)).toMatchObject({
      toneClass: 'is-cell-sunday',
      showSundayMarker: false,
    });
    expect(getCalendarCellMarker(cell20Sun)).toBeNull();
  });
});
