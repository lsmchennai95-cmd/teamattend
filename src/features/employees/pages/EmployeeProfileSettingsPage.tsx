import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlarmClock,
  AlertCircle,
  Bell,
  Camera,
  CheckCircle2,
  ChevronDown,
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
  Wallet,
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
import { formatShortDisplayDate, tenure } from '@/lib/traineeLeave';
import {
  PHOTO_NOT_ENABLED_MESSAGE,
  ProfilePhotoNotEnabledError,
  profilePhotoService,
} from '@/services/profile/profilePhoto.service';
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
  PROFILE_TABS,
  resolveNextProfileTab,
  type ProfileTabId,
} from '../utils/profileViewModel';

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  if (Object.is(clean, -0)) return '0';
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

function getInitial(name: string): string {
  const ch = name.trim().charAt(0);
  return ch ? ch.toUpperCase() : 'U';
}

function CircularGauge({
  value,
  max,
  label,
  sublabel,
  tone = 'purple',
}: {
  value: number;
  max: number;
  label: string;
  sublabel: string;
  tone?: 'purple' | 'blue' | 'amber';
}) {
  const size = 64;
  const stroke = 6;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const dashOffset = circ * (1 - ratio);

  return (
    <div className="ta-pf-gauge" aria-label={`${label}: ${value} ${sublabel}`}>
      <div className="ta-pf-gauge-ring-wrap">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className={`ta-pf-gauge-svg is-${tone}`} aria-hidden="true">
          <circle className="ta-pf-gauge-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} />
          <circle
            className="ta-pf-gauge-arc"
            cx={size / 2}
            cy={size / 2}
            r={r}
            strokeWidth={stroke}
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <strong className="ta-pf-gauge-value">{value}</strong>
      </div>
      <span className="ta-pf-gauge-label">{label}</span>
      <span className="ta-pf-gauge-sub">{sublabel}</span>
    </div>
  );
}

export default function EmployeeProfileSettingsPage() {
  const isMobile = useIsMobile();
  const { profile } = useSession();
  const {
    config,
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

  // Tab remembered in memory only (default: Overview).
  const [activeTab, setActiveTab] = useState<ProfileTabId>('overview');
  const tabRefs = useRef<Partial<Record<ProfileTabId, HTMLButtonElement | null>>>({});

  // Expandable "How it is calculated" inside the Experience card.
  const [calcExpanded, setCalcExpanded] = useState(false);

  // Photo state (signed URL kept strictly in memory via profilePhotoService).
  const authUid = profile?.uid ?? '';
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoOptionsOpen, setPhotoOptionsOpen] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);

  // Upload progress & toast states (M11C / M11D / M08D).
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [lastFailedBlob, setLastFailedBlob] = useState<Blob | null>(null);
  const [saveToast, setSaveToast] = useState<
    | { kind: 'success'; prevUrl: string | null; prevBlob: Blob | null }
    | { kind: 'error'; message: string; canRetry: boolean }
    | null
  >(null);
  const [lastSavedBlob, setLastSavedBlob] = useState<Blob | null>(null);
  const toastTimerRef = useRef<number | null>(null);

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

  // Load 1-hour signed photo URL (returns null cleanly if not set or backend not deployed).
  useEffect(() => {
    let active = true;
    if (!authUid) return undefined;
    void profilePhotoService
      .getUrl(authUid)
      .then((url) => {
        if (active) setPhotoUrl(url);
      })
      .catch(() => {
        if (active) setPhotoUrl(null);
      });
    return () => {
      active = false;
    };
  }, [authUid]);

  const revokeCropSource = useCallback((url: string | null) => {
    if (url && url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(toastTimerRef.current);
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

  const companyRules = useMemo(
    () => buildCompanyRulesItems(cp.settings, cp.versionLabel),
    [cp.settings, cp.versionLabel],
  );

  if (!profile) return <Navigate to="/employee/dashboard" replace />;

  const isTrainee = profile.employmentType === 'Trainee';
  const empIdLabel = profile.employeeId?.trim() || '—';
  const deptLabel = profile.department?.trim() || '—';
  const roleSubtitle = roleLabel(profile.role);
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

  const clearToastTimer = () => {
    if (toastTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  };

  const scheduleToastClear = (ms = 6500) => {
    clearToastTimer();
    if (typeof window !== 'undefined') {
      toastTimerRef.current = window.setTimeout(() => {
        setSaveToast(null);
      }, ms);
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

  const runPhotoUpload = async (blob: Blob) => {
    const prevUrl = photoUrl;
    const prevBlob = lastSavedBlob;
    handleCloseCrop();
    clearToastTimer();
    setSaveToast(null);
    setUploadProgress(15);

    try {
      const nextUrl = await profilePhotoService.upload(authUid, blob, (pct) => {
        setUploadProgress(pct);
      });
      setPhotoUrl(nextUrl);
      setLastSavedBlob(blob);
      setLastFailedBlob(null);
      setUploadProgress(null);
      setSaveToast({ kind: 'success', prevUrl, prevBlob });
      scheduleToastClear(6500);
    } catch (err) {
      setUploadProgress(null);
      if (err instanceof ProfilePhotoNotEnabledError) {
        setLastFailedBlob(null);
        setSaveToast({ kind: 'error', message: PHOTO_NOT_ENABLED_MESSAGE, canRetry: false });
        scheduleToastClear(7500);
      } else {
        setLastFailedBlob(blob);
        setSaveToast({ kind: 'error', message: 'Photo not saved', canRetry: true });
      }
    }
  };

  const handleUndoPhoto = async () => {
    if (!saveToast || saveToast.kind !== 'success') return;
    const { prevBlob } = saveToast;
    clearToastTimer();
    setSaveToast(null);
    setUploadProgress(25);
    try {
      if (prevBlob) {
        const restoredUrl = await profilePhotoService.upload(authUid, prevBlob, (pct) => {
          setUploadProgress(pct);
        });
        setPhotoUrl(restoredUrl);
        setLastSavedBlob(prevBlob);
      } else {
        await profilePhotoService.remove(authUid);
        setPhotoUrl(null);
        setLastSavedBlob(null);
      }
    } catch (err) {
      const msg =
        err instanceof ProfilePhotoNotEnabledError ? PHOTO_NOT_ENABLED_MESSAGE : 'Could not undo change';
      setSaveToast({ kind: 'error', message: msg, canRetry: false });
      scheduleToastClear(6000);
    } finally {
      setUploadProgress(null);
    }
  };

  const handleRetryPhotoUpload = async () => {
    if (!lastFailedBlob) return;
    await runPhotoUpload(lastFailedBlob);
  };

  const handleConfirmRemovePhoto = async () => {
    setRemoveConfirmOpen(false);
    setPhotoOptionsOpen(false);
    clearToastTimer();
    setSaveToast(null);
    try {
      await profilePhotoService.remove(authUid);
      setPhotoUrl(null);
      setLastSavedBlob(null);
      notify('Photo removed.');
    } catch (err) {
      const msg =
        err instanceof ProfilePhotoNotEnabledError ? PHOTO_NOT_ENABLED_MESSAGE : 'Could not remove photo.';
      setSaveToast({ kind: 'error', message: msg, canRetry: false });
      scheduleToastClear(6500);
    }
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
        onSaveCropped={runPhotoUpload}
      />

      <ConfirmModal
        open={removeConfirmOpen}
        onClose={() => setRemoveConfirmOpen(false)}
        onConfirm={handleConfirmRemovePhoto}
        title="Remove your photo?"
        body="Your initial will be shown on your profile card instead."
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
    const isActive = profile.accountStatus === 'active';
    const roleLine = profile.department?.trim() || roleSubtitle;
    const activityLoading = monthAttendance.loading || leave.loading;
    const activityError = monthAttendance.error ?? leave.error;
    const asOfDateLabel = formatShortDisplayDate(ten.today);
    const totalDaysLabel = ten.kind === 'active' ? `${ten.totalDays} days total` : '—';
    const cycleMaxDays =
      ten.kind === 'active' && ten.daysLeftToNextMonth !== null
        ? Math.max(1, ten.days + ten.daysLeftToNextMonth)
        : 30;
    const ringSize = 52;
    const ringStroke = 4;
    const ringR = (ringSize - ringStroke) / 2;
    const ringCirc = 2 * Math.PI * ringR;
    const uploadPct = uploadProgress ?? 0;
    const uploadOffset = ringCirc * (1 - Math.min(1, Math.max(0, uploadPct / 100)));

    return (
      <div className="ta-pf-page" data-testid="employee-profile-page">
        {/* Top verified profile card (M22A_ProfileVerifiedCard) */}
        <section className="ta-pf-verified-card" aria-label="Profile card" data-testid="profile-verified-card">
          <span className="ta-pf-verified-glow" aria-hidden="true" />

          <div className="ta-pf-verified-top-bar">
            <button
              type="button"
              className="ta-pf-change-photo-btn"
              onClick={handleOpenPhotoOptions}
              disabled={uploadProgress !== null}
              aria-label={hasPhoto ? 'Change photo' : 'Add photo'}
              data-testid="profile-change-photo-btn"
            >
              <Camera size={14} aria-hidden="true" />
              <span>Change photo</span>
            </button>
          </div>

          <div className="ta-pf-verified-body">
            <div className="ta-pf-verified-avatar-wrap">
              <div className="ta-pf-verified-avatar">
                {photoUrl ? (
                  <img
                    src={photoUrl}
                    alt={`${profile.name} profile photo`}
                    className="ta-pf-verified-avatar-img"
                    width={92}
                    height={92}
                  />
                ) : (
                  <div className="ta-pf-verified-avatar-placeholder" aria-hidden="true">
                    <span className="ta-pf-verified-initial">{getInitial(profile.name)}</span>
                  </div>
                )}

                {uploadProgress !== null && (
                  <div
                    className="ta-pf-upload-overlay"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(uploadPct)}
                    aria-label="Uploading profile photo"
                    data-testid="profile-upload-progress"
                  >
                    <svg width={ringSize} height={ringSize} viewBox={`0 0 ${ringSize} ${ringSize}`} aria-hidden="true">
                      <circle className="ta-pf-upload-track" cx={ringSize / 2} cy={ringSize / 2} r={ringR} strokeWidth={ringStroke} />
                      <circle
                        className="ta-pf-upload-arc"
                        cx={ringSize / 2}
                        cy={ringSize / 2}
                        r={ringR}
                        strokeWidth={ringStroke}
                        strokeDasharray={ringCirc}
                        strokeDashoffset={uploadOffset}
                      />
                    </svg>
                    <span className="ta-pf-upload-label">{Math.round(uploadPct)}%</span>
                  </div>
                )}
              </div>

              <span
                className={`ta-pf-verified-status-dot${isActive ? ' is-active' : ' is-inactive'}`}
                aria-hidden="true"
                data-testid="profile-avatar-status-dot"
              />
            </div>

            <div className="ta-pf-verified-identity">
              <div className="ta-pf-verified-name-row">
                <strong className="ta-pf-verified-name">{profile.name}</strong>
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  className="ta-pf-verified-tick"
                  aria-hidden="true"
                  data-testid="profile-verified-tick"
                >
                  <circle cx="12" cy="12" r="10" fill="#2563EB" />
                  <path
                    d="M8 12.4l2.7 2.7L16.3 9.5"
                    stroke="#FFFFFF"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
              <span className="ta-pf-verified-role">{roleLine}</span>
            </div>
          </div>

          <div className="ta-pf-id-row" role="list" aria-label="Employee details">
            <div className="ta-pf-id-col" role="listitem">
              <span>EMPLOYEE ID</span>
              <strong>{empIdLabel}</strong>
            </div>
            <div className="ta-pf-id-col" role="listitem">
              <span>TYPE</span>
              <strong>{profile.employmentType}</strong>
            </div>
            <div className="ta-pf-id-col" role="listitem">
              <span>STATUS</span>
              <strong className={`ta-pf-status-val${isActive ? ' is-active' : ' is-inactive'}`}>
                <span className="ta-pf-status-inline-dot" aria-hidden="true" />
                <span>{isActive ? 'Active' : 'Inactive'}</span>
              </strong>
            </div>
          </div>
        </section>

        {/* Underline segmented tabs */}
        <div
          className="ta-pf-underline-tabs"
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
                className={`ta-pf-u-tab${selected ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={handleTabKeyDown}
                data-testid={`profile-tab-${tab.id}`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* OVERVIEW TAB: ONE Experience card + 3 quick tiles + Steps + Recent activity */}
        {activeTab === 'overview' && (
          <div
            id="profile-panel-overview"
            role="tabpanel"
            aria-labelledby="profile-tab-overview"
            className="ta-pf-panel"
            data-testid="profile-panel-overview"
          >
            <section className="ta-pf-card ta-pf-exp-card" aria-label="Experience with us" data-testid="profile-experience-card">
              <div className="ta-pf-exp-head">
                <div>
                  <strong className="ta-pf-exp-title">Experience with us</strong>
                  <span className="ta-pf-exp-asof">As of {asOfDateLabel} (IST)</span>
                </div>
                <span className="ta-pf-exp-total-chip">{totalDaysLabel}</span>
              </div>

              <div className="ta-pf-gauges-grid">
                <CircularGauge
                  value={ten.months}
                  max={12}
                  label="Months"
                  sublabel="completed"
                  tone="purple"
                />
                <CircularGauge
                  value={ten.days}
                  max={cycleMaxDays}
                  label="Days"
                  sublabel={`into month ${ten.months + 1}`}
                  tone="blue"
                />
                <CircularGauge
                  value={ten.daysLeftToNextMonth ?? 0}
                  max={cycleMaxDays}
                  label="Days left"
                  sublabel="to next month"
                  tone="amber"
                />
              </div>

              <div className="ta-pf-exp-progress-wrap">
                <div
                  className="ta-pf-journey-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={journey.percent}
                  aria-label="Progress from joined date to next month date"
                >
                  <span className="ta-pf-journey-fill" style={{ width: `${journey.percent}%` }} />
                </div>
                <div className="ta-pf-exp-dates">
                  <span>{journey.joinedLabel}</span>
                  <span>{journey.nextLabel}</span>
                </div>
              </div>

              <button
                type="button"
                className="ta-pf-calc-toggle"
                aria-expanded={calcExpanded}
                aria-controls="ta-pf-calc-panel"
                onClick={() => setCalcExpanded((prev) => !prev)}
                data-testid="profile-exp-calc-toggle"
              >
                <span>How it is calculated</span>
                <ChevronDown
                  size={16}
                  className={calcExpanded ? 'is-open' : undefined}
                  aria-hidden="true"
                />
              </button>

              {calcExpanded && (
                <div id="ta-pf-calc-panel" className="ta-pf-calc-details" data-testid="profile-exp-calc-panel">
                  {ten.kind === 'active' ? (
                    <>
                      <div className="ta-pf-calc-row">
                        <span>Full calendar months</span>
                        <strong>{ten.months} {ten.months === 1 ? 'month' : 'months'}</strong>
                      </div>
                      <div className="ta-pf-calc-row">
                        <span>{ten.anchorDate ? formatShortDisplayDate(ten.anchorDate) : '—'} → {asOfDateLabel}</span>
                        <strong>{ten.days} {ten.days === 1 ? 'day' : 'days'}</strong>
                      </div>
                      <div className="ta-pf-calc-row is-total">
                        <span>Total tenure</span>
                        <strong>{ten.formatted}</strong>
                      </div>
                    </>
                  ) : (
                    <p className="ta-pf-empty-copy">
                      {ten.kind === 'future'
                        ? `Tenure starts on ${journey.joinedLabel}.`
                        : 'Add a joining date to see the breakdown.'}
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* 3 quick tiles */}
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

              {Boolean(profile.employeeRecordId) && (
                <Link
                  to="/employee/salary"
                  className="ta-pf-quick-tile ta-pf-salary-tile"
                  aria-label="Open salary report"
                  data-testid="profile-action-salary"
                >
                  <span className="ta-pf-new-badge" aria-hidden="true">NEW</span>
                  <span className="ta-pf-quick-icon is-green" aria-hidden="true">
                    <Wallet size={18} />
                  </span>
                  <span>Salary</span>
                </Link>
              )}
            </section>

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

        {/* WORK TAB */}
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

              {configError ? (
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
              <ListRow title="Department" subtitle={deptLabel} />
              <ListRow title="Employee type" subtitle={isTrainee ? 'Trainee' : profile.employmentType} />
            </section>

            <section className="ta-pf-card" aria-label="Company rules" data-testid="profile-company-rules">
              <div className="ta-pf-card-head">
                <span className="ta-pf-card-title-row">
                  <ShieldCheck size={16} className="ta-pf-stat-ico is-purple" aria-hidden="true" />
                  <strong>Company rules</strong>
                </span>
                <StatusChip label={`v${cp.versionLabel}`} tone="indigo" />
              </div>

              {companyPolicy.error ? (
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

        {/* ACCOUNT TAB */}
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
              <button
                type="button"
                className={`m-list-row ta-pf-install-row${install.isInstalled ? '' : ' is-interactive'}`}
                disabled={install.isInstalled}
                aria-disabled={install.isInstalled ? 'true' : undefined}
                aria-label={install.isInstalled ? 'App already installed' : 'Install TeamAttend app'}
                onClick={() => void handleInstallClick()}
                data-testid="profile-action-install"
              >
                <div className="m-list-row-lead" aria-hidden="true">
                  {install.isInstalled ? <CheckCircle2 size={18} /> : <Download size={18} />}
                </div>
                <div className="m-list-row-body">
                  <div className="m-list-row-title">{install.isInstalled ? 'App installed' : 'Install app'}</div>
                  <div className="m-list-row-sub">
                    {install.isInstalled
                      ? 'TeamAttend is installed on this device'
                      : 'Add TeamAttend to your home screen'}
                  </div>
                </div>
                {!install.isInstalled && (
                  <div className="m-list-row-trail">
                    <ChevronRight size={18} className="m-list-row-chevron" aria-hidden="true" />
                  </div>
                )}
              </button>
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

        {/* Photo success (Undo) or failure (Retry / Not turned on yet) toast */}
        {saveToast && (
          <div
            className={`ta-pf-undo-toast${saveToast.kind === 'error' ? ' is-error' : ''}`}
            role={saveToast.kind === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            data-testid="profile-photo-toast"
          >
            <span className="ta-pf-undo-msg">
              {saveToast.kind === 'success' ? (
                <CheckCircle2 size={16} aria-hidden="true" />
              ) : (
                <AlertCircle size={16} aria-hidden="true" />
              )}
              <span>{saveToast.kind === 'success' ? 'Photo updated' : saveToast.message}</span>
            </span>
            {saveToast.kind === 'success' ? (
              <button
                type="button"
                className="ta-pf-undo-btn"
                onClick={() => void handleUndoPhoto()}
                data-testid="profile-photo-undo-btn"
              >
                Undo
              </button>
            ) : saveToast.canRetry ? (
              <button
                type="button"
                className="ta-pf-undo-btn"
                onClick={() => void handleRetryPhotoUpload()}
                data-testid="profile-photo-retry-btn"
              >
                Retry
              </button>
            ) : (
              <button
                type="button"
                className="ta-pf-undo-btn"
                onClick={() => setSaveToast(null)}
              >
                OK
              </button>
            )}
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
        description={`${roleSubtitle} · ${empIdLabel} · ${deptLabel}`}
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
      <Card title="Experience with us">
        <div className="kv-list">
          <div className="kv-row">
            <dt>Tenure</dt>
            <dd>
              <strong>{journey.todayLabel}</strong>
              {ten.kind === 'active' ? ` (${ten.totalDays} days total)` : ''}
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
            <dd>{deptLabel}</dd>
          </div>
          <div className="kv-row">
            <dt>Employee type</dt>
            <dd>{profile.employmentType}</dd>
          </div>
          <div className="kv-row">
            <dt>Leave policy</dt>
            <dd>{policySummary}</dd>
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
