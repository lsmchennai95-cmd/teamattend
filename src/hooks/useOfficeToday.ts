import { useEffect, useState } from 'react';
import { officeToday } from '@/utils/date';

/** Today's office date (YYYY-MM-DD); updates when the date rolls over at office midnight. */
export function useOfficeToday(): string {
  const [today, setToday] = useState(officeToday);
  useEffect(() => {
    const timer = window.setInterval(() => setToday(officeToday()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return today;
}
