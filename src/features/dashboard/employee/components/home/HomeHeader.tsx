import { Bell, Plus } from 'lucide-react';
import { officeNow } from '@/utils/date';

function istGreeting(): string {
  const h = officeNow().hour();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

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
  onOpenNewLeave,
}: {
  name?: string;
  photoUrl?: string | null;
  hasUnreadNotifications: boolean;
  onOpenNotifications: () => void;
  onOpenNewLeave: () => void;
}) {
  const greeting = istGreeting();
  const displayName = name?.trim() || 'Employee';

  return (
    <header className="m-home-header">
      <div className="m-home-avatar" aria-hidden="true">
        {photoUrl ? <img src={photoUrl} alt="" /> : initialsOf(displayName)}
      </div>

      <div className="m-home-identity">
        <span className="m-home-greeting">{greeting}</span>
        <h1 className="m-home-name">{displayName}</h1>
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

        <button
          type="button"
          className="m-home-plus-btn"
          aria-label="New leave request"
          onClick={onOpenNewLeave}
        >
          <Plus size={20} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
