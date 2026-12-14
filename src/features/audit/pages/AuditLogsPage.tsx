import { useCallback, useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Dialog } from '@/components/ui/Dialog';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import type { WithId } from '@/services/supabase/realtime';
import type { AuditLog } from '@/types';
import { formatDateTime } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { AUDIT_ACTIONS, AUDIT_PAGE_SIZE, fetchAuditLogs, type AuditFilter } from '@/services/supabase/admin.service';

const json = (v: unknown) => (v === null || v === undefined ? '—' : JSON.stringify(v, null, 2));

/** Filterable audit trail (Super Admin only: route guard, hidden nav item and RLS policies). */
export default function AuditLogsPage() {
  const directory = useEmployeeDirectory();
  const [filter, setFilter] = useState<AuditFilter>({});
  const [rows, setRows] = useState<WithId<AuditLog>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<WithId<AuditLog> | null>(null);

  const load = useCallback(async (f: AuditFilter) => {
    setLoading(true);
    setError(null);
    try {
      setRows(await fetchAuditLogs(f));
    } catch (e) {
      setError(toErrorMessage(e, 'Could not load the audit log.'));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  const set = (key: keyof AuditFilter, value: string) => setFilter((f) => ({ ...f, [key]: value || undefined }));
  const nameOf = useCallback(
    (uid?: string | null) => {
      if (!uid) return '—';
      if (uid.startsWith('system:')) return uid;
      const p = directory.byUid.get(uid);
      return p ? `${p.name} (${p.employeeId || p.role})` : uid;
    },
    [directory.byUid],
  );
  const people = useMemo(
    () => directory.data.slice().sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    [directory.data],
  );

  const columns: Column<WithId<AuditLog>>[] = [
    { key: 'time', header: 'When', render: (r) => formatDateTime(r.timestamp) },
    { key: 'action', header: 'Action', render: (r) => <code>{r.action}</code>, searchValue: (r) => r.action ?? '' },
    { key: 'actor', header: 'By', render: (r) => nameOf(r.actorUid), searchValue: (r) => nameOf(r.actorUid) },
    {
      key: 'target',
      header: 'Employee',
      render: (r) => nameOf(r.targetEmployeeUid),
      searchValue: (r) => nameOf(r.targetEmployeeUid),
    },
    { key: 'reason', header: 'Reason', render: (r) => r.reason || '—', searchValue: (r) => r.reason ?? '' },
    {
      key: 'details',
      header: '',
      render: (r) => (
        <button className="btn subtle table-action" onClick={() => setDetail(r)}>
          Details
        </button>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Audit logs"
        description="Every administrative change: who, what, when (server time), before and after, and the reason. Entries can never be edited or deleted."
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={() => void load(filter)}
        emptyText="No audit entries match these filters."
        toolbar={
          <div className="filters">
            <select value={filter.action ?? ''} onChange={(e) => set('action', e.target.value)} aria-label="Action">
              <option value="">All actions</option>
              {AUDIT_ACTIONS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
            <select value={filter.actorUid ?? ''} onChange={(e) => set('actorUid', e.target.value)} aria-label="By">
              <option value="">Anyone</option>
              {people
                .filter((p) => p.role !== 'employee')
                .map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.name}
                  </option>
                ))}
            </select>
            <select
              value={filter.targetUid ?? ''}
              onChange={(e) => set('targetUid', e.target.value)}
              aria-label="Employee"
            >
              <option value="">Any employee</option>
              {people
                .filter((p) => p.role === 'employee')
                .map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.name}
                  </option>
                ))}
            </select>
            <label>
              From
              <input type="date" value={filter.from ?? ''} onChange={(e) => set('from', e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={filter.to ?? ''} onChange={(e) => set('to', e.target.value)} />
            </label>
          </div>
        }
      />
      {rows.length >= AUDIT_PAGE_SIZE && (
        <div className="data-note">Showing the newest {AUDIT_PAGE_SIZE} entries. Narrow the filters to see older ones.</div>
      )}
      {detail && (
        <Dialog
          open
          wide
          title={detail.action}
          description={`${formatDateTime(detail.timestamp)} · by ${nameOf(detail.actorUid)}${detail.targetEmployeeUid ? ` · employee ${nameOf(detail.targetEmployeeUid)}` : ''}`}
          onClose={() => setDetail(null)}
        >
          {detail.reason && (
            <p className="leave-footnote">
              <b>Reason:</b> {detail.reason}
            </p>
          )}
          <div className="form-two">
            <div>
              <b className="leave-footnote">Before</b>
              <pre className="json-block">{json(detail.before)}</pre>
            </div>
            <div>
              <b className="leave-footnote">After</b>
              <pre className="json-block">{json(detail.after)}</pre>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
