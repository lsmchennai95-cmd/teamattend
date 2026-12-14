import { useMemo, useState } from 'react';
import { CalendarCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable } from '@/components/tables/DataTable';
import { Card } from '@/components/ui/Card';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { nextClosableMonth } from '@/lib/ledger';
import { monthOfKey } from '@/lib/time';
import { toErrorMessage } from '@/utils/errors';
import { closeMonth, previewMonthClose, type MonthClosePreview, type MonthCloseRow } from '@/services/supabase/leave.service';

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * Close the next month into the ledger: preview every employee's figures, then confirm. Months close in
 * order, starting from the earliest joining month; a closed month never changes again.
 */
export default function MonthClosePage() {
  const { user } = useSession();
  const { config, holidays, loading: configLoading, raw } = useOfficeConfig();
  const today = useOfficeToday();
  const directory = useEmployeeDirectory();
  const { notify } = useToast();
  const [preview, setPreview] = useState<MonthClosePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const earliestJoin = useMemo(
    () =>
      directory.data
        .filter((u) => u.role === 'employee' && u.accountStatus === 'active' && u.joiningDate)
        .map((u) => monthOfKey(u.joiningDate))
        .sort()[0] ?? monthOfKey(today),
    [directory.data, today],
  );
  const current = monthOfKey(today);
  const next = nextClosableMonth(config.lastClosedMonth, current, earliestJoin);
  const ctx = { config, holidays, today };

  const loadPreview = async () => {
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      setPreview(await previewMonthClose(next, ctx));
    } catch (e) {
      setPreview(null);
      setError(toErrorMessage(e, 'Could not prepare the preview.'));
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const result = await closeMonth(preview.month, user?.id ?? '', ctx);
      notify(`${result.month} closed for ${result.closed} employee(s).`);
      setPreview(null);
      setConfirming(false);
    } catch (e) {
      setError(toErrorMessage(e, 'Could not close the month.'));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Month close"
        description="Writes each employee's accrual, late deduction and monthly summary into the leave ledger. A closed month never changes; fix it later with a balance adjustment."
      />
      {!configLoading && !raw && (
        <Alert tone="error">The office settings document does not exist yet. A Super Admin must save it first.</Alert>
      )}
      <Card
        title="Status"
        subtitle="Months close in order, oldest first, and only after they end."
        action={
          <div className="round-icon purple">
            <CalendarCheck size={17} />
          </div>
        }
      >
        <dl className="kv-list">
          <div className="kv-row">
            <dt>Last closed month</dt>
            <dd>{config.lastClosedMonth || 'None yet'}</dd>
          </div>
          <div className="kv-row">
            <dt>Next to close</dt>
            <dd>{next ?? `Nothing yet: ${current} can be closed after it ends.`}</dd>
          </div>
        </dl>
        {next && (
          <div className="action-row" style={{ marginTop: 14 }}>
            <button className="btn primary" disabled={busy || !raw} onClick={() => void loadPreview()}>
              {busy && !preview ? 'Preparing…' : `Preview ${next}`}
            </button>
          </div>
        )}
        {error && (
          <div style={{ marginTop: 12 }}>
            <Alert tone="error">{error}</Alert>
          </div>
        )}
      </Card>

      {preview && (
        <>
          <h2 className="section-title">Preview of {preview.month}</h2>
          {preview.skipped.length > 0 && (
            <Alert tone="error">
              No leave policy applies to {preview.skipped.map((s) => s.name).join(', ')}. Assign one from the employee
              profile before closing.
            </Alert>
          )}
          {preview.alreadyClosed.length > 0 && (
            <div className="data-note">
              Already closed for {preview.alreadyClosed.map((s) => s.name).join(', ')} (an earlier run was
              interrupted); nothing new is written for them.
            </div>
          )}
          <DataTable<MonthCloseRow>
            rows={preview.rows}
            rowKey={(r) => r.employeeUid}
            emptyText="No active employee needs closing for this month."
            columns={[
              { key: 'name', header: 'Employee', render: (r) => `${r.name} (${r.employeeId})`, searchValue: (r) => r.name },
              { key: 'policy', header: 'Policy', render: (r) => `${r.policyName} ${r.version}` },
              { key: 'present', header: 'Present', render: (r) => r.summary.present },
              { key: 'late', header: 'Late', render: (r) => r.summary.late },
              { key: 'absent', header: 'Absent', render: (r) => r.summary.absent },
              { key: 'leave', header: 'Leave used', render: (r) => fmt(r.leaveUsed) },
              { key: 'accrual', header: 'Accrual', render: (r) => `+${fmt(r.accrual)}` },
              { key: 'deduction', header: 'Late deduction', render: (r) => (r.lateDeduction ? `−${fmt(r.lateDeduction)}` : '0') },
              { key: 'opening', header: 'Opening', render: (r) => fmt(r.openingBalance) },
              { key: 'closing', header: 'Closing', render: (r) => <b>{fmt(r.closingBalance)}</b> },
            ]}
          />
          <div className="action-row" style={{ marginTop: 14 }}>
            <button
              className="btn primary"
              disabled={busy || preview.skipped.length > 0}
              onClick={() => setConfirming(true)}
            >
              Close {preview.month}
            </button>
            <button className="btn ghost" onClick={() => setPreview(null)}>
              Discard preview
            </button>
          </div>
        </>
      )}

      {confirming && preview && (
        <Dialog
          open
          title={`Close ${preview.month}?`}
          onClose={() => setConfirming(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy} onClick={() => void close()}>
                {busy ? 'Closing…' : `Close ${preview.month}`}
              </button>
            </>
          }
        >
          <p className="leave-footnote">
            This writes the figures above for {preview.rows.length} employee(s) and marks {preview.month} as closed.
          </p>
          <div className="confirm-note">
            It cannot be undone. After closing, leave in {preview.month} can no longer be added or cancelled, and
            policy changes cannot reach it. Corrections are made with balance adjustments.
          </div>
        </Dialog>
      )}
    </>
  );
}
