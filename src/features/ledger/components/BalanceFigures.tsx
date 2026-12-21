import { InlineError } from '@/components/feedback/InlineError';
import type { BalanceView } from '@/lib/balance';

const days = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}`;

/**
 * Leave figures from the ledger plus open-month projections. Shows "—" until real data has loaded, never a
 * placeholder number. Projected values are labelled as such.
 */
export function BalanceFigures({
  balance,
  loading,
  error,
  noPolicyAssigned,
  onRetry,
}: {
  balance: BalanceView | null;
  loading?: boolean;
  error?: string | null;
  noPolicyAssigned?: boolean;
  onRetry?: () => void;
}) {
  if (error) return <InlineError message={error} onRetry={onRetry} />;
  if (!loading && (noPolicyAssigned || !balance)) {
    return <p className="leave-footnote">No leave policy assigned yet. Ask your administrator.</p>;
  }
  if (!balance)
    return (
      <div className="figure-row" aria-busy={loading}>
        {['Available', 'Used', 'Carried forward', 'Late deductions'].map((label) => (
          <div className="figure" key={label}>
            <span>{label}</span>
            <b>—</b>
          </div>
        ))}
      </div>
    );
  const cur = balance.current;
  return (
    <>
      <div className="figure-row">
        <div className="figure">
          <span>Available</span>
          <b>{days(balance.balance)}</b>
          <small>days, including this month&apos;s projection</small>
        </div>
        <div className="figure">
          <span>Used</span>
          <b>{days(balance.used)}</b>
          <small>
            days of leave in total
            {balance.lopUsed && balance.lopUsed > 0 ? ` (${days(balance.lopUsed)}d LOP)` : ''}
          </small>
        </div>
        <div className="figure">
          <span>Carried forward</span>
          <b>{days(balance.carriedForward)}</b>
          <small>into this month</small>
        </div>
        <div className="figure">
          <span>Late deductions</span>
          <b>{cur ? days(cur.lateDeduction) : '0'}</b>
          <small>
            {cur ? `this month (projected): ${cur.lateCount} late of ${cur.freeLates} free` : 'no open month'}
          </small>
        </div>
        <div className="figure">
          <span>Accrued this month</span>
          <b>{cur ? days(cur.accrual) : '0'}</b>
          <small>{cur?.policyName ?? 'no policy applies'}</small>
        </div>
      </div>
      {balance.missingPolicy.length > 0 && (
        <p className="leave-footnote">
          No leave policy applies for {balance.missingPolicy.join(', ')}; those months accrue nothing until one is
          assigned.
        </p>
      )}
    </>
  );
}
