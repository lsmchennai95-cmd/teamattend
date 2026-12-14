import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, LockKeyhole, Mail } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { login } from '@/services/supabase/auth.service';

interface LoginState {
  notice?: string;
}

export default function LoginPage() {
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

  return (
    <AuthCard
      title="Welcome back"
      subtitle="Sign in to your account to continue."
      footer={
        <p className="auth-switch">
          New to TeamAttend? <Link to="/register">Request an account</Link>
        </p>
      }
    >
      <form onSubmit={submit}>
        {state.notice && <Alert tone="success">{state.notice}</Alert>}
        <AuthField
          label="Work email"
          icon={<Mail size={16} />}
          type="email"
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
