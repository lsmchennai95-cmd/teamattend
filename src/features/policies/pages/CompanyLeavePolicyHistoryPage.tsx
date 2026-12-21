import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { Card } from '@/components/ui/Card';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import type { CompanyLeavePolicyVersion } from '@/lib/companyLeavePolicy';
import { fetchCompanyLeavePolicyHistory } from '@/services/supabase/company-leave-policy.service';
import { formatDate, formatDateTime } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

function summarizeSettings(v: CompanyLeavePolicyVersion): string[] {
  const s = v.settings;
  const sunParts: string[] = [];
  if (s.sunday_sandwich.saturday_leave) sunParts.push('Sat');
  if (s.sunday_sandwich.monday_full) sunParts.push('Mon full');
  if (s.sunday_sandwich.monday_first_half) sunParts.push('Mon 1st half');
  if (s.sunday_sandwich.monday_second_half) sunParts.push('Mon 2nd half');

  return [
    `Sunday sandwich: ${s.sunday_sandwich.enabled ? `On (${sunParts.join(', ') || 'None'})` : 'Off'}`,
    `Holiday sandwich: ${s.holiday_sandwich.enabled ? `On (${s.holiday_sandwich.day_before ? 'Before' : ''}${s.holiday_sandwich.day_before && s.holiday_sandwich.day_after ? ' + ' : ''}${s.holiday_sandwich.day_after ? 'After' : ''})` : 'Off'}`,
    `Saturday: ${s.saturday.start}–${s.saturday.end} · Full = ${s.saturday.full_day_leave_counts_as}d · Half day ${s.saturday.allow_half_day ? 'allowed' : 'blocked'}`,
    `Late penalty: ${s.late_penalty.enabled ? `From late #${s.late_penalty.starts_at} (${s.late_penalty.deduction_per_late}d), counting from ${formatDate(s.late_penalty.count_from, 'D MMM YYYY')}` : 'Off'}`,
    `Deduction order: ${s.deduction_order.map((x) => (x === 'balance' ? 'Balance' : 'LOP')).join(' → ')}`,
    `Covered types: ${s.leave_types_covered.join(', ')}`,
  ];
}

export default function CompanyLeavePolicyHistoryPage() {
  const isMobile = useIsMobile();
  const today = useOfficeToday();
  const [versions, setVersions] = useState<CompanyLeavePolicyVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setVersions(await fetchCompanyLeavePolicyHistory());
    } catch (err) {
      setError(toErrorMessage(err, 'Could not load leave policy history.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const currentInEffectId =
    versions.find((v) => v.isActive && v.effectiveFrom <= today)?.id ?? versions[versions.length - 1]?.id;

  const list = loading ? (
    <div className="m-card">
      <SkeletonRows rows={4} />
    </div>
  ) : versions.length === 0 ? (
    <div className="m-card">
      <EmptyState text="No policy versions recorded yet." />
    </div>
  ) : (
    <div className="m-list" data-testid="lp-history-list">
      {versions.map((v) => {
        const isCurrent = v.id === currentInEffectId;
        const isScheduled = v.effectiveFrom > today;
        const badgeLabel = isScheduled ? 'Scheduled' : isCurrent ? 'In effect' : 'Archived';
        const badgeTone = isScheduled ? 'amber' : isCurrent ? 'green' : 'grey';

        return (
          <article key={v.id} className="ta-lp-card" data-testid={`lp-history-v-${v.versionNumber}`}>
            <div className="m-row-between">
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <span className="ta-lp-ico is-purple" aria-hidden="true" style={{ width: 34, height: 34 }}>
                  <ShieldCheck size={16} />
                </span>
                <div>
                  <strong className="ta-lp-card-title">Version {v.versionLabel}</strong>
                  <div className="ta-lp-card-sub">
                    Effective {formatDate(v.effectiveFrom, 'D MMM YYYY')} · Saved{' '}
                    {formatDateTime(v.createdAt)}
                  </div>
                </div>
              </div>
              <StatusChip label={badgeLabel} tone={badgeTone} />
            </div>

            <div className="ta-lp-history-reason">
              <strong>Reason:</strong> {v.changeReason}
            </div>

            <ul className="ta-lp-history-rules">
              {summarizeSettings(v).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </article>
        );
      })}
    </div>
  );

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader
          backTo="/admin/settings/leave-policy"
          backLabel="Back to Leave policy"
          title="Policy history"
          subtitle="Immutable version log"
        />
        {error && <InlineError message={error} onRetry={() => void load()} />}
        {list}
      </div>
    );
  }

  return (
    <div className="ta-lp-desktop-wrap">
      <PageHeader
        eyebrow="SETTINGS"
        title="Leave policy history"
        description="Every company leave policy change is stored as an immutable version with its effective date and reason."
        actions={
          <Link to="/admin/settings/leave-policy" className="btn ghost">
            <ArrowLeft size={15} /> Back to Leave policy
          </Link>
        }
      />
      {error && <InlineError message={error} onRetry={() => void load()} />}
      <Card title="Versions">{list}</Card>
    </div>
  );
}
