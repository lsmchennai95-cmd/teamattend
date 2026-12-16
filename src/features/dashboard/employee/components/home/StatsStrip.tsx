export function StatsStrip({
  checkIn,
  checkOut,
  total,
}: {
  checkIn: string;
  checkOut: string;
  total: string;
}) {
  const items = [
    { label: 'CHECK-IN', value: checkIn },
    { label: 'CHECK-OUT', value: checkOut },
    { label: 'TOTAL', value: total },
  ];

  return (
    <div className="m-stats-strip">
      {items.map((item) => (
        <div key={item.label} className="m-stats-cell">
          <span className="m-stats-label">{item.label}</span>
          <strong className="m-stats-val">{item.value}</strong>
        </div>
      ))}
    </div>
  );
}
