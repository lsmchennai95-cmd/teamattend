import { useMemo } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { InlineError } from '@/components/feedback/InlineError';
import { MonthPicker } from '@/components/common/MonthPicker';
import { Card } from '@/components/ui/Card';
import type { Attendance } from '@/types';
import type { Dayjs } from '@/utils/date';

interface Props {
  month: Dayjs;
  onMonthChange: (month: Dayjs) => void;
  rows: Attendance[];
  leaveByDate: Map<string, number>;
  presentDays: number;
  lateDays: number;
  leaveDays: number;
  error?: string | null;
  onRetry?: () => void;
}

export function AttendanceOverviewCard({
  month,
  onMonthChange,
  rows,
  leaveByDate,
  presentDays,
  lateDays,
  leaveDays,
  error,
  onRetry,
}: Props) {
  const chart = useMemo(() => {
    const days = month.daysInMonth();
    return Array.from({ length: days }, (_, i) => {
      const date = month.date(i + 1).format('YYYY-MM-DD');
      const row = rows.find((x) => x.attendanceDate === date);
      return {
        day: String(i + 1),
        present: row && (row.status === 'Present' || row.status === 'Late') ? 1 : 0,
        leave: leaveByDate.get(date) ?? 0,
      };
    }).filter((_, i) => i % 3 === 0 || i === days - 1);
  }, [month, rows, leaveByDate]);

  return (
    <Card
      title="Attendance overview"
      subtitle="Your activity through the month"
      className="chart-card"
      action={<MonthPicker month={month} onChange={onMonthChange} />}
    >
      {error && <InlineError message={error} onRetry={onRetry} />}
      <div className="chart-legend">
        <span>
          <i className="legend-green" /> Present
        </span>
        <span>
          <i className="legend-purple" /> Leave
        </span>
      </div>
      <div className="chart-area">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chart} margin={{ top: 12, right: 8, left: -22, bottom: 0 }}>
            <defs>
              <linearGradient id="presentFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#43bd82" stopOpacity={0.19} />
                <stop offset="100%" stopColor="#43bd82" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#edf0f5" vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fill: '#9299aa', fontSize: 11 }} />
            <YAxis
              domain={[0, 1]}
              ticks={[0, 1]}
              tickLine={false}
              axisLine={false}
              tick={{ fill: '#9299aa', fontSize: 11 }}
            />
            <Tooltip />
            <Area type="monotone" dataKey="present" stroke="#35b77a" strokeWidth={2.5} fill="url(#presentFill)" />
            <Area type="monotone" dataKey="leave" stroke="#9b83e6" strokeWidth={2} fill="none" />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="chart-foot">
        <span>
          <b>{presentDays}</b> present days
        </span>
        <span>
          <b>{lateDays}</b> late arrivals
        </span>
        <span>
          <b>{leaveDays}</b> leave days
        </span>
      </div>
    </Card>
  );
}
