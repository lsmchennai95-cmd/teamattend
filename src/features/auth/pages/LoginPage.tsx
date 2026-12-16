import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, LockKeyhole, Mail } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { useIsMobile } from '@/hooks/useIsMobile';
import { login } from '@/services/supabase/auth.service';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { MobileAuthShell } from '../components/MobileAuthShell';

interface LoginState {
  notice?: string;
}

export default function LoginPage() {
  const isMobile = useIsMobile();
  const state = (useLocation().state as LoginState | null) ?? {};
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      // On success PublicOnlyRoute redirects to the role home (or the original destination).
      await login(email, password, remember);
    } catch (err) {
      setError(toErrorMessage(err, 'Unable to sign in. Try again.'));
      setBusy(false);
    }
  };

  if (isMobile) {
    return (
      <MobileAuthShell
        logoWidth={200}
        title="Welcome back"
        subtitle="Sign in to check in, track attendance and manage your leave."
        footer={
          <>
            <p className="m-auth-footer-note">Need an account? Ask your office admin for an invite.</p>
            <p className="m-auth-footer-kicker">ATTENDANCE • LEAVE • TEAM</p>
          </>
        }
      >
        <form className="m-auth-form" onSubmit={submit}>
          {state.notice && (
            <div className="m-auth-success" role="status">
              {state.notice}
            </div>
          )}
          <AuthField
            variant="mobile"
            label="Work email"
            icon={<Mail size={19} />}
            type="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus
            placeholder="you@company.com"
            autoComplete="email"
          />
          <AuthField
            variant="mobile"
            label="Password"
            icon={<LockKeyhole size={19} />}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            placeholder="At least 8 characters"
            autoComplete="current-password"
          />
          <div className="m-auth-options">
            <label className="m-auth-check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <span>Remember me</span>
            </label>
            <Link to="/auth/forgot-password" className="m-auth-forgot-link">
              Forgot password?
            </Link>
          </div>
          <div aria-live="polite">
            {error && (
              <div className="m-auth-error" role="alert">
                {error}
              </div>
            )}
          </div>
          <button type="submit" className="m-auth-submit" disabled={busy}>
            {busy && <span className="m-auth-spinner" aria-hidden="true" />}
            <span>{busy ? 'Signing in…' : 'Sign in'}</span>
          </button>
        </form>
      </MobileAuthShell>
    );
  }

  return (
    <AuthCard
      title="Welcome back"
      subtitle="Sign in to your account to continue."
      footer={
        <p className="auth-switch">
          Need an account? Ask your office admin to invite you.
        </p>
      }
    >
      <form onSubmit={submit}>
        {state.notice && <Alert tone="success">{state.notice}</Alert>}
        <AuthField
          label="Work email"
          icon={<Mail size={16} />}
          type="email"
          inputMode="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoFocus
          placeholder="you@company.com"
          autoComplete="email"
        />
        <AuthField
          label="Password"
          icon={<LockKeyhole size={16} />}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={8}
          placeholder="At least 8 characters"
          autoComplete="current-password"
        />
        <div aria-live="polite">
          {error && <Alert tone="error">{error}</Alert>}
        </div>
        <div className="form-options">
          <label className="check-label">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember me
          </label>
          <Link to="/auth/forgot-password">Forgot password?</Link>
        </div>
        <button className="btn primary full" disabled={busy}>
          {busy ? 'Please wait…' : 'Sign in'}
          <ArrowRight size={16} />
        </button>
      </form>
    </AuthCard>
  );
}
