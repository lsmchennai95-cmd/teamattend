export function LoadingScreen({ label = 'Loading your workspace' }: { label?: string }) {
  return (
    <div className="loading-screen" role="status">
      <span className="spinner" />
      {label}
    </div>
  );
}

export function InlineLoading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="inline-loading" role="status">
      <span className="spinner small" />
      {label}
    </div>
  );
}
