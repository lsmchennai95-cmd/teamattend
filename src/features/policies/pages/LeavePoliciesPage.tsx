import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Plus } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader } from '@/components/common/PageHeader';
import { PageHeader as MobilePageHeader, StatusChip } from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { useCompanyLeavePolicy } from '@/features/policies/hooks/useCompanyLeavePolicy';
import { usePolicies } from '@/features/ledger/hooks/useLeaveBalance';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { earliestEffectiveFrom, versionInForce, type Policy, type PolicyVersion } from '@/lib/policies';
import { monthOfKey } from '@/lib/time';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { LeaveTypesSection } from '../components/LeaveTypesSection';
import { PolicyEditorDialog } from '../components/PolicyEditorDialog';
import { createPolicy, setPolicyStatus } from '@/services/supabase/leave-policy.service';

const carry = (v: PolicyVersion) =>
  !v.carryForwardEnabled ? 'None' : v.maximumCarryForward === null ? 'Unlimited' : `Up to ${v.maximumCarryForward}d`;

/** The brief's initial policies (§1), offered only when no policy exists yet. */
const DEFAULTS = [
  { name: 'Trainee leave policy', employmentType: 'Trainee' as const, monthlyLeaveCredit: 1, allowedLateCount: 2 },
  { name: 'Permanent leave policy', employmentType: 'Permanent' as const, monthlyLeaveCredit: 2, allowedLateCount: 4 },
];

export default function LeavePoliciesPage() {
  const isMobile = useIsMobile();
  const { user } = useSession();
  const actorUid = user?.id ?? '';
  const canEdit = useCan('editPolicies');
  const { config } = useOfficeConfig();
  const today = useOfficeToday();
  const { notify } = useToast();
  const { policies, loading, error, reload } = usePolicies();
  const companyPolicy = useCompanyLeavePolicy(today);
  const cp = companyPolicy.policy;
  const [editor, setEditor] = useState<{ kind: 'create' } | { kind: 'version'; policy: Policy } | null>(null);
  const [history, setHistory] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const month = monthOfKey(today);

  const toggle = async (p: Policy) => {
    setBusy(true);
    try {
      await setPolicyStatus(p, p.status === 'active' ? 'inactive' : 'active', actorUid);
      notify(`${p.name} is now ${p.status === 'active' ? 'inactive' : 'active'}.`);
      reload();
    } catch (e) {
      notify(toErrorMessage(e, 'Could not change the policy status.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const seedDefaults = async () => {
    setBusy(true);
    try {
      const effectiveFrom = earliestEffectiveFrom(config.lastClosedMonth, today);
      for (const d of DEFAULTS)
        await createPolicy(
          {
            name: d.name,
            employmentType: d.employmentType,
            version: {
              monthlyLeaveCredit: d.monthlyLeaveCredit,
              allowedLateCount: d.allowedLateCount,
              lateDeduction: 0.5,
              carryForwardEnabled: true,
              maximumCarryForward: null,
              excludeHolidaysFromLeave: true,
              effectiveFrom,
            },
          },
          { actorUid, lastClosedMonth: config.lastClosedMonth, today },
        );
      notify('Trainee and Permanent policies created.');
      reload();
    } catch (e) {
      notify(toErrorMessage(e, 'Could not create the default policies.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<Policy>[] = [
    { key: 'name', header: 'Policy', render: (r) => r.name, searchValue: (r) => r.name },
    { key: 'type', header: 'Employment', render: (r) => r.employmentType, searchValue: (r) => r.employmentType },
    {
      key: 'now',
      header: `In force (${month})`,
      render: (r) => {
        const v = versionInForce(r, month);
        return `${v.id}: ${v.monthlyLeaveCredit}d/month · ${v.allowedLateCount} free lates · ${v.lateDeduction}d per extra late · carry ${carry(v)}`;
      },
    },
    {
      key: 'next',
      header: 'Scheduled',
      render: (r) => {
        const future = r.versions.filter((v) => v.effectiveFrom > `${month}-01`);
        return future.length
          ? future.map((v) => `${v.id} from ${formatDate(v.effectiveFrom, 'MMM YYYY')}`).join(', ')
          : '—';
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <Badge tone={r.status === 'active' ? 'green' : 'grey'}>{r.status}</Badge>,
      searchValue: (r) => r.status,
    },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="action-row">
          <button className="btn subtle table-action" onClick={() => setHistory(r)}>
            History
          </button>
          {canEdit && (
            <>
              <button className="btn subtle table-action" onClick={() => setEditor({ kind: 'version', policy: r })}>
                Edit
              </button>
              <button className="btn subtle table-action" disabled={busy} onClick={() => void toggle(r)}>
                {r.status === 'active' ? 'Deactivate' : 'Activate'}
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  if (isMobile) {
    return (
      <div className="m-stack">
        <MobilePageHeader
          title="Leave policies"
          subtitle="Versioned rules"
          action={
            canEdit ? (
              <button type="button" className="m-pill-btn primary" onClick={() => setEditor({ kind: 'create' })}>
                <Plus size={15} aria-hidden="true" />
                <span>New</span>
              </button>
            ) : undefined
          }
        />

        {error && <InlineError message={error} onRetry={reload} />}

        <div className="m-card m-stack" style={{ gap: 8 }} data-testid="company-policy-summary-mobile">
          <div className="m-row-between">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 700 }}>Company sandwich &amp; late rules</div>
              <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>
                Effective {formatDate(cp.effectiveFrom, 'D MMM YYYY')} · {cp.appliesTo}
              </div>
            </div>
            <StatusChip label={`v${cp.versionLabel}`} tone="indigo" />
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--ta-m-muted)', display: 'grid', gap: 4 }}>
            <li>
              Sunday sandwich:{' '}
              {cp.settings.sunday_sandwich.enabled
                ? `Active (${[
                    cp.settings.sunday_sandwich.saturday_leave ? 'Sat leave' : null,
                    cp.settings.sunday_sandwich.monday_full ? 'Mon full' : null,
                    cp.settings.sunday_sandwich.monday_first_half ? 'Mon AM' : null,
                    cp.settings.sunday_sandwich.monday_second_half ? 'Mon PM' : null,
                  ]
                    .filter(Boolean)
                    .join(', ')})`
                : 'Disabled'}
            </li>
            <li>
              Saturday ({cp.settings.saturday.start}–{cp.settings.saturday.end}):{' '}
              {cp.settings.saturday.full_day_leave_counts_as}d full leave ·{' '}
              {cp.settings.saturday.allow_half_day ? 'Half-day allowed' : 'Half-day disabled'}
            </li>
            <li>
              Late penalty:{' '}
              {cp.settings.late_penalty.enabled
                ? `Starts on late #${cp.settings.late_penalty.starts_at} (${cp.settings.late_penalty.deduction_per_late}d each)`
                : 'Disabled'}
            </li>
          </ul>
          <Link to="/admin/settings/leave-policy" className="m-pill-btn">
            <span>View / manage rules</span>
          </Link>
        </div>

        {loading ? (
          <div className="m-card">
            <SkeletonRows rows={3} />
          </div>
        ) : !policies || policies.length === 0 ? (
          <div className="m-card">
            <EmptyState text="No leave policies configured yet." />
          </div>
        ) : (
          <div className="m-list">
            {policies.map((p) => {
              const v = versionInForce(p, month);
              return (
                <div key={p.id} className="m-card m-stack" style={{ gap: 10 }}>
                  <div className="m-row-between">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 15, fontWeight: 700 }}>{p.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{p.employmentType}</div>
                    </div>
                    <StatusChip label={v.id} tone="indigo" />
                  </div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--ta-m-muted)', display: 'grid', gap: 4 }}>
                    <li>{v.monthlyLeaveCredit}d monthly leave credit</li>
                    <li>{v.allowedLateCount} free late allowances / month</li>
                    <li>{v.lateDeduction}d deduction per extra late</li>
                    <li>Carry-forward: {carry(v)}</li>
                  </ul>
                  {canEdit && (
                    <button
                      type="button"
                      className="m-pill-btn"
                      onClick={() => setEditor({ kind: 'version', policy: p })}
                    >
                      <Pencil size={14} aria-hidden="true" />
                      <span>Edit policy</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {editor && (
          <PolicyEditorDialog mode={editor} actorUid={actorUid} onClose={() => setEditor(null)} onSaved={reload} />
        )}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="MANAGE"
        title="Leave policies"
        description="Monthly entitlement, free lates, late deduction and carry-forward. Every edit is a new version from a future month; closed months never change."
        actions={
          <div className="action-row">
            <Link to="/admin/settings/leave-policy" className="btn ghost">
              Sandwich &amp; late rules
            </Link>
            {canEdit && (
              <button className="btn primary" onClick={() => setEditor({ kind: 'create' })}>
                <Plus size={16} /> New policy
              </button>
            )}
          </div>
        }
      />
      {!canEdit && (
        <div className="data-note">
          Viewing only. Policies are edited by the Super Admin or an admin with the policies permission. Assign
          policies to employees from their profile.
        </div>
      )}
      {canEdit && policies?.length === 0 && (
        <Alert tone="success">
          No leave policies exist yet.{' '}
          <button className="link-button" disabled={busy} onClick={() => void seedDefaults()}>
            Create the Trainee and Permanent policies
          </button>
        </Alert>
      )}
      <div className="data-note" style={{ marginBottom: 14 }} data-testid="company-policy-summary-desktop">
        <strong>Company Rules (v{cp.versionLabel} · from {formatDate(cp.effectiveFrom, 'MMM D, YYYY')}):</strong>{' '}
        Sunday sandwich{' '}
        {cp.settings.sunday_sandwich.enabled ? 'enabled' : 'disabled'} (
        {[
          cp.settings.sunday_sandwich.saturday_leave ? 'Sat leave' : null,
          cp.settings.sunday_sandwich.monday_full ? 'Mon full' : null,
          cp.settings.sunday_sandwich.monday_first_half ? 'Mon AM' : null,
          cp.settings.sunday_sandwich.monday_second_half ? 'Mon PM' : null,
        ]
          .filter(Boolean)
          .join(', ') || 'none'}
        ) · Saturday {cp.settings.saturday.full_day_leave_counts_as}d (half-day{' '}
        {cp.settings.saturday.allow_half_day ? 'on' : 'off'}) · Late penalty from #{cp.settings.late_penalty.starts_at}{' '}
        ({cp.settings.late_penalty.deduction_per_late}d).{' '}
        <Link to="/admin/settings/leave-policy" className="link-button">
          Configure rules
        </Link>
      </div>
      <DataTable
        rows={policies ?? []}
        columns={columns}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={reload}
        emptyText="No leave policies configured yet."
      />
      {editor && (
        <PolicyEditorDialog mode={editor} actorUid={actorUid} onClose={() => setEditor(null)} onSaved={reload} />
      )}
      <LeaveTypesSection canEdit={canEdit} />
      {history && (
        <Dialog
          open
          wide
          title={`${history.name}: version history`}
          description="Versions are immutable. Each month uses the latest version effective on or before its first day."
          onClose={() => setHistory(null)}
        >
          <DataTable
            rows={history.versions.slice().reverse()}
            rowKey={(v) => v.id}
            emptyText="No versions."
            columns={[
              { key: 'id', header: 'Version', render: (v) => v.id },
              { key: 'from', header: 'Effective from', render: (v) => formatDate(v.effectiveFrom, 'MMM D, YYYY') },
              { key: 'credit', header: 'Entitlement', render: (v) => `${v.monthlyLeaveCredit}d` },
              { key: 'lates', header: 'Free lates', render: (v) => v.allowedLateCount },
              { key: 'ded', header: 'Per extra late', render: (v) => `${v.lateDeduction}d` },
              { key: 'carry', header: 'Carry-forward', render: (v) => carry(v) },
              { key: 'hol', header: 'Holidays excluded', render: (v) => (v.excludeHolidaysFromLeave ? 'Yes' : 'No') },
            ]}
          />
        </Dialog>
      )}
    </>
  );
}
