import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Info } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { sortByStartDesc } from '@/services/supabase/leave.service';
import type { LeaveTypeOption } from '@/types';
import { formatDate } from '@/utils/date';
import { type LeaveRow } from '../components/leaveColumns';
import { useActiveLeaveTypes, useAllLeave } from '../hooks/useLeave';

type QuickFilterChip = 'today' | 'upcoming' | 'all' | 'cancelled';

type AdminLeaveRow = LeaveRow & {
  employeeName: string;
  isLop: boolean;
};

const fmtDays = (n: number) => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

function formatLeaveKindLabel(name?: string, fallback?: string): string {
  const raw = (name || fallback || 'Leave').trim();
  if (/leave$/i.test(raw)) return raw;
  return `${raw} leave`;
}

function formatDateSpan(start: string, end: string): string {
  if (!end || end === start) return formatDate(start, 'D MMM YYYY');
  if (start.slice(0, 7) === end.slice(0, 7)) {
    return `${formatDate(start, 'D')}–${formatDate(end, 'D MMM YYYY')}`;
  }
  return `${formatDate(start, 'D MMM')} – ${formatDate(end, 'D MMM YYYY')}`;
}

function buildAdminRowSummary(r: AdminLeaveRow): string {
  const typeLabel = formatLeaveKindLabel(r.leaveTypeName, r.leaveType);
  const datesLabel = formatDateSpan(r.startDate, r.endDate);
  const daysLabel = `${fmtDays(r.duration)} ${r.duration === 1 ? 'day' : 'days'}`;
  return `${typeLabel} · ${datesLabel} · ${daysLabel}${r.isLop ? ' · LOP' : ''}`;
}

const QUICK_CHIPS: ReadonlyArray<{ key: QuickFilterChip; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'all', label: 'All' },
  { key: 'cancelled', label: 'Cancelled' },
];

/** Read-only Admin Leave Records view (M05X): automatic employee leave log with reference filters. */
export default function AdminLeaveRecordsPage() {
  const isMobile = useIsMobile();
  const today = useOfficeToday();
  const leave = useAllLeave();
  const leaveTypes = useActiveLeaveTypes();
  const directory = useEmployeeDirectory();
  const [params, setParams] = useSearchParams();

  const initialChip = (): QuickFilterChip => {
    const q = params.get('tab') || params.get('status') || '';
    if (q === 'today') return 'today';
    if (q === 'upcoming') return 'upcoming';
    if (q === 'cancelled') return 'cancelled';
    return 'all';
  };
  const [chip, setChip] = useState<QuickFilterChip>(initialChip);

  const filter = {
    uid: params.get('employee') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
  const setFilter = (key: keyof typeof filter, value: string) => {
    const next = new URLSearchParams(params);
    const name = key === 'uid' ? 'employee' : key;
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };

  const leaveTypeById = useMemo(() => {
    const map = new Map<string, LeaveTypeOption>();
    for (const lt of leaveTypes.data) map.set(lt.id, lt);
    return map;
  }, [leaveTypes.data]);

  const rows = useMemo<AdminLeaveRow[]>(() => {
    return sortByStartDesc(leave.data)
      .filter((r) => {
        if (filter.uid && r.employeeUid !== filter.uid) return false;
        if (filter.from && (r.endDate || r.startDate) < filter.from) return false;
        if (filter.to && r.startDate > filter.to) return false;

        if (chip === 'cancelled') return r.status === 'cancelled';
        if (chip === 'today') {
          return (
            (r.status === 'approved' || r.status === 'recorded') &&
            r.startDate <= today &&
            (r.endDate || r.startDate) >= today
          );
        }
        if (chip === 'upcoming') {
          return (
            (r.status === 'approved' || r.status === 'recorded') &&
            (r.endDate || r.startDate) >= today
          );
        }
        return true;
      })
      .map((r) => {
        const lt = r.leaveTypeId ? leaveTypeById.get(r.leaveTypeId) : undefined;
        const explicitUnpaid =
          lt?.countsTowardBalance === false ||
          Boolean(r.leaveTypeName && /loss\s*of\s*pay|unpaid/i.test(r.leaveTypeName));
        const hasLop = explicitUnpaid || (r.lopDays ?? 0) > 0 || Boolean(r.dayDetails?.some((d) => d.isLop));
        return {
          ...r,
          employeeName: directory.byUid.get(r.employeeUid)?.name ?? 'Unknown employee',
          isLop: hasLop,
        };
      });
  }, [leave.data, directory.byUid, leaveTypeById, filter.uid, filter.from, filter.to, chip, today]);

  const employeeOptions = useMemo(
    () =>
      directory.data
        .filter((u) => u.accountStatus === 'active')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [directory.data],
  );

  const columns: Column<AdminLeaveRow>[] = [
    {
      key: 'employee',
      header: 'Employee',
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Avatar name={r.employeeName} size={32} />
          <strong>{r.employeeName}</strong>
        </div>
      ),
      searchValue: (r) => r.employeeName,
      sortValue: (r) => r.employeeName,
    },
    {
      key: 'summary',
      header: 'Leave details',
      render: (r) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span>{buildAdminRowSummary(r)}</span>
          {r.status === 'cancelled' && (r.cancelReason || r.reviewNote) ? (
            <small className="m-leave-cancel-reason-box">
              <strong>Reason:</strong> {r.cancelReason || r.reviewNote}
            </small>
          ) : r.reason ? (
            <small style={{ color: '#64748b' }}>{r.reason}</small>
          ) : null}
        </div>
      ),
      searchValue: (r) => `${buildAdminRowSummary(r)} ${r.reason ?? ''} ${r.cancelReason ?? ''}`,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {r.isLop && <Badge tone="danger">LOP</Badge>}
          <Badge tone={r.status === 'cancelled' ? 'grey' : 'green'}>
            {r.status === 'cancelled' ? 'Cancelled' : 'Applied'}
          </Badge>
        </div>
      ),
      searchValue: (r) => (r.status === 'cancelled' ? 'Cancelled' : 'Applied'),
    },
  ];

  const referenceBanner = (
    <div className="m-admin-ref-banner" role="note" data-testid="admin-leave-ref-banner">
      <Info size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
      <span>For reference only. Employee leave is applied automatically. No approval is needed.</span>
    </div>
  );

  const chipBar = (
    <div className="m-chip-row" role="tablist" aria-label="Filter leave records">
      {QUICK_CHIPS.map((c) => (
        <button
          key={c.key}
          type="button"
          role="tab"
          aria-selected={chip === c.key}
          className={`m-filter-chip ${chip === c.key ? 'is-active' : ''}`}
          onClick={() => setChip(c.key)}
          data-testid={`admin-leave-chip-${c.key}`}
        >
          {c.label}
        </button>
      ))}
    </div>
  );

  const hasFilters = Boolean(filter.uid || filter.from || filter.to || chip !== 'all');

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader title="Leave records" />

        {referenceBanner}

        {chipBar}

        <div className="m-card m-stack" style={{ gap: 10 }}>
          <label className="m-field">
            Employee
            <select
              value={filter.uid}
              onChange={(e) => setFilter('uid', e.target.value)}
              aria-label="Employee"
            >
              <option value="">All employees</option>
              {employeeOptions.map((u) => (
                <option key={u.uid} value={u.uid}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <div className="m-grid-2">
            <label className="m-field">
              From
              <input
                type="date"
                value={filter.from}
                onChange={(e) => setFilter('from', e.target.value)}
              />
            </label>
            <label className="m-field">
              To
              <input
                type="date"
                value={filter.to}
                onChange={(e) => setFilter('to', e.target.value)}
              />
            </label>
          </div>
        </div>

        {(leave.error || directory.error) && (
          <InlineError
            message={leave.error ?? directory.error ?? ''}
            onRetry={() => {
              leave.retry();
              directory.retry();
            }}
          />
        )}

        {leave.loading ? (
          <div className="m-card">
            <SkeletonRows rows={3} />
          </div>
        ) : rows.length === 0 ? (
          <div className="m-card">
            <EmptyState text={hasFilters ? 'No leave matches these filters.' : 'No leave records yet.'} />
          </div>
        ) : (
          <div className="m-list" data-testid="admin-leave-list">
            {rows.map((r) => {
              const isCancelled = r.status === 'cancelled';
              const cancelNote = r.cancelReason || r.reviewNote;
              return (
                <article
                  key={r.id}
                  className={`m-card m-admin-leave-row ${isCancelled ? 'is-cancelled' : ''}`}
                  data-testid={`admin-leave-row-${r.id}`}
                >
                  <div className="m-row-between" style={{ alignItems: 'flex-start', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <Avatar name={r.employeeName} size={38} />
                      <div style={{ minWidth: 0 }}>
                        <div className="m-admin-leave-name">{r.employeeName}</div>
                        <div className="m-admin-leave-meta">{buildAdminRowSummary(r)}</div>
                      </div>
                    </div>
                    <StatusChip label={isCancelled ? 'Cancelled' : 'Applied'} tone={isCancelled ? 'grey' : 'green'} />
                  </div>

                  {!isCancelled && r.reason && (
                    <p className="m-leave-item-note">{r.reason}</p>
                  )}

                  {isCancelled && cancelNote && (
                    <div className="m-leave-cancel-reason-box">
                      <strong>Reason:</strong> {cancelNote}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE"
        title="Leave records"
        description="Read-only reference log of employee-applied and cancelled leave."
      />
      {referenceBanner}
      <div style={{ margin: '12px 0' }}>{chipBar}</div>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loading={leave.loading}
        error={leave.error ?? directory.error}
        onRetry={() => {
          leave.retry();
          directory.retry();
        }}
        emptyText={hasFilters ? 'No leave matches these filters.' : 'No leave records yet.'}
        toolbar={
          <div className="filters">
            <label>
              Employee
              <select value={filter.uid} onChange={(e) => setFilter('uid', e.target.value)} aria-label="Employee">
                <option value="">All employees</option>
                {employeeOptions.map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              From
              <input type="date" value={filter.from} onChange={(e) => setFilter('from', e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={filter.to} onChange={(e) => setFilter('to', e.target.value)} />
            </label>
          </div>
        }
      />
    </>
  );
}
