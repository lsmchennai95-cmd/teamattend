import type { ReactNode } from 'react';
import { Outlet } from 'react-router-dom';
import { Check, CheckCircle2 } from 'lucide-react';
import { InstallPromptBanner } from '@/components/pwa/InstallPromptBanner';
import { officeNow } from '@/utils/date';

const HIGHLIGHTS = [
  'One-tap clock-in and clock-out in office time (IST)',
  'Live leave balance and free late-allowance tracking',
  'Policy-driven monthly summaries and holiday calendar',
];

export function AuthLayout({ children }: { children?: ReactNode }) {
  return (
    <div className="auth-page">
      <aside className="auth-brand-panel" aria-label="TeamAttend overview">
        <div className="auth-brand-top">
          <div className="brand-icon" aria-hidden="true">
            <Check size={22} strokeWidth={2.5} />
          </div>
          <div>
            <b>TeamAttend</b>
            <small>Attendance &amp; Leave</small>
          </div>
        </div>

        <div className="auth-brand-copy">
          <h2>Calm, transparent attendance and leave tracking.</h2>
          <p>
            Built for teams that want clear daily clock-in records, predictable leave balances, and policy-backed
            monthly ledgers.
          </p>
          <ul className="auth-feature-list">
            {HIGHLIGHTS.map((item) => (
              <li key={item}>
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="auth-brand-foot">
          TeamAttend Workspace · {officeNow().year()}
        </div>
      </aside>

      <main className="auth-main">
        <div style={{ width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <InstallPromptBanner />
          {children ?? <Outlet />}
        </div>
      </main>
    </div>
  );
}

export default AuthLayout;
