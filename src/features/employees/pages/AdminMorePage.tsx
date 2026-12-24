import { useCallback, useState, type FormEvent } from 'react';
import {
  Bell,
  CalendarHeart,
  Clock3,
  FileClock,
  FileText,
  KeyRound,
  LogOut,
  Settings2,
  ShieldCheck,
  UserCog,
  Wallet,
} from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { PageHeader } from '@/components/common/PageHeader';
import { BottomSheet, ListRow, PageHeader as MobilePageHeader, SignOutModal, StatusChip } from '@/components/mobile';
import { AppUpdateCard } from '@/components/pwa/AppUpdateCard';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { roleLabel } from '@/features/auth/roleHome';
import { useAppRefresh } from '@/hooks/useAppRefresh';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { clearHolidayYearCache, clearTamilCalendarCache } from '@/services/supabase/office-settings.service';
import { signOut, updatePassword } from '@/services/supabase/auth.service';
import { toErrorMessage } from '@/utils/errors';

const NOTIF_STORAGE_KEY = 'ta.mobileAdminNotifPrefs';

export default function AdminMorePage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const isSuperAdmin = useCan('manageAdmins');
  const canViewAuditLogs = useCan('viewAuditLogs');
  const { notify } = useToast();
  const { retry: retryConfig } = useOfficeConfig();
  const handleRefreshAdminMore = useCallback(() => {
    clearHolidayYearCache();
    clearTamilCalendarCache();
    invalidateCalendarCache('all');
    retryConfig();
  }, [retryConfig]);
  useAppRefresh(handleRefreshAdminMore);

  const [pwOpen, setPwOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<{ leaveAlerts: boolean; attendanceAlerts: boolean }>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(NOTIF_STORAGE_KEY) : null;
      if (raw) return JSON.parse(raw) as { leaveAlerts: boolean; attendanceAlerts: boolean };
    } catch {
      // Ignore malformed JSON
    }
    return { leaveAlerts: true, attendanceAlerts: true };
  });

  const savePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwError(null);
    if (newPassword.length < 8) {
      setPwError('Password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('Passwords do not match.');
      return;
    }
    setPwBusy(true);
    try {
      await updatePassword(newPassword, true);
      notify('Password updated.');
      setNewPassword('');
      setConfirmPassword('');
      setPwOpen(false);
    } catch (err) {
      setPwError(toErrorMessage(err, 'Could not update password.'));
    } finally {
      setPwBusy(false);
    }
  };

  const saveNotif = (next: { leaveAlerts: boolean; attendanceAlerts: boolean }) => {
    setNotifPrefs(next);
    try {
      window.localStorage?.setItem(NOTIF_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage error
    }
  };

  const sheets = (
    <>
      <BottomSheet
        open={pwOpen}
        title="Change password"
        subtitle="Minimum 8 characters."
        onClose={() => setPwOpen(false)}
        footer={
          <>
            <button type="button" className="m-pill-btn" onClick={() => setPwOpen(false)}>
              Cancel
            </button>
            <button type="submit" form="m-admin-pw-form" className="m-pill-btn primary" disabled={pwBusy}>
              {pwBusy ? 'Updating…' : 'Update password'}
            </button>
          </>
        }
      >
        <form id="m-admin-pw-form" className="m-stack" onSubmit={savePassword}>
          <label className="m-field">
            New password
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={8}
              required
              autoComplete="new-password"
            />
          </label>
          <label className="m-field">
            Confirm password
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
              autoComplete="new-password"
            />
          </label>
          {pwError && <Alert tone="error">{pwError}</Alert>}
        </form>
      </BottomSheet>

      <BottomSheet
        open={notifOpen}
        title="Notifications"
        subtitle="Admin workspace alerts on this device."
        onClose={() => setNotifOpen(false)}
        footer={
          <button type="button" className="m-pill-btn primary" onClick={() => setNotifOpen(false)}>
            Done
          </button>
        }
      >
        <div className="m-stack">
          <label className="m-toggle-row">
            <span>Pending leave request alerts</span>
            <input
              type="checkbox"
              checked={notifPrefs.leaveAlerts}
              onChange={(e) => saveNotif({ ...notifPrefs, leaveAlerts: e.target.checked })}
            />
          </label>
          <label className="m-toggle-row">
            <span>Late arrival alerts</span>
            <input
              type="checkbox"
              checked={notifPrefs.attendanceAlerts}
              onChange={(e) => saveNotif({ ...notifPrefs, attendanceAlerts: e.target.checked })}
            />
          </label>
        </div>
      </BottomSheet>
    </>
  );

  if (isMobile) {
    const chipLabel = profile?.role === 'super_admin' ? 'Super Admin' : 'Admin';
    return (
      <div className="m-stack">
        <MobilePageHeader title="More" />

        {profile && (
          <div className="m-card" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <Avatar name={profile.name} size={48} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{profile.name}</div>
              <div style={{ fontSize: 12, color: 'var(--ta-m-muted)', marginBottom: 6 }}>{profile.email}</div>
              <StatusChip label={chipLabel} />
            </div>
          </div>
        )}

        <div className="m-section-label">MANAGE</div>
        <div className="m-list-card">
          <ListRow leading={<FileText size={18} aria-hidden="true" />} title="Reports" to="/admin/reports" showChevron />
          <ListRow
            leading={<Wallet size={18} aria-hidden="true" />}
            title="Salary list"
            subtitle="View only"
            to="/admin/salaries"
            showChevron
          />
          <ListRow
            leading={<ShieldCheck size={18} aria-hidden="true" />}
            title="Leave policies"
            to="/admin/leave-policies"
            showChevron
          />
          <ListRow
            leading={<Clock3 size={18} aria-hidden="true" />}
            title="Shifts"
            to="/admin/office-settings"
            showChevron
          />
          <ListRow
            leading={<CalendarHeart size={18} aria-hidden="true" />}
            title="Holidays"
            to="/admin/holidays"
            showChevron
          />
          <ListRow
            leading={<Settings2 size={18} aria-hidden="true" />}
            title="Office settings"
            to="/admin/office-settings"
            showChevron
          />
          <ListRow
            leading={<ShieldCheck size={18} aria-hidden="true" />}
            title="Leave policy rules"
            subtitle="Sandwich & late penalty"
            to="/admin/settings/leave-policy"
            showChevron
          />
        </div>

        {(isSuperAdmin || canViewAuditLogs) && (
          <>
            <div className="m-section-label">SUPER ADMIN</div>
            <div className="m-list-card">
              {isSuperAdmin && (
                <ListRow
                  leading={<UserCog size={18} aria-hidden="true" />}
                  title="Roles & access"
                  to="/admin/roles"
                  showChevron
                />
              )}
              {canViewAuditLogs && (
                <ListRow
                  leading={<FileClock size={18} aria-hidden="true" />}
                  title="Audit logs"
                  to="/admin/audit-logs"
                  showChevron
                />
              )}
            </div>
          </>
        )}

        <div className="m-section-label">ACCOUNT</div>
        <div className="m-list-card">
          <ListRow
            leading={<KeyRound size={18} aria-hidden="true" />}
            title="Change password"
            onClick={() => setPwOpen(true)}
            showChevron
          />
          <ListRow
            leading={<Bell size={18} aria-hidden="true" />}
            title="Notifications"
            onClick={() => setNotifOpen(true)}
            showChevron
          />
        </div>

        <AppUpdateCard />

        <button type="button" className="m-pill-btn dark" onClick={() => setSignOutOpen(true)}>
          <LogOut size={16} aria-hidden="true" />
          <span>Sign out</span>
        </button>

        <SignOutModal open={signOutOpen} onClose={() => setSignOutOpen(false)} />
        {sheets}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE"
        title="More"
        description={profile ? `${profile.name} · ${roleLabel(profile.role)}` : 'Workspace options'}
      />
      <Card title="Manage">
        <div className="activity-list">
          <ListRow title="Reports" to="/admin/reports" showChevron />
          <ListRow title="Salary list (view only)" to="/admin/salaries" showChevron />
          <ListRow title="Leave policies" to="/admin/leave-policies" showChevron />
          <ListRow title="Shifts & office settings" to="/admin/office-settings" showChevron />
          <ListRow title="Holidays" to="/admin/holidays" showChevron />
          {isSuperAdmin && <ListRow title="Roles & access" to="/admin/roles" showChevron />}
          {canViewAuditLogs && <ListRow title="Audit logs" to="/admin/audit-logs" showChevron />}
        </div>
        <div className="action-row" style={{ marginTop: 14 }}>
          <button type="button" className="btn ghost" onClick={() => setPwOpen(true)}>
            Change password
          </button>
          <button type="button" className="btn ghost" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </Card>
      {sheets}
    </>
  );
}
