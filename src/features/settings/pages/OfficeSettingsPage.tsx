import { Alert } from '@/components/feedback/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineLoading } from '@/components/feedback/LoadingScreen';
import { PageHeader } from '@/components/common/PageHeader';
import { Card } from '@/components/ui/Card';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { DEFAULT_LATE_CUTOFF, OFFICE_TIMEZONE } from '@/lib/constants';
import type { WithId } from '@/lib/firebase';
import type { OfficeSettings } from '@/types';
import { subscribeOfficeSettings } from '../services/settingsService';

const display = (value: unknown): string =>
  Array.isArray(value)
    ? value.join(', ')
    : value !== null && typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);

export default function OfficeSettingsPage() {
  const { data, loading, error } = useLiveQuery<WithId<OfficeSettings>[]>(subscribeOfficeSettings, []);
  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Office settings"
        description="Working hours and attendance rules. Settings are written with trusted admin tooling."
      />
      {error && <Alert tone="error">{error}</Alert>}
      <div className="settings-grid">
        <Card title="Application defaults" subtitle="Used by the web client today">
          <dl className="kv-list">
            <dt>Timezone</dt>
            <dd>{OFFICE_TIMEZONE}</dd>
            <dt>Late after</dt>
            <dd>{DEFAULT_LATE_CUTOFF}</dd>
          </dl>
        </Card>
        {loading && !data.length ? (
          <Card>
            <InlineLoading />
          </Card>
        ) : data.length ? (
          data.map((doc) => (
            <Card key={doc.id} title={`officeSettings/${doc.id}`} subtitle="Stored in Firestore">
              <dl className="kv-list">
                {Object.entries(doc)
                  .filter(([k]) => k !== 'id')
                  .map(([k, v]) => (
                    <div key={k} className="kv-row">
                      <dt>{k}</dt>
                      <dd>{display(v)}</dd>
                    </div>
                  ))}
              </dl>
            </Card>
          ))
        ) : (
          <Card>
            <EmptyState text="No officeSettings documents exist yet." />
          </Card>
        )}
      </div>
    </>
  );
}
