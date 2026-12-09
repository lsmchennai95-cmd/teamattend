import { NavLink } from 'react-router-dom';
import { Check, ChevronDown, CircleHelp, LogOut, X } from 'lucide-react';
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
    <aside className={`sidebar ${open ? 'open' : ''}`}>
      <div className="brand">
        <div className="brand-icon">
          <Check size={21} />
        </div>
        <span>
          TeamAttend<small>Attendance & Leave Tracker</small>
        </span>
        <button className="mobile-close" onClick={onClose} aria-label="Close menu">
          <X />
        </button>
      </div>
      {sections.map((section, i) => (
        <div key={section.label}>
          <div className={`workspace-label ${i > 0 ? 'extra' : ''}`}>
            {section.label} {i === 0 && <ChevronDown size={13} />}
          </div>
          <nav>
            {section.items.map(({ label, path, icon: Icon }) => (
              <NavLink
                key={path}
                to={path}
                onClick={onClose}
                className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
              >
                <Icon size={17} />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>
        </div>
      ))}
      <div className="sidebar-bottom">
        <div className="help-card">
          <div className="help-icon">
            <CircleHelp size={16} />
          </div>
          <b>Need a hand?</b>
          <small>Contact your TeamAttend administrator</small>
        </div>
        <div className="user-mini">
          <div className="avatar">{userName?.slice(0, 1) ?? 'U'}</div>
          <span>
            <b>{userName}</b>
            <small>{userCaption}</small>
          </span>
          <button title="Sign out" aria-label="Sign out" onClick={onSignOut}>
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}
