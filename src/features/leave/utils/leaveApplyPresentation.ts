import type { LopSplitPreview } from '@/lib/leaveRules';
import { formatDaysLeftLabel } from '@/lib/traineeLeave';
import type { LeavePolicyPreview, LeaveTypeOption } from '@/types';

export type EmployeeApplyLeaveCode = 'casual' | 'unpaid';

export interface LeaveDropdownOption {
  code: EmployeeApplyLeaveCode;
  id: string;
  label: string;
  subtitle?: string;
  tagText: string;
  tagTone: 'green' | 'grey' | 'red';
  disabled: boolean;
}

export interface LeaveDropdownState {
  selectedCode: EmployeeApplyLeaveCode;
  selectedOption: LeaveDropdownOption;
  selectedTypeId: string;
  isLopSelected: boolean;
  options: LeaveDropdownOption[];
}

export interface LeaveSummaryRow {
  key: string;
  label: string;
  value: string;
  note?: string;
  tone?: 'default' | 'purple' | 'red' | 'grey';
}

export interface LeaveApplyPresentation {
  isZeroBalanceLop: boolean;
  isPartialSplit: boolean;
  hasSandwich: boolean;
  amberMessage: string | null;
  submitTone: 'primary' | 'danger-gradient';
  getSubmitLabel: (busy: boolean) => string;
  rows: LeaveSummaryRow[];
}

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

const fmtDayPhrase = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  return `${fmtDays(clean)} ${clean <= 1 ? 'day' : 'days'}`;
};

/**
 * Resolves the two-type employee leave dropdown state (Casual leave vs Loss of Pay)
 * strictly from the shared leave balance and real leave_types table entries.
 */
export function resolveLeaveDropdownState({
  available,
  leaveTypes,
}: {
  available: number | null;
  leaveTypes: ReadonlyArray<LeaveTypeOption>;
}): LeaveDropdownState {
  const casualType = leaveTypes.find((t) => t.code === 'casual');
  const unpaidType = leaveTypes.find((t) => t.code === 'unpaid');
  const hasCasualBalance = available === null || available > 0;

  if (hasCasualBalance) {
    const casualOption: LeaveDropdownOption = {
      code: 'casual',
      id: casualType?.id ?? '',
      label: 'Casual leave',
      tagText: available === null ? 'Available' : formatDaysLeftLabel(available),
      tagTone: 'green',
      disabled: false,
    };
    return {
      selectedCode: 'casual',
      selectedOption: casualOption,
      selectedTypeId: casualOption.id,
      isLopSelected: false,
      options: [casualOption],
    };
  }

  const casualDisabledOption: LeaveDropdownOption = {
    code: 'casual',
    id: casualType?.id ?? '',
    label: 'Casual leave',
    subtitle: 'Not available · 0 days left',
    tagText: '0 left',
    tagTone: 'grey',
    disabled: true,
  };
  const lopOption: LeaveDropdownOption = {
    code: 'unpaid',
    id: unpaidType?.id ?? '',
    label: 'Loss of Pay (LOP)',
    subtitle: 'Unpaid · salary will be reduced',
    tagText: 'Unpaid',
    tagTone: 'red',
    disabled: false,
  };

  return {
    selectedCode: 'unpaid',
    selectedOption: lopOption,
    selectedTypeId: lopOption.id,
    isLopSelected: true,
    options: [casualDisabledOption, lopOption],
  };
}

/**
 * Builds summary rows, amber warning copy, and submit CTA presentation from `policyPreview` (preferred)
 * or local `previewLopSplit` so mobile ApplyLeaveForm, Home TodayLeavePage, and desktop LeaveForm
 * share identical sandwich & LOP presentation.
 */
export function buildLeaveApplyPresentation({
  previewError,
  lopSplit,
  available,
  selectedCode,
  policyPreview = null,
}: {
  previewError: string | null;
  lopSplit: LopSplitPreview;
  available: number | null;
  selectedCode: EmployeeApplyLeaveCode;
  policyPreview?: Pick<
    LeavePolicyPreview,
    | 'requestedDays'
    | 'additionalSundayDays'
    | 'additionalHolidayDays'
    | 'totalDays'
    | 'availableBefore'
    | 'paidDays'
    | 'lopDays'
    | 'balanceAfter'
    | 'hasSandwich'
    | 'sundays'
    | 'holidays'
  > | null;
}): LeaveApplyPresentation {
  const isZeroBalanceLop = selectedCode === 'unpaid' || (available !== null && available <= 0);
  const alreadyCountedSundays = policyPreview?.sundays.filter((s) => s.alreadyCharged) ?? [];
  const alreadyCountedHolidays = policyPreview?.holidays?.filter((h) => h.alreadyCharged) ?? [];
  const extraHolidayDays = policyPreview?.additionalHolidayDays ?? 0;
  const showSandwichBreakdown =
    !previewError &&
    policyPreview !== null &&
    (policyPreview.hasSandwich ||
      policyPreview.additionalSundayDays > 0 ||
      extraHolidayDays > 0 ||
      alreadyCountedSundays.length > 0 ||
      alreadyCountedHolidays.length > 0);

  if (showSandwichBreakdown && policyPreview) {
    const newSundays = policyPreview.sundays.filter((s) => !s.alreadyCharged);
    const newHolidays = (policyPreview.holidays ?? []).filter((h) => !h.alreadyCharged);
    const hasNewSunday = policyPreview.additionalSundayDays > 0;
    const hasNewHoliday = extraHolidayDays > 0;
    const hasNewSandwich = hasNewSunday || hasNewHoliday;
    const isPartial = !isZeroBalanceLop && policyPreview.lopDays > 0 && policyPreview.paidDays > 0;
    const hasLop = policyPreview.lopDays > 0;

    const sundayNote = hasNewSunday
      ? newSundays.map((s) => s.reasonText).filter(Boolean).join(' ')
      : 'Sunday already counted once by an adjacent leave.';
    const holidayNote = hasNewHoliday
      ? newHolidays.map((h) => h.reasonText).filter(Boolean).join(' ')
      : 'Holiday already counted once by an adjacent leave.';

    const rows: LeaveSummaryRow[] = [
      {
        key: 'requested',
        label: 'Requested leave',
        value: fmtDayPhrase(policyPreview.requestedDays),
        tone: 'default',
      },
    ];

    if (hasNewSunday || alreadyCountedSundays.length > 0) {
      rows.push({
        key: 'sunday-sandwich',
        label: hasNewSunday ? 'Additional Sunday' : 'Sunday sandwich',
        value: hasNewSunday ? `+${fmtDayPhrase(policyPreview.additionalSundayDays)}` : '0 days (already counted)',
        note: sundayNote || undefined,
        tone: hasNewSunday ? 'purple' : 'grey',
      });
    }

    if (hasNewHoliday || alreadyCountedHolidays.length > 0) {
      rows.push({
        key: 'holiday-sandwich',
        label: hasNewHoliday ? 'Additional holiday' : 'Holiday sandwich',
        value: hasNewHoliday ? `+${fmtDayPhrase(extraHolidayDays)}` : '0 days (already counted)',
        note: holidayNote || undefined,
        tone: hasNewHoliday ? 'purple' : 'grey',
      });
    }

    rows.push(
      {
        key: 'total',
        label: 'Total requirement',
        value: fmtDayPhrase(policyPreview.totalDays),
        tone: 'default',
      },
      {
        key: 'available-before',
        label: 'Balance available',
        value: formatDaysLeftLabel(policyPreview.availableBefore),
        tone: 'default',
      },
      {
        key: 'deducted',
        label: 'Leave deducted',
        value: fmtDayPhrase(policyPreview.paidDays),
        tone: policyPreview.paidDays > 0 ? 'purple' : 'grey',
      },
      {
        key: 'lop',
        label: 'Loss of Pay (LOP)',
        value: fmtDayPhrase(policyPreview.lopDays),
        tone: policyPreview.lopDays > 0 ? 'red' : 'grey',
      },
      {
        key: 'balance-after',
        label: 'Balance after',
        value: formatDaysLeftLabel(policyPreview.balanceAfter),
        tone: policyPreview.balanceAfter === 0 && hasLop ? 'grey' : 'default',
      },
    );

    const amberMessage = hasNewSandwich
      ? 'Your leave request includes additional sandwich leave based on the company leave policy. Available leave balance will be used first. Any uncovered days will be treated as Loss of Pay (LOP).'
      : hasLop
        ? isZeroBalanceLop
          ? 'No casual leave left. This day will be applied as Loss of Pay (LOP).'
          : `Your balance covers ${fmtDayPhrase(policyPreview.paidDays)}. The other ${fmtDayPhrase(policyPreview.lopDays)} will be applied as Loss of Pay (LOP).`
        : null;

    const submitTone: 'primary' | 'danger-gradient' = isZeroBalanceLop ? 'danger-gradient' : 'primary';

    const getSubmitLabel = (busy: boolean): string => {
      if (busy) return 'Applying…';
      if (isZeroBalanceLop || policyPreview.paidDays === 0) {
        return `Submit ${fmtDayPhrase(policyPreview.totalDays)} as LOP`;
      }
      if (policyPreview.lopDays > 0) {
        return `Apply ${fmtDayPhrase(policyPreview.totalDays)} (${fmtDays(policyPreview.paidDays)} leave + ${fmtDays(policyPreview.lopDays)} LOP)`;
      }
      return `Apply ${fmtDayPhrase(policyPreview.totalDays)}`;
    };

    return {
      isZeroBalanceLop,
      isPartialSplit: isPartial,
      hasSandwich: hasNewSandwich,
      amberMessage,
      submitTone,
      getSubmitLabel,
      rows,
    };
  }

  const effectiveSplit =
    !previewError && policyPreview
      ? {
          totalDays: policyPreview.totalDays,
          paidDays: policyPreview.paidDays,
          lopDays: policyPreview.lopDays,
          hasLop: policyPreview.lopDays > 0,
          balanceAfter: policyPreview.balanceAfter,
        }
      : lopSplit;

  const isPartialSplit =
    !previewError && !isZeroBalanceLop && effectiveSplit.hasLop && effectiveSplit.paidDays > 0;

  let amberMessage: string | null = null;
  if (!previewError && effectiveSplit.hasLop) {
    if (isZeroBalanceLop) {
      amberMessage = 'No casual leave left. This day will be applied as Loss of Pay (LOP).';
    } else if (isPartialSplit) {
      amberMessage = `Your balance covers ${fmtDayPhrase(effectiveSplit.paidDays)}. The other ${fmtDayPhrase(effectiveSplit.lopDays)} will be applied as Loss of Pay (LOP).`;
    }
  }

  const rows: LeaveSummaryRow[] = [
    {
      key: 'days',
      label: 'Days',
      value: previewError
        ? '—'
        : isPartialSplit
          ? fmtDays(effectiveSplit.totalDays)
          : fmtDayPhrase(effectiveSplit.totalDays),
      tone: 'default',
    },
  ];

  if (!previewError && isPartialSplit) {
    rows.push(
      {
        key: 'casual',
        label: 'Casual leave',
        value: fmtDayPhrase(effectiveSplit.paidDays),
        tone: 'purple',
      },
      {
        key: 'lop',
        label: 'Loss of Pay',
        value: fmtDayPhrase(effectiveSplit.lopDays),
        tone: 'red',
      },
      {
        key: 'balance-after',
        label: 'Balance after applying',
        value: formatDaysLeftLabel(effectiveSplit.balanceAfter ?? 0),
        tone: 'default',
      },
    );
  } else if (!previewError && isZeroBalanceLop) {
    rows.push(
      {
        key: 'lop',
        label: 'Loss of Pay',
        value: fmtDayPhrase(effectiveSplit.lopDays),
        tone: 'red',
      },
      {
        key: 'balance-after',
        label: 'Balance after applying',
        value: '0 days',
        tone: 'grey',
      },
    );
  } else {
    rows.push({
      key: 'balance-after',
      label: 'Balance after applying',
      value:
        previewError || effectiveSplit.balanceAfter === null
          ? '—'
          : formatDaysLeftLabel(effectiveSplit.balanceAfter),
      tone: 'default',
    });
  }

  const submitTone: 'primary' | 'danger-gradient' =
    !previewError && isZeroBalanceLop ? 'danger-gradient' : 'primary';

  const getSubmitLabel = (busy: boolean): string => {
    if (busy) return 'Applying…';
    if (!previewError && isZeroBalanceLop) return 'Submit as LOP';
    if (!previewError && isPartialSplit) {
      return `Apply ${fmtDayPhrase(effectiveSplit.paidDays)} + ${fmtDays(effectiveSplit.lopDays)} LOP`;
    }
    return 'Apply leave';
  };

  return {
    isZeroBalanceLop,
    isPartialSplit,
    hasSandwich: false,
    amberMessage,
    submitTone,
    getSubmitLabel,
    rows,
  };
}
