import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import type { LeaveType } from '@/types';
import { AdminLeaveDialog } from '../components/AdminLeaveDialog';
import { CancelLeaveDialog } from '../components/CancelLeaveDialog';
import { ReviewLeaveDialog } from '../components/ReviewLeaveDialog';
import { LEAVE_COLUMNS, type LeaveRow } from '../components/leaveColumns';
import { useAllLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '@/services/supabase/leave.service';

type Row = LeaveRow & { employeeName: string };

const TYPES: LeaveType[] = ['Full Day', 'Half Day', 'Multiple Days'];

/** All leave, filterable by employee, type, status and date; admins approve, reject, add, correct and cancel with a reason. */
export default function AdminLeaveRecordsPage() {
  const { user } = useSession();
  const actorUid = user?.id ?? '';
  const canManage = useCan('manageLeave');
  const leave = useAllLeave();
  const directory = useEmployeeDirectory();
  const [params, setParams] = useSearchParams();
  const filter = {
    uid: params.get('employee') ?? '',
    type: params.get('type') ?? '',
    status: params.get('status') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
  const setFilter = (key: keyof typeof filter, value: string) => {
    const next = new URLSearchParams(params);
    const name = key === 'uid' ? 'employee' : key;
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const [adding, setAdding] = useState(false);
  const [reviewing, setReviewing] = useState<Row | null>(null);
  const [cancelling, setCancelling] = useState<Row | null>(null);
  const [correcting, setCorrecting] = useState<Row | null>(null);

  const employees = useMemo(
    () =>
      directory.data
        .filter((u) => u.role === 'employee' && u.accountStatus === 'active')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [directory.data],
  );

  const rows = useMemo<Row[]>(
    () =>
      sortByStartDesc(leave.data)
        .filter(
          (r) =>
            (!filter.uid || r.employeeUid === filter.uid) &&
            (!filter.type || r.leaveType === filter.type) &&
            (!filter.status || r.status === filter.status) &&
            (!filter.from || r.endDate >= filter.from) &&
            (!filter.to || r.startDate <= filter.to),
        )
        .map((r) => ({
          ...r,
          employeeName: directory.byUid.get(r.employeeUid)?.name ?? 'Unknown employee',
        })),
    [leave.data, directory.byUid, filter.uid, filter.type, filter.status, filter.from, filter.to],
  );

  const columns: Column<Row>[] = [
    { key: 'employee', header: 'Employee', render: (r) => r.employeeName, searchValue: (r) => r.employeeName },
    ...(LEAVE_COLUMNS as Column<Row>[]),
    {
      key: 'actions',
      header: '',
      render: (r) => {
        if (!canManage) return null;
        if (r.status === 'pending') {
          return (
            <div className="action-row">
              <button className="btn primary table-action" onClick={() => setReviewing(r)}>
                Review
              </button>
              <button className="btn subtle table-action" onClick={() => setCancelling(r)}>
                Cancel
              </button>
            </div>
          );
        }
        if (r.status === 'approved' || r.status === 'recorded') {
          return (
            <div className="action-row">
              <button className="btn subtle table-action" onClick={() => setCorrecting(r)}>
                Correct
              </button>
              <button className="btn subtle table-action" onClick={() => setCancelling(r)}>
                Cancel
              </button>
            </div>
          );
        }
        return null;
      },
    },
  ];
  const filtered = Object.values(filter).some(Boolean);

  return (
    <>
      <PageHeader
        eyebrow="TEAM MANAGEMENT"
        title="Leave records"
        description="All leave recorded for your team. Corrections need a reason and are audited."
        actions={
          canManage ? (
            <button className="btn primary" onClick={() => setAdding(true)}>
              <Plus size={16} /> Add leave
            </button>
          ) : undefined
        }
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loading={leave.loading}
        error={leave.error ?? directory.error}
        onRetry={() => {
          leave.retry();
          directory.retry();
        }}
        emptyText={filtered ? 'No leave matches these filters.' : 'No leave has been recorded yet.'}
        toolbar={
          <div className="filters">
            <select value={filter.uid} onChange={(e) => setFilter('uid', e.target.value)} aria-label="Employee">
              <option value="">All employees</option>
              {directory.data
                .filter((u) => u.role === 'employee')
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.name}
                  </option>
                ))}
            </select>
            <select value={filter.type} onChange={(e) => setFilter('type', e.target.value)} aria-label="Leave type">
              <option value="">All types</option>
              {TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <select value={filter.status} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status">
              <option value="">Any status</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <label>
              From
              <input type="date" value={filter.from} onChange={(e) => setFilter('from', e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={filter.to} onChange={(e) => setFilter('to', e.target.value)} />
            </label>
          </div>
        }
      />
      {adding && <AdminLeaveDialog employees={employees} actorUid={actorUid} onClose={() => setAdding(false)} />}
      {reviewing && (
        <ReviewLeaveDialog
          record={reviewing}
          employeeName={reviewing.employeeName}
          onClose={() => setReviewing(null)}
        />
      )}
      {correcting && (
        <AdminLeaveDialog
          employees={directory.data}
          correcting={correcting}
          actorUid={actorUid}
          onClose={() => setCorrecting(null)}
        />
      )}
      {cancelling && (
        <CancelLeaveDialog
          record={cancelling}
          employeeName={cancelling.employeeName}
          actorUid={actorUid}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  );
}
