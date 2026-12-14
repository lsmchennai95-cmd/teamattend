import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { useCan } from '@/features/auth/hooks/useCan';
import { roleLabel } from '@/features/auth/roleHome';
import type { WithId } from '@/services/supabase/realtime';
import type { RegistrationRequest, UserProfile } from '@/types';
import { formatDate, formatDateTime } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { EditEmployeeDialog } from '../components/EditEmployeeDialog';
import { EmployeeForm } from '../components/EmployeeForm';
import { RoleDialog } from '../components/RoleDialog';
import { usePendingRequests, useUsers } from '../hooks/useEmployees';
import { approveRegistrationRequest, createEmployee, setEmployeeStatus } from '@/services/supabase/employees.service';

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
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');

  const rows = useMemo(
    () =>
      users.data
        .filter((u) => (!type || u.employmentType === type) && (!status || u.accountStatus === status))
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    [users.data, type, status],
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

  const employeeColumns: Column<WithId<UserProfile>>[] = [
    { key: 'employeeId', header: 'Employee ID', render: (r) => r.employeeId, searchValue: (r) => r.employeeId ?? '' },
    {
      key: 'name',
      header: 'Name',
      render: (r) =>
        r.role === 'employee' ? (
          <Link className="link-button" to={`/admin/employees/${r.uid}`}>
            {r.name}
          </Link>
        ) : (
          r.name
        ),
      searchValue: (r) => r.name ?? '',
    },
    { key: 'email', header: 'Email', render: (r) => r.email, searchValue: (r) => r.email ?? '' },
    { key: 'role', header: 'Role', render: (r) => roleLabel(r.role), searchValue: (r) => r.role },
    { key: 'type', header: 'Employment', render: (r) => r.employmentType ?? '—' },
    { key: 'joined', header: 'Joined', render: (r) => formatDate(r.joiningDate, 'MMM D, YYYY') },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <Badge tone={r.accountStatus === 'active' ? 'green' : 'grey'}>{r.accountStatus}</Badge>,
      searchValue: (r) => r.accountStatus,
    },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="action-row">
          {r.role === 'employee' && (
            <>
              <button className="btn subtle table-action" onClick={() => setEditing(r)}>
                Edit
              </button>
              <button
                className="btn subtle table-action"
                disabled={busyUid === r.uid}
                onClick={() => void toggleStatus(r)}
              >
                {r.accountStatus === 'active' ? 'Deactivate' : 'Activate'}
              </button>
            </>
          )}
          {canManageAdmins && r.uid !== actorUid && (
            <button className="btn subtle table-action" onClick={() => setRoleEditing(r)}>
              Role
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
      header: '',
      render: (r) => (
        <button className="btn subtle table-action" onClick={() => setForm({ mode: 'approve', request: r })}>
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
      notify(`Employee created. ${input.email} has been emailed a link to set their password.`);
    }
    setForm(null);
  };

  return (
    <>
      <PageHeader
        eyebrow="TEAM MANAGEMENT"
        title="Employees"
        description="Employee profiles and pending access requests. Open a name for attendance, leave and summaries."
        actions={
          <button className="btn primary" onClick={() => setForm({ mode: 'create' })}>
            <Plus size={16} /> Add employee
          </button>
        }
      />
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
      <DataTable
        rows={rows}
        columns={employeeColumns}
        rowKey={(r) => r.id}
        loading={users.loading}
        error={users.error}
        onRetry={users.retry}
        emptyText={
          type || status
            ? 'No profiles match these filters.'
            : 'No employee profiles yet. Use Add employee to create the first one.'
        }
        toolbar={
          <div className="filters">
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
