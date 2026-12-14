import { useMemo, useState } from 'react';
import { AlarmClock, CalendarDays, Clock3, FileSpreadsheet, FileText, Leaf, ShieldCheck } from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { useToast } from '@/contexts/toastContext';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { leaveDaysInRange } from '@/services/leave/leaveUsage';
import { attendanceStats } from '@/services/reports/monthlyReport';
import {
  SUMMARY_EXPORT_COLUMNS,
  computeSummaryRows,
  downloadExcelReport,
  downloadPdfReport,
} from '@/services/supabase/reports.service';
import { formatDuration, monthBounds, officeNow } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { MyLedgerTable } from '../components/MyLedgerTable';

export default function MySummaryPage() {
  const { profile } = useSession();
  const { notify } = useToast();
  const [month, setMonth] = useState(officeNow);
  const [exporting, setExporting] = useState(false);
  const { first, last } = monthBounds(month);
  const attendance = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);

  const stats = useMemo(() => attendanceStats(attendance.data), [attendance.data]);
  const leaveDays = useMemo(() => leaveDaysInRange(leave.data, first, last), [leave.data, first, last]);

  const exportFile = async (kind: 'excel' | 'pdf') => {
    if (!profile) return;
    setExporting(true);
    try {
      const summaryRows = computeSummaryRows([profile], attendance.data, leave.data, first, last);
      const meta = {
        filename: `my-summary-${month.format('YYYY-MM')}.${kind === 'excel' ? 'xlsx' : 'pdf'}`,
        sheetName: 'Monthly Summary',
        title: `Monthly Summary — ${profile.name}`,
        subtitle: month.format('MMMM YYYY'),
      };
      if (kind === 'excel') await downloadExcelReport(summaryRows, SUMMARY_EXPORT_COLUMNS, meta);
      else await downloadPdfReport(summaryRows, SUMMARY_EXPORT_COLUMNS, meta);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not export monthly summary.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="My summary"
        description="Your monthly totals, calculated from your attendance and leave records."
        actions={
          <>
            <MonthPicker month={month} onChange={setMonth} />
            <button className="btn ghost" disabled={!profile || exporting} onClick={() => void exportFile('excel')}>
              <FileSpreadsheet size={15} /> Excel
            </button>
            <button className="btn ghost" disabled={!profile || exporting} onClick={() => void exportFile('pdf')}>
              <FileText size={15} /> PDF
            </button>
          </>
        }
      />
      {attendance.error && <InlineError message={attendance.error} onRetry={attendance.retry} />}
      {leave.error && <InlineError message={leave.error} onRetry={leave.retry} />}
      <div className="stats-grid">
        <StatCard
          icon={<CalendarDays />}
          label="Present days"
          value={attendance.error ? '—' : String(stats.presentDays)}
          note={attendance.error ? 'Could not load' : month.format('MMMM YYYY')}
          tone="green"
        />
        <StatCard
          icon={<AlarmClock />}
          label="Late arrivals"
          value={attendance.error ? '—' : String(stats.lateDays)}
          note={attendance.error ? 'Could not load' : `${stats.lateMinutes} min in total`}
          tone="orange"
        />
        <StatCard
          icon={<Leaf />}
          label="Leave used"
          value={leave.error ? '—' : leaveDays.toFixed(1)}
          note={leave.error ? 'Could not load' : 'Days'}
          tone="purple"
        />
        <StatCard
          icon={<Clock3 />}
          label="Time worked"
          value={attendance.error ? '—' : formatDuration(stats.workingMinutes)}
          note={attendance.error ? 'Could not load' : 'Clocked hours'}
          tone="blue"
        />
      </div>
      <div className="data-note">
        <ShieldCheck size={15} /> Official balances, late deductions and carry-forward come from the monthly leave
        ledger once published by your administrator.
      </div>
      <MyLedgerTable />
    </>
  );
}
