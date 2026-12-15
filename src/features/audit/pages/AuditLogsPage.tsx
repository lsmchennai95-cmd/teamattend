import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { BottomSheet, PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Dialog } from '@/components/ui/Dialog';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useIsMobile } from '@/hooks/useIsMobile';
import type { WithId } from '@/services/supabase/realtime';
import type { AuditLog } from '@/types';
import { formatDateTime } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { AUDIT_ACTIONS, AUDIT_PAGE_SIZE, fetchAuditLogs, type AuditFilter } from '@/services/supabase/admin.service';

const json = (v: unknown) => (v === null || v === undefined ? '—' : JSON.stringify(v, null, 2));

type AuditCategory = 'all' | 'leave' | 'attendance' | 'policy' | 'roles';

function categoryOfAction(action: string): Exclude<AuditCategory, 'all'> | 'other' {
  if (action.startsWith('leave')) return 'leave';
  if (action.startsWith('attendance')) return 'attendance';
  if (action.startsWith('policy')) return 'policy';
  if (action.startsWith('role')) return 'roles';
  return 'other';
}

function actionTone(action: string): 'blue' | 'amber' | 'indigo' | 'pink' | 'grey' {
  const cat = categoryOfAction(action);
  if (cat === 'leave') return 'blue';
  if (cat === 'attendance') return 'amber';
  if (cat === 'policy') return 'indigo';
  if (cat === 'roles') return 'pink';
  return 'grey';
}

/** Filterable audit trail (Super Admin only: route guard, hidden nav item and RLS policies). */
export default function AuditLogsPage() {
  const isMobile = useIsMobile();
  const directory = useEmployeeDirectory();
  const [filter, setFilter] = useState<AuditFilter>({});
  const [mobileCategory, setMobileCategory] = useState<AuditCategory>('all');
  const [mobileSearch, setMobileSearch] = useState('');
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

  const mobileRows = useMemo(() => {
    const q = mobileSearch.trim().toLowerCase();
    return rows.filter((r) => {
      if (mobileCategory !== 'all' && categoryOfAction(r.action) !== mobileCategory) return false;
      if (!q) return true;
      const actor = nameOf(r.actorUid).toLowerCase();
      const target = nameOf(r.targetEmployeeUid).toLowerCase();
      return (
        r.action.toLowerCase().includes(q) ||
        actor.includes(q) ||
        target.includes(q) ||
        (r.reason ?? '').toLowerCase().includes(q)
      );
    });
  }, [rows, mobileCategory, mobileSearch, nameOf]);

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader backTo="/admin/more" backLabel="Back to More" title="Audit logs" />

        <div className="m-search-wrap">
          <Search size={16} className="m-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="m-search-input"
            value={mobileSearch}
            onChange={(e) => setMobileSearch(e.target.value)}
            placeholder="Search action, person or reason"
            aria-label="Search audit logs"
          />
        </div>

        <div className="m-chip-bar" role="group" aria-label="Filter audit logs">
          {(
            [
              ['all', 'All'],
              ['leave', 'Leave'],
              ['attendance', 'Attendance'],
              ['policy', 'Policy'],
              ['roles', 'Roles'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`m-filter-chip ${mobileCategory === key ? 'is-active' : ''}`.trim()}
              onClick={() => setMobileCategory(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {error && <InlineError message={error} onRetry={() => void load(filter)} />}

        {loading ? (
          <div className="m-card">
            <SkeletonRows rows={4} />
          </div>
        ) : mobileRows.length === 0 ? (
          <div className="m-card">
            <EmptyState text="No audit entries match these filters." />
          </div>
        ) : (
          <div className="m-list">
            {mobileRows.map((r) => {
              const target = r.targetEmployeeUid ? nameOf(r.targetEmployeeUid) : 'Workspace';
              const actor = nameOf(r.actorUid);
              return (
                <button
                  key={r.id}
                  type="button"
                  className="m-card m-stack"
                  style={{ gap: 8, textAlign: 'left', cursor: 'pointer' }}
                  onClick={() => setDetail(r)}
                >
                  <div className="m-row-between">
                    <StatusChip label={r.action} tone={actionTone(r.action)} />
                    <span style={{ fontSize: 11, color: 'var(--ta-m-muted)' }}>{formatDateTime(r.timestamp)}</span>
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ta-m-text)' }}>{target}</div>
                  {r.reason && <div style={{ fontSize: 13, color: 'var(--ta-m-muted)' }}>{r.reason}</div>}
                  <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>By {actor}</div>
                </button>
              );
            })}
          </div>
        )}

        <BottomSheet
          open={Boolean(detail)}
          title={detail?.action ?? 'Audit entry'}
          subtitle={detail ? `${formatDateTime(detail.timestamp)} · by ${nameOf(detail.actorUid)}` : undefined}
          onClose={() => setDetail(null)}
        >
          {detail && (
            <div className="m-stack">
              {detail.reason && (
                <div className="m-card" style={{ padding: 12 }}>
                  <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>Reason</div>
                  <div style={{ fontSize: 13, marginTop: 4 }}>{detail.reason}</div>
                </div>
              )}
              <div>
                <div className="m-section-label">Before</div>
                <pre className="json-block">{json(detail.before)}</pre>
              </div>
              <div>
                <div className="m-section-label">After</div>
                <pre className="json-block">{json(detail.after)}</pre>
              </div>
            </div>
          )}
        </BottomSheet>
      </div>
    );
  }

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
