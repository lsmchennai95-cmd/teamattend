import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LeaveTypeDropdown } from '@/features/leave/components/LeaveTypeDropdown';
import {
  buildLeaveApplyPresentation,
  resolveLeaveDropdownState,
} from '@/features/leave/utils/leaveApplyPresentation';
import { planLeave, previewLopSplit } from '@/lib/leaveRules';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import type { LeaveTypeOption } from '@/types';

const ALL_DB_LEAVE_TYPES: LeaveTypeOption[] = [
  {
    id: 'lt-annual',
    code: 'annual',
    name: 'Annual Leave',
    description: 'Annual paid leave',
    countsTowardBalance: true,
    allowHalfDay: true,
    isActive: true,
  },
  {
    id: 'lt-sick',
    code: 'sick',
    name: 'Sick Leave',
    description: 'Sick leave',
    countsTowardBalance: true,
    allowHalfDay: true,
    isActive: true,
  },
  {
    id: 'lt-casual',
    code: 'casual',
    name: 'Casual Leave',
    description: 'Short-notice leave',
    countsTowardBalance: true,
    allowHalfDay: true,
    isActive: true,
  },
  {
    id: 'lt-unpaid',
    code: 'unpaid',
    name: 'Loss of Pay',
    description: 'Unpaid leave',
    countsTowardBalance: false,
    allowHalfDay: true,
    isActive: true,
  },
];

describe('Employee Apply Leave Two-Type Dropdown & LOP Summary', () => {
  it('excludes Annual and Sick from options and shows only Casual leave when balance > 0 (Madhan: 1 day left, 1 day applied)', () => {
    const dropdown = resolveLeaveDropdownState({
      available: 1,
      leaveTypes: ALL_DB_LEAVE_TYPES,
    });

    expect(dropdown.selectedCode).toBe('casual');
    expect(dropdown.selectedTypeId).toBe('lt-casual');
    expect(dropdown.isLopSelected).toBe(false);
    expect(dropdown.options).toHaveLength(1);
    expect(dropdown.options[0]).toEqual({
      code: 'casual',
      id: 'lt-casual',
      label: 'Casual leave',
      tagText: '1 day left',
      tagTone: 'green',
      disabled: false,
    });

    const plan = planLeave(
      { type: 'Full Day', startDate: '2026-12-21', excludeHolidays: true },
      DEFAULT_OFFICE_CONFIG,
      new Map(),
    );
    const lopSplit = previewLopSplit({
      days: plan.days,
      available: 1,
      countsTowardBalance: true,
    });
    const pres = buildLeaveApplyPresentation({
      previewError: null,
      lopSplit,
      available: 1,
      selectedCode: dropdown.selectedCode,
    });

    expect(pres.amberMessage).toBeNull();
    expect(pres.submitTone).toBe('primary');
    expect(pres.getSubmitLabel(false)).toBe('Apply leave');
    expect(pres.rows).toEqual([
      { key: 'days', label: 'Days', value: '1 day', tone: 'default' },
      { key: 'balance-after', label: 'Balance after applying', value: '0 days left', tone: 'default' },
    ]);

    const html = renderToStaticMarkup(
      createElement(LeaveTypeDropdown, {
        selectedCode: dropdown.selectedCode,
        options: dropdown.options,
        onSelect: () => {},
      }),
    );
    expect(html).toContain('Casual leave');
    expect(html).toContain('1 day left');
    expect(html).not.toContain('Annual');
    expect(html).not.toContain('Sick');
    expect(html).not.toContain('Loss of Pay');
  });

  it('keeps Casual selected and shows live paid+LOP split when applied days exceed balance (Madhan: 1 day left, 3 days applied)', () => {
    const dropdown = resolveLeaveDropdownState({
      available: 1,
      leaveTypes: ALL_DB_LEAVE_TYPES,
    });
    expect(dropdown.selectedCode).toBe('casual');
    expect(dropdown.options).toHaveLength(1);

    const plan = planLeave(
      {
        type: 'Multiple Days',
        startDate: '2026-12-21',
        endDate: '2026-12-23',
        excludeHolidays: true,
      },
      DEFAULT_OFFICE_CONFIG,
      new Map(),
    );
    const lopSplit = previewLopSplit({
      days: plan.days,
      available: 1,
      countsTowardBalance: true,
    });
    const pres = buildLeaveApplyPresentation({
      previewError: null,
      lopSplit,
      available: 1,
      selectedCode: dropdown.selectedCode,
    });

    expect(pres.isPartialSplit).toBe(true);
    expect(pres.submitTone).toBe('primary');
    expect(pres.getSubmitLabel(false)).toBe('Apply 1 day + 2 LOP');
    expect(pres.amberMessage).toBe(
      'Your balance covers 1 day. The other 2 days will be applied as Loss of Pay (LOP).',
    );
    expect(pres.rows).toEqual([
      { key: 'days', label: 'Days', value: '3', tone: 'default' },
      { key: 'casual', label: 'Casual leave', value: '1 day', tone: 'purple' },
      { key: 'lop', label: 'Loss of Pay', value: '2 days', tone: 'red' },
      { key: 'balance-after', label: 'Balance after applying', value: '0 days left', tone: 'default' },
    ]);
  });

  it('disables Casual and defaults to red Loss of Pay (LOP) when balance is 0 (Keerthivasan: 0 left)', () => {
    const dropdown = resolveLeaveDropdownState({
      available: 0,
      leaveTypes: ALL_DB_LEAVE_TYPES,
    });

    expect(dropdown.selectedCode).toBe('unpaid');
    expect(dropdown.selectedTypeId).toBe('lt-unpaid');
    expect(dropdown.isLopSelected).toBe(true);
    expect(dropdown.options).toEqual([
      {
        code: 'casual',
        id: 'lt-casual',
        label: 'Casual leave',
        subtitle: 'Not available · 0 days left',
        tagText: '0 left',
        tagTone: 'grey',
        disabled: true,
      },
      {
        code: 'unpaid',
        id: 'lt-unpaid',
        label: 'Loss of Pay (LOP)',
        subtitle: 'Unpaid · salary will be reduced',
        tagText: 'Unpaid',
        tagTone: 'red',
        disabled: false,
      },
    ]);

    const plan = planLeave(
      { type: 'Full Day', startDate: '2026-12-21', excludeHolidays: true },
      DEFAULT_OFFICE_CONFIG,
      new Map(),
    );
    const lopSplit = previewLopSplit({
      days: plan.days,
      available: 0,
      countsTowardBalance: false,
    });
    const pres = buildLeaveApplyPresentation({
      previewError: null,
      lopSplit,
      available: 0,
      selectedCode: dropdown.selectedCode,
    });

    expect(pres.isZeroBalanceLop).toBe(true);
    expect(pres.submitTone).toBe('danger-gradient');
    expect(pres.getSubmitLabel(false)).toBe('Submit as LOP');
    expect(pres.amberMessage).toBe('No casual leave left. This day will be applied as Loss of Pay (LOP).');
    expect(pres.rows).toEqual([
      { key: 'days', label: 'Days', value: '1 day', tone: 'default' },
      { key: 'lop', label: 'Loss of Pay', value: '1 day', tone: 'red' },
      { key: 'balance-after', label: 'Balance after applying', value: '0 days', tone: 'grey' },
    ]);

    const html = renderToStaticMarkup(
      createElement(LeaveTypeDropdown, {
        selectedCode: dropdown.selectedCode,
        options: dropdown.options,
        onSelect: () => {},
      }),
    );
    expect(html).toContain('ta-lt-trigger is-lop');
    expect(html).toContain('Loss of Pay (LOP)');
    expect(html).toContain('Unpaid');
  });

  it('recalculates summary live when switching between Half day and Multi-day dates', () => {
    const halfPlan = planLeave(
      { type: 'Half Day', startDate: '2026-12-21', excludeHolidays: true },
      DEFAULT_OFFICE_CONFIG,
      new Map(),
    );
    const halfSplit = previewLopSplit({
      days: halfPlan.days,
      available: 1,
      countsTowardBalance: true,
    });
    const halfPres = buildLeaveApplyPresentation({
      previewError: null,
      lopSplit: halfSplit,
      available: 1,
      selectedCode: 'casual',
    });

    expect(halfPres.amberMessage).toBeNull();
    expect(halfPres.getSubmitLabel(false)).toBe('Apply leave');
    expect(halfPres.rows).toEqual([
      { key: 'days', label: 'Days', value: '0.5 day', tone: 'default' },
      { key: 'balance-after', label: 'Balance after applying', value: '0.5 day left', tone: 'default' },
    ]);
  });

  it('uses LeaveTypeDropdown across mobile, Today’s leave, and desktop forms with required ARIA and CSS contracts', () => {
    const applyFormSrc = readFileSync('src/features/leave/components/ApplyLeaveForm.tsx', 'utf8');
    const leaveFormSrc = readFileSync('src/features/leave/components/LeaveForm.tsx', 'utf8');
    const todayLeaveSrc = readFileSync('src/features/leave/pages/TodayLeavePage.tsx', 'utf8');
    const dropdownSrc = readFileSync('src/features/leave/components/LeaveTypeDropdown.tsx', 'utf8');
    const mobileCss = readFileSync('src/styles/mobile.css', 'utf8');

    expect(applyFormSrc).toContain('LeaveTypeDropdown');
    expect(applyFormSrc).not.toContain('<select');
    expect(leaveFormSrc).toContain('LeaveTypeDropdown');
    expect(todayLeaveSrc).toContain('ApplyLeaveForm');

    expect(dropdownSrc).toContain('role="listbox"');
    expect(dropdownSrc).toContain('role="option"');
    expect(dropdownSrc).toContain('aria-expanded={open}');
    expect(dropdownSrc).toContain("event.key === 'Escape'");
    expect(dropdownSrc).toContain("event.key === 'ArrowDown'");
    expect(dropdownSrc).toContain("event.key === 'ArrowUp'");

    expect(mobileCss).toContain('height: 50px;');
    expect(mobileCss).toContain('border-radius: 12px;');
    expect(mobileCss).toContain('border-color: #fca5a5;');
    expect(mobileCss).toContain('background: #fef2f2;');
    expect(mobileCss).toContain('min-height: 44px;');
    expect(mobileCss).toContain('linear-gradient(135deg, #ef4444 0%, #b91c1c 100%)');
  });
});
