import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, Lock, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import {
  filterAdminSalaryRows,
  formatInr,
  SALARY_NOT_ENABLED_MESSAGE,
  type AdminSalaryFilter,
} from '@/lib/salary';
import {
  SalaryNotEnabledError,
  salaryService,
  type AdminSalaryListItem,
} from '@/services/supabase/salary.service';

const FILTER_OPTIONS: ReadonlyArray<{ id: AdminSalaryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'trainee', label: 'Trainee' },
  { id: 'employee', label: 'Employee' },
  { id: 'missing', label: 'Missing' },
];

/**
 * View-only Admin / Super Admin salary list (M25C).
 * No edit, no export, and no copy actions exist on this screen.
 */
export default function AdminSalaryListPage() {
  const [rows, setRows] = useState<AdminSalaryListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notEnabled, setNotEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AdminSalaryFilter>('all');

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    setNotEnabled(false);
    try {
      const data = await salaryService.adminListSalaries();
      setRows(data);
    } catch (err) {
      if (err instanceof SalaryNotEnabledError) {
        setNotEnabled(true);
        setRows([]);
      } else {
        setError(err instanceof Error ? err.message : 'Could not load salary list.');
        setRows([]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const filtered = useMemo(
    () => filterAdminSalaryRows(rows, search, filter),
    [rows, search, filter],
  );

  return (
    <div className="ta-sal-page" data-testid="admin-salary-list-page">
      <header className="ta-sal-topbar">
        <Link to="/admin/more" className="ta-sal-back" aria-label="Back to More">
          <ChevronLeft size={20} aria-hidden="true" />
        </Link>
        <h1>Salary list</h1>
        <span className="ta-sal-viewonly-pill">
          <Lock size={12} aria-hidden="true" />
          <span>View only</span>
        </span>
      </header>

      <div className="ta-sal-lock-banner" role="note" data-testid="admin-salary-lock-note">
        <Lock size={15} aria-hidden="true" />
        <span>
          View only. Employees enter and edit their own salary. Editing, exporting, and copying are disabled.
        </span>
      </div>

      <div className="ta-sal-search-wrap">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          placeholder="Search name or TA ID"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search employees by name or ID"
          data-testid="admin-salary-search"
        />
      </div>

      <div className="ta-sal-filter-row" role="radiogroup" aria-label="Filter salaries">
        {FILTER_OPTIONS.map((opt) => {
          const active = filter === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`ta-pf-choice-chip${active ? ' is-active' : ''}`}
              onClick={() => setFilter(opt.id)}
              data-testid={`admin-salary-filter-${opt.id}`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <section className="ta-sal-card" aria-busy="true">
          <SkeletonRows rows={4} />
        </section>
      ) : notEnabled ? (
        <section className="ta-sal-empty-card" data-testid="admin-salary-not-enabled">
          <span className="ta-sal-empty-ico" aria-hidden="true">
            <Lock size={26} />
          </span>
          <h2>{SALARY_NOT_ENABLED_MESSAGE}</h2>
          <p>Apply migration 0009 to turn on the employee salary list.</p>
        </section>
      ) : error ? (
        <section className="ta-sal-card">
          <InlineError message={error} onRetry={() => void loadList()} />
        </section>
      ) : filtered.length === 0 ? (
        <section className="ta-sal-empty-card" data-testid="admin-salary-empty">
          <p>No employees match this filter.</p>
        </section>
      ) : (
        <div className="ta-sal-admin-list" data-testid="admin-salary-rows">
          {filtered.map((row) => (
            <div key={row.id} className="ta-sal-admin-row">
              <div className="ta-sal-admin-meta">
                <strong>{row.name}</strong>
                <span>
                  {row.code} · {row.type === 'Trainee' ? 'Trainee' : 'Employee'}
                </span>
              </div>
              <div className="ta-sal-admin-right">
                <strong className={row.monthlyAmount === null ? 'is-missing' : undefined}>
                  {row.monthlyAmount === null ? 'Not added' : formatInr(row.monthlyAmount)}
                </strong>
                <span className={`ta-sal-mini-chip ${row.deductionType === 'TDS' ? 'is-tds' : 'is-pf'}`}>
                  {row.deductionType} · {row.rate}%
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
