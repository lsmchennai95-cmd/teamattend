import { Preloader } from './Preloader';

export function LoadingScreen({ label = 'Loading your workspace' }: { label?: string }) {
  return <Preloader label={label} />;
}

export function InlineLoading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="inline-loading" role="status">
      <span className="spinner small" />
      <span>{label}</span>
    </div>
  );
}
