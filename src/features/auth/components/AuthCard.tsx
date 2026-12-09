import type { ReactNode } from 'react';
import { Check, ShieldCheck } from 'lucide-react';
import { firebaseConfigError } from '@/lib/firebase';
import { Alert } from '@/components/feedback/Alert';

export function AuthCard({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <div className="auth-card">
      <div className="mobile-auth-brand">
        <div className="brand-icon">
          <Check size={19} />
        </div>
        TeamAttend
      </div>
      <div className="eyebrow">TEAMATTEND WORKSPACE</div>
      <h1>{title}</h1>
      <p className="auth-sub">{subtitle}</p>
      {firebaseConfigError && (
        <div className="auth-config-error">
          <Alert tone="error">{firebaseConfigError}</Alert>
        </div>
      )}
      {children}
      {footer}
      <div className="auth-secure">
        <ShieldCheck size={15} /> Secure, private access for your team
      </div>
    </div>
  );
}
