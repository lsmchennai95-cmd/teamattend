import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export interface TrendPoint {
  day: string;
  present: number;
  late: number;
}

export default function AdminTrendChart({ data }: { data: TrendPoint[] }) {
  return (
    <div className="admin-trend-chart">
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={data} margin={{ top: 10, right: 8, left: -20, bottom: 0 }}>
          <CartesianGrid stroke="#E6EBF5" vertical={false} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fill: '#5B6784', fontSize: 12 }} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: '#5B6784', fontSize: 12 }} />
          <Tooltip />
          <Bar dataKey="present" name="On time" stackId="a" fill="#14724A" radius={[0, 0, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="late" name="Late" stackId="a" fill="#E08A1E" radius={[6, 6, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
