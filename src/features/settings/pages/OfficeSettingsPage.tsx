import { Alert } from '@/components/feedback/Alert';
import { InlineLoading } from '@/components/feedback/LoadingScreen';
import { PageHeader } from '@/components/common/PageHeader';
import { Card } from '@/components/ui/Card';
import { formatHHmm, parseHHmm } from '@/lib/time';
import { WEEKDAY_NAMES } from '@/lib/officeSettings';
import { useOfficeConfig } from '../officeConfigContext';

/** Read-only view of the settings in force (the Super Admin editor arrives in Phase 3). */
export default function OfficeSettingsPage() {
  const { config, raw, loading, error } = useOfficeConfig();
  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Office settings"
        description="Working hours and attendance rules in force. All times are Asia/Kolkata (IST)."
      />
      {error && <Alert tone="error">{error}</Alert>}
      {!loading && !raw && (
        <div className="data-note">No settings document exists yet, so the defaults below apply.</div>
      )}
      <div className="settings-grid">
        <Card title="Weekly schedule" subtitle="Late after start + grace; late minutes count from the start">
          {loading ? (
            <InlineLoading />
          ) : (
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
          )}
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
              <dt>Employees record own leave</dt>
              <dd>{config.employeesCanRecordOwnLeave ? 'Yes' : 'No (admins only)'}</dd>
            </div>
            <div className="kv-row">
              <dt>Joining month</dt>
              <dd>{config.prorateFirstMonth ? 'Prorated' : 'Full entitlement'}</dd>
            </div>
            <div className="kv-row">
              <dt>Last closed month</dt>
              <dd>{config.lastClosedMonth || 'None yet'}</dd>
            </div>
          </dl>
        </Card>
      </div>
    </>
  );
}
