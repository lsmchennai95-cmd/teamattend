import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useLeaveTypes } from '@/features/leave/hooks/useLeave';
import { saveLeaveType } from '@/services/supabase/leave.service';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveTypeOption } from '@/types';
import { toErrorMessage } from '@/utils/errors';

type Row = WithId<LeaveTypeOption>;

/** Leave type catalog (Annual, Sick, Unpaid, etc.) managed by admins with policy permission. */
export function LeaveTypesSection({ canEdit }: { canEdit: boolean }) {
  const leaveTypes = useLeaveTypes();
  const { notify } = useToast();
  const [editing, setEditing] = useState<Partial<LeaveTypeOption> | null>(null);
  const [busy, setBusy] = useState(false);

  const toggle = async (row: Row) => {
    setBusy(true);
    try {
      await saveLeaveType({
        id: row.id,
        code: row.code,
        name: row.name,
        description: row.description,
        countsTowardBalance: row.countsTowardBalance,
        allowHalfDay: row.allowHalfDay,
        isActive: !row.isActive,
      });
      notify(`${row.name} is now ${row.isActive ? 'inactive' : 'active'}.`);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not update leave type.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<Row>[] = [
    { key: 'code', header: 'Code', render: (r) => <code>{r.code}</code>, searchValue: (r) => r.code },
    { key: 'name', header: 'Name', render: (r) => r.name, searchValue: (r) => r.name },
    { key: 'paid', header: 'Paid', render: (r) => (r.countsTowardBalance ? 'Paid' : 'Unpaid') },
    { key: 'half', header: 'Half-day', render: (r) => (r.allowHalfDay ? 'Allowed' : 'No') },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <Badge tone={r.isActive ? 'green' : 'grey'}>{r.isActive ? 'active' : 'inactive'}</Badge>,
    },
    {
      key: 'actions',
      header: '',
      render: (r) =>
        canEdit ? (
          <div className="action-row">
            <button className="btn subtle table-action" onClick={() => setEditing(r)}>
              Edit
            </button>
            <button className="btn subtle table-action" disabled={busy} onClick={() => void toggle(r)}>
              {r.isActive ? 'Deactivate' : 'Activate'}
            </button>
          </div>
        ) : null,
    },
  ];

  return (
    <>
      <div className="section-bar" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 28, marginBottom: 12 }}>
        <h2 className="section-title" style={{ margin: 0 }}>Leave types</h2>
        {canEdit && (
          <button
            className="btn ghost"
            onClick={() =>
              setEditing({
                code: '',
                name: '',
                description: '',
                countsTowardBalance: true,
                allowHalfDay: true,
                isActive: true,
              })
            }
          >
            <Plus size={15} /> Add leave type
          </button>
        )}
      </div>
      <DataTable
        rows={leaveTypes.data}
        columns={columns}
        rowKey={(r) => r.id}
        loading={leaveTypes.loading}
        error={leaveTypes.error}
        onRetry={leaveTypes.retry}
        emptyText="No leave types configured yet."
      />
      {editing && <LeaveTypeEditor initial={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function LeaveTypeEditor({
  initial,
  onClose,
}: {
  initial: Partial<LeaveTypeOption>;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [code, setCode] = useState(initial.code ?? '');
  const [name, setName] = useState(initial.name ?? '');
  const [description, setDescription] = useState(initial.description ?? '');
  const [countsTowardBalance, setCountsTowardBalance] = useState(initial.countsTowardBalance ?? true);
  const [allowHalfDay, setAllowHalfDay] = useState(initial.allowHalfDay ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveLeaveType({
        id: initial.id,
        code: code.trim().toLowerCase(),
        name: name.trim(),
        description: description.trim(),
        countsTowardBalance,
        allowHalfDay,
        isActive: initial.isActive ?? true,
      });
      notify(initial.id ? `Updated ${name.trim()}.` : `Created leave type ${name.trim()}.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not save leave type.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={initial.id ? `Edit leave type: ${initial.name}` : 'Add leave type'}
      description="Leave types categorize employee leave requests (e.g. Annual, Sick, Unpaid)."
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !code.trim() || !name.trim()} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save leave type'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Code
            <input value={code} onChange={(e) => setCode(e.target.value)} disabled={Boolean(initial.id)} placeholder="sick" />
          </label>
          <label>
            Display name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Sick Leave" />
          </label>
        </div>
        <label>
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional description" />
        </label>
        <div className="form-two">
          <label className="check-label">
            <input
              type="checkbox"
              checked={countsTowardBalance}
              onChange={(e) => setCountsTowardBalance(e.target.checked)}
            />
            Paid leave (deducts from balance)
          </label>
          <label className="check-label">
            <input type="checkbox" checked={allowHalfDay} onChange={(e) => setAllowHalfDay(e.target.checked)} />
            Allow half-day requests
          </label>
        </div>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
