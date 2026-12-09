import { useMemo } from 'react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { LEAVE_COLUMNS, type LeaveRow } from '../components/leaveColumns';
import { useAllLeave } from '../hooks/useLeave';
import { sortByStartDesc } from '../services/leaveRecordService';

type Row = LeaveRow & { employeeName: string };

const COLUMNS: Column<Row>[] = [
  { key: 'employee', header: 'Employee', render: (r) => r.employeeName, searchValue: (r) => r.employeeName },
  ...LEAVE_COLUMNS,
];

export default function AdminLeaveRecordsPage() {
  const leave = useAllLeave();
  const directory = useEmployeeDirectory();
  const rows = useMemo<Row[]>(
    () =>
      sortByStartDesc(leave.data).map((r) => ({
        ...r,
        employeeName: directory.byUid.get(r.employeeUid)?.name ?? 'Unknown employee',
      })),
    [leave.data, directory.byUid],
  );
  return (
    <>
      <PageHeader
        eyebrow="TEAM MANAGEMENT"
        title="Leave records"
        description="All leave recorded by your team. Corrections require trusted admin tooling."
      />
      <DataTable
        rows={rows}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        loading={leave.loading}
        error={leave.error ?? directory.error}
        emptyText="No leave has been recorded yet."
      />
    </>
  );
}
