import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlarmClock,
  Bell,
  CalendarCheck2,
  Camera,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Download,
  FileBarChart2,
  FileText,
  KeyRound,
  Leaf,
  LogOut,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/common/PageHeader';
import { Alert } from '@/components/feedback/Alert';
import { InlineError } from '@/components/feedback/InlineError';
import { BottomSheet, ConfirmModal, ListRow, SignOutModal, StatusChip } from '@/components/mobile';
import { AppUpdateCard } from '@/components/pwa/AppUpdateCard';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/contexts/toastContext';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { invalidateCalendarCache } from '@/features/attendance/utils/calendarCacheBus';
import { computeMonthlyAttendanceSummary } from '@/features/attendance/utils/mobileCalendarMap';
import { useSession } from '@/features/auth/hooks/useSession';
import { roleLabel } from '@/features/auth/roleHome';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useCompanyLeavePolicy } from '@/features/policies/hooks/useCompanyLeavePolicy';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useAppRefresh } from '@/hooks/useAppRefresh';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import { monthFirst, monthLast, monthOfKey } from '@/lib/time';
import { tenure } from '@/lib/traineeLeave';
import { profilePhotoService } from '@/services/profile/profilePhoto.service';
import { signOut, updatePassword } from '@/services/supabase/auth.service';
import { clearHolidayYearCache, clearTamilCalendarCache } from '@/services/supabase/office-settings.service';
import { toErrorMessage } from '@/utils/errors';
import { ProfileDocumentsSheet } from '../components/profile/ProfileDocumentsSheet';
import { ProfileInstallSheet } from '../components/profile/ProfileInstallSheet';
import { ProfilePhotoCropSheet } from '../components/profile/ProfilePhotoCropSheet';
import { ProfilePhotoOptionsSheet } from '../components/profile/ProfilePhotoOptionsSheet';
import { ProfileReportSheet } from '../components/profile/ProfileReportSheet';
import {
  buildCompanyRulesItems,
  buildRecentActivity,
  buildWorkWeekDays,
  computeJourneyProgress,
  formatFreeLates,
  formatHeroShiftRange,
  formatMonthLabel,
  PROFILE_TABS,
  resolveNextProfileTab,
  type ProfileTabId,
} from '../utils/profileViewModel';

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  if (Object.is(clean, -0)) return '0';
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function EmployeeProfileSettingsPage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const {
    config,
    holidays,
    holidayRows,
    loading: configLoading,
    error: configError,
    retry: retryConfig,
  } = useOfficeConfig();
  const today = useOfficeToday();
  const currentMonth = monthOfKey(today);
  const first = monthFirst(currentMonth);
  const last = monthLast(currentMonth);
  const { notify } = useToast();

  const policy = useEmployeePolicy(profile, currentMonth);
  const companyPolicy = useCompanyLeavePolicy(today);
  const balance = useLeaveBalance(profile);
  const monthAttendance = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const install = usePwaInstall();

  // Remembers the active tab in memory only (default: Overview).
  const [activeTab, setActiveTab] = useState<ProfileTabId>('overview');
  const tabRefs = useRef<Partial<Record<ProfileTabId, HTMLButtonElement | null>>>({});

  // Photo state (strictly in memory via profilePhotoService stub — never persisted to localStorage).
  const employeeKey = profile?.uid ?? '';
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoBlob, setPhotoBlob] = useState<Blob | null>(null);
  const [photoOptionsOpen, setPhotoOptionsOpen] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [undoToast, setUndoToast] = useState<{ prevBlob: Blob | null } | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  const [reportOpen, setReportOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [installSheetOpen, setInstallSheetOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [notifInfoOpen, setNotifInfoOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  // Read current session photo URL from the service abstraction.
  useEffect(() => {
    let active = true;
    if (!employeeKey) return undefined;
    void profilePhotoService.getUrl(employeeKey).then((url) => {
      if (active) setPhotoUrl(url);
    });
    return () => {
      active = false;
    };
  }, [employeeKey]);

  // Clean up transient crop source object URL when replaced or unmounted (never keep original).
  const revokeCropSource = useCallback((url: string | null) => {
    if (url && url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  const policyRetry = policy.retry;
  const balanceRetry = balance.retry;
  const attendanceRetry = monthAttendance.retry;
  const leaveRetry = leave.retry;
  const handleRefreshProfile = useCallback(() => {
    clearHolidayYearCache();
    clearTamilCalendarCache();
    invalidateCalendarCache('all');
    retryConfig();
    policyRetry();
    balanceRetry();
    attendanceRetry();
    leaveRetry();
  }, [retryConfig, policyRetry, balanceRetry, attendanceRetry, leaveRetry]);
  useAppRefresh(handleRefreshProfile);

  const cp = companyPolicy.policy;
  const ten = useMemo(() => tenure(profile?.joiningDate, today), [profile?.joiningDate, today]);
  const journey = useMemo(() => computeJourneyProgress(ten), [ten]);

  const earnedBalance =
    balance.balance?.earned ??
    (balance.balance ? balance.balance.balance + balance.balance.used : null);

  const monthSummary = useMemo(
    () =>
      computeMonthlyAttendanceSummary({
        month: currentMonth,
        today,
        joiningDate: profile?.joiningDate,
        attendanceRows: monthAttendance.data,
        leaveRows: leave.data,
        allLeaveRows: balance.leaveRequests,
        derivedDays: balance.derivedDays,
        earnedBalance,
        nonCountingLeaveTypeIds: balance.nonCountingLeaveTypeIds,
        holidayRows,
        holidaysMap: holidays,
        config,
      }),
    [
      currentMonth,
      today,
      profile?.joiningDate,
      monthAttendance.data,
      leave.data,
      balance.leaveRequests,
      balance.derivedDays,
      earnedBalance,
      balance.nonCountingLeaveTypeIds,
      holidayRows,
      holidays,
      config,
    ],
  );

  const freeAllowance =
    policy.resolved?.version.allowedLateCount ??
    Math.max(0, cp.settings.late_penalty.starts_at - 1);
  const freeLates = useMemo(
    () => formatFreeLates(monthSummary.summary.late, freeAllowance),
    [monthSummary.summary.late, freeAllowance],
  );

  const recentActivity = useMemo(
    () =>
      buildRecentActivity({
        attendanceRows: monthAttendance.data,
        leaveRows: leave.data,
        limit: 3,
      }),
    [monthAttendance.data, leave.data],
  );

  const workWeekDays = useMemo(
    () =>
      buildWorkWeekDays({
        config,
        saturdayStart: cp.settings.saturday.start,
        saturdayEnd: cp.settings.saturday.end,
        today,
      }),
    [config, cp.settings.saturday.start, cp.settings.saturday.end, today],
  );

  const heroShiftLabel = useMemo(
    () =>
      formatHeroShiftRange({
        config,
        saturdayStart: cp.settings.saturday.start,
        saturdayEnd: cp.settings.saturday.end,
        today,
      }),
    [config, cp.settings.saturday.start, cp.settings.saturday.end, today],
  );

  const companyRules = useMemo(
    () => buildCompanyRulesItems(cp.settings, cp.versionLabel),
    [cp.settings, cp.versionLabel],
  );

  if (!profile) return <Navigate to="/employee/dashboard" replace />;

  const isTrainee = profile.employmentType === 'Trainee';
  const typeChipLabel = isTrainee ? 'Trainee' : 'Employee';
  const deptOrTitle = profile.department?.trim() || roleLabel(profile.role);
  const empIdLabel = profile.employeeId?.trim() || 'TA-—';
  const hasPhoto = Boolean(photoUrl);

  const policySummary = policy.resolved
    ? `${policy.resolved.policy.name} (${fmtDays(policy.resolved.version.monthlyLeaveCredit)}d/mo)`
    : policy.loading
      ? 'Loading…'
      : policy.error
        ? 'Unavailable'
        : 'No policy assigned';

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = resolveNextProfileTab(activeTab, e.key);
    if (!next) return;
    e.preventDefault();
    setActiveTab(next);
    tabRefs.current[next]?.focus();
  };

  const handleInstallClick = async () => {
    if (install.isInstalled) return;
    if (install.hasDeferredPrompt) {
      await install.promptInstall();
      return;
    }
    setInstallSheetOpen(true);
  };

  const showUndoPhotoToast = (prevBlob: Blob | null) => {
    if (undoTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(undoTimerRef.current);
    }
    setUndoToast({ prevBlob });
    if (typeof window !== 'undefined') {
      undoTimerRef.current = window.setTimeout(() => {
        setUndoToast(null);
      }, 6000);
    }
  };

  const handleOpenPhotoOptions = () => {
    setPhotoError(null);
    setPhotoOptionsOpen(true);
  };

  const handlePhotoFileSelected = (file: File) => {
    setPhotoError(null);
    setPhotoOptionsOpen(false);
    revokeCropSource(cropSourceUrl);
    const nextSource = URL.createObjectURL(file);
    setCropSourceUrl(nextSource);
    setCropOpen(true);
  };

  const handleCloseCrop = () => {
    setCropOpen(false);
    revokeCropSource(cropSourceUrl);
    setCropSourceUrl(null);
  };

  const handleChooseAnotherFromCrop = () => {
    handleCloseCrop();
    setPhotoError(null);
    setPhotoOptionsOpen(true);
  };

  const handleSaveCroppedPhoto = async (blob: Blob) => {
    const prevBlob = photoBlob;
    const nextUrl = await profilePhotoService.upload(employeeKey, blob);
    setPhotoUrl(nextUrl);
    setPhotoBlob(blob);
    handleCloseCrop();
    showUndoPhotoToast(prevBlob);
  };

  const handleUndoPhoto = async () => {
    if (!undoToast) return;
    const { prevBlob } = undoToast;
    setUndoToast(null);
    if (undoTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(undoTimerRef.current);
    }
    if (prevBlob) {
      const restoredUrl = await profilePhotoService.upload(employeeKey, prevBlob);
      setPhotoUrl(restoredUrl);
      setPhotoBlob(prevBlob);
    } else {
      await profilePhotoService.remove(employeeKey);
      setPhotoUrl(null);
      setPhotoBlob(null);
    }
  };

  const handleConfirmRemovePhoto = async () => {
    await profilePhotoService.remove(employeeKey);
    setPhotoUrl(null);
    setPhotoBlob(null);
    setRemoveConfirmOpen(false);
    setPhotoOptionsOpen(false);
    setUndoToast(null);
  };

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

  const sharedSheets = (
    <>
      <ProfilePhotoOptionsSheet
        open={photoOptionsOpen}
        hasPhoto={hasPhoto}
        error={photoError}
        onClose={() => {
          setPhotoOptionsOpen(false);
          setPhotoError(null);
        }}
        onFileSelected={handlePhotoFileSelected}
        onValidationError={(msg) => setPhotoError(msg)}
        onRemoveRequest={() => {
          setPhotoOptionsOpen(false);
          setRemoveConfirmOpen(true);
        }}
      />

      <ProfilePhotoCropSheet
        open={cropOpen}
        sourceUrl={cropSourceUrl}
        onClose={handleCloseCrop}
        onChooseAnother={handleChooseAnotherFromCrop}
        onSaveCropped={handleSaveCroppedPhoto}
      />

      <ConfirmModal
        open={removeConfirmOpen}
        onClose={() => setRemoveConfirmOpen(false)}
        onConfirm={handleConfirmRemovePhoto}
        title="Remove your photo?"
        body="Your initials will be shown on your profile instead."
        confirmLabel="Remove"
        cancelLabel="Keep photo"
        confirmTone="danger"
        icon={<Trash2 size={22} />}
        iconTileBg="#FEECEE"
        iconColor="#B42327"
      />

      <ProfileReportSheet
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        profile={profile}
        today={today}
        leaveRows={leave.data}
        derivedDays={balance.derivedDays}
        earnedBalance={earnedBalance}
        nonCountingLeaveTypeIds={balance.nonCountingLeaveTypeIds}
      />

      <ProfileDocumentsSheet
        open={docsOpen}
        onClose={() => setDocsOpen(false)}
        policyVersionLabel={cp.versionLabel}
        policyEffectiveFrom={cp.effectiveFrom}
        policySettings={cp.settings}
      />

      <ProfileInstallSheet
        open={installSheetOpen}
        onClose={() => setInstallSheetOpen(false)}
        isIos={install.isIos}
      />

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
        open={notifInfoOpen}
        title="Notifications"
        subtitle="In-app updates"
        onClose={() => setNotifInfoOpen(false)}
        footer={
          <button type="button" className="m-pill-btn primary" onClick={() => setNotifInfoOpen(false)}>
            Done
          </button>
        }
      >
        <div className="ta-pf-info-note" data-testid="profile-notifications-info">
          <p>
            Leave approvals, cancellations, and late alerts appear in the notification bell on your Home screen.
          </p>
        </div>
      </BottomSheet>
    </>
  );

  if (isMobile) {
    const leaveAvailableText = balance.balance ? fmtDays(balance.balance.balance) : '—';
    const leaveEarnedSub =
      earnedBalance !== null ? `of ${fmtDays(earnedBalance)} earned` : 'Leave balance';

    const presentLoading = monthAttendance.loading || configLoading;
    const presentError = monthAttendance.error ?? configError;
    const lateLoading = monthAttendance.loading || policy.loading || configLoading;
    const lateError = monthAttendance.error ?? policy.error;
    const activityLoading = monthAttendance.loading || leave.loading;
    const activityError = monthAttendance.error ?? leave.error;

    return (
      <div className="ta-pf-page" data-testid="employee-profile-page">
        {/* Normal heading — no empty cover banner */}
        <h1 className="ta-pf-page-title">Profile</h1>

        {/* Profile v3 Purple Hero Card (M09A / M09D) */}
        <section className="ta-pf-hero" aria-label="Profile summary" data-testid="profile-hero-card">
          <span className="ta-pf-hero-glow" aria-hidden="true" />

          <div className="ta-pf-hero-top">
            <button
              type="button"
              className="ta-pf-hero-avatar-btn"
              onClick={handleOpenPhotoOptions}
              aria-label={hasPhoto ? 'Change profile photo' : 'Add profile photo'}
              data-testid="profile-avatar-btn"
            >
              <span className={`ta-pf-hero-avatar-ring${hasPhoto ? ' has-photo' : ''}`}>
                {photoUrl ? (
                  <img
                    src={photoUrl}
                    alt={`${profile.name} profile photo`}
                    className="ta-pf-hero-avatar-img"
                    width={76}
                    height={76}
                  />
                ) : (
                  <span className="ta-pf-hero-initials" aria-hidden="true">
                    {getInitials(profile.name)}
                  </span>
                )}
              </span>
              <span className="ta-pf-camera-badge" aria-hidden="true">
                <Camera size={13} strokeWidth={2.4} />
              </span>
            </button>

            <div className="ta-pf-hero-identity">
              <strong className="ta-pf-hero-name">{profile.name}</strong>
              <span className="ta-pf-hero-role">{deptOrTitle}</span>
              {!hasPhoto && (
                <button
                  type="button"
                  className="ta-pf-photo-nudge"
                  onClick={handleOpenPhotoOptions}
                  data-testid="profile-photo-nudge"
                >
                  Add a photo so your team knows you
                </button>
              )}
              <div className="ta-pf-hero-chips">
                <span className="ta-pf-glass-chip">{empIdLabel}</span>
                <span className="ta-pf-glass-chip">{typeChipLabel}</span>
              </div>
            </div>
          </div>

          <div className="ta-pf-hero-tiles">
            <div className="ta-pf-glass-tile">
              <span>Joined</span>
              <strong>{journey.joinedLabel}</strong>
            </div>
            <div className="ta-pf-glass-tile">
              <span>With us</span>
              <strong>{journey.todayLabel}</strong>
            </div>
            <div className="ta-pf-glass-tile">
              <span>Shift</span>
              <strong>{configLoading ? '…' : heroShiftLabel}</strong>
            </div>
          </div>
        </section>

        {/* Segmented tabs: Overview | Work | Account */}
        <div
          className="ta-pf-tablist"
          role="tablist"
          aria-label="Profile sections"
          data-testid="profile-tablist"
        >
          {PROFILE_TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                id={`profile-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`profile-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                className={`ta-pf-tab${selected ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={handleTabKeyDown}
                data-testid={`profile-tab-${tab.id}`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* OVERVIEW TAB (M09A) */}
        {activeTab === 'overview' && (
          <div
            id="profile-panel-overview"
            role="tabpanel"
            aria-labelledby="profile-tab-overview"
            className="ta-pf-panel"
            data-testid="profile-panel-overview"
          >
            {/* Quick actions (3 tiles) */}
            <section className="ta-pf-quick-grid" aria-label="Quick actions">
              <button
                type="button"
                className="ta-pf-quick-tile"
                onClick={() => setReportOpen(true)}
                aria-label="Open attendance report"
                data-testid="profile-action-report"
              >
                <span className="ta-pf-quick-icon is-purple" aria-hidden="true">
                  <FileBarChart2 size={18} />
                </span>
                <span>Attendance report</span>
              </button>

              <button
                type="button"
                className="ta-pf-quick-tile"
                onClick={() => setDocsOpen(true)}
                aria-label="Open my documents"
                data-testid="profile-action-documents"
              >
                <span className="ta-pf-quick-icon is-blue" aria-hidden="true">
                  <FileText size={18} />
                </span>
                <span>My documents</span>
              </button>

              <button
                type="button"
                className={`ta-pf-quick-tile${install.isInstalled ? ' is-disabled' : ''}`}
                disabled={install.isInstalled}
                aria-disabled={install.isInstalled ? 'true' : undefined}
                aria-label={install.isInstalled ? 'App already installed' : 'Install TeamAttend app'}
                onClick={() => void handleInstallClick()}
                data-testid="profile-action-install"
              >
                <span
                  className={`ta-pf-quick-icon ${install.isInstalled ? 'is-green' : 'is-amber'}`}
                  aria-hidden="true"
                >
                  {install.isInstalled ? <CheckCircle2 size={18} /> : <Download size={18} />}
                </span>
                <span>{install.isInstalled ? 'Installed' : 'Install app'}</span>
              </button>
            </section>

            {/* Stat cards: Leave left | Free lates | Present this month */}
            <section className="ta-pf-stats-grid" aria-label="Monthly summary">
              <article className="ta-pf-stat-card" data-testid="profile-stat-leave">
                <div className="ta-pf-stat-head">
                  <Leaf size={14} className="ta-pf-stat-ico is-purple" aria-hidden="true" />
                  <span>Leave left</span>
                </div>
                {balance.error ? (
                  <div className="ta-pf-stat-error">
                    <span className="ta-pf-err-text">Could not load</span>
                    <button type="button" className="ta-pf-retry-link" onClick={balance.retry}>
                      Retry
                    </button>
                  </div>
                ) : balance.loading ? (
                  <div className="ta-pf-skel-block" aria-busy="true" aria-label="Loading leave balance" />
                ) : (
                  <>
                    <strong className="ta-pf-stat-value">{leaveAvailableText}</strong>
                    <span className="ta-pf-stat-sub">{leaveEarnedSub}</span>
                  </>
                )}
              </article>

              <article className="ta-pf-stat-card" data-testid="profile-stat-lates">
                <div className="ta-pf-stat-head">
                  <AlarmClock size={14} className="ta-pf-stat-ico is-amber" aria-hidden="true" />
                  <span>Free lates</span>
                </div>
                {lateError ? (
                  <div className="ta-pf-stat-error">
                    <span className="ta-pf-err-text">Could not load</span>
                    <button
                      type="button"
                      className="ta-pf-retry-link"
                      onClick={() => {
                        monthAttendance.retry();
                        policy.retry();
                      }}
                    >
                      Retry
                    </button>
                  </div>
                ) : lateLoading ? (
                  <div className="ta-pf-skel-block" aria-busy="true" aria-label="Loading free lates" />
                ) : (
                  <>
                    <strong className="ta-pf-stat-value">{freeLates.valueText}</strong>
                    <span className={`ta-pf-stat-pill is-${freeLates.tone}`}>{freeLates.statusText}</span>
                  </>
                )}
              </article>

              <article className="ta-pf-stat-card" data-testid="profile-stat-present">
                <div className="ta-pf-stat-head">
                  <CalendarCheck2 size={14} className="ta-pf-stat-ico is-green" aria-hidden="true" />
                  <span>Present</span>
                </div>
                {presentError ? (
                  <div className="ta-pf-stat-error">
                    <span className="ta-pf-err-text">Could not load</span>
                    <button
                      type="button"
                      className="ta-pf-retry-link"
                      onClick={() => {
                        monthAttendance.retry();
                        retryConfig();
                      }}
                    >
                      Retry
                    </button>
                  </div>
                ) : presentLoading ? (
                  <div className="ta-pf-skel-block" aria-busy="true" aria-label="Loading present count" />
                ) : (
                  <>
                    <strong className="ta-pf-stat-value">{fmtDays(monthSummary.summary.present)}</strong>
                    <span className="ta-pf-stat-sub">
                      of {monthSummary.workingDays} · {formatMonthLabel(currentMonth)}
                    </span>
                  </>
                )}
              </article>
            </section>

            {/* Preserved Experience "Steps" link moved under the stats */}
            <Link
              to="/employee/experience"
              className="ta-pf-steps-link"
              aria-label={`View experience calculation steps (${journey.todayLabel})`}
              data-testid="profile-experience-steps-link"
            >
              <span className="ta-pf-steps-left">
                <Sparkles size={14} className="ta-pf-stat-ico is-purple" aria-hidden="true" />
                <span>Steps</span>
                <span className="ta-pf-steps-meta">{journey.daysLeftLabel}</span>
              </span>
              <ChevronRight size={15} aria-hidden="true" />
            </Link>

            {/* Recent activity (last 3) */}
            <section className="ta-pf-card" aria-label="Recent activity" data-testid="profile-recent-activity">
              <div className="ta-pf-card-head">
                <strong>Recent activity</strong>
                <Link to="/employee/attendance" className="ta-pf-card-link">
                  <span>See all</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </Link>
              </div>

              {activityError ? (
                <InlineError
                  message="Could not load recent activity."
                  onRetry={() => {
                    monthAttendance.retry();
                    leave.retry();
                  }}
                />
              ) : activityLoading ? (
                <div className="ta-pf-skel-list" aria-busy="true" aria-label="Loading recent activity">
                  <span className="ta-pf-skel-row" />
                  <span className="ta-pf-skel-row" />
                  <span className="ta-pf-skel-row" />
                </div>
              ) : recentActivity.length === 0 ? (
                <p className="ta-pf-empty-copy">
                  Clock-ins and leave updates will appear here once recorded.
                </p>
              ) : (
                <div className="ta-pf-activity-list">
                  {recentActivity.map((item) => (
                    <div key={item.id} className="ta-pf-activity-row">
                      <span className={`ta-pf-activity-ico is-${item.badgeTone}`} aria-hidden="true">
                        {item.kind === 'clock_in' ? (
                          <Clock3 size={15} />
                        ) : item.kind === 'late' ? (
                          <AlarmClock size={15} />
                        ) : (
                          <Leaf size={15} />
                        )}
                      </span>
                      <div className="ta-pf-activity-copy">
                        <strong>{item.title}</strong>
                        <span>{item.subtitle}</span>
                      </div>
                      <StatusChip label={item.badgeLabel} tone={item.badgeTone} />
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* WORK TAB (M09B) */}
        {activeTab === 'work' && (
          <div
            id="profile-panel-work"
            role="tabpanel"
            aria-labelledby="profile-tab-work"
            className="ta-pf-panel"
            data-testid="profile-panel-work"
          >
            <section className="ta-pf-card" aria-label="Work week schedule" data-testid="profile-work-week">
              <div className="ta-pf-card-head">
                <strong>Work week</strong>
                <span className="ta-pf-card-sub">{config.timezone}</span>
              </div>

              {configLoading ? (
                <div className="ta-pf-skel-block" aria-busy="true" aria-label="Loading work week" />
              ) : configError ? (
                <InlineError message="Could not load shift schedule." onRetry={retryConfig} />
              ) : (
                <div className="ta-pf-week-strip">
                  {workWeekDays.map((day) => (
                    <div
                      key={day.shortLabel}
                      className={`ta-pf-week-day${day.isToday ? ' is-today' : ''}${!day.working ? ' is-off' : ''}`}
                      aria-current={day.isToday ? 'date' : undefined}
                    >
                      <span className="ta-pf-week-label">{day.shortLabel}</span>
                      <strong className="ta-pf-week-hours">{day.hoursLabel}</strong>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="m-list-card" aria-label="Work details">
              <ListRow title="Leave policy" subtitle={policySummary} />
              <ListRow title="Department" subtitle={profile.department || '—'} />
              <ListRow title="Employee type" subtitle={profile.employmentType} />
            </section>

            <section className="ta-pf-card" aria-label="Company rules" data-testid="profile-company-rules">
              <div className="ta-pf-card-head">
                <span className="ta-pf-card-title-row">
                  <ShieldCheck size={16} className="ta-pf-stat-ico is-purple" aria-hidden="true" />
                  <strong>Company rules</strong>
                </span>
                <StatusChip label={`v${cp.versionLabel}`} tone="indigo" />
              </div>

              {companyPolicy.loading ? (
                <div className="ta-pf-skel-list" aria-busy="true" aria-label="Loading company rules">
                  <span className="ta-pf-skel-row" />
                  <span className="ta-pf-skel-row" />
                </div>
              ) : companyPolicy.error ? (
                <InlineError message="Could not load company rules." />
              ) : (
                <div className="ta-pf-rules-list">
                  {companyRules.map((rule) => (
                    <div key={rule.key} className="ta-pf-rule-row">
                      <strong>{rule.title}</strong>
                      <span>{rule.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ACCOUNT TAB (M09C) */}
        {activeTab === 'account' && (
          <div
            id="profile-panel-account"
            role="tabpanel"
            aria-labelledby="profile-tab-account"
            className="ta-pf-panel"
            data-testid="profile-panel-account"
          >
            <div className="m-section-label">ACCOUNT</div>
            <section className="m-list-card" aria-label="Account settings">
              <ListRow
                leading={<KeyRound size={18} aria-hidden="true" />}
                title="Change password"
                onClick={() => setPwOpen(true)}
                showChevron
              />
              <ListRow
                leading={<Bell size={18} aria-hidden="true" />}
                title="Notifications"
                subtitle="In-app updates on Home"
                onClick={() => setNotifInfoOpen(true)}
                showChevron
              />
            </section>

            <AppUpdateCard />

            <button
              type="button"
              className="m-pill-btn dark ta-pf-signout-btn"
              onClick={() => setSignOutOpen(true)}
              data-testid="profile-signout-btn"
            >
              <LogOut size={16} aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        )}

        {/* M08D saved toast with Undo */}
        {undoToast && (
          <div className="ta-pf-undo-toast" role="status" aria-live="polite" data-testid="profile-photo-toast">
            <span className="ta-pf-undo-msg">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>Profile photo updated</span>
            </span>
            <button
              type="button"
              className="ta-pf-undo-btn"
              onClick={() => void handleUndoPhoto()}
              data-testid="profile-photo-undo-btn"
            >
              Undo
            </button>
          </div>
        )}

        <SignOutModal open={signOutOpen} onClose={() => setSignOutOpen(false)} />
        {sharedSheets}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="ACCOUNT"
        title={profile.name}
        description={`${roleLabel(profile.role)} · ${deptOrTitle} · ${empIdLabel}`}
        actions={
          <div className="action-row">
            <button type="button" className="btn ghost" onClick={() => setReportOpen(true)}>
              Attendance report
            </button>
            <button type="button" className="btn ghost" onClick={() => setDocsOpen(true)}>
              My documents
            </button>
          </div>
        }
      />
      <Card title="Your journey">
        <div className="kv-list">
          <div className="kv-row">
            <dt>Tenure</dt>
            <dd>
              <strong>{journey.todayLabel}</strong>
              {ten.kind === 'active' ? ` (${ten.totalDays} days in total)` : ''}
            </dd>
          </div>
          <div className="kv-row">
            <dt>Joined</dt>
            <dd>{journey.joinedLabel}</dd>
          </div>
          <div className="kv-row">
            <dt>Next month mark</dt>
            <dd>
              {journey.nextLabel} ({journey.daysLeftLabel})
            </dd>
          </div>
        </div>
        <div className="action-row" style={{ marginTop: 12 }}>
          <Link to="/employee/experience" className="btn ghost">
            Steps
          </Link>
        </div>
      </Card>
      <Card title="Work details">
        <dl className="kv-list">
          <div className="kv-row">
            <dt>Department</dt>
            <dd>{profile.department || '—'}</dd>
          </div>
          <div className="kv-row">
            <dt>Employee type</dt>
            <dd>{profile.employmentType}</dd>
          </div>
          <div className="kv-row">
            <dt>Shift</dt>
            <dd>{heroShiftLabel}</dd>
          </div>
          <div className="kv-row">
            <dt>Leave policy</dt>
            <dd>{policySummary}</dd>
          </div>
          <div className="kv-row">
            <dt>Free lates</dt>
            <dd>
              {freeLates.valueText} ({freeLates.statusText})
            </dd>
          </div>
          <div className="kv-row">
            <dt>Company rules</dt>
            <dd>v{cp.versionLabel}</dd>
          </div>
        </dl>
        <div className="action-row" style={{ marginTop: 14 }}>
          <button type="button" className="btn ghost" onClick={() => setPwOpen(true)}>
            Change password
          </button>
          <button type="button" className="btn ghost" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </Card>
      {sharedSheets}
    </>
  );
}
