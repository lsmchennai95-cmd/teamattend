import { Link } from 'react-router-dom';
import { ArrowRight, Leaf } from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { Card } from '@/components/ui/Card';
import { ProgressRing } from '@/components/ui/ProgressRing';
import type { BalanceView } from '@/lib/balance';

const days = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * Balance from the leave ledger plus this month's projection (src/lib/balance.ts).
 * Uses a 132px progress ring on desktop and 64px compact ring on mobile, plus a free-lates progress bar.
 */
export function LeaveBalanceCard({
  balance,
  loading = false,
  error = null,
  noPolicyAssigned = false,
  policySummary,
  onRetry,
  compact = false,
}: {
  balance: BalanceView | null;
  loading?: boolean;
  error?: string | null;
  noPolicyAssigned?: boolean;
  policySummary?: string | null;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const cur = balance?.current;
  const totalAvailable = balance ? Math.max(balance.balance + balance.used, cur?.accrual ?? 1, 1) : 1;
  const lateUsed = cur?.lateCount ?? 0;
  const freeLates = cur?.freeLates ?? 0;
  const lateRatio = freeLates > 0 ? Math.min(100, Math.round((lateUsed / freeLates) * 100)) : 0;

  return (
    <Card
      title="Leave balance"
      subtitle={cur?.policyName ?? 'Your time off at a glance'}
      className={`balance-card ${compact ? 'compact' : ''}`}
      action={
        <div className="round-icon purple" aria-hidden="true">
          <Leaf size={17} />
        </div>
      }
    >
      {error ? (
        <InlineError message={error} onRetry={onRetry} />
      ) : loading ? (
        <SkeletonRows rows={3} />
      ) : noPolicyAssigned || !balance ? (
        <div className="no-policy-note">
          <strong>—</strong>
          <p>No leave policy assigned yet. Ask your administrator.</p>
        </div>
      ) : (
        <div className={`balance-layout ${compact ? 'compact' : ''}`}>
          <ProgressRing
            value={balance.balance}
            max={totalAvailable}
            display={days(balance.balance)}
            caption={compact ? 'days' : 'days left'}
            size={compact ? 64 : 132}
            strokeWidth={compact ? 7 : 10}
            label={`Leave balance: ${days(balance.balance)} days available, ${days(balance.used)} days used`}
          />
          <div className="balance-details">
            <div className="late-meter">
              <div className="late-meter-head">
                <span>Free lates used</span>
                <b>
                  {lateUsed} of {freeLates}
                </b>
              </div>
              <div
                className="late-meter-track"
                role="progressbar"
                aria-valuenow={lateUsed}
                aria-valuemin={0}
                aria-valuemax={Math.max(freeLates, 1)}
                aria-label={`Free lates used: ${lateUsed} of ${freeLates}`}
              >
                <div className="late-meter-fill" style={{ width: `${lateRatio}%` }} />
              </div>
            </div>
            <div className="balance-kv">
              <span>Used</span>
              <b>{days(balance.used)}d</b>
            </div>
            <div className="balance-kv">
              <span>Carried forward</span>
              <b>{days(balance.carriedForward)}d</b>
            </div>
            <div className="balance-kv">
              <span>Late deduction</span>
              <b>{cur ? `${days(cur.lateDeduction)}d` : '0d'}</b>
            </div>
            {policySummary && <p className="policy-sentence">{policySummary}</p>}
          </div>
        </div>
      )}
      <Link className="inline-link" to="/employee/leave">
        View leave details <ArrowRight size={14} aria-hidden="true" />
      </Link>
    </Card>
  );
}
