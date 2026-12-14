import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { updateUserRole } from '@/services/supabase/admin.service';
import type { Role, UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';

/** Super Admin role & permission editor backed by the admin-provision Edge Function. */
export function RoleDialog({
  user,
  onClose,
}: {
  user: UserProfile;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [role, setRole] = useState<Role>(user.role);
  const [canManagePolicies, setCanManagePolicies] = useState(user.perms?.includes('policies') ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const perms = role === 'admin' && canManagePolicies ? ['policies'] : [];
      await updateUserRole(user.uid, role, perms);
      notify(`Updated role for ${user.name}.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not update role.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={`Role & permissions: ${user.name}`}
      description="Super Admin only. Server checks and audit logs apply immediately."
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save role'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <label>
          Role
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="employee">Employee</option>
            <option value="admin">Admin</option>
            <option value="super_admin">Super Admin</option>
          </select>
        </label>
        {role === 'admin' && (
          <label className="check-label">
            <input
              type="checkbox"
              checked={canManagePolicies}
              onChange={(e) => setCanManagePolicies(e.target.checked)}
            />
            Allow this admin to create & edit leave policies
          </label>
        )}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
