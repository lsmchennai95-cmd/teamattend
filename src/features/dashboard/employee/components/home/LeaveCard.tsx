import { Calendar } from 'lucide-react';
import { SummaryCard } from './SummaryCard';

export interface LeaveTypePill {
  name: string;
  remaining: number;
}

const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function LeaveCard({
  takenDays,
  remainingTotal,
  yearlyTotal,
  topTypes,
  loading,
  error,
  onRetry,
}: {
  takenDays: number;
  remainingTotal: number;
  yearlyTotal: number;
  topTypes: LeaveTypePill[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  const safeTaken = Math.max(0, takenDays);
  const safeRemaining = Math.max(0, remainingTotal);
  const safeYearly = Math.max(yearlyTotal, safeRemaining, 0);
  const pct = safeYearly > 0 ? Math.min(100, Math.max(0, (safeRemaining / safeYearly) * 100)) : 0;
  const pills = topTypes.slice(0, 2);

  return (
    <SummaryCard
      to="/employee/leave"
      label="Leave"
      icon={<Calendar size={18} />}
      tileBg="#EAE7FB"
      tileColor="#3B2FA8"
      value={fmtDays(safeTaken)}
      unit={safeTaken === 1 ? 'day taken' : 'days taken'}
      loading={loading}
      error={error}
      onRetry={onRetry}
      meter={
        <div
          className="m-leave-bar"
          role="img"
          aria-label={`${fmtDays(safeRemaining)} of ${fmtDays(safeYearly)} leave days remaining`}
        >
          <span className="m-leave-bar-fill" style={{ width: `${pct}%` }} />
        </div>
      }
      footer={
        <div className="m-leave-pills">
          {pills.map((p, idx) => (
            <span key={p.name} className={`m-sum-pill ${idx === 0 ? 'tone-lavender' : 'tone-sky'}`}>
              {p.name} {fmtDays(p.remaining)}
            </span>
          ))}
        </div>
      }
    />
  );
}
