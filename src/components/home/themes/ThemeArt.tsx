import { useEffect, useState } from 'react';
import type { HomeThemeId } from '@/features/dashboard/employee/utils/homeTheme';
import { ChristmasArt } from './ChristmasArt';
import { DiwaliArt } from './DiwaliArt';
import { MonsoonArt } from './MonsoonArt';
import { SpringArt } from './SpringArt';
import { SummerArt } from './SummerArt';
import { WinterArt } from './WinterArt';

export function ThemeArt({ theme }: { theme: HomeThemeId }) {
  const [paused, setPaused] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );

  useEffect(() => {
    const onVisibility = () => {
      setPaused(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  switch (theme) {
    case 'spring':
      return <SpringArt paused={paused} />;
    case 'summer':
      return <SummerArt paused={paused} />;
    case 'monsoon':
      return <MonsoonArt paused={paused} />;
    case 'diwali':
      return <DiwaliArt paused={paused} />;
    case 'christmas':
      return <ChristmasArt paused={paused} />;
    case 'winter':
    default:
      return <WinterArt paused={paused} />;
  }
}
