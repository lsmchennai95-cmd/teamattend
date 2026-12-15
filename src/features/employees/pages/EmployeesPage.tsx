import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Eye,
  Inbox,
  Mail,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { ListRow, PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { Alert } from '@/components/feedback/Alert';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { StatCard } from '@/components/ui/StatCard';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { roleLabel } from '@/features/auth/roleHome';
import { useLeaveOn } from '@/features/leave/hooks/useLeave';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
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
import { AddEmployeeSheet } from '../components/AddEmployeeSheet';
import { EditEmployeeDialog } from '../components/EditEmployeeDialog';
import { EmployeeForm } from '../components/EmployeeForm';
import { RoleDialog } from '../components/RoleDialog';
import { usePendingRequests, useUsers } from '../hooks/useEmployees';

type FormState = { mode: 'create' } | { mode: 'approve'; request: RegistrationRequest } | null;

export default function EmployeesPage() {
  const isMobile = useIsMobile();
  const today = useOfficeToday();
  const { user } = useSession();
  const canManageAdmins = useCan('manageAdmins');
  const { notify } = useToast();
  const users = useUsers();
  const onLeaveToday = useLeaveOn(today);
  const requests = usePendingRequests();
  const [form, setForm] = useState<FormState>(null);
  const [mobileAddOpen, setMobileAddOpen] = useState(false);
  const [mobileFilter, setMobileFilter] = useState<'all' | 'active' | 'on_leave' | 'inactive'>('all');
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserProfile | null>(null);
  const [roleEditing, setRoleEditing] = useState<UserProfile | null>(null);
  const [deleting, setDeleting] = useState<UserProfile | null>(null);
  const [confirmDeleteText, setConfirmDeleteText] = useState('');
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pendingInviteUids, setPendingInviteUids] = useState<Set<string>>(new Set());
  const [pendingInvites, setPendingInvites] = useState<Record<string, PendingInviteInfo>>({});

  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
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

  const departments = useMemo(
    () =>
      [...new Set(users.data.map((u) => u.department?.trim() ?? '').filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [users.data],
  );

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

  const hasActiveFilters = Boolean(searchTerm || departmentFilter || roleFilter || type || status);

  const clearAllFilters = () => {
    setSearchTerm('');
    setDepartmentFilter('');
    setRoleFilter('');
    setType('');
    setStatus('');
  };

  const rows = useMemo(
    () =>
      users.data
        .filter((u) => {
          if (departmentFilter && (u.department?.trim() ?? '') !== departmentFilter) return false;
          if (roleFilter && u.role !== roleFilter) return false;
          if (type && u.employmentType !== type) return false;
          if (status === 'invited') return u.accountStatus === 'active' && pendingInviteUids.has(u.uid);
          if (status && u.accountStatus !== status) return false;
          return true;
        })
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    [users.data, departmentFilter, roleFilter, type, status, pendingInviteUids],
  );

  const employeeIds = useMemo(() => users.data.map((u) => u.employeeId).filter(Boolean), [users.data]);
  const actorUid = user?.id ?? '';
  const onLeaveUids = useMemo(() => new Set(onLeaveToday.data.map((l) => l.employeeUid)), [onLeaveToday.data]);

  const mobilePeople = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return users.data
      .filter((u) => {
        if (mobileFilter === 'active' && (u.accountStatus !== 'active' || onLeaveUids.has(u.uid))) return false;
        if (mobileFilter === 'on_leave' && !onLeaveUids.has(u.uid)) return false;
        if (mobileFilter === 'inactive' && u.accountStatus !== 'inactive') return false;
        if (!q) return true;
        return (
          u.name.toLowerCase().includes(q) ||
          (u.employeeId ?? '').toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          (u.department ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [users.data, mobileFilter, onLeaveUids, searchTerm]);

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader
          title="People"
          subtitle={`${stats.active} of ${stats.total} active`}
          action={
            <button type="button" className="m-pill-btn primary" onClick={() => setMobileAddOpen(true)}>
              <Plus size={15} aria-hidden="true" />
              <span>Add</span>
            </button>
          }
        />

        <div className="m-search-wrap">
          <Search size={16} className="m-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="m-search-input"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by name, code or email"
            aria-label="Search employees"
          />
        </div>

        <div className="m-chip-bar" role="group" aria-label="Filter employees">
          {(
            [
              ['all', 'All'],
              ['active', 'Active'],
              ['on_leave', 'On leave'],
              ['inactive', 'Inactive'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`m-filter-chip ${mobileFilter === key ? 'is-active' : ''}`.trim()}
              onClick={() => setMobileFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {users.error && <InlineError message={users.error} onRetry={users.retry} />}

        {users.loading ? (
          <div className="m-card">
            <SkeletonRows rows={4} />
          </div>
        ) : mobilePeople.length === 0 ? (
          <div className="m-card">
            <EmptyState text="No employees match these filters." />
          </div>
        ) : (
          <div className="m-list">
            {mobilePeople.map((emp) => {
              const chipLabel =
                emp.accountStatus === 'inactive' ? 'Inactive' : onLeaveUids.has(emp.uid) ? 'On leave' : 'Active';
              return (
                <ListRow
                  key={emp.uid}
                  to={`/admin/employees/${emp.uid}`}
                  leading={<Avatar name={emp.name} size={40} />}
                  title={emp.name}
                  subtitle={`${emp.employeeId || '—'} · ${emp.department || emp.employmentType}`}
                  trailing={<StatusChip label={chipLabel} />}
                  showChevron
                />
              );
            })}
          </div>
        )}

        <AddEmployeeSheet
          open={mobileAddOpen}
          onClose={() => setMobileAddOpen(false)}
          existingEmployeeIds={employeeIds}
          onSubmit={async (input) => {
            await createEmployee(input, actorUid);
            notify(`Invitation sent to ${input.email}.`);
            await loadInviteStatuses();
          }}
        />
      </div>
    );
  }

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
    if (!deleting || confirmDeleteText.trim() !== 'DELETE' || deletingBusy) return;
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
      width: 88,
      minWidth: 88,
      stickyLeft: 0,
      render: (r) => <span className="cell-nowrap table-primary">{r.employeeId}</span>,
      searchValue: (r) => r.employeeId ?? '',
      sortValue: (r) => r.employeeId ?? '',
    },
    {
      key: 'name',
      header: 'Employee Name',
      minWidth: 124,
      stickyLeft: 88,
      isLastSticky: true,
      render: (r) =>
        r.role === 'employee' ? (
          <Link className="link-button cell-nowrap" to={`/admin/employees/${r.uid}`} title={r.name}>
            {r.name}
          </Link>
        ) : (
          <span className="cell-nowrap table-primary" title={r.name}>
            {r.name}
          </span>
        ),
      searchValue: (r) => r.name ?? '',
      sortValue: (r) => r.name ?? '',
    },
    {
      key: 'email',
      header: 'Email',
      minWidth: 136,
      render: (r) => (
        <span className="cell-ellipsis" title={r.email}>
          {r.email}
        </span>
      ),
      searchValue: (r) => r.email ?? '',
      sortValue: (r) => r.email ?? '',
    },
    {
      key: 'department',
      header: 'Department',
      minWidth: 86,
      render: (r) => <span className="cell-nowrap">{r.department || '—'}</span>,
      searchValue: (r) => r.department ?? '',
      sortValue: (r) => r.department ?? '',
    },
    {
      key: 'role',
      header: 'Role',
      minWidth: 86,
      render: (r) => (
        <span className="cell-nowrap">{r.role === 'super_admin' ? 'Super Admin' : roleLabel(r.role)}</span>
      ),
      searchValue: (r) => roleLabel(r.role),
      sortValue: (r) => r.role,
    },
    {
      key: 'type',
      header: 'Employment Type',
      minWidth: 100,
      render: (r) => <span className="cell-nowrap">{r.employmentType ?? '—'}</span>,
      sortValue: (r) => r.employmentType ?? '',
    },
    {
      key: 'joined',
      header: 'Joining Date',
      minWidth: 92,
      render: (r) => <span className="cell-nowrap">{formatDate(r.joiningDate, 'MMM D, YYYY')}</span>,
      sortValue: (r) => r.joiningDate ?? '',
    },
    {
      key: 'status',
      header: 'Account Status',
      minWidth: 110,
      render: (r) => {
        if (r.accountStatus === 'active' && pendingInviteUids.has(r.uid)) {
          const inviteInfo = pendingInvites[r.uid];
          const sentLabel = inviteInfo?.sentAt ? formatDate(inviteInfo.sentAt, 'MMM D, YYYY') : null;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Badge tone="orange">Pending invite</Badge>
              {sentLabel && (
                <small
                  className="table-note cell-nowrap"
                  title="Invitation links are single-use and expire after the configured email validity window."
                >
                  Sent {sentLabel}
                </small>
              )}
            </div>
          );
        }
        return (
          <Badge tone={r.accountStatus === 'active' ? 'green' : 'grey'}>
            {r.accountStatus === 'active' ? 'Active' : 'Inactive'}
          </Badge>
        );
      },
      searchValue: (r) => (r.accountStatus === 'active' && pendingInviteUids.has(r.uid) ? 'invited' : r.accountStatus),
      sortValue: (r) => r.accountStatus,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      minWidth: 170,
      render: (r) => {
        const isEmployee = r.role === 'employee';
        const showRole = canManageAdmins && r.uid !== actorUid;
        const showDelete = canManageAdmins && r.uid !== actorUid && r.role !== 'super_admin';

        if (!isEmployee && !showRole && !showDelete) {
          return <span className="table-note cell-nowrap">Current account</span>;
        }

        return (
          <div className="emp-actions">
            {isEmployee && (
              <>
                <Link className="btn subtle table-action" to={`/admin/employees/${r.uid}`} title="View employee details">
                  <Eye size={13} aria-hidden="true" /> View
                </Link>
                <button
                  type="button"
                  className="btn subtle table-action"
                  onClick={() => setEditing(r)}
                  title="Edit employee details"
                >
                  <Pencil size={13} aria-hidden="true" /> Edit
                </button>
                {canManageAdmins && r.accountStatus === 'active' && pendingInviteUids.has(r.uid) && (
                  <button
                    type="button"
                    className="btn subtle table-action"
                    disabled={busyUid === r.uid}
                    onClick={() => void handleResendInvite(r)}
                    title="Resend invitation email (Super Admin only)"
                  >
                    <Send size={13} aria-hidden="true" /> Resend
                  </button>
                )}
                <button
                  type="button"
                  className="btn subtle table-action"
                  disabled={busyUid === r.uid}
                  onClick={() => void toggleStatus(r)}
                  title={r.accountStatus === 'active' ? 'Deactivate employee' : 'Activate employee'}
                >
                  {r.accountStatus === 'active' ? 'Deactivate' : 'Activate'}
                </button>
              </>
            )}
            {showRole && (
              <button
                type="button"
                className="btn subtle table-action"
                onClick={() => setRoleEditing(r)}
                title="Manage user role"
              >
                <ShieldCheck size={13} aria-hidden="true" /> Role
              </button>
            )}
            {showDelete && (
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
                aria-label={`Permanently delete ${r.name}`}
              >
                <Trash2 size={13} aria-hidden="true" /> Delete
              </button>
            )}
          </div>
        );
      },
    },
  ];

  const requestColumns: Column<WithId<RegistrationRequest>>[] = [
    { key: 'name', header: 'Employee Name', render: (r) => <span className="table-primary">{r.name}</span>, searchValue: (r) => r.name },
    {
      key: 'email',
      header: 'Email',
      render: (r) => (
        <span className="cell-ellipsis" title={r.email}>
          {r.email}
        </span>
      ),
      searchValue: (r) => r.email,
    },
    { key: 'created', header: 'Requested Date', render: (r) => <span className="cell-nowrap">{formatDateTime(r.createdAt)}</span> },
    {
      key: 'status',
      header: 'Invitation Status',
      render: () => <Badge tone="orange">Pending approval</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <button type="button" className="btn primary table-action" onClick={() => setForm({ mode: 'approve', request: r })}>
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
        description="Manage employee profiles, account access, employment details and workforce information."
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
          label="Total Employees"
          value={users.error ? '—' : String(stats.total)}
          note="Organization roster"
          tone="blue"
        />
        <StatCard
          icon={<UserCheck size={22} />}
          label="Active Employees"
          value={users.error ? '—' : String(stats.active)}
          note="Currently enabled"
          tone="green"
        />
        <StatCard
          icon={<Mail size={22} />}
          label="Pending Invitations"
          value={users.error || requests.error ? '—' : String(stats.pendingInvitations)}
          note="Awaiting onboarding or approval"
          tone="orange"
        />
        <StatCard
          icon={<UserX size={22} />}
          label="Inactive Employees"
          value={users.error ? '—' : String(stats.inactive)}
          note="Deactivated accounts"
          tone="danger"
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
        tableClassName="employees-table"
        searchPlaceholder="Search by employee name, ID or email..."
        searchTerm={searchTerm}
        onSearchChange={setSearchTerm}
        emptyTitle={hasActiveFilters ? 'No matching employees' : 'No employee profiles yet'}
        emptyText={
          hasActiveFilters
            ? 'No employee records match your active search or filters.'
            : 'Use Add Employee to create and invite your first team member.'
        }
        emptyAction={
          hasActiveFilters ? (
            <button type="button" className="btn subtle" onClick={clearAllFilters}>
              <RotateCcw size={14} aria-hidden="true" /> Clear filters
            </button>
          ) : undefined
        }
        toolbar={
          <div className="filters">
            {departments.length > 0 && (
              <label>
                Department
                <select
                  value={departmentFilter}
                  onChange={(e) => setDepartmentFilter(e.target.value)}
                  aria-label="Filter by department"
                >
                  <option value="">All</option>
                  {departments.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Role
              <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter by role">
                <option value="">All</option>
                <option value="employee">Employee</option>
                <option value="admin">Admin</option>
                <option value="super_admin">Super Admin</option>
              </select>
            </label>
            <label>
              Employment Type
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                aria-label="Filter by employment type"
              >
                <option value="">All</option>
                <option>Trainee</option>
                <option>Permanent</option>
              </select>
            </label>
            <label>
              Account Status
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                aria-label="Filter by account status"
              >
                <option value="">All</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="invited">Pending Invite</option>
              </select>
            </label>
            {hasActiveFilters && (
              <button
                type="button"
                className="btn ghost"
                style={{ height: 40, padding: '0 12px', fontSize: 13 }}
                onClick={clearAllFilters}
              >
                <RotateCcw size={14} aria-hidden="true" /> Clear filters
              </button>
            )}
          </div>
        }
      />

      <div className="section-head">
        <h2 className="section-title">Pending Access Requests</h2>
        {requests.data.length > 0 && <Badge tone="orange">{requests.data.length} pending</Badge>}
      </div>

      {requests.error ? (
        <section className="card table-card">
          <InlineError message={requests.error} onRetry={requests.retry} />
        </section>
      ) : requests.loading ? (
        <section className="card table-card">
          <SkeletonRows rows={2} />
        </section>
      ) : requests.data.length > 0 ? (
        <DataTable
          rows={requests.data}
          columns={requestColumns}
          rowKey={(r) => r.id}
          searchPlaceholder="Search pending requests..."
          emptyText="No pending access requests."
        />
      ) : (
        <section className="card">
          <EmptyState
            compact
            icon={<Inbox size={20} />}
            title="No pending access requests."
            text="All employee access requests will appear here."
          />
        </section>
      )}
    </>
  );
}
