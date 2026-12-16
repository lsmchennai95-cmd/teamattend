import { useMemo, useState } from 'react';
import { ArrowLeft, CalendarDays, Download, FileSpreadsheet, FileText } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import { downloadCsvReport, downloadPdfReport } from '@/services/supabase/reports.service';
import type { ExportColumn } from '@/services/reports/exports';
import type { WithId } from '@/services/supabase/realtime';
import type { Holiday } from '@/types';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { normalizeHolidayType, type HolidayKind } from '../utils/mobileCalendarMap';
import { HolidayCategoryIcon } from './HolidayIcons';

export type HolidayFilterTab = 'all' | 'government' | 'festival' | 'company';

const HOLIDAY_FILTERS: ReadonlyArray<{ id: HolidayFilterTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'government', label: 'Government' },
  { id: 'festival', label: 'Festival' },
  { id: 'company', label: 'Company' },
];

function holidayKindLabel(kind: HolidayKind, h: Holiday): string {
  if (kind === 'company') return 'Company Holiday';
  if (kind === 'optional') {
    return h.category === 'religious' ? 'Festival Holiday' : 'Optional Holiday';
  }
  return h.category === 'national' ? 'National Govt. Holiday' : 'State Govt. Holiday';
}

const HOLIDAY_EXPORT_COLUMNS: ExportColumn<WithId<Holiday>>[] = [
  { header: 'Date', value: (h) => h.date, width: 14 },
  { header: 'Holiday Name', value: (h) => h.name, width: 32 },
  {
    header: 'Category',
    value: (h) => holidayKindLabel(normalizeHolidayType(h.type, h.category, h.isOptional), h),
    width: 24,
  },
  { header: 'State', value: (h) => h.state ?? 'Tamil Nadu', width: 18 },
  { header: 'Optional', value: (h) => (h.isOptional ? 'Yes' : 'No'), width: 12 },
  { header: 'Source Notification', value: (h) => h.sourceNotification || 'Office Notice', width: 30 },
];

export function MobileUpcomingHolidaysView({
  holidays,
  today,
  loading,
  error,
  onRetry,
  onBack,
  onSelectHolidayDate,
}: {
  holidays: WithId<Holiday>[];
  today: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onBack: () => void;
  onSelectHolidayDate?: (dateKey: string) => void;
}) {
  const { notify } = useToast();
  const [filter, setFilter] = useState<HolidayFilterTab>('all');
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const approvedHolidays = useMemo(
    () =>
      holidays
        .filter(
          (h) =>
            h.active !== false &&
            h.approvalStatus !== 'pending' &&
            h.approvalStatus !== 'rejected' &&
            h.date >= today,
        )
        .sort((a, b) => a.date.localeCompare(b.date)),
    [holidays, today],
  );

  const filtered = useMemo(() => {
    if (filter === 'all') return approvedHolidays;
    return approvedHolidays.filter((h) => {
      const kind = normalizeHolidayType(h.type, h.category, h.isOptional);
      if (filter === 'government') return kind === 'government';
      if (filter === 'festival') return kind === 'optional';
      return kind === 'company';
    });
  }, [approvedHolidays, filter]);

  const groupedByMonth = useMemo(() => {
    const groups = new Map<string, { monthKey: string; label: string; items: WithId<Holiday>[] }>();
    for (const h of filtered) {
      const monthKey = h.date.slice(0, 7);
      const existing = groups.get(monthKey);
      if (existing) {
        existing.items.push(h);
      } else {
        groups.set(monthKey, {
          monthKey,
          label: formatDate(`${monthKey}-01`, 'MMMM YYYY'),
          items: [h],
        });
      }
    }
    return [...groups.values()];
  }, [filtered]);

  const sourceNotifications = useMemo(() => {
    const notes = new Set<string>();
    for (const h of approvedHolidays) {
      const s = h.sourceNotification?.trim();
      if (s) notes.add(s);
    }
    return [...notes];
  }, [approvedHolidays]);

  const handleDownload = async (format: 'csv' | 'pdf') => {
    if (!filtered.length) return;
    setExporting(true);
    try {
      const yearLabel = filtered[0]?.date.slice(0, 4) || today.slice(0, 4);
      const filename = `teamattend-holidays-${yearLabel}`;
      if (format === 'csv') {
        await downloadCsvReport(filtered, HOLIDAY_EXPORT_COLUMNS, `${filename}.csv`);
      } else {
        await downloadPdfReport(filtered, HOLIDAY_EXPORT_COLUMNS, {
          filename: `${filename}.pdf`,
          title: `Approved Holidays (${yearLabel})`,
          subtitle: sourceNotifications[0] ?? 'Approved Government, Festival & Company Holidays',
        });
      }
      notify(`Downloaded ${format.toUpperCase()} holiday list.`);
      setDownloadOpen(false);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not export holiday list.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="m-att-page">
      <div className="m-att-header-blob" aria-hidden="true" />

      <header className="m-att-header">
        <div className="m-att-header-main">
          <button type="button" className="m-att-icon-btn" aria-label="Back to attendance" onClick={onBack}>
            <ArrowLeft size={18} aria-hidden="true" />
          </button>

          <div className="m-att-header-copy">
            <h1 className="m-att-title">Upcoming Holidays</h1>
            <p className="m-att-subtitle">Approved office &amp; govt. holiday schedule</p>
          </div>
        </div>

        <button
          type="button"
          className="m-att-icon-btn is-accent"
          aria-label="Download holiday list"
          disabled={!filtered.length}
          onClick={() => setDownloadOpen(true)}
        >
          <Download size={18} aria-hidden="true" />
        </button>
      </header>

      <div className="m-att-holiday-filters" role="group" aria-label="Filter upcoming holidays">
        {HOLIDAY_FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`m-att-filter-pill ${filter === item.id ? 'is-active' : ''}`}
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && <InlineError message={error} onRetry={onRetry} />}

      {loading ? (
        <div className="m-att-cal-card">
          <SkeletonRows rows={5} />
        </div>
      ) : groupedByMonth.length === 0 ? (
        <div className="m-att-cal-card">
          <EmptyState
            title="No upcoming holidays"
            text={
              filter === 'all'
                ? 'No approved upcoming holidays are scheduled yet.'
                : `No ${filter} holidays match this filter.`
            }
          />
        </div>
      ) : (
        <div className="m-att-hol-groups">
          {groupedByMonth.map((group) => (
            <section key={group.monthKey} className="m-att-hol-group" aria-label={group.label}>
              <div className="m-att-hol-group-head">
                <h2>{group.label}</h2>
                <span className="m-att-hol-group-count">
                  {group.items.length} {group.items.length === 1 ? 'holiday' : 'holidays'}
                </span>
              </div>

              <div className="m-att-hol-cards">
                {group.items.map((h) => {
                  const kind = normalizeHolidayType(h.type, h.category, h.isOptional);
                  const toneClass =
                    kind === 'company' ? 'tone-company' : kind === 'optional' ? 'tone-festival' : 'tone-govt';
                  return (
                    <button
                      key={`${h.date}-${h.name}-${h.state ?? ''}`}
                      type="button"
                      className={`m-att-hol-item ${toneClass}`}
                      onClick={() => onSelectHolidayDate?.(h.date)}
                      aria-label={`${h.name}, ${formatDate(h.date, 'D MMMM YYYY')}, ${holidayKindLabel(kind, h)}`}
                    >
                      <div className="m-att-hol-date-tile" aria-hidden="true">
                        <span className="m-att-hol-date-mon">{formatDate(h.date, 'MMM').toUpperCase()}</span>
                        <strong className="m-att-hol-date-day">{formatDate(h.date, 'DD')}</strong>
                      </div>

                      <div className="m-att-hol-item-body">
                        <div className="m-att-hol-item-title">{h.name}</div>
                        {h.nameTa && (
                          <div className="m-att-hol-item-ta ta-tamil-text">{h.nameTa}</div>
                        )}
                        <div className="m-att-hol-item-meta">
                          <span className={`m-att-hol-cat-chip ${toneClass}`}>
                            <HolidayCategoryIcon kind={kind} size={11} />
                            <span>{holidayKindLabel(kind, h)}</span>
                          </span>
                          <span className="m-att-hol-weekday">{formatDate(h.date, 'dddd')}</span>
                        </div>
                        {h.isOptional && (
                          <div className="m-att-hol-policy-note">Optional holiday · Company leave policy applies</div>
                        )}
                      </div>

                      <div className={`m-att-hol-art ${toneClass}`} aria-hidden="true">
                        {kind ? (
                          <HolidayCategoryIcon kind={kind} size={22} />
                        ) : (
                          <CalendarDays size={22} aria-hidden="true" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <footer className="m-att-hol-footer">
        <p>
          Based on Tamil Nadu G.O. (Ms.) No. 613 (2027)
          {sourceNotifications.some((n) => !/613/.test(n))
            ? ` · ${sourceNotifications.filter((n) => !/613/.test(n)).join(' · ')}`
            : ''}
        </p>
      </footer>

      <BottomSheet
        open={downloadOpen}
        title="Export holidays"
        subtitle="Approved & active holidays"
        onClose={() => setDownloadOpen(false)}
      >
        <div className="m-stack">
          <button
            type="button"
            className="m-pill-btn primary"
            disabled={exporting}
            onClick={() => void handleDownload('csv')}
          >
            <FileSpreadsheet size={16} aria-hidden="true" />
            <span>{exporting ? 'Exporting…' : 'Download CSV'}</span>
          </button>
          <button
            type="button"
            className="m-pill-btn"
            disabled={exporting}
            onClick={() => void handleDownload('pdf')}
          >
            <FileText size={16} aria-hidden="true" />
            <span>Download PDF</span>
          </button>
        </div>
      </BottomSheet>
    </div>
  );
}
