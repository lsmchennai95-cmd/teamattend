import { Check, Clock3 } from 'lucide-react';
import { SummaryCard } from './SummaryCard';

export function LateCard({
  monthKey,
  lateCount,
  freeAllowance,
  loading,
  error,
  onRetry,
}: {
  monthKey: string;
  lateCount: number;
  freeAllowance: number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  const safeCount = Math.max(0, lateCount);
  const safeAllowance = Math.max(0, freeAllowance);
  const segmentCount = safeAllowance > 0 ? Math.min(safeAllowance, 5) : 1;
  const filledCount =
    safeAllowance <= 0
      ? safeCount > 0
        ? 1
        : 0
      : safeAllowance <= 5
        ? Math.min(segmentCount, safeCount)
        : Math.min(segmentCount, Math.round((safeCount / safeAllowance) * segmentCount));
  const withinLimit = safeCount <= safeAllowance;

  return (
    <SummaryCard
      to={`/employee/attendance?month=${monthKey}`}
      label="Late"
      icon={<Clock3 size={18} />}
      tileBg="#FEF3C7"
      tileColor="#B45309"
      value={String(safeCount)}
      unit={`of ${safeAllowance} free`}
      loading={loading}
      error={error}
      onRetry={onRetry}
      meter={
        <div
          className="m-late-segments"
          role="img"
          aria-label={`${safeCount} of ${safeAllowance} free late arrivals used`}
        >
          {Array.from({ length: segmentCount }, (_, idx) => (
            <span
              key={idx}
              className={`m-late-seg ${idx < filledCount ? 'is-filled' : ''}`.trim()}
            />
          ))}
        </div>
      }
      footer={
        withinLimit ? (
          <span className="m-sum-pill tone-within">
            <Check size={13} strokeWidth={2.5} aria-hidden="true" />
            <span>Within limit</span>
          </span>
        ) : (
          <span className="m-sum-pill tone-over">Over limit</span>
        )
      }
    />
  );
}
