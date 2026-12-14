import { Link } from 'react-router-dom';
import { ArrowRight, Leaf } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/features/auth/hooks/useSession';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { formatDate } from '@/utils/date';
import { BalanceFigures } from '@/features/ledger/components/BalanceFigures';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { LeaveForm } from '../components/LeaveForm';
import { useMyLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '@/services/supabase/leave.service';

export default function RecordLeavePage() {
  const { profile } = useSession();
  const { config } = useOfficeConfig();
  const today = useOfficeToday();
  const { data, error, retry } = useMyLeave(profile?.uid);
  const recent = sortByStartDesc(data).slice(0, 5);
  const balance = useLeaveBalance(profile);

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Request leave"
        description={
          config.employeesCanRecordOwnLeave
            ? 'Submit a leave request for admin review and approval.'
            : 'Your leave balance and recent leave. Your administrator records leave for you.'
        }
      />
      <div className="content-grid">
        {profile && config.employeesCanRecordOwnLeave && <LeaveForm profile={profile} today={today} />}
        {!config.employeesCanRecordOwnLeave && (
          <Card title="Leave is recorded by your administrator" className="leave-form-card">
            <EmptyState text="Contact your administrator to add or change leave. Your entries appear here and in leave history." />
          </Card>
        )}
        <Card title="Recent leave" subtitle="Your latest recorded entries" className="activity-card">
          {error ? (
            <InlineError message={error} onRetry={retry} />
          ) : recent.length ? (
            <div className="activity-list">
              {recent.map((r) => (
                <div className="activity-row" key={r.id}>
                  <div className="activity-icon">
                    <Leaf size={15} />
                  </div>
                  <span className="activity-copy">
                    <b>
                      {formatDate(r.startDate, 'MMM D, YYYY')}
                      {r.endDate !== r.startDate ? ` – ${formatDate(r.endDate, 'MMM D')}` : ''}
                    </b>
                    <small>
                      {r.leaveTypeName ? `${r.leaveTypeName} · ` : ''}
                      {r.reason || r.leaveType}
                    </small>
                  </span>
                  <Badge
                    tone={
                      r.status === 'pending'
                        ? 'orange'
                        : r.status === 'rejected'
                          ? 'danger'
                          : r.status === 'cancelled'
                            ? 'grey'
                            : 'purple'
                    }
                  >
                    {r.status === 'pending'
                      ? `Pending (${r.duration}d)`
                      : r.status === 'rejected'
                        ? 'Rejected'
                        : r.status === 'cancelled'
                          ? 'Cancelled'
                          : `${r.duration}d`}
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
      <Card title="Leave balance" subtitle="From the leave ledger, plus this month's projected figures">
        <BalanceFigures
          balance={balance.balance}
          loading={balance.loading}
          error={balance.error}
          noPolicyAssigned={balance.noPolicyAssigned}
          onRetry={balance.retry}
        />
      </Card>
    </>
  );
}
