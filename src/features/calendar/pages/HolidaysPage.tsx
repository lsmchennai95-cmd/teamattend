import { useMemo, useState, type ChangeEvent } from 'react';
import { CalendarDays, Check, CheckCheck, MapPin, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { isDateKey, weekdayOfKey } from '@/lib/time';
import {
  approveAllPendingHolidays,
  deleteHolidayEntry,
  importHolidaysBatch,
  importTamilCalendarBatch,
  reviewHolidayApproval,
  saveOfficeLocation,
  setHolidayActive,
  subscribeAllHolidays,
  subscribeOfficeLocations,
  upsertHolidayEntry,
  type HolidayWithDbId,
} from '@/services/supabase/office-settings.service';
import type { HolidayApprovalStatus, HolidayCategory, OfficeLocation } from '@/types';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { parseHolidayCsv, parseTamilCalendarCsv } from '../utils/holidayCsv';

const CATEGORY_OPTIONS: ReadonlyArray<{ value: HolidayCategory; label: string }> = [
  { value: 'national', label: 'National Govt.' },
  { value: 'state', label: 'State Govt. (Tamil Nadu)' },
  { value: 'religious', label: 'Festival / Religious' },
  { value: 'optional', label: 'Optional Holiday' },
  { value: 'company', label: 'Company Holiday' },
];

const HOLIDAY_TYPE_OPTIONS = [
  { value: 'public', label: 'Public / Gazette' },
  { value: 'bank_only', label: 'Bank Only (Bank offices)' },
  { value: 'optional', label: 'Optional' },
  { value: 'company', label: 'Company' },
] as const;

const APPROVAL_TONE: Record<HolidayApprovalStatus, 'green' | 'orange' | 'danger'> = {
  approved: 'green',
  pending: 'orange',
  rejected: 'danger',
};

/**
 * Holiday Governance & Tamil Calendar Management page.
 * Super Admin manages yearly G.O. holiday lists, Tamil calendar Panchangam imports, verify flags,
 * individual or bulk ("Approve all") approvals, active toggles, and office-location applicability.
 */
export default function HolidaysPage() {
  const isSuperAdmin = useCan('manageAdmins');
  const { notify } = useToast();
  const today = useOfficeToday();
  const holidays = useLiveQuery<HolidayWithDbId[]>(subscribeAllHolidays, []);
  const locations = useLiveQuery<OfficeLocation[]>(subscribeOfficeLocations, []);

  const [year, setYear] = useState(() => (today.startsWith('2026') ? '2027' : today.slice(0, 4)));
  const [statusFilter, setStatusFilter] = useState<'all' | HolidayApprovalStatus>('all');
  const [editingHoliday, setEditingHoliday] = useState<HolidayWithDbId | 'new' | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [tamilImportOpen, setTamilImportOpen] = useState(false);
  const [locationsOpen, setLocationsOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const years = useMemo(() => {
    const baseYear = Number(today.slice(0, 4)) || 2026;
    const set = new Set<string>([
      String(baseYear),
      String(baseYear + 1),
      ...holidays.data.map((h) => (h.date ?? '').slice(0, 4)),
    ]);
    return [...set].filter(Boolean).sort();
  }, [holidays.data, today]);

  const rows = useMemo(
    () =>
      holidays.data
        .filter((h) => (h.date ?? '').startsWith(year))
        .filter((h) => (statusFilter === 'all' ? true : (h.approvalStatus ?? 'approved') === statusFilter))
        .sort((a, b) => a.date.localeCompare(b.date)),
    [holidays.data, year, statusFilter],
  );

  const pendingCount = useMemo(
    () => holidays.data.filter((h) => (h.date ?? '').startsWith(year) && h.approvalStatus === 'pending').length,
    [holidays.data, year],
  );

  const pendingVerifiedCount = useMemo(
    () =>
      holidays.data.filter(
        (h) => (h.date ?? '').startsWith(year) && h.approvalStatus === 'pending' && !h.needsVerification,
      ).length,
    [holidays.data, year],
  );

  const handleToggleActive = async (h: HolidayWithDbId) => {
    const targetId = h.dbId || h.id;
    setBusyId(targetId);
    try {
      const next = h.active === false;
      await setHolidayActive(targetId, next);
      notify(`${h.name} ${next ? 'activated' : 'retired'}.`);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not update holiday status.'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleReview = async (h: HolidayWithDbId, decision: 'approved' | 'rejected') => {
    const targetId = h.dbId || h.id;
    setBusyId(targetId);
    try {
      await reviewHolidayApproval(targetId, decision, decision === 'approved');
      notify(`${h.name} ${decision}.`);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not review holiday.'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveAll = async () => {
    setBulkBusy(true);
    try {
      const res = await approveAllPendingHolidays(Number(year), false);
      const verifyNote =
        res.skippedUnverified > 0
          ? ` (${res.skippedUnverified} flagged "needs verification" left pending for manual G.O. PDF check)`
          : '';
      notify(`Approved ${res.approved} verified holiday(s) for ${year}${verifyNote}.`);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not bulk approve holidays.'), 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleDelete = async (h: HolidayWithDbId) => {
    const targetId = h.dbId || h.id;
    setBusyId(targetId);
    try {
      await deleteHolidayEntry(targetId);
      notify(`${h.name} deleted.`);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not delete holiday.'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const columns: Column<HolidayWithDbId>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (r) => formatDate(r.date),
      searchValue: (r) => r.date,
      sortValue: (r) => r.date,
    },
    {
      key: 'name',
      header: 'Holiday',
      render: (r) => (
        <div>
          <strong>{r.name}</strong>
          {r.nameTa && (
            <div className="ta-tamil-text" style={{ fontSize: 12.5, color: 'var(--ta-muted)' }}>
              {r.nameTa}
            </div>
          )}
          {r.sourceNotification && (
            <div style={{ fontSize: 11.5, color: 'var(--ta-muted)' }}>{r.sourceNotification}</div>
          )}
        </div>
      ),
      searchValue: (r) => `${r.name} ${r.nameTa ?? ''} ${r.description ?? ''} ${r.sourceNotification ?? ''}`,
    },
    {
      key: 'category',
      header: 'Category & Type',
      render: (r) => (
        <div className="action-row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Badge tone={r.category === 'company' ? 'green' : r.isOptional ? 'orange' : 'blue'}>
            {r.category ?? 'state'}
          </Badge>
          {r.type === 'bank_only' && <Badge tone="orange">bank_only</Badge>}
          {r.isOptional && <Badge tone="orange">Optional</Badge>}
          {r.needsVerification && <Badge tone="danger">Needs verification</Badge>}
        </div>
      ),
    },
    {
      key: 'scope',
      header: 'State & Locations',
      render: (r) => (
        <div>
          <div>{r.state || 'Tamil Nadu'}</div>
          <div style={{ fontSize: 12, color: 'var(--ta-muted)' }}>
            {r.applicableLocations && r.applicableLocations.length > 0
              ? r.applicableLocations.join(', ')
              : 'All locations'}
          </div>
        </div>
      ),
    },
    {
      key: 'approval',
      header: 'Approval',
      render: (r) => {
        const st = r.approvalStatus ?? 'approved';
        return <Badge tone={APPROVAL_TONE[st]}>{st}</Badge>;
      },
    },
    {
      key: 'active',
      header: 'Status',
      render: (r) => (r.active === false ? <Badge tone="grey">Retired</Badge> : <Badge tone="green">Active</Badge>),
    },
    {
      key: 'actions',
      header: '',
      render: (r) => {
        if (!isSuperAdmin) return null;
        const rowId = r.dbId || r.id;
        const disabled = busyId === rowId;
        const st = r.approvalStatus ?? 'approved';
        return (
          <div className="action-row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            {st === 'pending' && (
              <>
                <button
                  className="btn subtle table-action"
                  disabled={disabled}
                  onClick={() => void handleReview(r, 'approved')}
                >
                  <Check size={14} /> Approve
                </button>
                <button
                  className="btn subtle table-action"
                  disabled={disabled}
                  onClick={() => void handleReview(r, 'rejected')}
                >
                  <X size={14} /> Reject
                </button>
              </>
            )}
            {st === 'approved' && (
              <button
                className="btn subtle table-action"
                disabled={disabled}
                onClick={() => void handleToggleActive(r)}
              >
                {r.active === false ? 'Activate' : 'Retire'}
              </button>
            )}
            <button
              className="btn ghost table-action"
              disabled={disabled}
              aria-label={`Edit ${r.name}`}
              onClick={() => setEditingHoliday(r)}
            >
              <Pencil size={14} />
            </button>
            <button
              className="btn ghost table-action"
              disabled={disabled}
              aria-label={`Delete ${r.name}`}
              onClick={() => void handleDelete(r)}
            >
              <Trash2 size={14} />
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Holidays"
        description="Tamil Nadu Government (G.O. Ms. No. 613), Festival/Optional, and Company holidays plus Tamil Panchangam calendar imports. Only Super Admin can import, verify, approve, or configure office locations."
        actions={
          isSuperAdmin ? (
            <div className="action-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {pendingVerifiedCount > 0 && (
                <button className="btn subtle" disabled={bulkBusy} onClick={() => void handleApproveAll()}>
                  <CheckCheck size={15} /> {bulkBusy ? 'Approving…' : `Approve all (${pendingVerifiedCount})`}
                </button>
              )}
              <button className="btn ghost" onClick={() => setLocationsOpen(true)}>
                <MapPin size={15} /> Office locations
              </button>
              <button className="btn ghost" onClick={() => setTamilImportOpen(true)}>
                <CalendarDays size={15} /> Import Tamil calendar
              </button>
              <button className="btn ghost" onClick={() => setImportOpen(true)}>
                <Upload size={15} /> Import G.O. CSV
              </button>
              <button className="btn primary" onClick={() => setEditingHoliday('new')}>
                <Plus size={16} /> Add holiday
              </button>
            </div>
          ) : undefined
        }
      />

      {!isSuperAdmin && (
        <p className="leave-footnote">
          Viewing approved holidays only. The Super Admin manages imports, verification, approvals, and office
          locations.
        </p>
      )}

      {isSuperAdmin && pendingCount > 0 && (
        <Alert tone="success">
          {pendingCount} holiday{pendingCount === 1 ? '' : 's'} for {year} pending review.
          {pendingVerifiedCount > 0
            ? ` ${pendingVerifiedCount} verified row(s) can be published with "Approve all".`
            : ' Verify remaining items against the official G.O. PDF before approving.'}
        </Alert>
      )}

      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.dbId || r.id}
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
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | HolidayApprovalStatus)}
              aria-label="Approval status"
            >
              <option value="all">All statuses</option>
              <option value="pending">Pending approval ({pendingCount})</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
        }
      />

      {editingHoliday && isSuperAdmin && (
        <HolidayEditorDialog
          initial={editingHoliday === 'new' ? null : editingHoliday}
          locations={locations.data}
          defaultYear={year}
          onClose={() => setEditingHoliday(null)}
        />
      )}

      {importOpen && isSuperAdmin && (
        <ImportHolidaysDialog locations={locations.data} onClose={() => setImportOpen(false)} />
      )}

      {tamilImportOpen && isSuperAdmin && (
        <ImportTamilCalendarDialog onClose={() => setTamilImportOpen(false)} />
      )}

      {locationsOpen && isSuperAdmin && (
        <OfficeLocationsDialog
          locations={locations.data}
          loading={locations.loading}
          error={locations.error}
          onClose={() => setLocationsOpen(false)}
        />
      )}
    </>
  );
}

function HolidayEditorDialog({
  initial,
  locations,
  defaultYear,
  onClose,
}: {
  initial: HolidayWithDbId | null;
  locations: OfficeLocation[];
  defaultYear: string;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [date, setDate] = useState(initial?.date ?? `${defaultYear}-01-01`);
  const [name, setName] = useState(initial?.name ?? '');
  const [nameTa, setNameTa] = useState(initial?.nameTa ?? '');
  const [category, setCategory] = useState<HolidayCategory>(initial?.category ?? 'state');
  const [holidayType, setHolidayType] = useState<string>(initial?.type ?? 'public');
  const [stateName, setStateName] = useState(initial?.state ?? 'Tamil Nadu');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [sourceNotification, setSourceNotification] = useState(initial?.sourceNotification ?? '');
  const [isOptional, setIsOptional] = useState(Boolean(initial?.isOptional));
  const [needsVerification, setNeedsVerification] = useState(Boolean(initial?.needsVerification));
  const [isActive, setIsActive] = useState(initial ? initial.active !== false : true);
  const [approvalStatus, setApprovalStatus] = useState<HolidayApprovalStatus>(
    initial?.approvalStatus ?? 'approved',
  );
  const [selectedLocs, setSelectedLocs] = useState<string[]>(initial?.applicableLocations ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sunday = isDateKey(date) && weekdayOfKey(date) === 0;

  const toggleLocation = (code: string) => {
    setSelectedLocs((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await upsertHolidayEntry({
        id: initial?.dbId,
        date,
        name,
        nameTa,
        category,
        state: stateName,
        holidayType,
        description,
        sourceNotification,
        isOptional: isOptional || category === 'optional',
        needsVerification,
        isActive,
        approvalStatus,
        applicableLocations: selectedLocs,
      });
      notify(`${name.trim()} saved.`);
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
      title={initial ? 'Edit holiday' : 'Add holiday'}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !date || !name.trim()} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save holiday'}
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
            Holiday name (English)
            <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label>
            Tamil name (தமிழ் பெயர்)
            <input
              value={nameTa}
              maxLength={120}
              placeholder="e.g. பொங்கல்"
              onChange={(e) => setNameTa(e.target.value)}
            />
          </label>
          <label>
            Category
            <select
              value={category}
              onChange={(e) => {
                const nextCat = e.target.value as HolidayCategory;
                setCategory(nextCat);
                if (nextCat === 'optional') {
                  setIsOptional(true);
                  setHolidayType('optional');
                } else if (nextCat === 'company') {
                  setHolidayType('company');
                }
              }}
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Holiday type
            <select value={holidayType} onChange={(e) => setHolidayType(e.target.value)}>
              {HOLIDAY_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            State / Region
            <input value={stateName} maxLength={80} onChange={(e) => setStateName(e.target.value)} />
          </label>
          <label>
            Approval status
            <select
              value={approvalStatus}
              onChange={(e) => setApprovalStatus(e.target.value as HolidayApprovalStatus)}
            >
              <option value="approved">Approved</option>
              <option value="pending">Pending review</option>
              <option value="rejected">Rejected</option>
            </select>
          </label>
          <label>
            Source notification
            <input
              value={sourceNotification}
              placeholder="e.g. G.O. (Ms.) No. 613 dated 06.10.2026"
              onChange={(e) => setSourceNotification(e.target.value)}
            />
          </label>
        </div>

        <label>
          Description / Verification note
          <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>

        <div className="action-row" style={{ gap: 16, flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexDirection: 'row' }}>
            <input
              type="checkbox"
              checked={isOptional}
              onChange={(e) => setIsOptional(e.target.checked)}
              style={{ width: 'auto' }}
            />
            Optional / restricted holiday
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexDirection: 'row' }}>
            <input
              type="checkbox"
              checked={needsVerification}
              onChange={(e) => setNeedsVerification(e.target.checked)}
              style={{ width: 'auto' }}
            />
            Needs G.O. PDF verification
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexDirection: 'row' }}>
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              style={{ width: 'auto' }}
            />
            Active for employees
          </label>
        </div>

        {locations.length > 0 && (
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
              Office locations (leave unchecked for all locations)
            </div>
            <div className="action-row" style={{ gap: 10, flexWrap: 'wrap' }}>
              {locations
                .filter((l) => l.isActive)
                .map((loc) => (
                  <label
                    key={loc.id}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexDirection: 'row' }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedLocs.includes(loc.code)}
                      onChange={() => toggleLocation(loc.code)}
                      style={{ width: 'auto' }}
                    />
                    {loc.name} ({loc.code} · {loc.officeType ?? 'normal'})
                  </label>
                ))}
            </div>
          </div>
        )}

        {sunday && <p className="leave-footnote">That date is a Sunday, which is already the weekly holiday.</p>}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}

function ImportHolidaysDialog({
  locations,
  onClose,
}: {
  locations: OfficeLocation[];
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [csvText, setCsvText] = useState('');
  const [sourceNotification, setSourceNotification] = useState('');
  const [defaultState, setDefaultState] = useState('Tamil Nadu');
  const [selectedLocs, setSelectedLocs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(
    () => parseHolidayCsv(csvText, { state: defaultState, sourceNotification }),
    [csvText, defaultState, sourceNotification],
  );

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  };

  const toggleLoc = (code: string) => {
    setSelectedLocs((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const runImport = async () => {
    setError(null);
    if (!parsed.rows.length) {
      setError(parsed.errors[0] || 'Provide at least one valid CSV row.');
      return;
    }
    setBusy(true);
    try {
      const payload = parsed.rows.map((r) => ({
        ...r,
        applicable_locations:
          r.applicable_locations && r.applicable_locations.length > 0 ? r.applicable_locations : selectedLocs,
      }));
      const res = await importHolidaysBatch(payload, sourceNotification);
      notify(`Imported ${res.inserted} pending holiday(s) (${res.skipped} skipped). Review and approve to publish.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not import holidays.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Import official holiday notification (CSV)"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy || parsed.rows.length === 0}
            onClick={() => void runImport()}
          >
            {busy ? 'Importing…' : `Import ${parsed.rows.length} as pending`}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <p className="leave-footnote">
          Imported rows are saved as <strong>Pending review</strong> and never overwrite approved holidays or alter
          historical attendance records.
        </p>

        <div className="form-two">
          <label>
            Official source notification
            <input
              value={sourceNotification}
              placeholder="e.g. G.O. (Ms.) No. 613 dated 06.10.2026"
              onChange={(e) => setSourceNotification(e.target.value)}
            />
          </label>
          <label>
            Default state
            <input value={defaultState} onChange={(e) => setDefaultState(e.target.value)} />
          </label>
        </div>

        <label>
          Upload CSV file (`date,name,category,state,description,is_optional,name_ta,holiday_type,needs_verification`)
          <input type="file" accept=".csv,text/csv" onChange={(e) => void handleFile(e)} />
        </label>

        <label>
          Or paste CSV rows
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder={'date,name,name_ta,category,state\n2027-01-15,Pongal,பொங்கல்,state,Tamil Nadu'}
          />
        </label>

        {locations.length > 0 && (
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
              Default office locations for this import
            </div>
            <div className="action-row" style={{ gap: 10, flexWrap: 'wrap' }}>
              {locations
                .filter((l) => l.isActive)
                .map((loc) => (
                  <label
                    key={loc.id}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexDirection: 'row' }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedLocs.includes(loc.code)}
                      onChange={() => toggleLoc(loc.code)}
                      style={{ width: 'auto' }}
                    />
                    {loc.name}
                  </label>
                ))}
            </div>
          </div>
        )}

        {parsed.errors.length > 0 && csvText.trim() && (
          <Alert tone="error">{parsed.errors.slice(0, 3).join(' ')}</Alert>
        )}

        {parsed.rows.length > 0 && (
          <div style={{ fontSize: 13, color: 'var(--ta-muted)' }}>
            Ready to import {parsed.rows.length} row(s):{' '}
            {parsed.rows
              .slice(0, 3)
              .map((r) => `${r.holiday_date} ${r.name}`)
              .join(', ')}
            {parsed.rows.length > 3 ? ` +${parsed.rows.length - 3} more` : ''}
          </div>
        )}

        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}

function ImportTamilCalendarDialog({ onClose }: { onClose: () => void }) {
  const { notify } = useToast();
  const [csvText, setCsvText] = useState('');
  const [source, setSource] = useState('Tamil Nadu Govt. Panchangam');
  const [autoApprove, setAutoApprove] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(() => parseTamilCalendarCsv(csvText), [csvText]);

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvText(await file.text());
  };

  const runImport = async () => {
    setError(null);
    if (!parsed.rows.length) {
      setError(parsed.errors[0] || 'Provide valid Tamil calendar CSV rows.');
      return;
    }
    setBusy(true);
    try {
      const res = await importTamilCalendarBatch(parsed.rows, source, autoApprove);
      notify(`Imported ${res.inserted} Tamil calendar day(s) (${res.skipped} existing skipped).`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not import Tamil calendar.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Import official Tamil calendar (Panchangam CSV)"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy || parsed.rows.length === 0}
            onClick={() => void runImport()}
          >
            {busy ? 'Importing…' : `Import ${parsed.rows.length} day(s)`}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <p className="leave-footnote">
          Tamil month transitions depend on astronomical solar transits and are never calculated from formulas. Upload
          or paste official Panchangam rows (`date, tamil_month, tamil_month_ta, tamil_day, tamil_year_name, tithi`).
        </p>
        <label>
          Source reference
          <input value={source} onChange={(e) => setSource(e.target.value)} />
        </label>
        <label>
          Upload Panchangam CSV
          <input type="file" accept=".csv,text/csv" onChange={(e) => void handleFile(e)} />
        </label>
        <label>
          Or paste CSV rows
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder={'date,tamil_month,tamil_month_ta,tamil_day,tamil_year_name\n2027-02-01,Thai,தை,18,Parabhava'}
          />
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexDirection: 'row' }}>
          <input
            type="checkbox"
            checked={autoApprove}
            onChange={(e) => setAutoApprove(e.target.checked)}
            style={{ width: 'auto' }}
          />
          Approve and publish immediately after import
        </label>
        {parsed.errors.length > 0 && csvText.trim() && (
          <Alert tone="error">{parsed.errors.slice(0, 3).join(' ')}</Alert>
        )}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Dialog>
  );
}

function OfficeLocationsDialog({
  locations,
  loading,
  error,
  onClose,
}: {
  locations: OfficeLocation[];
  loading: boolean;
  error: string | null;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [stateName, setStateName] = useState('Tamil Nadu');
  const [officeType, setOfficeType] = useState<'normal' | 'bank'>('normal');
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const addLocation = async () => {
    setFormErr(null);
    setBusy(true);
    try {
      await saveOfficeLocation({ code, name, state: stateName, isActive: true, officeType });
      notify(`Office location ${name.trim()} saved.`);
      setCode('');
      setName('');
    } catch (e) {
      setFormErr(toErrorMessage(e, 'Could not save location.'));
    } finally {
      setBusy(false);
    }
  };

  const toggleLoc = async (loc: OfficeLocation) => {
    setBusy(true);
    try {
      await saveOfficeLocation({
        id: loc.id,
        code: loc.code,
        name: loc.name,
        state: loc.state,
        isActive: !loc.isActive,
        officeType: loc.officeType ?? 'normal',
      });
      notify(`${loc.name} ${loc.isActive ? 'deactivated' : 'activated'}.`);
    } catch (e) {
      setFormErr(toErrorMessage(e, 'Could not update location.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Office locations"
      onClose={onClose}
      footer={
        <button className="btn ghost" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Code
            <input value={code} placeholder="e.g. CHN-HQ" onChange={(e) => setCode(e.target.value)} />
          </label>
          <label>
            Office name
            <input value={name} placeholder="e.g. Chennai HQ" onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            State
            <input value={stateName} onChange={(e) => setStateName(e.target.value)} />
          </label>
          <label>
            Office type
            <select value={officeType} onChange={(e) => setOfficeType(e.target.value as 'normal' | 'bank')}>
              <option value="normal">Normal office</option>
              <option value="bank">Bank-type office</option>
            </select>
          </label>
        </div>

        <button
          className="btn primary"
          disabled={busy || !code.trim() || !name.trim()}
          onClick={() => void addLocation()}
        >
          Save location
        </button>

        {(error || formErr) && <Alert tone="error">{formErr || error}</Alert>}
        {loading ? (
          <p>Loading locations…</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {locations.map((loc) => (
              <div
                key={loc.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid var(--ta-border)',
                }}
              >
                <div>
                  <strong>{loc.name}</strong> ({loc.code}) · {loc.state} · {loc.officeType ?? 'normal'}
                </div>
                <button className="btn subtle" disabled={busy} onClick={() => void toggleLoc(loc)}>
                  {loc.isActive ? 'Active' : 'Inactive'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
