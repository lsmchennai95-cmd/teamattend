import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { AppLogo } from '@/components/brand/AppLogo';

function initialsOf(name?: string): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function HomeHeader({
  name,
  photoUrl,
  hasUnreadNotifications,
  onOpenNotifications,
}: {
  name?: string;
  photoUrl?: string | null;
  hasUnreadNotifications: boolean;
  onOpenNotifications: () => void;
}) {
  const displayName = name?.trim() || 'Employee';
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedUrl(null);
  }, [photoUrl]);

  const showImg = Boolean(photoUrl && photoUrl !== failedUrl);

  return (
    <header className="m-home-header">
      <div className="m-home-brand">
        <div className="m-home-brand-tile">
          <AppLogo variant="mark" size={32} className="m-home-brand-mark" />
        </div>
        <div className="m-home-brand-copy">
          <span className="m-home-brand-name">TeamAttend</span>
          <span className="m-home-brand-tagline">Attendance • Leave • Team</span>
        </div>
      </div>

      <div className="m-home-actions">
        <button
          type="button"
          className="m-home-bell-btn"
          aria-label={hasUnreadNotifications ? 'Notifications, unread items' : 'Notifications'}
          onClick={onOpenNotifications}
        >
          <Bell size={19} aria-hidden="true" />
          {hasUnreadNotifications && <span className="m-home-bell-dot" aria-hidden="true" />}
        </button>

        <div className="m-home-avatar" aria-label={displayName} title={displayName}>
          {showImg ? (
            <img src={photoUrl!} alt={displayName} onError={() => setFailedUrl(photoUrl ?? null)} />
          ) : (
            <span aria-hidden="true">{initialsOf(displayName)}</span>
          )}
        </div>
      </div>
    </header>
  );
}
