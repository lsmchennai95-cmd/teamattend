import { Link } from 'react-router-dom';
import { ArrowRight, Leaf, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/features/auth/hooks/useSession';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { formatDate } from '@/utils/date';
import { LeaveForm } from '../components/LeaveForm';
import { useMyLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '../services/leaveRecordService';

export default function RecordLeavePage() {
  const { profile } = useSession();
  const { config } = useOfficeConfig();
  const today = useOfficeToday();
  const { data, error } = useMyLeave(profile?.uid);
  const recent = sortByStartDesc(data).slice(0, 5);

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Record leave"
        description="Add your time off directly. Entries are recorded without an approval step."
      />
      {error && <Alert tone="error">{error}</Alert>}
      <div className="content-grid">
        {profile && config.employeesCanRecordOwnLeave && <LeaveForm profile={profile} today={today} />}
        {!config.employeesCanRecordOwnLeave && (
          <Card title="Leave is recorded by your administrator" className="leave-form-card">
            <EmptyState text="Contact your administrator to add or change leave. Your entries appear here and in leave history." />
          </Card>
        )}
        <Card title="Recent leave" subtitle="Your latest recorded entries" className="activity-card">
          {recent.length ? (
            <div className="activity-list">
              {recent.map((r) => (
                <div className="activity-row" key={r.id}>
                  <div className="activity-icon">
                    <Leaf size={15} />
                  </div>
                  <span>
                    <b>
                      {formatDate(r.startDate, 'MMM D, YYYY')}
                      {r.endDate !== r.startDate ? ` – ${formatDate(r.endDate, 'MMM D')}` : ''}
                    </b>
                    <small>{r.reason || r.leaveType}</small>
                  </span>
                  <Badge tone={r.status === 'cancelled' ? 'grey' : 'purple'}>
                    {r.status === 'cancelled' ? 'Cancelled' : `${r.duration}d`}
                  </Badge>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text="Leave entries you record will appear here." />
          )}
          <Link className="inline-link" to="/employee/leave-history">
            View leave history <ArrowRight size={14} />
          </Link>
        </Card>
      </div>
      <div className="data-note">
        <ShieldCheck size={15} /> Balances are shown once the administrator configures and publishes the leave
        calculation ledger.
      </div>
    </>
  );
}
