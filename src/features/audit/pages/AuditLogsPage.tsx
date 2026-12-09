import { useMemo } from 'react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/lib/firebase';
import type { AuditLog } from '@/types';
import { formatDateTime } from '@/utils/date';
import { subscribeAuditLogs } from '../services/auditService';

const COLUMNS: Column<WithId<AuditLog>>[] = [
  { key: 'time', header: 'When', render: (r) => formatDateTime(r.timestamp) },
  { key: 'action', header: 'Action', render: (r) => r.action, searchValue: (r) => r.action ?? '' },
  { key: 'actor', header: 'Actor', render: (r) => r.actorUid ?? '—', searchValue: (r) => r.actorUid ?? '' },
  {
    key: 'target',
    header: 'Target employee',
    render: (r) => r.targetEmployeeUid ?? '—',
    searchValue: (r) => r.targetEmployeeUid ?? '',
  },
];

export default function AuditLogsPage() {
  const { data, loading, error } = useLiveQuery<WithId<AuditLog>[]>(subscribeAuditLogs, []);
  const rows = useMemo(
    () => data.slice().sort((a, b) => (b.timestamp?.toMillis() ?? 0) - (a.timestamp?.toMillis() ?? 0)),
    [data],
  );
  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Audit logs"
        description="Administrative changes, appended by trusted server tooling."
      />
      <DataTable
        rows={rows}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        emptyText="No audit entries yet."
      />
    </>
  );
}
