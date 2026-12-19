import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Bell, LogOut, Menu } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Drawer } from '@/components/ui/Dialog';
import type { AppNotification } from '@/types';
import { formatDateTime, officeNow } from '@/utils/date';
import { BottomTabs } from './BottomTabs';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import type { NavItem, NavSection } from './types';

const COLLAPSE_STORAGE_KEY = 'ta.sidebarCollapsed';

function readCollapsedPreference(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage?.getItem(COLLAPSE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function AppShell({
  sections,
  title,
  userName,
  userCaption,
  onSignOut,
  bottomTabs,
  isMobileHome = false,
  noticeText,
  notifications = [],
  unreadCount = 0,
  onMarkAllRead,
  children,
}: {
  sections: NavSection[];
  title: string;
  userName?: string;
  userCaption?: string;
  onSignOut: () => void;
  bottomTabs: Array<NavItem & { shortLabel?: string }>;
  isMobileHome?: boolean;
  noticeText?: string;
  notifications?: AppNotification[];
  unreadCount?: number;
  onMarkAllRead?: () => void | Promise<void>;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsedPreference);
  const [moreOpen, setMoreOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const firstName = userName?.trim().split(' ')[0] || 'there';
  const allItems = sections.flatMap((s) => s.items);

  useEffect(() => {
    setMenuOpen(false);
    setMoreOpen(false);
  }, [pathname]);

  const toggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem(COLLAPSE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage quota or restricted context
      }
      return next;
    });
  };

  return (
    <div className={`app-shell ${collapsed ? 'sidebar-is-collapsed' : ''}`.trim()}>
      <Sidebar
        sections={sections}
        open={menuOpen}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        onClose={() => setMenuOpen(false)}
        userName={userName}
        userCaption={userCaption}
        onSignOut={onSignOut}
      />
      <main className="main">
        <Topbar
          title={title}
          userName={userName}
          onMenu={() => setMenuOpen((o) => !o)}
          noticeText={noticeText}
          notifications={notifications}
          unreadCount={unreadCount}
          onMarkAllRead={onMarkAllRead}
        />

        <header className={`mobile-header ${isMobileHome ? 'home' : 'compact'}`}>
          <div className="mobile-header-top">
            <div className="mobile-header-left">
              <button
                type="button"
                className="mobile-menu-btn"
                aria-label="Open navigation menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(true)}
              >
                <Menu size={20} aria-hidden="true" />
              </button>
              <div>
                <span className="mobile-date">{officeNow().format('ddd, D MMM YYYY')} · IST</span>
                <div className="mobile-greeting">{isMobileHome ? `Hello, ${firstName}` : title}</div>
              </div>
            </div>
            <div className="mobile-header-actions">
              <button
                type="button"
                className="bell-btn mobile"
                aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
                aria-expanded={bellOpen}
                onClick={() => {
                  const next = !bellOpen;
                  setBellOpen(next);
                  if (next && unreadCount > 0 && onMarkAllRead) void onMarkAllRead();
                }}
              >
                <Bell size={18} aria-hidden="true" />
                {unreadCount > 0 && <span className="m-home-bell-dot" aria-hidden="true" />}
              </button>
              <Avatar name={userName} size={40} />
            </div>
          </div>
          {bellOpen && (
            <div className="mobile-notice" role="region" aria-label="Workspace notifications">
              {notifications.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {notifications.slice(0, 6).map((n) => (
                    <div key={n.id} style={{ fontSize: 12.5 }}>
                      <strong>{n.body}</strong>{' '}
                      <span style={{ color: '#64748b' }}>({formatDateTime(n.createdAt)})</span>
                    </div>
                  ))}
                </div>
              ) : (
                noticeText ?? 'All workspace systems are up to date.'
              )}
            </div>
          )}
        </header>

        <div className={`page ${isMobileHome ? 'mobile-home-page' : ''}`}>{children}</div>
      </main>

      <BottomTabs tabs={bottomTabs} onMore={() => setMoreOpen(true)} moreActive={moreOpen} />

      <Drawer
        open={moreOpen}
        title="Navigation"
        description={userName ? `${userName} · ${userCaption ?? ''}` : undefined}
        onClose={() => setMoreOpen(false)}
      >
        <nav className="mobile-more-nav" aria-label="All workspace pages">
          {allItems.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={path}
              onClick={() => setMoreOpen(false)}
              className={({ isActive }) => `mobile-more-link ${isActive ? 'active' : ''}`}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="mobile-more-footer">
          <button
            type="button"
            className="btn ghost full"
            onClick={() => {
              setMoreOpen(false);
              onSignOut();
            }}
          >
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </button>
        </div>
      </Drawer>
    </div>
  );
}
