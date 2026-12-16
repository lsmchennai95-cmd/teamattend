import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, LockKeyhole } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useSession } from '../hooks/useSession';
import {
  signOut,
  subscribePasswordRecoverySession,
  updatePassword,
} from '@/services/supabase/auth.service';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { MobileAuthShell } from '../components/MobileAuthShell';
import { MobilePasswordSetupForm } from '../components/MobilePasswordSetupForm';
import { PasswordStrengthMeter } from '../components/PasswordStrengthMeter';

const SESSION_WAIT_MS = 1800;

export default function SetPasswordPage() {
  const isMobile = useIsMobile();
  const { user } = useSession();
  const navigate = useNavigate();
  const [checking, setChecking] = useState(true);
  const [hasSession, setHasSession] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const rawName =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    '';
  const firstName = rawName.trim().split(/\s+/)[0] ?? '';

  useEffect(() => {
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
  }, []);

  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => {
      navigate('/login', {
        replace: true,
        state: { notice: 'Your password is set. Sign in to access TeamAttend.' },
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
      await updatePassword(newPassword, true);
      await signOut();
      setSuccess('Password saved! Redirecting you to sign in…');
    } catch (err) {
      setError(toErrorMessage(err, 'Could not save your password. Contact your administrator if the link expired.'));
      setBusy(false);
    }
  };

  if (isMobile) {
    return (
      <MobileAuthShell
        logoWidth={200}
        badge={
          <span className="m-auth-invite-chip">
            <Check size={14} strokeWidth={2.5} aria-hidden="true" />
            <span>Invitation accepted</span>
          </span>
        }
        title={firstName ? `Welcome, ${firstName}` : 'Welcome, there'}
        subtitle="Choose a password to finish setting up your TeamAttend account."
        footer={
          <Link to="/auth/login" className="m-auth-back-signin">
            Back to sign in
          </Link>
        }
      >
        {checking ? (
          <div className="m-auth-checking" aria-live="polite">
            <div className="spinner" aria-hidden="true" />
            <span>Verifying your invitation session…</span>
          </div>
        ) : !hasSession ? (
          <div className="m-auth-form" aria-live="polite">
            <div className="m-auth-error" role="alert">
              Your invitation link has expired. Please contact your administrator to receive a new invitation.
            </div>
            <Link className="m-auth-submit" to="/auth/login">
              <span>Back to sign in</span>
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </div>
        ) : (
          <MobilePasswordSetupForm
            newPassword={newPassword}
            confirmPassword={confirmPassword}
            onChangeNewPassword={setNewPassword}
            onChangeConfirmPassword={setConfirmPassword}
            onSubmit={submit}
            error={error}
            success={success}
            busy={busy}
          />
        )}
      </MobileAuthShell>
    );
  }

  return (
    <AuthCard
      title="Set your password"
      subtitle="Create a strong password to complete your TeamAttend onboarding."
      footer={
        <p className="auth-switch">
          <Link to="/login">Back to login</Link>
        </p>
      }
    >
      {checking ? (
        <div className="loading-inline" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <span>Verifying your invitation session…</span>
        </div>
      ) : !hasSession ? (
        <div aria-live="polite" className="leave-form">
          <Alert tone="error">
            Your invitation link has expired. Please contact your administrator to receive a new invitation.
          </Alert>
          <Link className="btn primary full" to="/login">
            Back to login
            <ArrowRight size={16} />
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} noValidate>
          <AuthField
            label="New Password"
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
            label="Confirm Password"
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
            {busy ? 'Saving password…' : 'Save password'}
            <ArrowRight size={16} />
          </button>
        </form>
      )}
    </AuthCard>
  );
}
