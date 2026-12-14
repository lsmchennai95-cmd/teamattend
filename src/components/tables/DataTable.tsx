import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Plain text used by the search box; defaults to nothing for this column. */
  searchValue?: (row: T) => string;
  /** Sort comparator or string/number accessor for sortable header clicks. */
  sortValue?: (row: T) => string | number;
}

interface DataTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyText: string;
  emptyAction?: ReactNode;
  toolbar?: ReactNode;
}

/**
 * Presentational table with sticky header, sortable columns, client-side search,
 * skeletons, inline error with retry, empty state with next action, and stacked cards below 640px.
 */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  loading,
  error,
  onRetry,
  emptyText,
  emptyAction,
  toolbar,
}: DataTableProps<T>) {
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);

  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase();
    const matched = q
      ? rows.filter((row) => columns.some((c) => c.searchValue?.(row).toLowerCase().includes(q)))
      : rows;
    if (!sort) return matched;
    const col = columns.find((c) => c.key === sort.key);
    const accessor = col?.sortValue ?? col?.searchValue;
    if (!accessor) return matched;
    return matched.slice().sort((a, b) => {
      const av = accessor(a);
      const bv = accessor(b);
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv), undefined, { numeric: true });
      return sort.dir === 'asc' ? cmp : -cmp;
    });
  }, [rows, columns, term, sort]);

  const toggleSort = (col: Column<T>) => {
    if (!col.sortValue && !col.searchValue) return;
    setSort((prev) =>
      prev?.key === col.key
        ? prev.dir === 'asc'
          ? { key: col.key, dir: 'desc' }
          : null
        : { key: col.key, dir: 'asc' },
    );
  };

  return (
    <section className="card table-card">
      <div className="table-tools">
        <label className="search-box">
          <Search size={15} aria-hidden="true" />
          <input
            placeholder="Search records"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            aria-label="Search records"
          />
        </label>
        {toolbar}
      </div>
      {error && <InlineError message={error} onRetry={onRetry} />}
      {loading && !rows.length ? (
        <SkeletonRows rows={5} />
      ) : filtered.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {columns.map((c) => {
                  const sortable = Boolean(c.sortValue || c.searchValue);
                  const activeDir = sort?.key === c.key ? sort.dir : null;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      aria-sort={
                        activeDir === 'asc' ? 'ascending' : activeDir === 'desc' ? 'descending' : undefined
                      }
                    >
                      {sortable && c.header ? (
                        <button type="button" className="th-sort" onClick={() => toggleSort(c)}>
                          <span>{c.header}</span>
                          {activeDir === 'asc' ? (
                            <ArrowUp size={13} aria-hidden="true" />
                          ) : activeDir === 'desc' ? (
                            <ArrowDown size={13} aria-hidden="true" />
                          ) : (
                            <ArrowUpDown size={12} aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        c.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={rowKey(row)}>
                  {columns.map((c) => (
                    <td key={c.key} data-label={c.header || undefined}>
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          title={term ? 'No matches' : 'No records yet'}
          text={term ? 'Try a different search term.' : emptyText}
          action={!term ? emptyAction : undefined}
        />
      )}
    </section>
  );
}
