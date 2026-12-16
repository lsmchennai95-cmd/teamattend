import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronRight, Info, Mail } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { useIsMobile } from '@/hooks/useIsMobile';
import { resetPassword } from '@/services/supabase/auth.service';
import { SupabaseNotConfiguredError } from '@/services/supabase/client';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { MobileAuthShell } from '../components/MobileAuthShell';

const NEUTRAL_SUCCESS = "If an account exists for this email, we've sent a reset link.";
const COOLDOWN_SECONDS = 30;

export default function ForgotPasswordPage() {
  const isMobile = useIsMobile();
  const [email, setEmail] = useState('');
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [resendError, setResendError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const id = window.setTimeout(() => setCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [cooldown]);

  const sendReset = async () => {
    setBusy(true);
    setResendError('');
    if (result?.tone !== 'success') setResult(null);

    try {
      await resetPassword(email);
      setResult({ tone: 'success', text: NEUTRAL_SUCCESS });
      setCooldown(COOLDOWN_SECONDS);
    } catch (err) {
      const msg = toErrorMessage(err, 'Unable to send reset link. Try again.');
      if (/rate limit|too many/i.test(msg)) {
        const rateLimitMsg = 'Too many reset emails were requested. Please wait a few minutes before trying again.';
        if (result?.tone === 'success') setResendError(rateLimitMsg);
        else setResult({ tone: 'error', text: rateLimitMsg });
      } else if (err instanceof SupabaseNotConfiguredError || /network|fetch/i.test(msg)) {
        if (result?.tone === 'success') setResendError(msg);
        else setResult({ tone: 'error', text: msg });
      } else {
        setResult({ tone: 'success', text: NEUTRAL_SUCCESS });
        setCooldown(COOLDOWN_SECONDS);
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await sendReset();
  };

  if (isMobile) {
    return (
      <MobileAuthShell
        logoWidth={160}
        backTo="/auth/login"
        backLabel="Back to sign in"
        badge={
          <div className="m-auth-mail-tile" aria-hidden="true">
            <Mail size={26} />
          </div>
        }
        title="Reset your password"
        subtitle="Enter your work email and we will send you a link to choose a new password."
        footer={
          <Link to="/auth/login" className="m-auth-back-signin">
            Back to sign in
          </Link>
        }
      >
        {result?.tone === 'success' ? (
          <div className="m-auth-sent-state" aria-live="polite">
            <div className="m-auth-sent-icon" aria-hidden="true">
              <Check size={24} strokeWidth={2.5} />
            </div>
            <h2>Check your email</h2>
            <p>{NEUTRAL_SUCCESS}</p>
            {resendError && (
              <div className="m-auth-error" role="alert" style={{ width: '100%', textAlign: 'left' }}>
                {resendError}
              </div>
            )}
            <button
              type="button"
              className="m-auth-resend-btn"
              disabled={busy || cooldown > 0}
              onClick={() => void sendReset()}
            >
              {busy ? 'Sending…' : cooldown > 0 ? `Resend link (${cooldown}s)` : 'Resend link'}
            </button>
          </div>
        ) : (
          <form className="m-auth-form" onSubmit={submit}>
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
            <div aria-live="polite">
              {result?.tone === 'error' && (
                <div className="m-auth-error" role="alert">
                  {result.text}
                </div>
              )}
            </div>
            <button type="submit" className="m-auth-submit" disabled={busy || cooldown > 0}>
              {busy && <span className="m-auth-spinner" aria-hidden="true" />}
              <span>{busy ? 'Sending…' : 'Send reset link'}</span>
              {!busy && <ChevronRight size={18} aria-hidden="true" />}
            </button>
            <div className="m-auth-info-box">
              <Info size={16} aria-hidden="true" />
              <span>The link expires in 1 hour. Not there? Check your spam folder.</span>
            </div>
          </form>
        )}
      </MobileAuthShell>
    );
  }

  return (
    <AuthCard
      title="Forgot password"
      subtitle="Enter your work email and we’ll send you a reset link."
      footer={
        <p className="auth-switch">
          <Link to="/auth/login">Back to login</Link>
        </p>
      }
    >
      <form onSubmit={submit}>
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
        <div aria-live="polite">
          {result && <Alert tone={result.tone}>{result.text}</Alert>}
        </div>
        <button className="btn primary full" disabled={busy || cooldown > 0}>
          {busy ? 'Sending…' : cooldown > 0 ? `Resend in ${cooldown}s` : 'Send reset link'}
          <ArrowRight size={16} />
        </button>
      </form>
    </AuthCard>
  );
}
