import { Link } from 'react-router-dom';
import { ArrowRight, Leaf } from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { Card } from '@/components/ui/Card';
import type { BalanceView } from '@/lib/balance';

const days = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * Balance from the leave ledger plus this month's projection (src/lib/balance.ts). Shows "—" while loading
 * or when no data exists, never a placeholder number.
 */
export function LeaveBalanceCard({
  balance,
  loading = false,
  error = null,
  noPolicyAssigned = false,
  onRetry,
}: {
  balance: BalanceView | null;
  loading?: boolean;
  error?: string | null;
  noPolicyAssigned?: boolean;
  onRetry?: () => void;
}) {
  const cur = balance?.current;
  return (
    <Card
      title="Leave balance"
      subtitle="Your time off at a glance"
      className="balance-card"
      action={
        <div className="round-icon purple">
          <Leaf size={17} />
        </div>
      }
    >
      <div className="balance-total">
        <strong>{!error && !noPolicyAssigned && balance ? days(balance.balance) : '—'}</strong>
        <span>days available</span>
      </div>
      {error ? (
        <InlineError message={error} onRetry={onRetry} />
      ) : loading ? (
        <div className="balance-line">
          <span>Loading your balance…</span>
        </div>
      ) : noPolicyAssigned || !balance ? (
        <div className="balance-line">
          <span>No leave policy assigned yet. Ask your administrator.</span>
        </div>
      ) : (
        <>
          <div className="balance-line">
            <span>Used</span>
            <b>{days(balance.used)}</b>
          </div>
          <div className="balance-line">
            <span>Carried forward</span>
            <b>{days(balance.carriedForward)}</b>
          </div>
          <div className="balance-line">
            <span>Late deduction this month (projected)</span>
            <b>{cur ? days(cur.lateDeduction) : '0'}</b>
          </div>
        </>
      )}
      <Link className="inline-link" to="/employee/leave">
        View leave details <ArrowRight size={14} />
      </Link>
    </Card>
  );
}
