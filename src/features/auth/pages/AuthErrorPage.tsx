import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { AuthCard } from '../components/AuthCard';
import type { AuthErrorReason } from '../utils/authHelpers';

const ERROR_DETAILS: Record<
  AuthErrorReason,
  {
    title: string;
    message: string;
    primaryLabel: string;
    primaryTo: string;
  }
> = {
  invite_expired: {
    title: 'Invitation link expired',
    message: 'Your invitation link has expired. Please contact your administrator to receive a new invitation.',
    primaryLabel: 'Back to login',
    primaryTo: '/login',
  },
  recovery_expired: {
    title: 'Reset link expired',
    message: 'Your password reset link has expired. Request a new password reset email.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
  otp_expired: {
    title: 'Link expired',
    message: 'Your password reset link has expired. Request a new password reset email.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
  access_denied: {
    title: 'Authentication denied',
    message: 'Access was denied for this link. If this is an employee invitation, contact your administrator.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
  invalid_token: {
    title: 'Invalid verification link',
    message: 'This verification link is invalid or incomplete. Request a new link or contact your administrator.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
  token_already_used: {
    title: 'Link already used',
    message: 'This verification link has already been used. Request a new link or sign in with your password.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
  session_missing: {
    title: 'Session expired',
    message: 'Your verification session is missing or timed out. Request a new link to continue.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
  invalid_credentials: {
    title: 'Sign-in could not be verified',
    message: 'Your credentials could not be verified. Check your email and password or reset your password.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
  missing_params: {
    title: 'Incomplete verification link',
    message: 'No authentication token was found in this link. Open the latest link from your email or request a new one.',
    primaryLabel: 'Request a New Reset Link',
    primaryTo: '/auth/forgot-password',
  },
};

export default function AuthErrorPage() {
  const [params] = useSearchParams();
  const rawReason = params.get('reason') ?? 'invalid_token';
  const detail = ERROR_DETAILS[rawReason as AuthErrorReason] ?? ERROR_DETAILS.invalid_token;

  return (
    <AuthCard
      title={detail.title}
      subtitle="TeamAttend could not complete authentication for this link."
      footer={
        <p className="auth-switch">
          Need an employee invitation? Contact your TeamAttend Super Admin.
        </p>
      }
    >
      <div className="leave-form" aria-live="polite">
        <Alert tone="error">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <span>{detail.message}</span>
          </div>
        </Alert>

        <Link className="btn primary full" to={detail.primaryTo}>
          {detail.primaryLabel}
          <ArrowRight size={16} />
        </Link>

        {detail.primaryTo !== '/login' && (
          <Link className="btn ghost full" to="/login">
            Back to login
          </Link>
        )}
      </div>
    </AuthCard>
  );
}
