import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { BottomSheet, PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useIsMobile } from '@/hooks/useIsMobile';
import { reviewLeaveRequest, sortByStartDesc } from '@/services/supabase/leave.service';
import type { LeaveType } from '@/types';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { AdminLeaveDialog } from '../components/AdminLeaveDialog';
import { CancelLeaveDialog } from '../components/CancelLeaveDialog';
import { ReviewLeaveDialog } from '../components/ReviewLeaveDialog';
import { LEAVE_COLUMNS, type LeaveRow } from '../components/leaveColumns';
import { useAllLeave, useTeamLeaveBalances } from '../hooks/useLeave';

type Row = LeaveRow & { employeeName: string; availableBalance: number | null };

const TYPES: LeaveType[] = ['Full Day', 'Half Day', 'Multiple Days'];

/** All leave, filterable by employee, type, status and date; shows live balances and audited approve/reject/cancel. */
export default function AdminLeaveRecordsPage() {
  const isMobile = useIsMobile();
  const { notify } = useToast();
  const { user } = useSession();
  const actorUid = user?.id ?? '';
  const canManage = useCan('manageLeave');
  const leave = useAllLeave();
  const balances = useTeamLeaveBalances();
  const directory = useEmployeeDirectory();
  const [params, setParams] = useSearchParams();
  const [mobileTab, setMobileTab] = useState<'pending' | 'approved' | 'rejected'>(
    params.get('status') === 'approved' ? 'approved' : params.get('status') === 'rejected' ? 'rejected' : 'pending',
  );
  const [rejectTarget, setRejectTarget] = useState<Row | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);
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
          availableBalance: r.employeeUid in balances.data ? balances.data[r.employeeUid] : null,
        })),
    [leave.data, directory.byUid, balances.data, filter.uid, filter.type, filter.status, filter.from, filter.to],
  );

  const columns: Column<Row>[] = [
    {
      key: 'employee',
      header: 'Employee',
      render: (r) => r.employeeName,
      searchValue: (r) => r.employeeName,
      sortValue: (r) => r.employeeName,
    },
    ...(LEAVE_COLUMNS as Column<Row>[]),
    {
      key: 'balance',
      header: 'Balance',
      render: (r) =>
        r.availableBalance === null ? (
          '—'
        ) : (
          <Badge tone={r.availableBalance > 0 ? 'blue' : 'grey'}>
            {Number.isInteger(r.availableBalance) ? r.availableBalance : r.availableBalance.toFixed(1)}d
          </Badge>
        ),
      sortValue: (r) => r.availableBalance ?? -999,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => {
        if (!canManage) return null;
        if (r.status === 'pending') {
          return (
            <div className="action-row">
              <button type="button" className="btn primary table-action" onClick={() => setReviewing(r)}>
                Review
              </button>
              <button type="button" className="btn subtle table-action" onClick={() => setCancelling(r)}>
                Cancel
              </button>
            </div>
          );
        }
        if (r.status === 'approved' || r.status === 'recorded') {
          return (
            <div className="action-row">
              <button type="button" className="btn subtle table-action" onClick={() => setCorrecting(r)}>
                Correct
              </button>
              <button type="button" className="btn subtle table-action" onClick={() => setCancelling(r)}>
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

  if (isMobile) {
    const mobileRows = sortByStartDesc(leave.data)
      .filter((r) => {
        if (filter.uid && r.employeeUid !== filter.uid) return false;
        if (mobileTab === 'pending') return r.status === 'pending';
        if (mobileTab === 'approved') return r.status === 'approved' || r.status === 'recorded';
        return r.status === 'rejected';
      })
      .map((r) => ({
        ...r,
        employeeName: directory.byUid.get(r.employeeUid)?.name ?? 'Employee',
        availableBalance: r.employeeUid in balances.data ? balances.data[r.employeeUid] : null,
      }));

    const pendingCount = leave.data.filter((l) => l.status === 'pending').length;

    const handleApprove = async (row: Row) => {
      setActionBusyId(row.id);
      try {
        await reviewLeaveRequest(row.id, 'approved', '');
        notify(`Approved leave for ${row.employeeName}.`);
      } catch (e) {
        notify(toErrorMessage(e, 'Could not approve leave request.'), 'error');
      } finally {
        setActionBusyId(null);
      }
    };

    const handleReject = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!rejectTarget) return;
      if (rejectReason.trim().length < 5) {
        setRejectError('Please provide at least 5 characters explaining the rejection.');
        return;
      }
      setActionBusyId(rejectTarget.id);
      setRejectError(null);
      try {
        await reviewLeaveRequest(rejectTarget.id, 'rejected', rejectReason.trim());
        notify(`Rejected leave for ${rejectTarget.employeeName}.`);
        setRejectTarget(null);
        setRejectReason('');
      } catch (err) {
        setRejectError(toErrorMessage(err, 'Could not reject leave request.'));
      } finally {
        setActionBusyId(null);
      }
    };

    return (
      <div className="m-stack">
        <MobilePageHeader
          title="Leave"
          subtitle={`${pendingCount} pending review`}
          action={
            canManage ? (
              <button type="button" className="m-pill-btn primary" onClick={() => setAdding(true)}>
                <Plus size={15} aria-hidden="true" />
                <span>Add</span>
              </button>
            ) : undefined
          }
        />

        <div className="m-segmented" role="tablist" aria-label="Leave status tabs">
          {(
            [
              ['pending', `Pending (${pendingCount})`],
              ['approved', 'Approved'],
              ['rejected', 'Rejected'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={mobileTab === key}
              className={`m-seg-btn ${mobileTab === key ? 'is-active' : ''}`.trim()}
              onClick={() => setMobileTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {(leave.error || directory.error) && (
          <InlineError
            message={leave.error ?? directory.error ?? ''}
            onRetry={() => {
              leave.retry();
              directory.retry();
            }}
          />
        )}

        {leave.loading ? (
          <div className="m-card">
            <SkeletonRows rows={3} />
          </div>
        ) : mobileRows.length === 0 ? (
          <div className="m-card">
            <EmptyState text={`No ${mobileTab} leave requests.`} />
          </div>
        ) : (
          <div className="m-list">
            {mobileRows.map((r) => {
              const range =
                r.endDate !== r.startDate
                  ? `${formatDate(r.startDate, 'D MMM')} – ${formatDate(r.endDate, 'D MMM YYYY')}`
                  : formatDate(r.startDate, 'D MMM YYYY');
              const chipLabel = r.status === 'pending' ? 'Pending' : r.status === 'rejected' ? 'Rejected' : 'Approved';
              return (
                <div key={r.id} className="m-card m-stack" style={{ gap: 10 }}>
                  <div className="m-row-between">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <Avatar name={r.employeeName} size={36} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 700 }}>{r.employeeName}</div>
                        <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>
                          {r.leaveTypeName || r.leaveType} · {r.duration}d
                        </div>
                      </div>
                    </div>
                    <StatusChip label={chipLabel} />
                  </div>

                  <div style={{ fontSize: 13, color: 'var(--ta-m-text)' }}>
                    <strong>{range}</strong>
                    {r.reason ? <div style={{ color: 'var(--ta-m-muted)', marginTop: 3 }}>{r.reason}</div> : null}
                  </div>

                  <div className="m-row-between" style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>
                    <span>Remaining balance</span>
                    <strong style={{ color: 'var(--ta-m-text)' }}>
                      {r.availableBalance === null
                        ? '—'
                        : `${Number.isInteger(r.availableBalance) ? r.availableBalance : r.availableBalance.toFixed(1)}d`}
                    </strong>
                  </div>

                  {canManage && r.status === 'pending' && (
                    <div className="m-grid-2">
                      <button
                        type="button"
                        className="m-pill-btn"
                        style={{ color: 'var(--ta-m-red-fg)', background: 'var(--ta-m-red-bg)' }}
                        disabled={actionBusyId === r.id}
                        onClick={() => {
                          setRejectError(null);
                          setRejectReason('');
                          setRejectTarget(r);
                        }}
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        className="m-pill-btn primary"
                        disabled={actionBusyId === r.id}
                        onClick={() => void handleApprove(r)}
                      >
                        {actionBusyId === r.id ? 'Saving…' : 'Approve'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <BottomSheet
          open={Boolean(rejectTarget)}
          title="Reject leave request"
          subtitle={rejectTarget ? `${rejectTarget.employeeName} · ${rejectTarget.duration}d` : undefined}
          onClose={() => setRejectTarget(null)}
          footer={
            <>
              <button type="button" className="m-pill-btn" onClick={() => setRejectTarget(null)}>
                Cancel
              </button>
              <button
                type="submit"
                form="m-reject-leave-form"
                className="m-pill-btn"
                style={{ background: 'var(--ta-m-badge-red)', color: '#fff', borderColor: 'var(--ta-m-badge-red)' }}
                disabled={Boolean(actionBusyId)}
              >
                {actionBusyId ? 'Rejecting…' : 'Confirm reject'}
              </button>
            </>
          }
        >
          <form id="m-reject-leave-form" className="m-stack" onSubmit={handleReject}>
            <label className="m-field">
              Rejection reason
              <textarea
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                minLength={5}
                placeholder="Explain why this leave request is rejected"
                required
              />
            </label>
            {rejectError && <Alert tone="error">{rejectError}</Alert>}
          </form>
        </BottomSheet>

        {adding && <AdminLeaveDialog employees={employees} actorUid={actorUid} onClose={() => setAdding(false)} />}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE"
        title="Leave records"
        description="Manage leave requests, live employee leave balances, approvals, rejections, and audited corrections."
        actions={
          canManage ? (
            <button type="button" className="btn primary" onClick={() => setAdding(true)}>
              <Plus size={16} aria-hidden="true" /> Add leave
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
          balances.retry();
        }}
        emptyText={filtered ? 'No leave matches these filters.' : 'No leave has been recorded yet.'}
        toolbar={
          <div className="filters">
            <label>
              Employee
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
            </label>
            <label>
              Type
              <select value={filter.type} onChange={(e) => setFilter('type', e.target.value)} aria-label="Leave type">
                <option value="">All types</option>
                {TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select value={filter.status} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status">
                <option value="">Any status</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </label>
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
