import type { ReactNode } from 'react';

export function MobileShell({
  bottomNav,
  children,
}: {
  bottomNav: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="m-shell">
      <main className="m-main">{children}</main>
      {bottomNav}
    </div>
  );
}
