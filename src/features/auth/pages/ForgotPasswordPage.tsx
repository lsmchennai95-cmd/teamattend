import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Mail } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { resetPassword } from '@/services/supabase/auth.service';
import { SupabaseNotConfiguredError } from '@/services/supabase/client';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';

const NEUTRAL_SUCCESS = "If an account exists for this email, we've sent a reset link";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setResult(null);
    setBusy(true);
    try {
      await resetPassword(email);
      setResult({ tone: 'success', text: NEUTRAL_SUCCESS });
    } catch (err) {
      const msg = toErrorMessage(err, 'Unable to send reset link. Try again.');
      if (/rate limit|too many/i.test(msg)) {
        setResult({
          tone: 'error',
          text: 'Too many reset emails were requested. Please wait a few minutes before trying again.',
        });
      } else if (err instanceof SupabaseNotConfiguredError || /network|fetch/i.test(msg)) {
        setResult({ tone: 'error', text: msg });
      } else {
        setResult({ tone: 'success', text: NEUTRAL_SUCCESS });
      }
    } finally {
      setBusy(false);
    }
  };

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
        <button className="btn primary full" disabled={busy}>
          {busy ? 'Sending…' : 'Send reset link'}
          <ArrowRight size={16} />
        </button>
      </form>
    </AuthCard>
  );
}
