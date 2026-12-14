import { useMemo, useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { sortByStartDesc } from '@/services/supabase/leave.service';
import {
  LEAVE_EXPORT_COLUMNS,
  downloadExcelReport,
  downloadPdfReport,
} from '@/services/supabase/reports.service';
import { toErrorMessage } from '@/utils/errors';
import { CancelLeaveDialog } from '../components/CancelLeaveDialog';
import { LEAVE_COLUMNS, type LeaveRow } from '../components/leaveColumns';
import { useMyLeave } from '../hooks/useLeave';

export default function LeaveHistoryPage() {
  const { profile } = useSession();
  const { notify } = useToast();
  const { data, loading, error, retry } = useMyLeave(profile?.uid);
  const [cancelling, setCancelling] = useState<LeaveRow | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [exporting, setExporting] = useState(false);

  const rows = useMemo(
    () =>
      sortByStartDesc(data).filter(
        (r) => (!fromDate || r.endDate >= fromDate) && (!toDate || r.startDate <= toDate),
      ),
    [data, fromDate, toDate],
  );

  const exportFile = async (kind: 'excel' | 'pdf') => {
    setExporting(true);
    try {
      const range = fromDate || toDate ? `${fromDate || 'start'}_to_${toDate || 'latest'}` : 'all';
      const meta = {
        filename: `my-leave-${range}.${kind === 'excel' ? 'xlsx' : 'pdf'}`,
        sheetName: 'My Leave',
        title: `Leave History — ${profile?.name ?? 'Employee'}`,
        subtitle: `${rows.length} leave request(s)${fromDate || toDate ? ` (${fromDate || '...'} to ${toDate || '...'})` : ''}`,
      };
      if (kind === 'excel') await downloadExcelReport(rows, LEAVE_EXPORT_COLUMNS(), meta);
      else await downloadPdfReport(rows, LEAVE_EXPORT_COLUMNS(), meta);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not export leave history.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<LeaveRow>[] = [
    ...LEAVE_COLUMNS,
    {
      key: 'actions',
      header: '',
      render: (r) =>
        r.status === 'pending' ? (
          <button className="btn subtle table-action" onClick={() => setCancelling(r)}>
            Withdraw
          </button>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Leave history"
        description="Your submitted leave requests, approval status and personal Excel/PDF downloads."
        actions={
          <>
            <button className="btn ghost" disabled={!rows.length || exporting} onClick={() => void exportFile('excel')}>
              <FileSpreadsheet size={15} /> Excel
            </button>
            <button className="btn ghost" disabled={!rows.length || exporting} onClick={() => void exportFile('pdf')}>
              <FileText size={15} /> PDF
            </button>
          </>
        }
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={retry}
        emptyText="Leave requests you submit will appear here."
        toolbar={
          <div className="filters">
            <label>
              From
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </label>
          </div>
        }
      />
      {cancelling && profile && (
        <CancelLeaveDialog
          record={cancelling}
          employeeName={profile.name}
          actorUid={profile.uid}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  );
}
