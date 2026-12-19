import type { LopSplitPreview } from '@/lib/leaveRules';
import { formatDaysLeftLabel } from '@/lib/traineeLeave';
import type { LeaveTypeOption } from '@/types';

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
  tone?: 'default' | 'purple' | 'red' | 'grey';
}

export interface LeaveApplyPresentation {
  isZeroBalanceLop: boolean;
  isPartialSplit: boolean;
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
 * Builds summary rows, amber warning copy, and submit CTA presentation from `previewLopSplit`
 * so mobile ApplyLeaveForm, Home TodayLeavePage, and desktop LeaveForm share identical behaviour.
 */
export function buildLeaveApplyPresentation({
  previewError,
  lopSplit,
  available,
  selectedCode,
}: {
  previewError: string | null;
  lopSplit: LopSplitPreview;
  available: number | null;
  selectedCode: EmployeeApplyLeaveCode;
}): LeaveApplyPresentation {
  const isZeroBalanceLop = selectedCode === 'unpaid' || (available !== null && available <= 0);
  const isPartialSplit =
    !previewError && !isZeroBalanceLop && lopSplit.hasLop && lopSplit.paidDays > 0;

  let amberMessage: string | null = null;
  if (!previewError && lopSplit.hasLop) {
    if (isZeroBalanceLop) {
      amberMessage = 'No casual leave left. This day will be applied as Loss of Pay (LOP).';
    } else if (isPartialSplit) {
      amberMessage = `Your balance covers ${fmtDayPhrase(lopSplit.paidDays)}. The other ${fmtDayPhrase(lopSplit.lopDays)} will be applied as Loss of Pay (LOP).`;
    }
  }

  const rows: LeaveSummaryRow[] = [
    {
      key: 'days',
      label: 'Days',
      value: previewError ? '—' : isPartialSplit ? fmtDays(lopSplit.totalDays) : fmtDayPhrase(lopSplit.totalDays),
      tone: 'default',
    },
  ];

  if (!previewError && isPartialSplit) {
    rows.push(
      {
        key: 'casual',
        label: 'Casual leave',
        value: fmtDayPhrase(lopSplit.paidDays),
        tone: 'purple',
      },
      {
        key: 'lop',
        label: 'Loss of Pay',
        value: fmtDayPhrase(lopSplit.lopDays),
        tone: 'red',
      },
      {
        key: 'balance-after',
        label: 'Balance after applying',
        value: formatDaysLeftLabel(lopSplit.balanceAfter ?? 0),
        tone: 'default',
      },
    );
  } else if (!previewError && isZeroBalanceLop) {
    rows.push(
      {
        key: 'lop',
        label: 'Loss of Pay',
        value: fmtDayPhrase(lopSplit.lopDays),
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
        previewError || lopSplit.balanceAfter === null
          ? '—'
          : formatDaysLeftLabel(lopSplit.balanceAfter),
      tone: 'default',
    });
  }

  const submitTone: 'primary' | 'danger-gradient' =
    !previewError && isZeroBalanceLop ? 'danger-gradient' : 'primary';

  const getSubmitLabel = (busy: boolean): string => {
    if (busy) return 'Applying…';
    if (!previewError && isZeroBalanceLop) return 'Submit as LOP';
    if (!previewError && isPartialSplit) {
      return `Apply ${fmtDayPhrase(lopSplit.paidDays)} + ${fmtDays(lopSplit.lopDays)} LOP`;
    }
    return 'Apply leave';
  };

  return {
    isZeroBalanceLop,
    isPartialSplit,
    amberMessage,
    submitTone,
    getSubmitLabel,
    rows,
  };
}
