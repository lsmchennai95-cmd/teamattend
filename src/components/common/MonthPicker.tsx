import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Dayjs } from '@/utils/date';

export function MonthPicker({ month, onChange }: { month: Dayjs; onChange: (month: Dayjs) => void }) {
  return (
    <div className="month-control">
      <button onClick={() => onChange(month.subtract(1, 'month'))} aria-label="Previous month">
        <ChevronLeft size={16} />
      </button>
      <span>{month.format('MMMM YYYY')}</span>
      <button onClick={() => onChange(month.add(1, 'month'))} aria-label="Next month">
        <ChevronRight size={16} />
      </button>
    </div>
  );
}
