import { useCallback, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlarmClock,
  Bell,
  CalendarCheck2,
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
} from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/common/PageHeader';
import { Alert } from '@/components/feedback/Alert';
import { InlineError } from '@/components/feedback/InlineError';
import { BottomSheet, ListRow, SignOutModal, StatusChip } from '@/components/mobile';
import { AppUpdateCard } from '@/components/pwa/AppUpdateCard';
import { Avatar } from '@/components/ui/Avatar';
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
import { signOut, updatePassword } from '@/services/supabase/auth.service';
import { clearHolidayYearCache, clearTamilCalendarCache } from '@/services/supabase/office-settings.service';
import { toErrorMessage } from '@/utils/errors';
import { ProfileDocumentsSheet } from '../components/profile/ProfileDocumentsSheet';
import { ProfileInstallSheet } from '../components/profile/ProfileInstallSheet';
import { ProfileReportSheet } from '../components/profile/ProfileReportSheet';
import {
  buildCompanyRulesItems,
  buildRecentActivity,
  buildWorkWeekDays,
  computeJourneyProgress,
  formatFreeLates,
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

export default function EmployeeProfileSettingsPage() {
  const isMobile = useIsMobile();
  const { profile, user } = useSession();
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

  const companyRules = useMemo(
    () => buildCompanyRulesItems(cp.settings, cp.versionLabel),
    [cp.settings, cp.versionLabel],
  );

  if (!profile) return <Navigate to="/employee/dashboard" replace />;

  const photoUrl =
    typeof user?.user_metadata?.avatar_url === 'string' ? user.user_metadata.avatar_url : null;
  const isTrainee = profile.employmentType === 'Trainee';
  const typeChipLabel = isTrainee ? 'Trainee' : 'Employee';
  const identitySub = [profile.department?.trim() || null, profile.employeeId?.trim() || null]
    .filter(Boolean)
    .join(' · ') || 'Employee';
  const isActive = profile.accountStatus === 'active';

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
    const leaveAvailableText =
      balance.balance ? fmtDays(balance.balance.balance) : '—';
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
        {/* Header: Purple cover + overlapping avatar + identity + Trainee/Employee chip */}
        <header className="ta-pf-header">
          <div className="ta-pf-cover">
            <h1 className="ta-pf-cover-title">Profile</h1>
          </div>

          <div className="ta-pf-identity-wrap">
            <div className="ta-pf-avatar-ring">
              {photoUrl ? (
                <img src={photoUrl} alt={profile.name} className="ta-pf-avatar-img" width={76} height={76} />
              ) : (
                <Avatar name={profile.name} size={76} />
              )}
              <span
                className={`ta-pf-status-dot${isActive ? ' is-active' : ' is-inactive'}`}
                aria-label={isActive ? 'Active account' : 'Inactive account'}
                role="img"
              />
            </div>

            <div className="ta-pf-identity-row">
              <div className="ta-pf-identity-copy">
                <strong className="ta-pf-name">{profile.name}</strong>
                <span className="ta-pf-sub">{identitySub}</span>
              </div>
              <StatusChip label={typeChipLabel} tone={isTrainee ? 'indigo' : 'green'} />
            </div>
          </div>
        </header>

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

        {/* OVERVIEW TAB (M07K + M07F) */}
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
              {/* Leave left card */}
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

              {/* Free lates card */}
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

              {/* Present this month card */}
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

            {/* Your journey card */}
            <Link
              to="/employee/experience"
              className="ta-pf-card ta-pf-journey-card"
              aria-label={`Your journey: ${journey.todayLabel}. Tap for calculation steps.`}
              data-testid="profile-journey-card"
            >
              <div className="ta-pf-card-head">
                <span className="ta-pf-card-title-row">
                  <Sparkles size={16} className="ta-pf-stat-ico is-purple" aria-hidden="true" />
                  <strong>Your journey</strong>
                </span>
                <span className="ta-pf-card-link">
                  <span>{journey.daysLeftLabel}</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </span>
              </div>

              <div
                className="ta-pf-journey-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={journey.percent}
                aria-label="Progress to next month mark"
              >
                <span className="ta-pf-journey-fill" style={{ width: `${journey.percent}%` }} />
              </div>

              <div className="ta-pf-journey-steps">
                <div className="ta-pf-journey-step">
                  <span className="ta-pf-step-label">Joined</span>
                  <strong>{journey.joinedLabel}</strong>
                </div>
                <div className="ta-pf-journey-step is-center">
                  <span className="ta-pf-step-label">Today</span>
                  <strong>{journey.todayLabel}</strong>
                </div>
                <div className="ta-pf-journey-step is-end">
                  <span className="ta-pf-step-label">Next month</span>
                  <strong>{journey.nextLabel}</strong>
                </div>
              </div>
            </Link>

            {/* Recent activity (last 3, M07F) */}
            <section className="ta-pf-card" aria-label="Recent activity" data-testid="profile-recent-activity">
              <div className="ta-pf-card-head">
                <strong>Recent activity</strong>
                <Link to="/employee/attendance" className="ta-pf-card-link">
                  <span>See all activity</span>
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

        {/* WORK TAB (M07L) */}
        {activeTab === 'work' && (
          <div
            id="profile-panel-work"
            role="tabpanel"
            aria-labelledby="profile-tab-work"
            className="ta-pf-panel"
            data-testid="profile-panel-work"
          >
            {/* Work week strip Mon–Sun */}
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

            {/* Leave policy / Department / Employee type */}
            <section className="m-list-card" aria-label="Work details">
              <ListRow title="Leave policy" subtitle={policySummary} />
              <ListRow title="Department" subtitle={profile.department || '—'} />
              <ListRow title="Employee type" subtitle={profile.employmentType} />
            </section>

            {/* Company rules card v1.0 */}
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

        {/* ACCOUNT TAB (M07M) */}
        {activeTab === 'account' && (
          <div
            id="profile-panel-account"
            role="tabpanel"
            aria-labelledby="profile-tab-account"
            className="ta-pf-panel"
            data-testid="profile-panel-account"
          >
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
        description={`${roleLabel(profile.role)} · ${identitySub}`}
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
            View step-by-step calculation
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
