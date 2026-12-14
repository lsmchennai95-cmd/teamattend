import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import {
  signOut,
  subscribePasswordRecoverySession,
  updatePassword,
} from '@/services/supabase/auth.service';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { PasswordStrengthMeter } from '../components/PasswordStrengthMeter';

const SESSION_WAIT_MS = 1800;

export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const isInvite = searchParams.get('type') === 'invite';

  const [checking, setChecking] = useState(true);
  const [hasSession, setHasSession] = useState(false);
  const [linkProblem, setLinkProblem] = useState(
    isInvite
      ? 'Your invitation link has expired. Please contact your administrator to receive a new invitation.'
      : 'Your password reset link has expired or has already been used.',
  );
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const errCode = searchParams.get('error_code') ?? hashParams.get('error_code') ?? '';
    const errDesc = searchParams.get('error_description') ?? hashParams.get('error_description') ?? '';
    const hasUrlError = Boolean(searchParams.get('error') || hashParams.get('error') || errDesc);
    if (hasUrlError) {
      if (isInvite) {
        setLinkProblem('Your invitation link has expired. Please contact your administrator to receive a new invitation.');
      } else if (errCode === 'otp_expired' || /expired|invalid|already/i.test(errDesc)) {
        setLinkProblem('Your password reset link has expired or has already been used.');
      }
      setHasSession(false);
      setChecking(false);
      return;
    }

    let resolved = false;
    const unsubscribe = subscribePasswordRecoverySession((valid) => {
      if (valid) {
        resolved = true;
        setHasSession(true);
        setChecking(false);
      }
    });

    const timer = window.setTimeout(() => {
      if (!resolved) {
        setHasSession(false);
        setChecking(false);
      }
    }, SESSION_WAIT_MS);

    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [searchParams, isInvite]);

  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => {
      navigate('/login', {
        replace: true,
        state: { notice: 'Password updated, please sign in.' },
      });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [success, navigate]);

  const liveValidationError = (() => {
    if ((touched || newPassword.length > 0) && newPassword.length < 8) {
      return 'Password must be at least 8 characters.';
    }
    if ((touched || confirmPassword.length > 0) && confirmPassword !== newPassword) {
      return 'Passwords do not match.';
    }
    return '';
  })();

  const submitValidationError = (() => {
    if (newPassword.length < 8) return 'Password must be at least 8 characters.';
    if (confirmPassword !== newPassword) return 'Passwords do not match.';
    return '';
  })();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setError('');
    if (submitValidationError) {
      setError(submitValidationError);
      return;
    }

    setBusy(true);
    try {
      await updatePassword(newPassword, isInvite);
      await signOut();
      setSuccess('Password updated. Redirecting you to sign in…');
    } catch (err) {
      setError(toErrorMessage(err, 'Unable to update password. Try requesting a new link.'));
      setBusy(false);
    }
  };

  const title = isInvite ? 'Set your password' : 'Reset your password';
  const subtitle = isInvite
    ? 'Create a password to finish activating your TeamAttend account.'
    : 'Choose a new password for your TeamAttend account.';

  return (
    <AuthCard
      title={title}
      subtitle={subtitle}
      footer={
        <p className="auth-switch">
          <Link to="/login">Back to login</Link>
        </p>
      }
    >
      {checking ? (
        <div className="loading-inline" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <span>Verifying your secure link…</span>
        </div>
      ) : !hasSession ? (
        <div aria-live="polite" className="leave-form">
          <Alert tone="error">{linkProblem}</Alert>
          <Link className="btn primary full" to={isInvite ? '/login' : '/auth/forgot-password'}>
            {isInvite ? 'Back to login' : 'Request a New Reset Link'}
            <ArrowRight size={16} />
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} noValidate>
          <AuthField
            label="New password"
            icon={<LockKeyhole size={16} />}
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            minLength={8}
            autoFocus
            placeholder="At least 8 characters"
            autoComplete="new-password"
          />
          <PasswordStrengthMeter password={newPassword} />
          <AuthField
            label="Confirm password"
            icon={<LockKeyhole size={16} />}
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
            minLength={8}
            placeholder="Re-enter your password"
            autoComplete="new-password"
          />
          <div aria-live="polite">
            {liveValidationError && !error && <Alert tone="error">{liveValidationError}</Alert>}
            {error && <Alert tone="error">{error}</Alert>}
            {success && <Alert tone="success">{success}</Alert>}
          </div>
          <button className="btn primary full" disabled={busy || Boolean(success)}>
            {busy ? 'Updating…' : isInvite ? 'Set password' : 'Reset password'}
            <ArrowRight size={16} />
          </button>
        </form>
      )}
    </AuthCard>
  );
}
