import { lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { PublicOnlyRoute, RequireCapability, RequireRole, RoleHomeRedirect } from './ProtectedRoute';

// Route-level code splitting keeps the initial bundle small.
const AuthLayout = lazy(() => import('../layouts/AuthLayout'));
const EmployeeLayout = lazy(() => import('../layouts/EmployeeLayout'));
const AdminLayout = lazy(() => import('../layouts/AdminLayout'));
const NotFoundPage = lazy(() => import('./NotFoundPage'));

const LoginPage = lazy(() => import('@/features/auth/pages/LoginPage'));
const RegisterPage = lazy(() => import('@/features/auth/pages/RegisterPage'));
const ForgotPasswordPage = lazy(() => import('@/features/auth/pages/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('@/features/auth/pages/ResetPasswordPage'));
const SetPasswordPage = lazy(() => import('@/features/auth/pages/SetPasswordPage'));
const AuthCallbackPage = lazy(() => import('@/features/auth/pages/AuthCallbackPage'));
const AuthErrorPage = lazy(() => import('@/features/auth/pages/AuthErrorPage'));

const EmployeeDashboardPage = lazy(() => import('@/features/dashboard/employee/EmployeeDashboardPage'));
const TodayLeavePage = lazy(() => import('@/features/leave/pages/TodayLeavePage'));
const MyAttendancePage = lazy(() => import('@/features/attendance/pages/MyAttendancePage'));
const CalendarPage = lazy(() => import('@/features/calendar/pages/CalendarPage'));
const RecordLeavePage = lazy(() => import('@/features/leave/pages/RecordLeavePage'));
const LeaveCreditsPage = lazy(() => import('@/features/leave/pages/LeaveCreditsPage'));
const LeaveHistoryPage = lazy(() => import('@/features/leave/pages/LeaveHistoryPage'));
const MySummaryPage = lazy(() => import('@/features/reports/pages/MySummaryPage'));
const EmployeeProfileSettingsPage = lazy(
  () => import('@/features/employees/pages/EmployeeProfileSettingsPage'),
);
const EmployeeExperiencePage = lazy(
  () => import('@/features/employees/pages/EmployeeExperiencePage'),
);
const EmployeeSalaryPage = lazy(
  () => import('@/features/salary/pages/EmployeeSalaryPage'),
);
const AdminSalaryListPage = lazy(
  () => import('@/features/salary/pages/AdminSalaryListPage'),
);

const AdminDashboardPage = lazy(() => import('@/features/dashboard/admin/AdminDashboardPage'));
const EmployeesPage = lazy(() => import('@/features/employees/pages/EmployeesPage'));
const EmployeeProfilePage = lazy(() => import('@/features/employees/pages/EmployeeProfilePage'));
const AdminMorePage = lazy(() => import('@/features/employees/pages/AdminMorePage'));
const RolesAccessPage = lazy(() => import('@/features/employees/pages/RolesAccessPage'));
const HolidaysPage = lazy(() => import('@/features/calendar/pages/HolidaysPage'));
const MonthClosePage = lazy(() => import('@/features/ledger/pages/MonthClosePage'));
const AdminAttendancePage = lazy(() => import('@/features/attendance/pages/AdminAttendancePage'));
const AdminLeaveRecordsPage = lazy(() => import('@/features/leave/pages/AdminLeaveRecordsPage'));
const LeavePoliciesPage = lazy(() => import('@/features/policies/pages/LeavePoliciesPage'));
const CompanyLeavePolicySettingsPage = lazy(
  () => import('@/features/policies/pages/CompanyLeavePolicySettingsPage'),
);
const CompanyLeavePolicyHistoryPage = lazy(
  () => import('@/features/policies/pages/CompanyLeavePolicyHistoryPage'),
);
const OfficeSettingsPage = lazy(() => import('@/features/settings/pages/OfficeSettingsPage'));
const ReportsPage = lazy(() => import('@/features/reports/pages/ReportsPage'));
const AuditLogsPage = lazy(() => import('@/features/audit/pages/AuditLogsPage'));

export function AppRouter() {
  return (
    <Routes>
      <Route path="/" element={<RoleHomeRedirect />} />
      <Route path="/dashboard" element={<RoleHomeRedirect />} />

      <Route element={<AuthLayout />}>
        <Route element={<PublicOnlyRoute />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/auth/login" element={<LoginPage />} />
        </Route>
        {/* Kept outside PublicOnlyRoute: sign-up briefly signs in, and recovery/invite links create a temporary session before password setup. */}
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/auth/accept-invite" element={<AuthCallbackPage defaultNext="/auth/set-password" />} />
        <Route path="/auth/set-password" element={<SetPasswordPage />} />
        <Route path="/auth/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/auth/reset-password" element={<ResetPasswordPage />} />
        <Route path="/auth/error" element={<AuthErrorPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
      </Route>

      <Route path="/employee" element={<RequireRole area="employee" />}>
        <Route element={<EmployeeLayout />}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<EmployeeDashboardPage />} />
          <Route path="dashboard/today-leave" element={<TodayLeavePage />} />
          <Route path="attendance" element={<MyAttendancePage />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="leave" element={<RecordLeavePage />} />
          <Route path="leave/credits" element={<LeaveCreditsPage />} />
          <Route path="leave-history" element={<LeaveHistoryPage />} />
          <Route path="summary" element={<MySummaryPage />} />
          <Route path="profile" element={<EmployeeProfileSettingsPage />} />
          <Route path="salary" element={<EmployeeSalaryPage />} />
          <Route path="experience" element={<EmployeeExperiencePage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>

      <Route path="/admin" element={<RequireRole area="admin" />}>
        <Route element={<AdminLayout />}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<AdminDashboardPage />} />
          <Route path="employees" element={<EmployeesPage />} />
          <Route path="employees/:uid" element={<EmployeeProfilePage />} />
          <Route path="attendance" element={<AdminAttendancePage />} />
          <Route path="leave-records" element={<AdminLeaveRecordsPage />} />
          <Route path="leave-policies" element={<LeavePoliciesPage />} />
          <Route path="office-settings" element={<OfficeSettingsPage />} />
          <Route path="settings/leave-policy" element={<CompanyLeavePolicySettingsPage />} />
          <Route path="settings/leave-policy/history" element={<CompanyLeavePolicyHistoryPage />} />
          <Route path="holidays" element={<HolidaysPage />} />
          <Route element={<RequireCapability cap="closeMonth" />}>
            <Route path="month-close" element={<MonthClosePage />} />
          </Route>
          <Route path="reports" element={<ReportsPage />} />
          <Route path="salaries" element={<AdminSalaryListPage />} />
          <Route path="more" element={<AdminMorePage />} />
          <Route element={<RequireCapability cap="manageAdmins" />}>
            <Route path="roles" element={<RolesAccessPage />} />
          </Route>
          <Route element={<RequireCapability cap="viewAuditLogs" />}>
            <Route path="audit-logs" element={<AuditLogsPage />} />
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>

      <Route path="/roles" element={<RequireRole area="admin" />}>
        <Route element={<RequireCapability cap="manageAdmins" />}>
          <Route index element={<Navigate to="/admin/roles" replace />} />
        </Route>
      </Route>

      <Route path="/audit" element={<RequireRole area="admin" />}>
        <Route element={<RequireCapability cap="viewAuditLogs" />}>
          <Route index element={<Navigate to="/admin/audit-logs" replace />} />
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
