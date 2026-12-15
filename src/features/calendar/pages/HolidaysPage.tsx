import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import type { WithId } from '@/services/supabase/realtime';
import { isDateKey, weekdayOfKey } from '@/lib/time';
import type { Holiday } from '@/types';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { saveHoliday, subscribeAllHolidays } from '@/services/supabase/office-settings.service';

/**
 * Office holidays (Super Admin and Admin). One holiday per date (the document id is the date). A holiday
 * is retired with active: false instead of deleted, so history stays explainable. Active holidays block
 * clock-in and, per policy, are not counted as leave days.
 */
export default function HolidaysPage() {
  const { user } = useSession();
  const canManage = useCan('manageHolidays');
  const { notify } = useToast();
  const today = useOfficeToday();
  const holidays = useLiveQuery<WithId<Holiday>[]>(subscribeAllHolidays, []);
  const [year, setYear] = useState(today.slice(0, 4));
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const years = useMemo(
    () => [...new Set([today.slice(0, 4), ...holidays.data.map((h) => (h.date ?? '').slice(0, 4))])].filter(Boolean).sort(),
    [holidays.data, today],
  );
  const rows = useMemo(
    () => holidays.data.filter((h) => (h.date ?? '').startsWith(year)).sort((a, b) => a.date.localeCompare(b.date)),
    [holidays.data, year],
  );

  const toggle = async (h: WithId<Holiday>) => {
    setBusy(h.id);
    try {
      const active = h.active === false;
      await saveHoliday({ date: h.date, name: h.name, active }, user?.id ?? '');
      notify(`${h.name} ${active ? 'restored' : 'retired'}.`);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not update the holiday.'), 'error');
    } finally {
      setBusy(null);
    }
  };

  const columns: Column<WithId<Holiday>>[] = [
    { key: 'date', header: 'Date', render: (r) => formatDate(r.date), searchValue: (r) => r.date },
    { key: 'name', header: 'Holiday', render: (r) => r.name, searchValue: (r) => r.name },
    {
      key: 'status',
      header: 'Status',
      render: (r) =>
        r.active === false ? <Badge tone="grey">Retired</Badge> : <Badge tone="green">Active</Badge>,
    },
    {
      key: 'note',
      header: '',
      render: (r) =>
        r.id !== r.date ? <span className="table-note">legacy id: not seen by the clock-in rule</span> : null,
    },
    {
      key: 'actions',
      header: '',
      render: (r) =>
        canManage && r.id === r.date ? (
          <button className="btn subtle table-action" disabled={busy === r.id} onClick={() => void toggle(r)}>
            {r.active === false ? 'Restore' : 'Retire'}
          </button>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Holidays"
        description="Office holidays block clock-in and are never late, absent or (per policy) counted as leave. Sunday is always the weekly holiday."
        actions={
          canManage ? (
            <button className="btn primary" onClick={() => setAdding(true)}>
              <Plus size={16} /> Add holiday
            </button>
          ) : undefined
        }
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loading={holidays.loading}
        error={holidays.error}
        onRetry={holidays.retry}
        emptyText={`No holidays for ${year} yet.`}
        toolbar={
          <div className="filters">
            <select value={year} onChange={(e) => setYear(e.target.value)} aria-label="Year">
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </div>
        }
      />
      {adding && (
        <AddHolidayDialog
          existing={new Set(holidays.data.map((h) => h.id))}
          actorUid={user?.id ?? ''}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

function AddHolidayDialog({
  existing,
  actorUid,
  onClose,
}: {
  existing: Set<string>;
  actorUid: string;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [holidayType, setHolidayType] = useState<'government' | 'company'>('government');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sunday = isDateKey(date) && weekdayOfKey(date) === 0;

  const save = async () => {
    setError(null);
    if (existing.has(date)) return setError('That date already has a holiday. Restore or rename it instead.');
    setBusy(true);
    try {
      await saveHoliday({ date, name, active: true, type: holidayType }, actorUid);
      notify(`${name.trim()} added.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not save the holiday.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Add holiday"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !date || !name.trim()} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Add holiday'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label>
            Name
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label>
            Type
            <select
              value={holidayType}
              onChange={(e) => setHolidayType(e.target.value as 'government' | 'company')}
            >
              <option value="government">Government</option>
              <option value="company">Company</option>
            </select>
          </label>
        </div>
        {sunday && <p className="leave-footnote">That date is a Sunday, which is already the weekly holiday.</p>}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}
