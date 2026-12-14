import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface TrendPoint {
  day: string;
  present: number;
  late: number;
}

export interface DistributionSlice {
  name: string;
  value: number;
  color: string;
}

export interface EmployeeBreakdownPoint {
  name: string;
  onTime: number;
  late: number;
  leaveDays: number;
}

export default function AdminTrendChart({ data }: { data: TrendPoint[] }) {
  return (
    <div className="admin-trend-chart">
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={data} margin={{ top: 10, right: 8, left: -20, bottom: 0 }}>
          <CartesianGrid stroke="#E5EAF2" vertical={false} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fill: '#64748B', fontSize: 12 }} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: '#64748B', fontSize: 12 }} />
          <Tooltip />
          <Bar dataKey="present" name="On time" stackId="a" fill="#16A36A" radius={[0, 0, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="late" name="Late" stackId="a" fill="#E9A23B" radius={[6, 6, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function LeaveDistributionChart({ data }: { data: DistributionSlice[] }) {
  return (
    <div className="admin-trend-chart">
      <ResponsiveContainer width="100%" height={220}>
        <PieChart>
          <Pie
            data={data}
            dataKey="value"
            nameKey="name"
            cx="50%"
            cy="50%"
            innerRadius={52}
            outerRadius={82}
            paddingAngle={3}
            isAnimationActive={false}
          >
            {data.map((entry) => (
              <Cell key={entry.name} fill={entry.color} />
            ))}
          </Pie>
          <Tooltip />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}

export function EmployeeBreakdownChart({ data }: { data: EmployeeBreakdownPoint[] }) {
  return (
    <div className="admin-trend-chart">
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={data} margin={{ top: 10, right: 8, left: -20, bottom: 0 }}>
          <CartesianGrid stroke="#E5EAF2" vertical={false} />
          <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fill: '#64748B', fontSize: 12 }} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: '#64748B', fontSize: 12 }} />
          <Tooltip />
          <Bar dataKey="onTime" name="On time" stackId="emp" fill="#16A36A" isAnimationActive={false} />
          <Bar dataKey="late" name="Late" stackId="emp" fill="#E9A23B" isAnimationActive={false} />
          <Bar
            dataKey="leaveDays"
            name="Leave days"
            stackId="emp"
            fill="#3157D5"
            radius={[6, 6, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
