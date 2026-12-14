import { useState } from 'react';
import { Bell, CalendarDays, ChevronRight, Menu } from 'lucide-react';
import { officeNow } from '@/utils/date';

export function Topbar({
  title,
  onMenu,
  noticeText,
}: {
  title: string;
  userName?: string;
  onMenu: () => void;
  noticeText?: string;
}) {
  const [bellOpen, setBellOpen] = useState(false);

  return (
    <header className="topbar">
      <button type="button" className="hamburger" onClick={onMenu} aria-label="Open menu">
        <Menu size={20} />
      </button>
      <nav className="crumb" aria-label="Breadcrumb">
        <span>Workspace</span>
        <ChevronRight size={15} aria-hidden="true" />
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
            aria-label="Notifications"
            aria-expanded={bellOpen}
            onClick={() => setBellOpen((o) => !o)}
          >
            <Bell size={18} aria-hidden="true" />
          </button>
          {bellOpen && (
            <div className="bell-popover" role="region" aria-label="Workspace notifications">
              <strong>Notifications</strong>
              <p>{noticeText ?? 'All workspace systems are up to date.'}</p>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
