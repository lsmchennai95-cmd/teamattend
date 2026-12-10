import { NavLink } from 'react-router-dom';
import { Check, CircleHelp, LogOut, X } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import type { NavSection } from './types';

interface SidebarProps {
  sections: NavSection[];
  open: boolean;
  onClose: () => void;
  userName?: string;
  userCaption?: string;
  onSignOut: () => void;
}

export function Sidebar({ sections, open, onClose, userName, userCaption, onSignOut }: SidebarProps) {
  return (
    <>
      {open && <div className="sidebar-backdrop" onClick={onClose} aria-hidden="true" />}
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand">
          <div className="brand-icon" aria-hidden="true">
            <Check size={20} strokeWidth={2.6} />
          </div>
          <span className="brand-text">
            <strong>TeamAttend</strong>
            <small>Attendance &amp; Leave</small>
          </span>
          <button type="button" className="mobile-close" onClick={onClose} aria-label="Close navigation menu">
            <X size={20} />
          </button>
        </div>

        <div className="sidebar-scroll">
          {sections.map((section, i) => (
            <div key={section.label} className={i > 0 ? 'nav-group extra' : 'nav-group'}>
              <div className="workspace-label">{section.label}</div>
              <nav aria-label={section.label}>
                {section.items.map(({ label, path, icon: Icon }) => (
                  <NavLink
                    key={path}
                    to={path}
                    onClick={onClose}
                    title={label}
                    className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span className="nav-label">{label}</span>
                  </NavLink>
                ))}
              </nav>
            </div>
          ))}
        </div>

        <div className="sidebar-bottom">
          <div className="help-card">
            <div className="help-icon" aria-hidden="true">
              <CircleHelp size={16} />
            </div>
            <div>
              <b>Need a hand?</b>
              <small>Contact your TeamAttend administrator.</small>
            </div>
          </div>
          <div className="user-mini">
            <Avatar name={userName} size={40} />
            <span className="user-meta">
              <b>{userName}</b>
              <small>{userCaption}</small>
            </span>
            <button type="button" className="signout-btn" title="Sign out" aria-label="Sign out" onClick={onSignOut}>
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
