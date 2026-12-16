import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { AppLogo } from '@/components/brand/AppLogo';
import { InstallPromptBanner } from '@/components/pwa/InstallPromptBanner';

interface MobileAuthShellProps {
  logoWidth?: number;
  backTo?: string;
  backLabel?: string;
  badge?: ReactNode;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * Shared mobile auth layout (< 768px) with soft lavender-to-sky radial glows,
 * centered logo, heading block, elevated card, and bottom footer.
 */
export function MobileAuthShell({
  logoWidth = 200,
  backTo,
  backLabel = 'Back to sign in',
  badge,
  title,
  subtitle,
  children,
  footer,
}: MobileAuthShellProps) {
  const logoHeight = Math.round(logoWidth / 3);

  return (
    <div className="m-auth-page">
      <div className="m-auth-glows" aria-hidden="true">
        <span className="m-auth-glow-top" />
        <span className="m-auth-glow-bottom" />
      </div>

      <header className="m-auth-top">
        {backTo && (
          <div className="m-auth-back-row">
            <Link to={backTo} className="m-auth-back-btn" aria-label={backLabel}>
              <ArrowLeft size={20} aria-hidden="true" />
            </Link>
          </div>
        )}
        <div className="m-auth-logo-wrap" style={{ width: logoWidth }}>
          <AppLogo variant="full" height={logoHeight} className="m-auth-logo-img" />
        </div>
      </header>

      <main className="m-auth-mid">
        <div className="m-auth-install">
          <InstallPromptBanner />
        </div>

        <div className="m-auth-head">
          {badge && <div className="m-auth-badge-wrap">{badge}</div>}
          <h1 className="m-auth-title">{title}</h1>
          <p className="m-auth-subtitle">{subtitle}</p>
        </div>

        <div className="m-auth-card">{children}</div>
      </main>

      {footer && <footer className="m-auth-bottom">{footer}</footer>}
    </div>
  );
}
