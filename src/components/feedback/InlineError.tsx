import { AlertCircle, RotateCw } from 'lucide-react';

export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="inline-error" role="alert">
      <AlertCircle size={16} aria-hidden="true" />
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn subtle inline-retry" onClick={onRetry}>
          <RotateCw size={13} aria-hidden="true" /> Retry
        </button>
      )}
    </div>
  );
}
