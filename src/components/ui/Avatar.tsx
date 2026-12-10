export function Avatar({ name, size = 40, className = '' }: { name?: string; size?: number; className?: string }) {
  const initial = (name?.trim().slice(0, 1) || 'U').toUpperCase();
  return (
    <span
      className={`ta-avatar ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(12, Math.round(size * 0.38)) }}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}
