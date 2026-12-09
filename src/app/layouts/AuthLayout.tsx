import { Suspense } from 'react';
import { Outlet } from 'react-router-dom';
import { CalendarDays, Check, Clock3 } from 'lucide-react';
import { InlineLoading } from '@/components/feedback/LoadingScreen';

export default function AuthLayout() {
  return (
    <div className="auth-page">
      <div className="auth-brand-panel">
        <div className="brand auth-brand">
          <div className="brand-icon">
            <Check size={21} />
          </div>
          <span>
            TeamAttend<small>Attendance & Leave Tracker</small>
          </span>
        </div>
        <div className="auth-illustration" aria-hidden="true">
          <div className="art-orbit orbit-one" />
          <div className="art-orbit orbit-two" />
          <div className="calendar-art">
            <CalendarDays size={48} />
            <Check size={22} />
          </div>
          <div className="clock-art">
            <Clock3 size={57} />
          </div>
          <div className="art-spark a1">✦</div>
          <div className="art-spark a2">✧</div>
        </div>
        <div className="auth-points">
          <span>
            <Check size={14} />
            Clock in / Clock out
          </span>
          <span>
            <Check size={14} />
            Leave tracking
          </span>
          <span>
            <Check size={14} />
            Automatic attendance
          </span>
        </div>
        <div className="auth-tagline">
          Your Time. Your Attendance.
          <br />
          <b>Your Balance.</b>
        </div>
      </div>
      <div className="auth-main">
        <Suspense fallback={<InlineLoading />}>
          <Outlet />
        </Suspense>
        <div className="auth-copyright">
          © {new Date().getFullYear()} TeamAttend <span>·</span> Built for better workdays
        </div>
      </div>
    </div>
  );
}
