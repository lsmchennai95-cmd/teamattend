import { NavLink } from 'react-router-dom';
import { MoreHorizontal } from 'lucide-react';
import type { NavItem } from './types';

export function BottomTabs({
  tabs,
  onMore,
  moreActive,
}: {
  tabs: Array<NavItem & { shortLabel?: string }>;
  onMore: () => void;
  moreActive: boolean;
}) {
  return (
    <nav className="bottom-tabs" aria-label="Mobile navigation">
      {tabs.map(({ path, label, shortLabel, icon: Icon }) => (
        <NavLink
          key={path}
          to={path}
          className={({ isActive }) => `bottom-tab ${isActive ? 'active' : ''}`}
        >
          <Icon size={20} aria-hidden="true" />
          <span>{shortLabel ?? label}</span>
        </NavLink>
      ))}
      <button
        type="button"
        className={`bottom-tab ${moreActive ? 'active' : ''}`}
        onClick={onMore}
        aria-label="More navigation options"
      >
        <MoreHorizontal size={20} aria-hidden="true" />
        <span>More</span>
      </button>
    </nav>
  );
}
