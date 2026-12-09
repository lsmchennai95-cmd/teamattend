import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/lib/firebase';
import type { LeavePolicy } from '@/types';
import { formatDate } from '@/utils/date';
import { subscribePolicies } from '../services/policyService';

const COLUMNS: Column<WithId<LeavePolicy>>[] = [
  { key: 'name', header: 'Policy', render: (r) => r.name, searchValue: (r) => r.name ?? '' },
  { key: 'type', header: 'Employment', render: (r) => r.employmentType, searchValue: (r) => r.employmentType ?? '' },
  { key: 'credit', header: 'Monthly credit', render: (r) => `${r.monthlyLeaveCredit ?? 0}d` },
  { key: 'late', header: 'Allowed lates', render: (r) => r.allowedLateCount ?? 0 },
  { key: 'deduction', header: 'Late deduction', render: (r) => `${r.lateDeduction ?? 0}d` },
  {
    key: 'carry',
    header: 'Carry-forward',
    render: (r) =>
      r.carryForwardEnabled
        ? r.maximumCarryForward === undefined
          ? 'No cap'
          : `Up to ${r.maximumCarryForward}d`
        : 'Disabled',
  },
  {
    key: 'effective',
    header: 'Effective',
    render: (r) =>
      `${formatDate(r.effectiveFrom, 'MMM D, YYYY')}${r.effectiveUntil ? ` – ${formatDate(r.effectiveUntil, 'MMM D, YYYY')}` : ''}`,
  },
  {
    key: 'status',
    header: 'Status',
    render: (r) => <Badge tone={r.status === 'active' ? 'green' : 'grey'}>{r.status}</Badge>,
  },
];

export default function LeavePoliciesPage() {
  const { data, loading, error } = useLiveQuery<WithId<LeavePolicy>[]>(subscribePolicies, []);
  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Leave policies"
        description="Monthly credit, late allowance and carry-forward rules. Policy changes are made with trusted admin tooling."
      />
      <DataTable
        rows={data}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        emptyText="No leave policies configured yet."
      />
    </>
  );
}
