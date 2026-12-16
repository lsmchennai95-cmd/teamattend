import type { ReactNode } from 'react';
import { Briefcase } from 'lucide-react';
import { officeNow } from '@/utils/date';

function istGreeting(): string {
  const h = officeNow().hour();
  if (h < 12) return 'Good Morning';
  if (h < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export function GreetingBlock({
  name,
  jobTitle,
  festivalBadge,
  illustration,
}: {
  name?: string;
  jobTitle?: string;
  festivalBadge?: string | null;
  illustration?: ReactNode;
}) {
  const greeting = istGreeting();
  const displayName = name?.trim() || 'Employee';
  const roleSubtitle = jobTitle?.trim() || 'Team Member';

  return (
    <section className="m-greeting-block" aria-label="Welcome greeting">
      <div className="m-greeting-copy">
        <div className="m-greeting-top">
          <span className="m-greeting-salutation">{greeting}</span>
          {festivalBadge && <span className="m-greeting-festival">{festivalBadge}</span>}
        </div>
        <h1 className="m-greeting-name">{displayName}</h1>
        <p className="m-greeting-role">
          <Briefcase size={13} aria-hidden="true" />
          <span>{roleSubtitle}</span>
        </p>
      </div>
      {illustration && (
        <div className="m-greeting-art" aria-hidden="true">
          {illustration}
        </div>
      )}
    </section>
  );
}
