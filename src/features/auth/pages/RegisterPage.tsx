import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, LockKeyhole, Mail, Users } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { toErrorMessage } from '@/utils/errors';
import { AuthCard } from '../components/AuthCard';
import { AuthField } from '../components/AuthField';
import { requestAccess } from '@/services/supabase/auth.service';

export default function RegisterPage() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) return setError('Enter your full name.');
    setBusy(true);
    try {
      await requestAccess(name, email, password);
      navigate('/login', {
        replace: true,
        state: { notice: 'Access requested. You can sign in once an administrator links your employee profile.' },
      });
    } catch (err) {
      setError(toErrorMessage(err, 'Unable to request access. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard
      title="Create your account"
      subtitle="Use your pre-registered work email to request access."
      footer={
        <p className="auth-switch">
          <Link to="/login">Back to sign in</Link>
        </p>
      }
    >
      <form onSubmit={submit}>
        <AuthField
          label="Full name"
          icon={<Users size={16} />}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
          placeholder="Your name"
          autoComplete="name"
        />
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
        <AuthField
          label="Password"
          icon={<LockKeyhole size={16} />}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={8}
          placeholder="At least 8 characters"
          autoComplete="new-password"
        />
        {error && <Alert tone="error">{error}</Alert>}
        <button className="btn primary full" disabled={busy}>
          {busy ? 'Please wait…' : 'Request access'}
          <ArrowRight size={16} />
        </button>
      </form>
    </AuthCard>
  );
}
