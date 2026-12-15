import { dayjs } from '@/utils/date';

export interface DayStripItem {
  dateKey: string;
  worked: boolean;
}

export function DayStrip({
  days,
  selectedDate,
  onSelect,
}: {
  days: DayStripItem[];
  selectedDate: string;
  onSelect: (dateKey: string) => void;
}) {
  return (
    <div className="m-day-strip" role="group" aria-label="Last 7 days">
      {days.map(({ dateKey, worked }) => {
        const d = dayjs(dateKey);
        const isSelected = dateKey === selectedDate;
        return (
          <button
            key={dateKey}
            type="button"
            className={`m-day-pill ${isSelected ? 'is-selected' : ''} ${worked ? 'is-worked' : ''}`.trim()}
            onClick={() => onSelect(dateKey)}
            aria-pressed={isSelected}
            aria-label={`${d.format('dddd, D MMMM YYYY')}${worked ? ', worked' : ''}`}
          >
            <span className="m-day-weekday">{d.format('ddd')}</span>
            <span className="m-day-num">{d.format('D')}</span>
          </button>
        );
      })}
    </div>
  );
}
