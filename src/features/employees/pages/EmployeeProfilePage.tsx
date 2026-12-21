import { useCallback, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CalendarCheck2, Leaf, Pencil } from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineLoading } from '@/components/feedback/LoadingScreen';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { ListRow, PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Tabs } from '@/components/ui/Tabs';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useToast } from '@/contexts/toastContext';
import { AttendanceStatusBadge } from '@/features/attendance/components/AttendanceStatusBadge';
import { CorrectionDialog, type CorrectionTarget } from '@/features/attendance/components/CorrectionDialog';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { AdminLeaveDialog } from '@/features/leave/components/AdminLeaveDialog';
import { CancelLeaveDialog } from '@/features/leave/components/CancelLeaveDialog';
import { ReviewLeaveDialog } from '@/features/leave/components/ReviewLeaveDialog';
import { LEAVE_COLUMNS, type LeaveRow } from '@/features/leave/components/leaveColumns';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { sortByStartDesc, subscribeSummaries } from '@/services/supabase/leave.service';
import { AdjustmentDialog } from '@/features/ledger/components/AdjustmentDialog';
import { BalanceFigures } from '@/features/ledger/components/BalanceFigures';
import { useLeaveBalance, usePolicies } from '@/features/ledger/hooks/useLeaveBalance';
import { AssignPolicyDialog } from '@/features/policies/components/AssignPolicyDialog';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { evaluateMonth, type DayResult } from '@/lib/attendanceRules';
import type { WithId } from '@/services/supabase/realtime';
import { attendanceFacts, policyAssignments } from '@/lib/normalize';
import { resolvePolicy } from '@/lib/policies';
import { formatHHmm, istMinutesOfDay, monthOfKey } from '@/lib/time';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
import type { Attendance, LedgerTransaction, MonthlySummary, UserProfile } from '@/types';
import { formatDate, formatDateTime, formatDuration, formatTime, monthBounds, officeNow, toJsDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { EditEmployeeDialog } from '../components/EditEmployeeDialog';
import { RoleDialog } from '../components/RoleDialog';
import { useEmployeeDirectory } from '../hooks/useEmployees';
import { setEmployeeStatus } from '@/services/supabase/employees.service';

type DayRow = DayResult & { record: WithId<Attendance> | null };

const hhmm = (ts: Attendance['clockOutAt'] | undefined) => {
  const d = toJsDate(ts);
  return d ? formatHHmm(istMinutesOfDay(d)) : '';
};

/** Admin view of one employee: profile, balance, and tabs for attendance, leave and monthly summaries. */
export default function EmployeeProfilePage() {
  const isMobile = useIsMobile();
  const { uid = '' } = useParams();
  const { user } = useSession();
  const actorUid = user?.id ?? '';
  const directory = useEmployeeDirectory();
  const employee = directory.byUid.get(uid) ?? null;
  const canAssign = useCan('assignPolicies');
  const canManageAdmins = useCan('manageAdmins');
  const canManageLeave = useCan('manageLeave');
  const canCorrect = useCan('correctAttendance');
  const { notify } = useToast();
  const { policies, reload: reloadPolicies } = usePolicies();
  const balance = useLeaveBalance(employee);
  const today = useOfficeToday();
  const [tab, setTab] = useState('attendance');
  const [dialog, setDialog] = useState<'edit' | 'assign' | 'adjust' | 'leave' | 'role' | null>(null);
  const [busy, setBusy] = useState(false);

  const policyNow = useMemo(
    () =>
      employee && policies
        ? resolvePolicy(policyAssignments(employee), employee.employmentType, policies, monthOfKey(today))
        : null,
    [employee, policies, today],
  );

  if (directory.loading && !employee) return <InlineLoading />;
  if (directory.error && !employee) return <InlineError message={directory.error} onRetry={directory.retry} />;
  if (!employee)
    return (
      <>
        <Link className="inline-link" to="/admin/employees">
          <ArrowLeft size={14} /> Employees
        </Link>
        <EmptyState title="Employee not found" text="This profile does not exist." />
      </>
    );

  const toggle = async () => {
    setBusy(true);
    try {
      const next = employee.accountStatus === 'active' ? 'inactive' : 'active';
      await setEmployeeStatus(employee, next, actorUid);
      notify(`${employee.name} is now ${next}.`);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not update the employee.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (isMobile) {
    const avail = balance.balance?.balance ?? 0;
    const used = balance.balance?.used ?? 0;
    const total = balance.balance?.earned ?? Math.max(avail + used, avail, 0);
    const lopUsed = balance.balance?.lopUsed ?? 0;
    const pct = total > 0 ? Math.min(100, Math.max(0, (avail / total) * 100)) : 0;
    const fmtD = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

    return (
      <div className="m-stack">
        <MobilePageHeader backTo="/admin/employees" backLabel="Back to people" title="Employee detail" />

        <div className="m-card" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Avatar name={employee.name} size={52} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 17, fontWeight: 700 }}>{employee.name}</div>
            <div style={{ fontSize: 13, color: 'var(--ta-m-muted)', marginBottom: 6 }}>
              {employee.employeeId || '—'} · {employee.employmentType}
            </div>
            <StatusChip label={employee.accountStatus === 'active' ? 'Active' : 'Inactive'} />
          </div>
        </div>

        <div className="m-grid-3">
          <button type="button" className="m-pill-btn" onClick={() => setDialog('edit')}>
            <Pencil size={14} aria-hidden="true" />
            <span>Edit</span>
          </button>
          <Link className="m-pill-btn" to={`/admin/attendance?employee=${employee.uid}`}>
            <CalendarCheck2 size={14} aria-hidden="true" />
            <span>Attendance</span>
          </Link>
          <Link className="m-pill-btn" to={`/admin/leave-records?employee=${employee.uid}`}>
            <Leaf size={14} aria-hidden="true" />
            <span>Leave</span>
          </Link>
        </div>

        <div className="m-list-card">
          <ListRow title="Email" subtitle={employee.email} />
          <ListRow title="Department" subtitle={employee.department || '—'} />
          <ListRow title="Employment type" subtitle={employee.employmentType} />
          <ListRow title="Joining date" subtitle={formatDate(employee.joiningDate, 'D MMM YYYY')} />
          <ListRow
            title="Leave policy"
            subtitle={policyNow ? `${policyNow.policy.name} (${policyNow.version.id})` : 'No policy assigned'}
          />
        </div>

        <div className="m-card">
          <div className="m-row-between" style={{ marginBottom: 8 }}>
            <strong style={{ fontSize: 14 }}>Leave balance</strong>
            <strong style={{ fontSize: 14, color: 'var(--ta-m-accent)' }}>
              {balance.balance
                ? `${fmtD(avail)} / ${fmtD(total)} days${lopUsed > 0 ? ` · ${fmtD(lopUsed)}d LOP` : ''}`
                : '—'}
            </strong>
          </div>
          <div className="m-progress-bar" aria-hidden="true">
            <div className="m-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          {balance.error && <InlineError message={balance.error} onRetry={balance.retry} />}
        </div>

        <button type="button" className="m-pill-btn dark" disabled={busy} onClick={() => void toggle()}>
          {employee.accountStatus === 'active' ? 'Deactivate' : 'Activate'}
        </button>

        {dialog === 'edit' && <EditEmployeeDialog employee={employee} actorUid={actorUid} onClose={() => setDialog(null)} />}
        {dialog === 'role' && <RoleDialog user={employee} onClose={() => setDialog(null)} />}
      </div>
    );
  }

  return (
    <>
      <Link className="inline-link" to="/admin/employees">
        <ArrowLeft size={14} /> Employees
      </Link>
      <PageHeader
        eyebrow={`EMPLOYEE · ${employee.employeeId}`}
        title={employee.name}
        description={`${employee.email} · ${employee.employmentType} · joined ${formatDate(employee.joiningDate, 'MMM D, YYYY')}`}
        actions={
          <div className="action-row">
            <button className="btn ghost" onClick={() => setDialog('edit')}>
              Edit
            </button>
            {canManageAdmins && (
              <button className="btn ghost" onClick={() => setDialog('role')}>
                Role
              </button>
            )}
            <button className="btn ghost" disabled={busy} onClick={() => void toggle()}>
              {employee.accountStatus === 'active' ? 'Deactivate' : 'Activate'}
            </button>
            {canAssign && (
              <button className="btn ghost" disabled={!policies} onClick={() => setDialog('assign')}>
                Assign policy
              </button>
            )}
            {canManageLeave && (
              <button className="btn primary" onClick={() => setDialog('leave')}>
                Add leave
              </button>
            )}
          </div>
        }
      />
      <Card
        title="Leave balance"
        subtitle={`Policy in force: ${policyNow ? `${policyNow.policy.name} (${policyNow.version.id})` : 'none'} · Status: ${employee.accountStatus}${employee.department ? ` · ${employee.department}` : ''}`}
        action={
          canManageLeave ? (
            <button className="btn subtle table-action" onClick={() => setDialog('adjust')}>
              Adjust balance
            </button>
          ) : undefined
        }
      >
        <BalanceFigures
          balance={balance.balance}
          loading={balance.loading}
          error={balance.error}
          noPolicyAssigned={balance.noPolicyAssigned}
          onRetry={balance.retry}
        />
      </Card>

      <Tabs
        tabs={[
          { id: 'attendance', label: 'Attendance' },
          { id: 'leave', label: 'Leave history' },
          { id: 'summaries', label: 'Monthly summaries' },
        ]}
        active={tab}
        onChange={setTab}
      >
        {tab === 'attendance' && <AttendanceTab employee={employee} canCorrect={canCorrect} actorUid={actorUid} />}
        {tab === 'leave' && (
          <LeaveTab employee={employee} ledger={balance.ledger} canManage={canManageLeave} actorUid={actorUid} />
        )}
        {tab === 'summaries' && <SummariesTab uid={employee.uid} />}
      </Tabs>

      {dialog === 'edit' && <EditEmployeeDialog employee={employee} actorUid={actorUid} onClose={() => setDialog(null)} />}
      {dialog === 'role' && <RoleDialog user={employee} onClose={() => setDialog(null)} />}
      {dialog === 'assign' && policies && (
        <AssignPolicyDialog
          employee={employee}
          policies={policies}
          actorUid={actorUid}
          onClose={() => {
            setDialog(null);
            reloadPolicies();
          }}
        />
      )}
      {dialog === 'adjust' && (
        <AdjustmentDialog open employee={employee} actorUid={actorUid} onClose={() => setDialog(null)} />
      )}
      {dialog === 'leave' && (
        <AdminLeaveDialog
          employees={[employee]}
          presetUid={employee.uid}
          actorUid={actorUid}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function AttendanceTab({
  employee,
  canCorrect,
  actorUid,
}: {
  employee: UserProfile;
  canCorrect: boolean;
  actorUid: string;
}) {
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
  const today = useOfficeToday();
  const { config, holidays } = useOfficeConfig();
  const attendance = useEmployeeAttendance(employee.uid, first, last);
  const leave = useMyLeave(employee.uid);
  const [target, setTarget] = useState<CorrectionTarget | null>(null);

  const rows = useMemo<DayRow[]>(() => {
    const byDate = new Map(attendance.data.map((a) => [a.attendanceDate, a]));
    return evaluateMonth(
      {
        month: first.slice(0, 7),
        today,
        records: new Map(attendance.data.map((a) => [a.attendanceDate, attendanceFacts(a)])),
        leave: leaveDaysByDate(leave.data),
        joiningDate: employee.joiningDate,
      },
      config,
      holidays,
    )
      .filter((d) => d.dateKey <= today)
      .reverse()
      .map((d) => ({ ...d, record: byDate.get(d.dateKey) ?? null }));
  }, [attendance.data, leave.data, first, today, config, holidays, employee.joiningDate]);

  const columns: Column<DayRow>[] = [
    { key: 'date', header: 'Date', render: (r) => formatDate(r.dateKey), searchValue: (r) => r.dateKey },
    {
      key: 'status',
      header: 'Status',
      render: (r) =>
        r.status ? <AttendanceStatusBadge status={r.status} /> : <span className="table-note">—</span>,
      searchValue: (r) => r.status ?? '',
    },
    { key: 'in', header: 'Clock in', render: (r) => formatTime(r.record?.clockInAt) },
    { key: 'out', header: 'Clock out', render: (r) => formatTime(r.record?.clockOutAt) },
    { key: 'worked', header: 'Worked', render: (r) => (r.record ? formatDuration(r.workingMinutes) : '—') },
    { key: 'late', header: 'Late by', render: (r) => (r.isLate ? `${r.lateMinutes} min` : '—') },
    {
      key: 'fix',
      header: '',
      render: (r) =>
        canCorrect && (r.record || r.status === 'Absent') ? (
          <button
            className="btn subtle table-action"
            onClick={() =>
              setTarget({
                employee,
                date: r.dateKey,
                clockIn: hhmm(r.record?.clockInAt) || '10:00',
                clockOut: hhmm(r.record?.clockOutAt),
              })
            }
          >
            {r.record ? 'Correct' : 'Add times'}
          </button>
        ) : null,
    },
  ];

  return (
    <>
      <div className="action-row" style={{ marginBottom: 10 }}>
        <MonthPicker month={month} onChange={setMonth} />
      </div>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.dateKey}
        loading={attendance.loading}
        error={attendance.error ?? leave.error}
        onRetry={() => {
          attendance.retry();
          leave.retry();
        }}
        emptyText="No days to show for this month yet (before joining, or in the future)."
      />
      {target && (
        <CorrectionDialog
          key={`${target.date}`}
          target={target}
          employees={[employee]}
          actorUid={actorUid}
          onClose={() => setTarget(null)}
        />
      )}
    </>
  );
}

function LeaveTab({
  employee,
  ledger,
  canManage,
  actorUid,
}: {
  employee: UserProfile;
  ledger: WithId<LedgerTransaction>[];
  canManage: boolean;
  actorUid: string;
}) {
  const leave = useMyLeave(employee.uid);
  const [reviewing, setReviewing] = useState<LeaveRow | null>(null);
  const [cancelling, setCancelling] = useState<LeaveRow | null>(null);
  const [correcting, setCorrecting] = useState<LeaveRow | null>(null);
  const columns: Column<LeaveRow>[] = [
    ...LEAVE_COLUMNS,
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
  const ledgerRows = useMemo(
    () => ledger.slice().sort((a, b) => b.month.localeCompare(a.month) || a.type.localeCompare(b.type)),
    [ledger],
  );
  const ledgerColumns: Column<WithId<LedgerTransaction>>[] = [
    { key: 'month', header: 'Month', render: (r) => r.month, searchValue: (r) => r.month },
    { key: 'type', header: 'Entry', render: (r) => r.type.replace('_', ' '), searchValue: (r) => r.type },
    {
      key: 'amount',
      header: 'Days',
      render: (r) => <Badge tone={r.amount < 0 ? 'orange' : 'green'}>{r.amount > 0 ? `+${r.amount}` : r.amount}</Badge>,
    },
    { key: 'reason', header: 'Reason', render: (r) => r.reason || '—', searchValue: (r) => r.reason ?? '' },
    { key: 'when', header: 'Written', render: (r) => formatDateTime(r.createdAt) },
  ];
  return (
    <>
      <DataTable
        rows={sortByStartDesc(leave.data)}
        columns={columns}
        rowKey={(r) => r.id}
        loading={leave.loading}
        error={leave.error}
        onRetry={leave.retry}
        emptyText="No leave recorded for this employee."
      />
      <h2 className="section-title">Leave ledger</h2>
      <DataTable
        rows={ledgerRows}
        columns={ledgerColumns}
        rowKey={(r) => r.id}
        emptyText="No ledger entries yet. Entries appear when leave is recorded and when a month is closed."
      />
      {reviewing && (
        <ReviewLeaveDialog record={reviewing} employeeName={employee.name} onClose={() => setReviewing(null)} />
      )}
      {cancelling && (
        <CancelLeaveDialog
          record={cancelling}
          employeeName={employee.name}
          actorUid={actorUid}
          onClose={() => setCancelling(null)}
        />
      )}
      {correcting && (
        <AdminLeaveDialog
          employees={[employee]}
          correcting={correcting}
          actorUid={actorUid}
          onClose={() => setCorrecting(null)}
        />
      )}
    </>
  );
}

function SummariesTab({ uid }: { uid: string }) {
  const subscribe = useCallback(
    (onData: (rows: WithId<MonthlySummary>[]) => void, onError: (e: Error) => void) =>
      subscribeSummaries(uid, onData, onError),
    [uid],
  );
  const summaries = useLiveQuery<WithId<MonthlySummary>[]>(subscribe, []);
  const rows = useMemo(() => summaries.data.slice().sort((a, b) => b.month.localeCompare(a.month)), [summaries.data]);
  const columns: Column<WithId<MonthlySummary>>[] = [
    { key: 'month', header: 'Month', render: (r) => r.month, searchValue: (r) => r.month },
    { key: 'present', header: 'Present', render: (r) => r.present },
    { key: 'late', header: 'Late', render: (r) => r.late },
    { key: 'absent', header: 'Absent', render: (r) => r.absent },
    { key: 'leave', header: 'Leave used', render: (r) => r.leaveUsed },
    { key: 'accrual', header: 'Accrued', render: (r) => r.accrual },
    { key: 'deduction', header: 'Late deduction', render: (r) => r.lateDeduction },
    { key: 'opening', header: 'Opening', render: (r) => r.openingBalance },
    { key: 'closing', header: 'Closing', render: (r) => <b>{r.closingBalance}</b> },
    { key: 'policy', header: 'Policy', render: (r) => `${r.policyId} ${r.version}` },
  ];
  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(r) => r.id}
      loading={summaries.loading}
      error={summaries.error}
      onRetry={summaries.retry}
      emptyText="No closed months yet. Summaries are written when an admin closes a month."
    />
  );
}
