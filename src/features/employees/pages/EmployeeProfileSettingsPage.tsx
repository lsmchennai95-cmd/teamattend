import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Bell, ChevronRight, KeyRound, LogOut, Sparkles } from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { Alert } from '@/components/feedback/Alert';
import { PageHeader } from '@/components/common/PageHeader';
import { BottomSheet, ListRow, PageHeader as MobilePageHeader, SignOutModal, StatusChip } from '@/components/mobile';
import { AppUpdateCard } from '@/components/pwa/AppUpdateCard';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { roleLabel } from '@/features/auth/roleHome';
import { useCompanyLeavePolicy } from '@/features/policies/hooks/useCompanyLeavePolicy';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useAppRefresh } from '@/hooks/useAppRefresh';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { clearHolidayYearCache, clearTamilCalendarCache } from '@/services/supabase/office-settings.service';
import { signOut, updatePassword } from '@/services/supabase/auth.service';
import { formatShortDisplayDate, tenure } from '@/lib/traineeLeave';
import { toErrorMessage } from '@/utils/errors';

const NOTIF_STORAGE_KEY = 'ta.mobileNotifPrefs';

export default function EmployeeProfileSettingsPage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const { config, retry: retryConfig } = useOfficeConfig();
  const today = useOfficeToday();
  const { notify } = useToast();
  const policy = useEmployeePolicy(profile, today.slice(0, 7));
  const companyPolicy = useCompanyLeavePolicy(today);
  const policyRetry = policy.retry;
  const handleRefreshProfile = useCallback(() => {
    clearHolidayYearCache();
    clearTamilCalendarCache();
    invalidateCalendarCache('all');
    retryConfig();
    policyRetry();
  }, [retryConfig, policyRetry]);
  useAppRefresh(handleRefreshProfile);

  const [pwOpen, setPwOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<{ clockReminder: boolean; leaveUpdates: boolean }>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(NOTIF_STORAGE_KEY) : null;
      if (raw) return JSON.parse(raw) as { clockReminder: boolean; leaveUpdates: boolean };
    } catch {
      // Ignore invalid JSON
    }
    return { clockReminder: true, leaveUpdates: true };
  });

  const cp = companyPolicy.policy;
  const shiftSummary = useMemo(() => {
    const mon = config.schedule[1];
    const sat = config.schedule[6];
    const monTxt = mon?.working ? `Mon–Fri ${mon.start}–${mon.end}` : 'Mon–Fri off';
    const satTxt = sat?.working ? `Sat ${cp.settings.saturday.start}–${cp.settings.saturday.end}` : 'Sat off';
    return `${monTxt} · ${satTxt} (${config.timezone})`;
  }, [config, cp.settings.saturday.start, cp.settings.saturday.end]);

  const ten = useMemo(() => tenure(profile?.joiningDate, today), [profile?.joiningDate, today]);

  const companyRuleText = useMemo(() => {
    const sun = cp.settings.sunday_sandwich;
    const triggers = [
      sun.saturday_leave ? 'Sat' : null,
      sun.monday_full ? 'Mon full' : null,
      sun.monday_first_half ? 'Mon AM' : null,
      sun.monday_second_half ? 'Mon PM' : null,
    ].filter(Boolean);
    const satTxt = `Sat ${cp.settings.saturday.full_day_leave_counts_as}d (${cp.settings.saturday.allow_half_day ? 'half-day on' : 'full day only'})`;
    const sunTxt = sun.enabled ? `Sunday sandwich (${triggers.join(' / ') || 'active'})` : 'Sunday sandwich off';
    return `v${cp.versionLabel} · ${satTxt} · ${sunTxt}`;
  }, [cp]);

  if (!profile) return <Navigate to="/employee/dashboard" replace />;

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

  const saveNotif = (next: { clockReminder: boolean; leaveUpdates: boolean }) => {
    setNotifPrefs(next);
    try {
      window.localStorage?.setItem(NOTIF_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage error
    }
  };

  const policySummary = policy.resolved
    ? `${policy.resolved.policy.name} (${policy.resolved.version.monthlyLeaveCredit}d/mo)`
    : policy.loading
      ? 'Loading…'
      : 'No policy assigned';

  const infoRows = [
    { label: 'Department', value: profile.department || '—' },
    { label: 'Type', value: profile.employmentType },
    { label: 'Shift', value: shiftSummary },
    { label: 'Leave policy', value: policySummary },
    { label: 'Company rules', value: companyRuleText },
  ];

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
            <button type="submit" form="m-change-pw-form" className="m-pill-btn primary" disabled={pwBusy}>
              {pwBusy ? 'Updating…' : 'Update password'}
            </button>
          </>
        }
      >
        <form id="m-change-pw-form" className="m-stack" onSubmit={savePassword}>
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
        subtitle="Manage your in-app preferences on this device."
        onClose={() => setNotifOpen(false)}
        footer={
          <button type="button" className="m-pill-btn primary" onClick={() => setNotifOpen(false)}>
            Done
          </button>
        }
      >
        <div className="m-stack">
          <label className="m-toggle-row">
            <span>Shift clock-in reminders</span>
            <input
              type="checkbox"
              checked={notifPrefs.clockReminder}
              onChange={(e) => saveNotif({ ...notifPrefs, clockReminder: e.target.checked })}
            />
          </label>
          <label className="m-toggle-row">
            <span>Leave approval updates</span>
            <input
              type="checkbox"
              checked={notifPrefs.leaveUpdates}
              onChange={(e) => saveNotif({ ...notifPrefs, leaveUpdates: e.target.checked })}
            />
          </label>
        </div>
      </BottomSheet>
    </>
  );

  if (isMobile) {
    const joinedLabel = ten.joinedDate ? formatShortDisplayDate(ten.joinedDate) : '—';
    const nextMonthLabel = ten.nextAnniversaryDate ? formatShortDisplayDate(ten.nextAnniversaryDate) : '—';
    const daysLeftLabel =
      ten.daysLeftToNextMonth !== null
        ? `${ten.daysLeftToNextMonth} ${ten.daysLeftToNextMonth === 1 ? 'day' : 'days'}`
        : '—';

    return (
      <div className="m-stack">
        <MobilePageHeader title="Profile" />

        <div className="m-card ta-profile-head-card">
          <Avatar name={profile.name} size={54} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="ta-profile-head-name">{profile.name}</div>
            <div className="ta-profile-head-meta">
              {profile.employeeId || 'Employee'} · {profile.email}
            </div>
            <div className="ta-profile-head-chips">
              <StatusChip label={roleLabel(profile.role)} tone="indigo" />
              <StatusChip label={profile.employmentType} tone="green" />
            </div>
          </div>
        </div>

        <Link
          to="/employee/experience"
          className="ta-exp-card-link"
          aria-label={`Experience with us: ${ten.formatted}. Tap for step-by-step calculation.`}
          data-testid="profile-experience-card"
        >
          <div className="ta-exp-hero">
            <div className="ta-exp-hero-top">
              <div className="ta-exp-hero-kicker">
                <Sparkles size={15} aria-hidden="true" />
                <span>Experience with us</span>
              </div>
              <span className="ta-exp-hero-more" aria-hidden="true">
                <span>Steps</span>
                <ChevronRight size={15} />
              </span>
            </div>
            <div className="ta-exp-hero-value">{ten.formatted}</div>
            {ten.kind === 'active' && (
              <div className="ta-exp-hero-sub">
                {ten.totalDays} {ten.totalDays === 1 ? 'day' : 'days'} in total
              </div>
            )}

            <div className="ta-exp-hero-tiles">
              <div className="ta-exp-hero-tile">
                <span>Joined</span>
                <strong>{joinedLabel}</strong>
              </div>
              <div className="ta-exp-hero-tile">
                <span>Next month</span>
                <strong>{nextMonthLabel}</strong>
              </div>
              <div className="ta-exp-hero-tile">
                <span>Days left</span>
                <strong>{daysLeftLabel}</strong>
              </div>
            </div>
          </div>
        </Link>

        <div className="m-section-label">Employment</div>
        <div className="m-list-card">
          {infoRows.map((row) => (
            <ListRow key={row.label} title={row.label} subtitle={row.value} />
          ))}
        </div>

        <div className="m-section-label">Account</div>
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
        eyebrow="ACCOUNT"
        title={profile.name}
        description={`${roleLabel(profile.role)} · ${profile.employeeId}`}
      />
      <Card title="Experience with us">
        <div className="kv-list">
          <div className="kv-row">
            <dt>Tenure</dt>
            <dd>
              <strong>{ten.formatted}</strong>
              {ten.kind === 'active' ? ` (${ten.totalDays} days in total)` : ''}
            </dd>
          </div>
          <div className="kv-row">
            <dt>Joined</dt>
            <dd>{ten.joinedDate ? formatShortDisplayDate(ten.joinedDate) : '—'}</dd>
          </div>
          <div className="kv-row">
            <dt>Next month anniversary</dt>
            <dd>
              {ten.nextAnniversaryDate ? formatShortDisplayDate(ten.nextAnniversaryDate) : '—'}
              {ten.daysLeftToNextMonth !== null ? ` (${ten.daysLeftToNextMonth} days left)` : ''}
            </dd>
          </div>
        </div>
        <div className="action-row" style={{ marginTop: 12 }}>
          <Link to="/employee/experience" className="btn ghost">
            View step-by-step calculation
          </Link>
        </div>
      </Card>
      <Card title="Profile details">
        <dl className="kv-list">
          {infoRows.map((row) => (
            <div className="kv-row" key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
        <div className="action-row" style={{ marginTop: 14 }}>
          <button type="button" className="btn ghost" onClick={() => setPwOpen(true)}>
            Change password
          </button>
          <button type="button" className="btn ghost" onClick={() => setNotifOpen(true)}>
            Notifications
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
