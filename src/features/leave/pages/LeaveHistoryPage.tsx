import { PageHeader } from '@/components/common/PageHeader';
import { DataTable } from '@/components/tables/DataTable';
import { useSession } from '@/features/auth/hooks/useSession';
import { LEAVE_COLUMNS } from '../components/leaveColumns';
import { useMyLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '../services/leaveRecordService';

export default function LeaveHistoryPage() {
  const { profile } = useSession();
  const { data, loading, error, retry } = useMyLeave(profile?.uid);
  return (
    <>
      <PageHeader eyebrow="PERSONAL SPACE" title="Leave history" description="Every leave entry you have recorded." />
      <DataTable
        rows={sortByStartDesc(data)}
        columns={LEAVE_COLUMNS}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={retry}
        emptyText="Leave entries you record will appear here."
      />
    </>
  );
}
