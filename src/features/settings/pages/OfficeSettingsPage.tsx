import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '@/components/feedback/Alert';
import { InlineError } from '@/components/feedback/InlineError';
import { InlineLoading } from '@/components/feedback/LoadingScreen';
import { PageHeader } from '@/components/common/PageHeader';
import { Card } from '@/components/ui/Card';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { formatHHmm, parseHHmm } from '@/lib/time';
import { validateOfficeConfig, WEEKDAY_NAMES, type OfficeConfig } from '@/lib/officeSettings';
import { toErrorMessage } from '@/utils/errors';
import { useOfficeConfig } from '../officeConfigContext';
import { saveOfficeSettings } from '@/services/supabase/office-settings.service';

/** Working hours and attendance rules. Super Admin edits (audited); everyone else reads. */
export default function OfficeSettingsPage() {
  const { config, raw, loading, error, retry } = useOfficeConfig();
  const canEdit = useCan('editOfficeSettings');
  const [editing, setEditing] = useState(false);
  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Office settings"
        description="Working hours and attendance rules in force. All times are Asia/Kolkata (IST)."
        actions={
          <div className="action-row">
            <Link to="/admin/settings/leave-policy" className="btn ghost">
              Leave policy rules
            </Link>
            {canEdit && !editing && !loading && (
              <button className="btn primary" onClick={() => setEditing(true)}>
                Edit settings
              </button>
            )}
          </div>
        }
      />
      {error && <InlineError message={error} onRetry={retry} />}
      {!loading && !raw && (
        <div className="data-note">
          No settings document exists yet, so the defaults below apply.
          {canEdit ? ' Save once to create it (month close needs it).' : ''}
        </div>
      )}
      {!canEdit && <div className="data-note">Viewing only. The Super Admin changes office settings.</div>}
      {loading ? (
        <InlineLoading />
      ) : editing ? (
        <SettingsEditor initial={config} raw={raw} onDone={() => setEditing(false)} />
      ) : (
        <SettingsView config={config} />
      )}
    </>
  );
}

function SettingsView({ config }: { config: OfficeConfig }) {
  return (
    <div className="settings-grid">
      <Card title="Weekly schedule" subtitle="Late after start + grace; late minutes count from the start">
        <dl className="kv-list">
          {config.schedule.map((d, i) => (
            <div key={i} className="kv-row">
              <dt>{WEEKDAY_NAMES[i]}</dt>
              <dd>
                {d.working
                  ? `${d.start}–${d.end} · late after ${formatHHmm(parseHHmm(d.start) + d.graceMinutes)}` +
                    (d.breakMinutes ? ` · ${d.breakMinutes} min break` : '')
                  : 'Weekly holiday'}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card title="Rules" subtitle="Thresholds used for status and leave">
        <dl className="kv-list">
          <div className="kv-row">
            <dt>Timezone</dt>
            <dd>{config.timezone}</dd>
          </div>
          <div className="kv-row">
            <dt>Half day</dt>
            <dd>{config.halfDayMaxHours === null ? 'Disabled' : `Below ${config.halfDayMaxHours} net hours`}</dd>
          </div>
          <div className="kv-row">
            <dt>Break deducted</dt>
            <dd>When the day spans at least {config.breakDeductAfterHours} hours</dd>
          </div>
          <div className="kv-row">
            <dt>Auto check-out (Weekdays)</dt>
            <dd>{config.autoCheckoutWeekday} IST</dd>
          </div>
          <div className="kv-row">
            <dt>Auto check-out (Saturday)</dt>
            <dd>{config.autoCheckoutSaturday} IST</dd>
          </div>
          <div className="kv-row">
            <dt>Employees record own leave</dt>
            <dd>{config.employeesCanRecordOwnLeave ? 'Yes' : 'No (admins only)'}</dd>
          </div>
          <div className="kv-row">
            <dt>Joining month</dt>
            <dd>{config.prorateFirstMonth ? 'Prorated' : 'Full entitlement'}</dd>
          </div>
          <div className="kv-row">
            <dt>Show Tamil calendar</dt>
            <dd>{config.showTamilCalendar ? 'Enabled' : 'Hidden'}</dd>
          </div>
          <div className="kv-row">
            <dt>Last closed month</dt>
            <dd>{config.lastClosedMonth || 'None yet'}</dd>
          </div>
        </dl>
      </Card>
    </div>
  );
}

function SettingsEditor({
  initial,
  raw,
  onDone,
}: {
  initial: OfficeConfig;
  raw: Record<string, unknown> | null;
  onDone: () => void;
}) {
  const { user } = useSession();
  const { notify } = useToast();
  const [c, setC] = useState<OfficeConfig>(() => ({ ...initial, schedule: initial.schedule.map((d) => ({ ...d })) }));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const setDay = (i: number, key: 'start' | 'end' | 'breakMinutes' | 'graceMinutes', value: string) =>
    setC((s) => ({
      ...s,
      schedule: s.schedule.map((d, j) =>
        j === i ? { ...d, [key]: key === 'start' || key === 'end' ? value : Number(value) } : d,
      ),
    }));

  const save = async () => {
    const problems = validateOfficeConfig(c);
    setErrors(problems);
    if (problems.length) return;
    setBusy(true);
    try {
      await saveOfficeSettings(c, raw, user?.id ?? '');
      notify('Office settings saved. Open months now use the new rules; closed months are unchanged.');
      onDone();
    } catch (e) {
      setErrors([toErrorMessage(e, 'Could not save the settings.')]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-grid">
      <Card title="Weekly schedule" subtitle="Monday to Saturday are working days; Sunday is always the weekly holiday.">
        <div className="table-wrap">
          <table className="schedule-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Start</th>
                <th>End</th>
                <th>Break (min)</th>
                <th>Grace (min)</th>
              </tr>
            </thead>
            <tbody>
              {c.schedule.map((d, i) =>
                i === 0 ? (
                  <tr key={i}>
                    <td>Sunday</td>
                    <td colSpan={4}>Weekly holiday</td>
                  </tr>
                ) : (
                  <tr key={i}>
                    <td>{WEEKDAY_NAMES[i]}</td>
                    <td>
                      <input
                        type="time"
                        aria-label={`${WEEKDAY_NAMES[i]} start`}
                        value={d.start}
                        onChange={(e) => setDay(i, 'start', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        type="time"
                        aria-label={`${WEEKDAY_NAMES[i]} end`}
                        value={d.end}
                        onChange={(e) => setDay(i, 'end', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        max={180}
                        aria-label={`${WEEKDAY_NAMES[i]} break minutes`}
                        value={d.breakMinutes}
                        onChange={(e) => setDay(i, 'breakMinutes', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        max={120}
                        aria-label={`${WEEKDAY_NAMES[i]} grace minutes`}
                        value={d.graceMinutes}
                        onChange={(e) => setDay(i, 'graceMinutes', e.target.value)}
                      />
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Rules" subtitle="Saved with an audit log entry">
        <div className="leave-form">
          <label className="check-row">
            <input
              type="checkbox"
              checked={c.halfDayMaxHours !== null}
              onChange={(e) => setC((s) => ({ ...s, halfDayMaxHours: e.target.checked ? 4 : null }))}
            />
            Mark short days as Half Day
          </label>
          {c.halfDayMaxHours !== null && (
            <label>
              Half Day below this many net hours
              <input
                type="number"
                min={0.5}
                max={12}
                step={0.5}
                value={c.halfDayMaxHours}
                onChange={(e) => setC((s) => ({ ...s, halfDayMaxHours: Number(e.target.value) }))}
              />
            </label>
          )}
          <label>
            Deduct the break only when the day spans at least (hours)
            <input
              type="number"
              min={0}
              max={12}
              step={0.5}
              value={c.breakDeductAfterHours}
              onChange={(e) => setC((s) => ({ ...s, breakDeductAfterHours: Number(e.target.value) }))}
            />
          </label>
          <div className="two-col">
            <label>
              Auto check-out (Mon–Fri, IST)
              <input
                type="time"
                aria-label="Auto check-out weekday time"
                value={c.autoCheckoutWeekday}
                onChange={(e) => setC((s) => ({ ...s, autoCheckoutWeekday: e.target.value }))}
              />
            </label>
            <label>
              Auto check-out (Saturday, IST)
              <input
                type="time"
                aria-label="Auto check-out Saturday time"
                value={c.autoCheckoutSaturday}
                onChange={(e) => setC((s) => ({ ...s, autoCheckoutSaturday: e.target.value }))}
              />
            </label>
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              checked={c.employeesCanRecordOwnLeave}
              onChange={(e) => setC((s) => ({ ...s, employeesCanRecordOwnLeave: e.target.checked }))}
            />
            Employees record their own leave (admins always can)
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={c.prorateFirstMonth}
              onChange={(e) => setC((s) => ({ ...s, prorateFirstMonth: e.target.checked }))}
            />
            Prorate the joining month&apos;s leave entitlement
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={c.showTamilCalendar}
              onChange={(e) => setC((s) => ({ ...s, showTamilCalendar: e.target.checked }))}
            />
            Show Tamil calendar (month &amp; day views)
          </label>
          <p className="leave-footnote">Last closed month: {c.lastClosedMonth || 'none'} (changed only by month close).</p>
          {errors.length > 0 && <Alert tone="error">{errors.join(' ')}</Alert>}
          <div className="action-row">
            <button className="btn primary" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save settings'}
            </button>
            <button className="btn ghost" onClick={onDone}>
              Cancel
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
