import { useCallback, useMemo } from 'react';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { useSession } from '@/features/auth/hooks/useSession';
import { subscribeLedger } from '@/services/supabase/leave.service';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/services/supabase/realtime';
import type { LedgerTransaction } from '@/types';
import { formatDateTime } from '@/utils/date';

const LEDGER_COLUMNS: Column<WithId<LedgerTransaction>>[] = [
  {
    key: 'month',
    header: 'Month',
    render: (r) => r.month,
    searchValue: (r) => r.month,
    sortValue: (r) => r.month,
  },
  {
    key: 'type',
    header: 'Entry',
    render: (r) => r.type.replace('_', ' '),
    searchValue: (r) => r.type,
    sortValue: (r) => r.type,
  },
  {
    key: 'amount',
    header: 'Days',
    render: (r) => <Badge tone={r.amount < 0 ? 'orange' : 'green'}>{r.amount > 0 ? `+${r.amount}` : r.amount}</Badge>,
    sortValue: (r) => r.amount,
  },
  {
    key: 'reason',
    header: 'Reason',
    render: (r) => r.reason || '—',
    searchValue: (r) => r.reason ?? '',
  },
  {
    key: 'when',
    header: 'Written',
    render: (r) => formatDateTime(r.createdAt),
  },
];

/** Signed-in employee's monthly leave ledger table. */
export function MyLedgerTable() {
  const { profile } = useSession();
  const uid = profile?.uid;

  const sub = useCallback(
    (onData: (rows: WithId<LedgerTransaction>[]) => void, onError: (e: Error) => void) =>
      subscribeLedger(uid!, onData, onError),
    [uid],
  );
  const ledger = useLiveQuery<WithId<LedgerTransaction>[]>(uid ? sub : null, []);
  const rows = useMemo(
    () => ledger.data.slice().sort((a, b) => b.month.localeCompare(a.month) || a.type.localeCompare(b.type)),
    [ledger.data],
  );

  return (
    <>
      <h2 className="section-title">Monthly leave ledger</h2>
      <DataTable
        rows={rows}
        columns={LEDGER_COLUMNS}
        rowKey={(r) => r.id}
        loading={ledger.loading}
        error={ledger.error}
        onRetry={ledger.retry}
        emptyText="No ledger entries yet. Entries appear when leave is recorded or a month is closed."
      />
    </>
  );
}
