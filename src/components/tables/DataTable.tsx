import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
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
  width?: number;
  minWidth?: number;
  stickyLeft?: number;
  stickyRight?: number;
  isLastSticky?: boolean;
  isFirstStickyRight?: boolean;
  align?: 'left' | 'right';
}

interface DataTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyText: string;
  emptyTitle?: string;
  emptyAction?: ReactNode;
  toolbar?: ReactNode;
  searchPlaceholder?: string;
  defaultPageSize?: number;
  searchTerm?: string;
  onSearchChange?: (term: string) => void;
  tableClassName?: string;
}

const PAGE_SIZE_OPTIONS = [10, 25, 50];

/**
 * Presentational table with sticky header, optional sticky left columns, sortable columns,
 * client-side search, pagination, skeletons, inline error with retry, empty state, and stacked mobile cards.
 */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  loading,
  error,
  onRetry,
  emptyText,
  emptyTitle,
  emptyAction,
  toolbar,
  searchPlaceholder = 'Search records',
  defaultPageSize = 25,
  searchTerm,
  onSearchChange,
  tableClassName = '',
}: DataTableProps<T>) {
  const [internalTerm, setInternalTerm] = useState('');
  const term = searchTerm !== undefined ? searchTerm : internalTerm;
  const setTerm = (next: string) => {
    if (onSearchChange) onSearchChange(next);
    else setInternalTerm(next);
  };

  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const [page, setPage] = useState(1);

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

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const pagedRows = useMemo(() => filtered.slice(startIdx, startIdx + pageSize), [filtered, startIdx, pageSize]);

  const toggleSort = (col: Column<T>) => {
    if (!col.sortValue && !col.searchValue) return;
    setPage(1);
    setSort((prev) =>
      prev?.key === col.key
        ? prev.dir === 'asc'
          ? { key: col.key, dir: 'desc' }
          : null
        : { key: col.key, dir: 'asc' },
    );
  };

  const colStyle = (c: Column<T>): CSSProperties | undefined => {
    const style: CSSProperties = {};
    if (c.width !== undefined) style.width = `${c.width}px`;
    if (c.minWidth !== undefined) style.minWidth = `${c.minWidth}px`;
    if (c.stickyLeft !== undefined) style.left = `${c.stickyLeft}px`;
    if (c.stickyRight !== undefined) style.right = `${c.stickyRight}px`;
    if (c.align === 'right') style.textAlign = 'right';
    return Object.keys(style).length ? style : undefined;
  };

  const colClass = (c: Column<T>) =>
    [
      c.stickyLeft !== undefined || c.stickyRight !== undefined ? 'sticky-col' : '',
      c.isLastSticky ? 'sticky-col-last' : '',
      c.isFirstStickyRight ? 'sticky-col-right-first' : '',
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <section className="card table-card">
      <div className="table-tools">
        <label className="search-box">
          <Search size={15} aria-hidden="true" />
          <input
            placeholder={searchPlaceholder}
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              setPage(1);
            }}
            aria-label={searchPlaceholder}
          />
        </label>
        {toolbar}
      </div>
      {error && <InlineError message={error} onRetry={onRetry} />}
      {loading && !rows.length ? (
        <SkeletonRows rows={5} />
      ) : filtered.length ? (
        <>
          <div className="table-wrap">
            <table className={`data-table ${tableClassName}`.trim()}>
              <thead>
                <tr>
                  {columns.map((c) => {
                    const sortable = Boolean(c.sortValue || c.searchValue);
                    const activeDir = sort?.key === c.key ? sort.dir : null;
                    return (
                      <th
                        key={c.key}
                        scope="col"
                        className={colClass(c)}
                        style={colStyle(c)}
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
                {pagedRows.map((row) => (
                  <tr key={rowKey(row)}>
                    {columns.map((c) => (
                      <td
                        key={c.key}
                        className={colClass(c)}
                        style={colStyle(c)}
                        data-label={c.header || undefined}
                      >
                        {c.render(row)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filtered.length > PAGE_SIZE_OPTIONS[0] && (
            <div className="table-pagination">
              <span>
                Showing {startIdx + 1}–{Math.min(startIdx + pageSize, filtered.length)} of {filtered.length}
              </span>
              <div className="table-page-controls">
                <label className="sr-only" htmlFor="datatable-page-size">
                  Rows per page
                </label>
                <select
                  id="datatable-page-size"
                  aria-label="Rows per page"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                >
                  {PAGE_SIZE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt} / page
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="table-page-btn"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                  title="Previous page"
                >
                  <ChevronLeft size={15} />
                </button>
                <span>
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  className="table-page-btn"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="Next page"
                  title="Next page"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <EmptyState
          title={emptyTitle ?? (term ? 'No matches' : 'No records yet')}
          text={term ? 'Try adjusting your search or filters.' : emptyText}
          action={emptyAction}
        />
      )}
    </section>
  );
}
