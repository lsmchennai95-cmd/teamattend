import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, Plus, Send, ShieldAlert, Trash2, UserCheck, UserX, Users } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { StatCard } from '@/components/ui/StatCard';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { roleLabel } from '@/features/auth/roleHome';
import {
  approveRegistrationRequest,
  createEmployee,
  fetchPendingInviteStatuses,
  permanentlyDeleteEmployee,
  resendEmployeeInvite,
  setEmployeeStatus,
  type PendingInviteInfo,
} from '@/services/supabase/employees.service';
import type { WithId } from '@/services/supabase/realtime';
import type { RegistrationRequest, UserProfile } from '@/types';
import { formatDate, formatDateTime } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { EditEmployeeDialog } from '../components/EditEmployeeDialog';
import { EmployeeForm } from '../components/EmployeeForm';
import { RoleDialog } from '../components/RoleDialog';
import { usePendingRequests, useUsers } from '../hooks/useEmployees';

type FormState = { mode: 'create' } | { mode: 'approve'; request: RegistrationRequest } | null;

export default function EmployeesPage() {
  const { user } = useSession();
  const canManageAdmins = useCan('manageAdmins');
  const { notify } = useToast();
  const users = useUsers();
  const requests = usePendingRequests();
  const [form, setForm] = useState<FormState>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserProfile | null>(null);
  const [roleEditing, setRoleEditing] = useState<UserProfile | null>(null);
  const [deleting, setDeleting] = useState<UserProfile | null>(null);
  const [confirmDeleteText, setConfirmDeleteText] = useState('');
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pendingInviteUids, setPendingInviteUids] = useState<Set<string>>(new Set());
  const [pendingInvites, setPendingInvites] = useState<Record<string, PendingInviteInfo>>({});
  const [roleFilter, setRoleFilter] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');

  const loadInviteStatuses = useCallback(async () => {
    const res = await fetchPendingInviteStatuses();
    setPendingInviteUids(res.pendingUserIds);
    setPendingInvites(res.pendingInvites);
  }, []);

  useEffect(() => {
    void loadInviteStatuses();
  }, [loadInviteStatuses, users.data.length]);

  const stats = useMemo(() => {
    const total = users.data.length;
    const active = users.data.filter((u) => u.accountStatus === 'active').length;
    const inactive = users.data.filter((u) => u.accountStatus === 'inactive').length;
    const invitedCount = users.data.filter((u) => u.accountStatus === 'active' && pendingInviteUids.has(u.uid)).length;
    return {
      total,
      active,
      inactive,
      pendingInvitations: invitedCount + requests.data.length,
    };
  }, [users.data, requests.data.length, pendingInviteUids]);

  const rows = useMemo(
    () =>
      users.data
        .filter((u) => {
          if (roleFilter && u.role !== roleFilter) return false;
          if (type && u.employmentType !== type) return false;
          if (status === 'invited') return u.accountStatus === 'active' && pendingInviteUids.has(u.uid);
          if (status && u.accountStatus !== status) return false;
          return true;
        })
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    [users.data, roleFilter, type, status, pendingInviteUids],
  );
  const employeeIds = useMemo(() => users.data.map((u) => u.employeeId).filter(Boolean), [users.data]);
  const actorUid = user?.id ?? '';

  const toggleStatus = async (employee: UserProfile) => {
    const next = employee.accountStatus === 'active' ? 'inactive' : 'active';
    setBusyUid(employee.uid);
    try {
      await setEmployeeStatus(employee, next, actorUid);
      notify(`${employee.name} is now ${next}.`);
    } catch (error) {
      notify(toErrorMessage(error, 'Could not update the employee.'), 'error');
    } finally {
      setBusyUid(null);
    }
  };

  const handleResendInvite = async (employee: UserProfile) => {
    setBusyUid(employee.uid);
    try {
      await resendEmployeeInvite(employee.uid);
      notify(`Invitation resent to ${employee.email}.`);
      await loadInviteStatuses();
    } catch (error) {
      notify(toErrorMessage(error, 'Could not resend the invitation.'), 'error');
    } finally {
      setBusyUid(null);
    }
  };

  const handlePermanentDelete = async () => {
    if (!deleting || confirmDeleteText.trim() !== 'DELETE') return;
    setDeletingBusy(true);
    setDeleteError(null);
    try {
      await permanentlyDeleteEmployee(deleting.uid);
      notify(`${deleting.name} (${deleting.employeeId}) has been permanently deleted.`);
      setDeleting(null);
      setConfirmDeleteText('');
      setDeleteError(null);
      users.retry();
      await loadInviteStatuses();
    } catch (error) {
      const msg = toErrorMessage(error, 'Could not permanently delete employee.');
      setDeleteError(msg);
      notify(msg, 'error');
    } finally {
      setDeletingBusy(false);
    }
  };

  const employeeColumns: Column<WithId<UserProfile>>[] = [
    {
      key: 'employeeId',
      header: 'Employee ID',
      render: (r) => r.employeeId,
      searchValue: (r) => r.employeeId ?? '',
      sortValue: (r) => r.employeeId ?? '',
    },
    {
      key: 'name',
      header: 'Employee Name',
      render: (r) =>
        r.role === 'employee' ? (
          <Link className="link-button" to={`/admin/employees/${r.uid}`}>
            {r.name}
          </Link>
        ) : (
          r.name
        ),
      searchValue: (r) => r.name ?? '',
      sortValue: (r) => r.name ?? '',
    },
    {
      key: 'email',
      header: 'Email',
      render: (r) => r.email,
      searchValue: (r) => r.email ?? '',
      sortValue: (r) => r.email ?? '',
    },
    {
      key: 'department',
      header: 'Department',
      render: (r) => r.department || '—',
      searchValue: (r) => r.department ?? '',
      sortValue: (r) => r.department ?? '',
    },
    {
      key: 'role',
      header: 'Role',
      render: (r) => roleLabel(r.role),
      searchValue: (r) => roleLabel(r.role),
      sortValue: (r) => r.role,
    },
    {
      key: 'type',
      header: 'Employment Type',
      render: (r) => r.employmentType ?? '—',
      sortValue: (r) => r.employmentType ?? '',
    },
    {
      key: 'joined',
      header: 'Joining Date',
      render: (r) => formatDate(r.joiningDate, 'MMM D, YYYY'),
      sortValue: (r) => r.joiningDate ?? '',
    },
    {
      key: 'status',
      header: 'Account Status',
      render: (r) => {
        if (r.accountStatus === 'active' && pendingInviteUids.has(r.uid)) {
          const inviteInfo = pendingInvites[r.uid];
          const sentLabel = inviteInfo?.sentAt ? formatDate(inviteInfo.sentAt, 'MMM D, YYYY') : null;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Badge tone="orange">Pending invite</Badge>
              {sentLabel && (
                <small className="table-note" title="Invitation links are single-use and expire after the configured email validity window.">
                  Sent {sentLabel}
                </small>
              )}
            </div>
          );
        }
        return <Badge tone={r.accountStatus === 'active' ? 'green' : 'grey'}>{r.accountStatus}</Badge>;
      },
      searchValue: (r) => (r.accountStatus === 'active' && pendingInviteUids.has(r.uid) ? 'invited' : r.accountStatus),
      sortValue: (r) => r.accountStatus,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div className="action-row" style={{ flexWrap: 'wrap' }}>
          {r.role === 'employee' && (
            <>
              <Link className="btn subtle table-action" to={`/admin/employees/${r.uid}`} title="View employee details">
                View
              </Link>
              <button type="button" className="btn subtle table-action" onClick={() => setEditing(r)}>
                Edit
              </button>
              {canManageAdmins && r.accountStatus === 'active' && pendingInviteUids.has(r.uid) && (
                <button
                  type="button"
                  className="btn subtle table-action"
                  disabled={busyUid === r.uid}
                  onClick={() => void handleResendInvite(r)}
                  title="Resend invitation email (Super Admin only)"
                >
                  <Send size={13} aria-hidden="true" /> Resend invite
                </button>
              )}
              <button
                type="button"
                className="btn subtle table-action"
                disabled={busyUid === r.uid}
                onClick={() => void toggleStatus(r)}
              >
                {r.accountStatus === 'active' ? 'Deactivate' : 'Activate'}
              </button>
            </>
          )}
          {canManageAdmins && r.uid !== actorUid && (
            <button type="button" className="btn subtle table-action" onClick={() => setRoleEditing(r)}>
              Role
            </button>
          )}
          {canManageAdmins && r.uid !== actorUid && r.role !== 'super_admin' && (
            <button
              type="button"
              className="btn danger table-action"
              disabled={busyUid === r.uid}
              onClick={() => {
                setConfirmDeleteText('');
                setDeleteError(null);
                setDeleting(r);
              }}
              title="Permanently delete employee"
            >
              <Trash2 size={13} aria-hidden="true" /> Delete Permanently
            </button>
          )}
        </div>
      ),
    },
  ];

  const requestColumns: Column<WithId<RegistrationRequest>>[] = [
    { key: 'name', header: 'Name', render: (r) => r.name, searchValue: (r) => r.name },
    { key: 'email', header: 'Email', render: (r) => r.email, searchValue: (r) => r.email },
    { key: 'created', header: 'Requested', render: (r) => formatDateTime(r.createdAt) },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <button type="button" className="btn subtle table-action" onClick={() => setForm({ mode: 'approve', request: r })}>
          Approve
        </button>
      ),
    },
  ];

  const submit = async (input: Parameters<typeof createEmployee>[0]) => {
    if (form?.mode === 'approve') {
      await approveRegistrationRequest(form.request, input, actorUid);
      notify(`${input.name} can now sign in.`);
    } else {
      await createEmployee(input, actorUid);
      notify(`Employee created. ${input.email} has been emailed an invitation link.`);
    }
    setForm(null);
    await loadInviteStatuses();
  };

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE"
        title="Employees"
        description="Manage employee profiles, access and employment information."
        actions={
          canManageAdmins ? (
            <button type="button" className="btn primary" onClick={() => setForm({ mode: 'create' })}>
              <Plus size={16} aria-hidden="true" /> Add Employee
            </button>
          ) : undefined
        }
      />

      <div className="stats-grid">
        <StatCard
          icon={<Users size={22} />}
          label="Total employees"
          value={users.error ? '—' : String(stats.total)}
          note="Organization roster"
          tone="blue"
        />
        <StatCard
          icon={<UserCheck size={22} />}
          label="Active employees"
          value={users.error ? '—' : String(stats.active)}
          note="Currently enabled"
          tone="green"
        />
        <StatCard
          icon={<UserX size={22} />}
          label="Inactive employees"
          value={users.error ? '—' : String(stats.inactive)}
          note="Deactivated accounts"
          tone="danger"
        />
        <StatCard
          icon={<Mail size={22} />}
          label="Pending invitations"
          value={users.error || requests.error ? '—' : String(stats.pendingInvitations)}
          note="Awaiting onboarding or approval"
          tone="orange"
        />
      </div>

      {form && (
        <EmployeeForm
          key={form.mode === 'approve' ? form.request.uid : 'create'}
          request={form.mode === 'approve' ? form.request : undefined}
          existingEmployeeIds={employeeIds}
          onSubmit={submit}
          onClose={() => setForm(null)}
        />
      )}
      {editing && <EditEmployeeDialog employee={editing} actorUid={actorUid} onClose={() => setEditing(null)} />}
      {roleEditing && <RoleDialog user={roleEditing} onClose={() => setRoleEditing(null)} />}
      {deleting && (
        <Dialog
          open
          title="Permanently Delete Employee?"
          description="This action will permanently remove this employee's account and associated personal data. This operation cannot be undone."
          onClose={() => {
            if (!deletingBusy) {
              setDeleting(null);
              setConfirmDeleteText('');
              setDeleteError(null);
            }
          }}
          footer={
            <>
              <button
                type="button"
                className="btn ghost"
                disabled={deletingBusy}
                onClick={() => {
                  setDeleting(null);
                  setConfirmDeleteText('');
                  setDeleteError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={deletingBusy || confirmDeleteText.trim() !== 'DELETE'}
                onClick={() => void handlePermanentDelete()}
              >
                {deletingBusy ? 'Deleting…' : 'Permanently Delete'}
              </button>
            </>
          }
        >
          <div className="leave-form">
            <div className="data-note" style={{ marginTop: 0 }}>
              <ShieldAlert size={16} aria-hidden="true" />
              <div>
                <div>
                  <strong>{deleting.name}</strong> ({deleting.employeeId})
                </div>
                <div style={{ fontSize: 12 }}>{deleting.email}</div>
              </div>
            </div>
            <label>
              Type DELETE to confirm permanent deletion
              <input
                type="text"
                value={confirmDeleteText}
                onChange={(e) => setConfirmDeleteText(e.target.value)}
                placeholder="DELETE"
                autoComplete="off"
              />
            </label>
            {deleteError && <Alert tone="error">{deleteError}</Alert>}
          </div>
        </Dialog>
      )}

      <DataTable
        rows={rows}
        columns={employeeColumns}
        rowKey={(r) => r.id}
        loading={users.loading}
        error={users.error}
        onRetry={users.retry}
        searchPlaceholder="Search by name, ID or email"
        emptyText={
          roleFilter || type || status
            ? 'No profiles match these filters.'
            : 'No employee profiles yet. Use Add Employee to create the first one.'
        }
        toolbar={
          <div className="filters">
            <label>
              Role
              <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter by role">
                <option value="">All roles</option>
                <option value="employee">Employee</option>
                <option value="admin">Admin</option>
                <option value="super_admin">Super Admin</option>
              </select>
            </label>
            <label>
              Type
              <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter by employment type">
                <option value="">All</option>
                <option>Trainee</option>
                <option>Permanent</option>
              </select>
            </label>
            <label>
              Status
              <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
                <option value="">All</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="invited">Pending Invite</option>
              </select>
            </label>
          </div>
        }
      />

      <h2 className="section-title">Pending access requests</h2>
      <DataTable
        rows={requests.data}
        columns={requestColumns}
        rowKey={(r) => r.id}
        loading={requests.loading}
        error={requests.error}
        onRetry={requests.retry}
        emptyText="No pending access requests."
      />
    </>
  );
}
