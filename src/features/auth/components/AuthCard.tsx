import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { AppLogo } from '@/components/brand/AppLogo';
import { supabaseConfigError } from '@/services/supabase/client';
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
        <div className="auth-brand-logo-pill is-compact">
          <AppLogo variant="full" height={28} />
        </div>
      </div>
      <div className="eyebrow">TEAMATTEND WORKSPACE</div>
      <h1>{title}</h1>
      <p className="auth-sub">{subtitle}</p>
      {supabaseConfigError && (
        <div className="auth-config-error">
          <Alert tone="error">{supabaseConfigError}</Alert>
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
