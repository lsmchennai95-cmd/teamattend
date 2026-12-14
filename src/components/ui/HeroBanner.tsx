import type { ReactNode } from 'react';
import { ArrowRight, Clock3 } from 'lucide-react';
import { Button } from './Button';

export interface HeroBannerProps {
  greeting: string;
  statusLine: string;
  clockCaption: string;
  clockTime: string;
  elapsedLine: string;
  actionLabel: string;
  actionDisabled?: boolean;
  actionTitle?: string;
  onAction: () => void;
  extra?: ReactNode;
}

export function HeroBanner({
  greeting,
  statusLine,
  clockCaption,
  clockTime,
  elapsedLine,
  actionLabel,
  actionDisabled,
  actionTitle,
  onAction,
  extra,
}: HeroBannerProps) {
  return (
    <section className="hero-banner" aria-label="Today's status">
      <div className="hero-left">
        <h1>{greeting}</h1>
        <p className="hero-status" aria-live="polite">
          {statusLine}
        </p>
        {extra}
      </div>
      <div className="hero-right">
        <div className="hero-clock-meta">
          <span className="hero-caption">{clockCaption}</span>
          <strong className="hero-time" aria-live="polite">
            {clockTime}
          </strong>
          <span className="hero-elapsed">{elapsedLine}</span>
        </div>
        <Button
          variant="hero"
          pill
          onClick={onAction}
          disabled={actionDisabled}
          title={actionTitle}
        >
          <Clock3 size={16} aria-hidden="true" />
          <span>{actionLabel}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </Button>
      </div>
    </section>
  );
}
