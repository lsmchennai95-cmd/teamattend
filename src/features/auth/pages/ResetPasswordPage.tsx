import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { EmailOtpType, User } from '@supabase/supabase-js';
import { ArrowRight, Check, LockKeyhole } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { useIsMobile } from '@/hooks/useIsMobile';
import {
  exchangeAuthCode,
  signOut,
  subscribePasswordRecoverySession,
  updatePassword,
  verifyAuthOtpToken,
} from '@/services/supabase/auth.service';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { MobileAuthShell } from '../components/MobileAuthShell';
import { MobilePasswordSetupForm } from '../components/MobilePasswordSetupForm';
import { PasswordStrengthMeter } from '../components/PasswordStrengthMeter';

const SESSION_WAIT_MS = 2500;
const INVALID_LINK_MESSAGE = 'This link is invalid or has expired';
const VALID_OTP_TYPES = new Set<EmailOtpType>(['invite', 'recovery', 'signup', 'email', 'magiclink']);

function isInvitedAccount(user: User | null, urlType: string | null): boolean {
  if (urlType === 'invite') return true;
  if (urlType === 'recovery') return false;
  if (!user) return false;
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  if (meta.password_set === false) return true;
  return !user.last_sign_in_at;
}

function extractFirstName(user: User | null): string {
  const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const rawName =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    '';
  const trimmed = rawName.trim();
  if (!trimmed) return '';
  return trimmed.split(/\s+/)[0] ?? '';
}

export default function ResetPasswordPage() {
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const initialUrlRef = useRef<{
    type: string | null;
    code: string | null;
    tokenHash: string | null;
    hasError: boolean;
  } | null>(null);
  if (!initialUrlRef.current) {
    const hashParams = new URLSearchParams(
      typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : '',
    );
    initialUrlRef.current = {
      type: searchParams.get('type') ?? hashParams.get('type'),
      code: searchParams.get('code'),
      tokenHash: searchParams.get('token_hash'),
      hasError: Boolean(
        searchParams.get('error') ||
          searchParams.get('error_description') ||
          searchParams.get('error_code') ||
          hashParams.get('error') ||
          hashParams.get('error_description') ||
          hashParams.get('error_code'),
      ),
    };
  }

  const exchangeRanRef = useRef(false);
  const [checking, setChecking] = useState(true);
  const [hasSession, setHasSession] = useState(false);
  const [sessionUser, setSessionUser] = useState<User | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const isInvite = isInvitedAccount(sessionUser, initialUrlRef.current.type);
  const firstName = extractFirstName(sessionUser);

  useEffect(() => {
    const snapshot = initialUrlRef.current;
    if (!snapshot || snapshot.hasError) {
      setHasSession(false);
      setChecking(false);
      return;
    }

    let active = true;
    let resolved = false;

    const markReady = (user: User | null) => {
      if (!active) return;
      resolved = true;
      setSessionUser(user);
      setHasSession(true);
      setChecking(false);
    };

    const unsubscribe = subscribePasswordRecoverySession((valid, user) => {
      if (valid) markReady(user);
    });

    if (snapshot.code && !exchangeRanRef.current) {
      exchangeRanRef.current = true;
      void exchangeAuthCode(snapshot.code).then(({ data, error: exErr }) => {
        if (!active) return;
        if (exErr) {
          resolved = true;
          setHasSession(false);
          setChecking(false);
          return;
        }
        if (data.session?.user) markReady(data.session.user);
      });
    } else if (
      snapshot.tokenHash &&
      snapshot.type &&
      VALID_OTP_TYPES.has(snapshot.type as EmailOtpType) &&
      !exchangeRanRef.current
    ) {
      exchangeRanRef.current = true;
      void verifyAuthOtpToken(snapshot.tokenHash, snapshot.type as EmailOtpType).then(({ data, error: otpErr }) => {
        if (!active) return;
        if (otpErr) {
          resolved = true;
          setHasSession(false);
          setChecking(false);
          return;
        }
        if (data.session?.user || data.user) markReady(data.session?.user ?? data.user ?? null);
      });
    }

    const timer = window.setTimeout(() => {
      if (active && !resolved) {
        setHasSession(false);
        setChecking(false);
      }
    }, SESSION_WAIT_MS);

    return () => {
      active = false;
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => {
      navigate('/auth/login', {
        replace: true,
        state: { notice: 'Password updated, please sign in.' },
      });
    }, 1500);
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
      setSuccess('Password set. Redirecting you to sign in…');
    } catch (err) {
      setError(toErrorMessage(err, 'Unable to update password. Try requesting a new link.'));
      setBusy(false);
    }
  };

  if (isMobile) {
    const mobileTitle = isInvite
      ? firstName
        ? `Welcome, ${firstName}`
        : 'Welcome, there'
      : 'Reset your password';
    const mobileBadge = isInvite ? (
      <span className="m-auth-invite-chip">
        <Check size={14} strokeWidth={2.5} aria-hidden="true" />
        <span>Invitation accepted</span>
      </span>
    ) : undefined;

    return (
      <MobileAuthShell
        logoWidth={200}
        badge={mobileBadge}
        title={mobileTitle}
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
            <span>Verifying your secure link…</span>
          </div>
        ) : !hasSession ? (
          <div className="m-auth-form" aria-live="polite">
            <div className="m-auth-error" role="alert">
              {INVALID_LINK_MESSAGE}
            </div>
            <Link className="m-auth-submit" to="/auth/forgot-password">
              <span>Request a new link</span>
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
          <Link to="/auth/login">Back to login</Link>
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
          <Alert tone="error">{INVALID_LINK_MESSAGE}</Alert>
          <Link className="btn primary full" to="/auth/forgot-password">
            Request a new link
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
