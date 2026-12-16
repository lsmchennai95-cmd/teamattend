import { NavLink } from 'react-router-dom';
import { LogOut, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { AppLogo } from '@/components/brand/AppLogo';
import { Avatar } from '@/components/ui/Avatar';
import type { NavSection } from './types';

interface SidebarProps {
  sections: NavSection[];
  open: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onClose: () => void;
  userName?: string;
  userCaption?: string;
  onSignOut: () => void;
}

export function Sidebar({
  sections,
  open,
  collapsed,
  onToggleCollapse,
  onClose,
  userName,
  userCaption,
  onSignOut,
}: SidebarProps) {
  const isCollapsedDesktop = collapsed && !open;

  return (
    <>
      {open && <div className="sidebar-backdrop" onClick={onClose} aria-hidden="true" />}
      <aside
        className={`sidebar ${open ? 'open' : ''} ${isCollapsedDesktop ? 'collapsed' : ''}`.trim()}
        aria-label="Main navigation"
      >
        <div className="brand">
          <div className="brand-icon">
            <AppLogo variant="mark" size={28} />
          </div>
          <span className="brand-text">
            <strong>TeamAttend</strong>
            <small>Attendance &amp; Leave Management</small>
          </span>
          <button
            type="button"
            className="sidebar-collapse-btn"
            onClick={onToggleCollapse}
            aria-label={isCollapsedDesktop ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!isCollapsedDesktop}
            title={isCollapsedDesktop ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {isCollapsedDesktop ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
          <button
            type="button"
            className="mobile-close"
            onClick={onClose}
            aria-label="Close navigation menu"
            title="Close navigation menu"
          >
            <X size={20} />
          </button>
        </div>

        <div className="sidebar-scroll">
          {sections.map((section, i) => (
            <div key={section.label} className={i > 0 ? 'nav-group extra' : 'nav-group'}>
              <div className="workspace-label">{section.label}</div>
              <nav className="nav-list" aria-label={section.label}>
                {section.items.map(({ path, label, icon: Icon }) => (
                  <NavLink
                    key={path}
                    to={path}
                    onClick={onClose}
                    title={isCollapsedDesktop ? label : undefined}
                    aria-label={isCollapsedDesktop ? label : undefined}
                    className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                  >
                    <Icon size={18} strokeWidth={2} aria-hidden="true" />
                    <span className="nav-label">{label}</span>
                  </NavLink>
                ))}
              </nav>
            </div>
          ))}
        </div>

        <div className="sidebar-bottom">
          <div className="user-mini">
            <Avatar name={userName} size={38} />
            <div className="user-meta">
              <strong title={userName}>{userName ?? 'Account'}</strong>
              <span>{userCaption ?? 'Member'}</span>
            </div>
            <button
              type="button"
              className="signout-icon"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
