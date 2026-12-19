import { useState } from 'react';
import { Bell, CalendarDays, Menu } from 'lucide-react';
import type { AppNotification } from '@/types';
import { formatDateTime, officeNow } from '@/utils/date';

/** Desktop header bar with context title, IST date pill and notification bell popover. */
export function Topbar({
  title,
  userName: _userName,
  onMenu,
  noticeText,
  notifications = [],
  unreadCount = 0,
  onMarkAllRead,
}: {
  title: string;
  userName?: string;
  onMenu?: () => void;
  noticeText?: string;
  notifications?: AppNotification[];
  unreadCount?: number;
  onMarkAllRead?: () => void | Promise<void>;
}) {
  void _userName;
  const [bellOpen, setBellOpen] = useState(false);

  const toggleBell = () => {
    const next = !bellOpen;
    setBellOpen(next);
    if (next && unreadCount > 0 && onMarkAllRead) {
      void onMarkAllRead();
    }
  };

  return (
    <header className="topbar">
      <nav className="crumb" aria-label="Breadcrumb">
        {onMenu && (
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label="Open navigation menu"
            onClick={onMenu}
          >
            <Menu size={20} aria-hidden="true" />
          </button>
        )}
        <span>TeamAttend</span>
        <span>/</span>
        <b>{title}</b>
      </nav>
      <div className="top-actions">
        <div className="date-pill">
          <CalendarDays size={15} aria-hidden="true" />
          <span>{officeNow().format('ddd, D MMM YYYY')} · IST</span>
        </div>
        <div className="bell-wrap">
          <button
            type="button"
            className="bell-btn"
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
            aria-expanded={bellOpen}
            onClick={toggleBell}
          >
            <Bell size={18} aria-hidden="true" />
            {unreadCount > 0 && <span className="m-home-bell-dot" aria-hidden="true" />}
          </button>
          {bellOpen && (
            <div className="bell-popover" role="region" aria-label="Workspace notifications">
              <strong>Notifications</strong>
              {notifications.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6, maxHeight: 280, overflowY: 'auto' }}>
                  {notifications.slice(0, 10).map((n) => (
                    <div
                      key={n.id}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 8,
                        background: n.isRead ? '#f8fafc' : '#f5f3ff',
                        border: '1px solid #e2e8f0',
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ fontWeight: 600, color: '#0f172a' }}>{n.body}</div>
                      <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                        {formatDateTime(n.createdAt)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p>{noticeText ?? 'All workspace systems are up to date.'}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
