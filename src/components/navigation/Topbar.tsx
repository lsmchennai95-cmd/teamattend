import { CalendarDays, ChevronRight, Menu } from 'lucide-react';
import { officeNow } from '@/utils/date';

export function Topbar({ title, userName, onMenu }: { title: string; userName?: string; onMenu: () => void }) {
  return (
    <header className="topbar">
      <button className="hamburger" onClick={onMenu} aria-label="Open menu">
        <Menu />
      </button>
      <div className="crumb">
        <span>Workspace</span>
        <ChevronRight size={15} />
        <b>{title}</b>
      </div>
      <div className="top-actions">
        <div className="date-pill">
          <CalendarDays size={14} />
          {officeNow().format('ddd, MMM D, YYYY')}
        </div>
        <span className="avatar top-avatar" aria-hidden="true">
          {userName?.slice(0, 1) ?? 'U'}
        </span>
      </div>
    </header>
  );
}
