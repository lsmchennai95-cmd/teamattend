import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cloneCompanyLeavePolicySettings,
  DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
  diffCompanyLeavePolicySettings,
  normalizeCompanyLeavePolicySettings,
  validateCompanyLeavePolicySave,
} from '@/lib/companyLeavePolicy';

const migrationSql = readFileSync(
  'supabase/migrations/202612210001_company_leave_policy_versions.sql',
  'utf8',
);

describe('Step 1 — Company Leave Policy Versions & Super Admin Settings', () => {
  it('defines immutable company_leave_policy_versions without altering existing leave_policy_versions or leave/attendance tables', () => {
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS public.company_leave_policy_versions');
    expect(migrationSql).not.toContain('ALTER TABLE public.leave_policy_versions');
    expect(migrationSql).not.toContain('CREATE OR REPLACE FUNCTION public.submit_leave_request');
    expect(migrationSql).not.toContain('CREATE OR REPLACE FUNCTION public.cancel_leave_request');
    expect(migrationSql).not.toContain('CREATE OR REPLACE FUNCTION public.clock_in');

    // Immutable RLS + Super Admin RPC gate
    expect(migrationSql).toContain('CREATE POLICY company_leave_policy_versions_select');
    expect(migrationSql).toContain('WITH CHECK (false)');
    expect(migrationSql).toContain('USING (false)');
    expect(migrationSql).toContain('IF NOT public.is_super_admin() THEN');
    expect(migrationSql).toContain("IF p_effective_from < v_today THEN");
    expect(migrationSql).toContain("'policy.company_settings_save'");
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.get_active_leave_policy(DATE) FROM PUBLIC, anon;');
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.save_leave_policy(JSONB, DATE, TEXT) FROM PUBLIC, anon;');

    // Seed v1.0 effective 21 Dec 2026 with required JSONB keys
    expect(migrationSql).toContain("'1.0'");
    expect(migrationSql).toContain("DATE '2026-12-21'");
    expect(migrationSql).toContain('"sunday_sandwich"');
    expect(migrationSql).toContain('"holiday_sandwich"');
    expect(migrationSql).toContain('"saturday"');
    expect(migrationSql).toContain('"late_penalty"');
    expect(migrationSql).toContain('"deduction_order"');
    expect(migrationSql).toContain('"leave_types_covered"');
    expect(migrationSql).toContain('"half_day_sessions"');
  });

  it('normalizes defaults with Version 1.0 rules and validates Super Admin save inputs', () => {
    const normalized = normalizeCompanyLeavePolicySettings(undefined);
    expect(normalized).toEqual(DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS);
    expect(normalized.sunday_sandwich.count_once).toBe(true);
    expect(normalized.sunday_sandwich.monday_second_half).toBe(false);
    expect(normalized.saturday.allow_half_day).toBe(false);
    expect(normalized.late_penalty.starts_at).toBe(3);
    expect(normalized.late_penalty.deduction_per_late).toBe(0.5);
    expect(normalized.late_penalty.count_from).toBe('2026-12-21');
    expect(normalized.deduction_order).toEqual(['balance', 'lop']);
    expect(normalized.leave_types_covered).toEqual(['casual', 'sick']);

    expect(
      validateCompanyLeavePolicySave({
        settings: normalized,
        effectiveFrom: '2026-12-20',
        reason: 'ok',
        today: '2026-12-21',
        lastClosedMonth: '2026-11',
      }),
    ).toEqual([
      'Effective date must be today or later.',
      'Change reason must be between 3 and 300 characters.',
    ]);

    expect(
      validateCompanyLeavePolicySave({
        settings: normalized,
        effectiveFrom: '2026-12-21',
        reason: 'Update Monday second half rule',
        today: '2026-12-21',
        lastClosedMonth: '2026-12',
      }),
    ).toEqual(['Effective date cannot be in closed month 2026-12.']);

    expect(
      validateCompanyLeavePolicySave({
        settings: normalized,
        effectiveFrom: '2026-12-21',
        reason: 'Approved policy update',
        today: '2026-12-21',
        lastClosedMonth: '2026-11',
      }),
    ).toEqual([]);
  });

  it('computes accurate Before -> After diffs for unsaved changes bar and confirm sheet', () => {
    const before = cloneCompanyLeavePolicySettings(DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS);
    const after = cloneCompanyLeavePolicySettings(before);
    after.sunday_sandwich.monday_second_half = true;
    after.late_penalty.starts_at = 4;

    const diffs = diffCompanyLeavePolicySettings(before, after);
    expect(diffs).toEqual([
      {
        key: 'sunday_sandwich.monday_second_half',
        label: 'Sunday sandwich · Monday second half',
        before: 'Off',
        after: 'On',
      },
      {
        key: 'late_penalty.starts_at',
        label: 'Late penalty starts at #',
        before: '3',
        after: '4',
      },
    ]);
  });

  it('wires Super Admin settings UI, locked Count-once toggle, confirm sheet, history route, and 44px touch targets', () => {
    const settingsSrc = readFileSync(
      'src/features/policies/pages/CompanyLeavePolicySettingsPage.tsx',
      'utf8',
    );
    const historySrc = readFileSync(
      'src/features/policies/pages/CompanyLeavePolicyHistoryPage.tsx',
      'utf8',
    );
    const routerSrc = readFileSync('src/app/router/AppRouter.tsx', 'utf8');
    const mobileCss = readFileSync('src/styles/mobile.css', 'utf8');

    expect(routerSrc).toContain('path="settings/leave-policy" element={<CompanyLeavePolicySettingsPage />}');
    expect(routerSrc).toContain('path="settings/leave-policy/history" element={<CompanyLeavePolicyHistoryPage />}');

    expect(settingsSrc).toContain("useCan('editOfficeSettings')");
    expect(settingsSrc).toContain('Count Sunday only once');
    expect(settingsSrc).toContain('lockedLabel="Locked ON"');
    expect(settingsSrc).toContain('Government holiday sandwich');
    expect(settingsSrc).toContain('Late penalty');
    expect(settingsSrc).toContain('Deduction order');
    expect(settingsSrc).toContain('Leave types covered');
    expect(settingsSrc).toContain('unsaved');
    expect(settingsSrc).toContain('Summary of changes');
    expect(settingsSrc).toContain('Effective from (IST)');

    expect(historySrc).toContain('fetchCompanyLeavePolicyHistory');
    expect(historySrc).toContain('Policy history');

    expect(mobileCss).toContain('.ta-lp-switch');
    expect(mobileCss).toContain('min-height: 44px;');
  });
});
