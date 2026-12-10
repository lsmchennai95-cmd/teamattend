import { useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { InlineLoading } from '@/components/feedback/LoadingScreen';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Plain text used by the search box; defaults to nothing for this column. */
  searchValue?: (row: T) => string;
}

interface DataTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyText: string;
  toolbar?: ReactNode;
}

/** Presentational table with client-side search, loading, error and empty states. */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  loading,
  error,
  onRetry,
  emptyText,
  toolbar,
}: DataTableProps<T>) {
  const [term, setTerm] = useState('');
  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => columns.some((c) => c.searchValue?.(row).toLowerCase().includes(q)));
  }, [rows, columns, term]);

  return (
    <section className="card table-card">
      <div className="table-tools">
        <label className="search-box">
          <Search size={15} />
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
        <InlineLoading />
      ) : filtered.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key}>{c.header}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={rowKey(row)}>
                  {columns.map((c) => (
                    <td key={c.key}>{c.render(row)}</td>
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
        />
      )}
    </section>
  );
}
