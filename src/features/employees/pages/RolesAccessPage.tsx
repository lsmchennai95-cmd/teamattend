import { useMemo, useState } from 'react';
import { Lock, Search, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { BottomSheet, ListRow, PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { useUsers } from '@/features/employees/hooks/useEmployees';
import { useIsMobile } from '@/hooks/useIsMobile';
import { updateUserRole } from '@/services/supabase/admin.service';
import type { Role, UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';

const ROLE_OPTIONS: Array<{ value: Role; label: string; desc: string }> = [
  { value: 'super_admin', label: 'Super Admin', desc: 'Full workspace control, roles & audit logs.' },
  { value: 'admin', label: 'Admin', desc: 'Manage attendance, leave & assigned admin areas.' },
  { value: 'employee', label: 'Employee', desc: 'Clock in/out, leave requests & personal summary.' },
];

function roleChipLabel(role: Role): string {
  return role === 'super_admin' ? 'Super Admin' : role === 'admin' ? 'Admin' : 'Employee';
}

export default function RolesAccessPage() {
  const isMobile = useIsMobile();
  const { user } = useSession();
  const { notify } = useToast();
  const users = useUsers();

  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<UserProfile | null>(null);
  const [selectedRole, setSelectedRole] = useState<Role>('employee');
  const [canManagePolicies, setCanManagePolicies] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const activeSuperAdminCount = useMemo(
    () => users.data.filter((u) => u.role === 'super_admin' && u.accountStatus === 'active').length,
    [users.data],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.data
      .filter((u) => {
        if (!q) return true;
        return (
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          (u.employeeId ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [users.data, search]);

  const openEditor = (target: UserProfile) => {
    if (target.uid === user?.id) return;
    setEditing(target);
    setSelectedRole(target.role);
    setCanManagePolicies(Boolean(target.perms?.includes('policies')));
    setSaveError(null);
  };

  const isLastSuperAdminDemotion =
    editing !== null &&
    editing.role === 'super_admin' &&
    editing.accountStatus === 'active' &&
    selectedRole !== 'super_admin' &&
    activeSuperAdminCount <= 1;

  const saveRole = async () => {
    if (!editing) return;
    if (editing.uid === user?.id) {
      setSaveError('You cannot change your own role.');
      return;
    }
    if (isLastSuperAdminDemotion) {
      setSaveError('Cannot remove the last active Super Admin.');
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const perms = selectedRole === 'admin' && canManagePolicies ? ['policies'] : [];
      await updateUserRole(editing.uid, selectedRole, perms);
      notify(`Updated role for ${editing.name} to ${roleChipLabel(selectedRole)}.`);
      setEditing(null);
      users.retry();
    } catch (e) {
      setSaveError(toErrorMessage(e, 'Could not update role.'));
    } finally {
      setBusy(false);
    }
  };

  const roleSheet = (
    <BottomSheet
      open={Boolean(editing)}
      title={editing ? `Change role · ${editing.name}` : 'Change role'}
      subtitle="Updates user_roles and records an audit log entry."
      onClose={() => !busy && setEditing(null)}
      footer={
        <>
          <button type="button" className="m-pill-btn" disabled={busy} onClick={() => setEditing(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="m-pill-btn primary"
            disabled={busy || isLastSuperAdminDemotion}
            onClick={() => void saveRole()}
          >
            {busy ? 'Saving…' : 'Save role'}
          </button>
        </>
      }
    >
      <div className="m-stack">
        {ROLE_OPTIONS.map((opt) => (
          <label
            key={opt.value}
            className={`m-radio-row ${selectedRole === opt.value ? 'is-selected' : ''}`.trim()}
          >
            <div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{opt.label}</div>
              <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{opt.desc}</div>
            </div>
            <input
              type="radio"
              name="ta-role-select"
              value={opt.value}
              checked={selectedRole === opt.value}
              onChange={() => {
                setSelectedRole(opt.value);
                setSaveError(null);
              }}
            />
          </label>
        ))}

        {selectedRole === 'admin' && (
          <div className="m-stack">
            <div className="m-section-label">Admin permissions</div>
            <label className="m-toggle-row">
              <span>Attendance &amp; Leave management</span>
              <input type="checkbox" checked readOnly disabled />
            </label>
            <label className="m-toggle-row">
              <span>Create &amp; edit leave policies</span>
              <input
                type="checkbox"
                checked={canManagePolicies}
                onChange={(e) => setCanManagePolicies(e.target.checked)}
              />
            </label>
          </div>
        )}

        {isLastSuperAdminDemotion && (
          <Alert tone="error">Cannot remove the last active Super Admin.</Alert>
        )}
        {saveError && !isLastSuperAdminDemotion && <Alert tone="error">{saveError}</Alert>}
      </div>
    </BottomSheet>
  );

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader backTo="/admin/more" backLabel="Back to More" title="Roles & access" />

        <div className="m-info-banner">
          <ShieldCheck size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
          <span>Only a Super Admin can change roles. You cannot change your own role.</span>
        </div>

        <div className="m-search-wrap">
          <Search size={16} className="m-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="m-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search people by name, ID or email"
            aria-label="Search roles"
          />
        </div>

        {users.error && <InlineError message={users.error} onRetry={users.retry} />}

        {users.loading ? (
          <div className="m-card">
            <SkeletonRows rows={4} />
          </div>
        ) : filtered.length === 0 ? (
          <div className="m-card">
            <EmptyState text="No matching people found." />
          </div>
        ) : (
          <div className="m-list">
            {filtered.map((person) => {
              const isSelf = person.uid === user?.id;
              return (
                <div key={person.uid} className="m-card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <Avatar name={person.name} size={40} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {person.name}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ta-m-muted)', marginBottom: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {person.employeeId || person.email}
                    </div>
                    <StatusChip label={roleChipLabel(person.role)} />
                  </div>
                  {isSelf ? (
                    <span className="m-chip tone-grey">
                      <Lock size={12} aria-hidden="true" />
                      <span>Locked</span>
                    </span>
                  ) : (
                    <button type="button" className="m-pill-btn" onClick={() => openEditor(person)}>
                      Change
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {roleSheet}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="SUPER ADMIN"
        title="Roles & access"
        description="Only a Super Admin can change roles. You cannot change your own role."
      />
      <Card title="Directory roles">
        {users.error && <InlineError message={users.error} onRetry={users.retry} />}
        {users.loading ? (
          <SkeletonRows rows={4} />
        ) : (
          <div className="m-list">
            {filtered.map((person) => {
              const isSelf = person.uid === user?.id;
              return (
                <ListRow
                  key={person.uid}
                  leading={<Avatar name={person.name} size={38} />}
                  title={person.name}
                  subtitle={`${person.employeeId || '—'} · ${person.email}`}
                  trailing={
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <StatusChip label={roleChipLabel(person.role)} />
                      {isSelf ? (
                        <span className="m-chip tone-grey">Locked</span>
                      ) : (
                        <button type="button" className="btn subtle table-action" onClick={() => openEditor(person)}>
                          Change
                        </button>
                      )}
                    </div>
                  }
                />
              );
            })}
          </div>
        )}
      </Card>
      {roleSheet}
    </>
  );
}
