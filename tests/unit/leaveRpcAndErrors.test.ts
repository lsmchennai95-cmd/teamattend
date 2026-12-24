import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { addDays, weekdayOfKey } from '@/lib/time';
import {
  DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
  planSundaySandwichClient,
  type ClientPolicyVersionInput,
} from '@/lib/companyLeavePolicy';
import { officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

function nextWorkingDay(): string {
  let d = officeToday();
  while (weekdayOfKey(d) === 0) d = addDays(d, 1);
  return d;
}

const { rpcMock, fromMock, channelMock, removeChannelMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  channelMock: {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  },
  removeChannelMock: vi.fn(),
}));

vi.mock('@/services/supabase/client', () => ({
  supabaseReady: true,
  supabaseConfigError: null,
  SupabaseNotConfiguredError: class extends Error {},
  supabase: {
    rpc: rpcMock,
    from: fromMock,
    channel: vi.fn(() => channelMock),
    removeChannel: removeChannelMock,
  },
  requireSupabase: () => ({
    rpc: rpcMock,
    from: fromMock,
    channel: vi.fn(() => channelMock),
    removeChannel: removeChannelMock,
  }),
}));

import { previewLeavePolicy, submitLeaveRequest } from '@/services/supabase/leave.service';
import { toServiceError } from '@/services/supabase/realtime';

const V1_POLICY: ClientPolicyVersionInput = {
  id: 'pol-v1',
  versionLabel: '1.0',
  effectiveFrom: '2026-12-21',
  isActive: true,
  settings: DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
};

describe('Leave RPC compatibility, 42883 jsonb->bigint regression & friendly error mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpcMock.mockResolvedValue({ data: null, error: null });
    fromMock.mockReset();
  });

  it('prevents jsonb -> bigint (42883), jsonb || array shift, and REFERENCING + UPDATE OF (0A000) in SQL', () => {
    const migrationSql = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/202612210002_sunday_sandwich_and_preview.sql'),
      'utf8',
    );
    const patchSql = readFileSync(
      resolve(process.cwd(), 'supabase/patches/20261221_fix_jsonb_bigint_ordinality.sql'),
      'utf8',
    );

    for (const [label, rawSql] of [
      ['migration', migrationSql],
      ['patch', patchSql],
    ] as const) {
      const sql = rawSql
        .split(/\r?\n/)
        .filter((line) => !/^\s*--/.test(line))
        .join('\n');

      // No uncast WITH ORDINALITY subtraction passed to jsonb ->
      expect(sql, `${label} must not pass bigint (u.ord - 1) to jsonb ->`).not.toMatch(/->\s*\(\s*u\.ord\s*-\s*1\s*\)/);

      // Explicit ::INT casts wrapped in COALESCE for safe JSONB array indexing
      expect(sql, label).toContain("COALESCE(v_item_existing_sources->((u.ord - 1)::INT), '[]'::JSONB) AS existing_sources");
      expect(sql, label).toContain("COALESCE(v_exp_req_ids->((u.ord - 1)::INT), '[]'::JSONB) AS req_ids_json");
      expect(sql, label).toContain("COALESCE(v_exp_att_ids->((u.ord - 1)::INT), '[]'::JSONB) AS att_ids_json");

      // Nested empty array append (must NOT use || '[]'::JSONB which concatenates zero elements)
      expect(sql, label).not.toContain("v_item_existing_sources := v_item_existing_sources || '[]'::JSONB;");
      expect(sql, label).toContain("v_item_existing_sources := v_item_existing_sources || jsonb_build_array('[]'::JSONB);");

      // v_idx used with v_late_sunday_att_ids->(v_idx - 1) must be INT (int4)
      expect(sql, label).toMatch(/\bv_idx\s+INT\s*;/);
    }

    // Step 2B trigger compatibility (0A000): no CREATE TRIGGER combines UPDATE OF with REFERENCING
    const triggerBlocks = migrationSql.match(/CREATE TRIGGER[\s\S]*?;/gi) ?? [];
    expect(triggerBlocks.length).toBeGreaterThanOrEqual(7);
    for (const block of triggerBlocks) {
      if (/REFERENCING\s+(OLD|NEW)\s+TABLE/i.test(block)) {
        expect(block).not.toMatch(/\bUPDATE\s+OF\b/i);
      }
    }

    // Column-change filtering preserved inside statement-level trigger functions
    expect(migrationSql).toContain('WITH changed_rows AS (');
    expect(migrationSql).toContain('o.clock_in_at IS DISTINCT FROM n.clock_in_at');
    expect(migrationSql).toContain('o.is_late IS DISTINCT FROM n.is_late');
    expect(migrationSql).toContain('o.status IS DISTINCT FROM n.status');
    expect(migrationSql).toContain('o.attendance_date IS DISTINCT FROM n.attendance_date');
    expect(migrationSql).toContain('o.employee_id IS DISTINCT FROM n.employee_id');
    expect(migrationSql).toContain('AND o.status IS DISTINCT FROM n.status');
  });

  it('preserves PostgreSQL error metadata in toServiceError and hides raw SQL errors in toErrorMessage', () => {
    const pg42883 = toServiceError({
      code: '42883',
      message: 'operator does not exist: jsonb -> bigint',
      hint: 'No operator matches the given name and argument types.',
      details: null,
    });
    expect(pg42883.code).toBe('42883');
    expect(pg42883.hint).toContain('No operator matches');
    const userMsg = toErrorMessage(pg42883, 'Could not apply leave.');
    expect(userMsg).not.toContain('jsonb');
    expect(userMsg).not.toContain('bigint');
    expect(userMsg).toContain('contact your administrator');

    // Even a bare message without code should not leak raw SQL operator text
    expect(toErrorMessage(new Error('operator does not exist: jsonb -> bigint'))).toContain(
      'contact your administrator',
    );

    // Other internal SQL/PostgREST codes map cleanly
    expect(toErrorMessage(toServiceError({ code: '0A000', message: 'transition tables cannot be specified' }))).toContain(
      'not supported',
    );
    expect(toErrorMessage(toServiceError({ code: '42P01', message: 'relation "public.derived_leave_days" does not exist' }))).toContain(
      'database update is pending',
    );
    expect(toErrorMessage(toServiceError({ code: 'PGRST202', message: 'Could not find the function' }))).toContain(
      'server update is pending',
    );

    // Business-rule errors (P0001) keep their exact actionable message
    expect(
      toErrorMessage(
        toServiceError({ code: 'P0001', message: 'You have already checked in on this date.' }),
      ),
    ).toBe('You have already checked in on this date.');
    expect(
      toErrorMessage(
        toServiceError({ code: 'P0001', message: 'Half-day leave is not allowed on Saturdays under company leave policy.' }),
      ),
    ).toBe('Half-day leave is not allowed on Saturdays under company leave policy.');
  });

  it('sends exact RPC arguments for previewLeavePolicy and parses JSONB response cleanly', async () => {
    rpcMock.mockResolvedValueOnce({
      data: {
        employeeId: 'emp-1',
        leaveTypeId: 'lt-casual',
        leaveTypeCode: 'casual',
        countsTowardBalance: true,
        requestedDays: 1,
        additionalSundayDays: 1,
        additionalHolidayDays: 0,
        totalDays: 2,
        availableBefore: 1,
        paidDays: 1,
        requestedPaidDays: 1,
        derivedPaidDays: 0,
        lopDays: 1,
        requestedLopDays: 0,
        derivedLopDays: 1,
        balanceAfter: 0,
        hasSandwich: true,
        hasConflict: false,
        conflictMessage: null,
        conflictKind: null,
        policyVersionLabel: '1.0',
        policyEffectiveFrom: '2026-12-21',
        days: [
          { date: '2026-12-26', kind: 'requested', portion: 1, paidPortion: 1, lopPortion: 0, isLop: false },
        ],
        sundays: [
          {
            date: '2026-12-27',
            kind: 'sunday_sandwich',
            portion: 1,
            paidPortion: 0,
            lopPortion: 1,
            isLop: true,
            alreadyCharged: false,
            policyVersionId: 'pol-v1',
            reasonCode: 'sat_leave',
            reasonText: 'Saturday leave applied — Sunday counted under company leave policy.',
            existingDerivedId: null,
            existingSourceIds: [],
          },
        ],
        holidays: [],
      },
      error: null,
    });

    const res = await previewLeavePolicy({
      leaveTypeId: 'lt-casual',
      startDate: '2026-12-26',
      endDate: '2026-12-28',
      durationMode: 'full_day',
      session: 'am',
      excludeHolidays: true,
    });

    expect(rpcMock).toHaveBeenCalledWith('preview_leave_policy', {
      p_leave_type_id: 'lt-casual',
      p_start_date: '2026-12-26',
      p_end_date: '2026-12-26',
      p_duration_mode: 'full_day',
      p_session: null,
      p_target_employee_id: null,
      p_exclude_holidays: true,
    });
    expect(res.totalDays).toBe(2);
    expect(res.additionalSundayDays).toBe(1);
    expect(res.paidDays).toBe(1);
    expect(res.lopDays).toBe(1);
    expect(res.sundays[0]?.existingSourceIds).toEqual([]);
  });

  it('sends exact RPC arguments for submitLeaveRequest and surfaces 42883 safely as ServiceError', async () => {
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: {
        code: '42883',
        message: 'operator does not exist: jsonb -> bigint',
        hint: 'No operator matches the given name and argument types.',
      },
    });

    const targetDate = nextWorkingDay();

    let caught: unknown;
    try {
      await submitLeaveRequest(
        {
          employeeUid: 'u1',
          actorUid: 'u1',
          byAdmin: false,
          input: {
            type: 'Full Day',
            leaveTypeId: 'lt-casual',
            startDate: targetDate,
            endDate: targetDate,
            reason: 'Personal work',
          },
        },
        { config: DEFAULT_OFFICE_CONFIG, holidays: new Map(), excludeHolidays: true },
      );
    } catch (err) {
      caught = err;
    }

    expect(rpcMock).toHaveBeenCalledWith('submit_leave_request', {
      p_leave_type_id: 'lt-casual',
      p_start_date: targetDate,
      p_end_date: targetDate,
      p_duration_mode: 'full_day',
      p_session: null,
      p_reason: 'Personal work',
      p_target_employee_id: null,
      p_exclude_holidays: true,
    });
    expect((caught as { code?: string }).code).toBe('42883');
    expect(toErrorMessage(caught, 'Could not apply leave.')).not.toContain('jsonb -> bigint');
  });

  it('keeps normal weekday leave free of sandwich charges and spans weekend + holiday without double counting', () => {
    const weekday = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-22' }],
      durationMode: 'full_day',
      availableBalance: 3,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
    });
    expect(weekday.additionalSundayDays).toBe(0);
    expect(weekday.additionalHolidayDays).toBe(0);
    expect(weekday.totalDays).toBe(1);
    expect(weekday.paidDays).toBe(1);
    expect(weekday.lopDays).toBe(0);
    expect(weekday.balanceAfter).toBe(2);

    // Fri 25 Dec holiday + Sat 26 leave + Sun 27 + Mon 28 leave
    // Working days selected: Thu 24, Sat 26, Mon 28
    const span = planSundaySandwichClient({
      workingDays: [{ date: '2026-12-24' }, { date: '2026-12-26' }, { date: '2026-12-28' }],
      durationMode: 'multiple_days',
      availableBalance: 2,
      countsTowardBalance: true,
      policyVersions: [V1_POLICY],
      holidayDates: [{ date: '2026-12-25', name: 'Christmas', isActive: true, approvalStatus: 'approved', isOptional: false }],
    });
    expect(span.requestedDays).toBe(3);
    expect(span.additionalHolidayDays).toBe(1);
    expect(span.additionalSundayDays).toBe(1);
    expect(span.totalDays).toBe(5);
    expect(span.paidDays).toBe(2);
    expect(span.lopDays).toBe(3);
    expect(span.balanceAfter).toBe(0);
    // Requested-first (Option B): Thu 24 (paid 1), Sat 26 (paid 1), Mon 28 (LOP 1), Fri 25 holiday (LOP 1), Sun 27 (LOP 1)
    expect(span.days.map((d) => [d.date, d.paidPortion, d.lopPortion])).toEqual([
      ['2026-12-24', 1, 0],
      ['2026-12-26', 1, 0],
      ['2026-12-28', 0, 1],
    ]);
    expect(span.holidays.map((h) => [h.date, h.paidPortion, h.lopPortion])).toEqual([['2026-12-25', 0, 1]]);
    expect(span.sundays.map((s) => [s.date, s.paidPortion, s.lopPortion])).toEqual([['2026-12-27', 0, 1]]);
  });
});
