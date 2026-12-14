import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Mail } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { resetPassword } from '@/services/supabase/auth.service';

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
      setResult({ tone: 'success', text: 'If an account exists for this email, a reset link has been sent.' });
    } catch (err) {
      setResult({ tone: 'error', text: toErrorMessage(err, 'Unable to send reset link. Try again.') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard
      title="Reset your password"
      subtitle="We’ll email you a secure reset link."
      footer={
        <p className="auth-switch">
          <Link to="/login">Back to sign in</Link>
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
          placeholder="you@company.com"
          autoComplete="email"
        />
        {result && <Alert tone={result.tone}>{result.text}</Alert>}
        <button className="btn primary full" disabled={busy}>
          {busy ? 'Please wait…' : 'Send reset link'}
          <ArrowRight size={16} />
        </button>
      </form>
    </AuthCard>
  );
}
