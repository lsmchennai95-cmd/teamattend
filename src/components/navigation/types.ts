import type { LucideIcon } from 'lucide-react';
import type { Capability } from '@/lib/permissions';

export interface NavItem {
  label: string;
  path: string;
  icon: LucideIcon;
  /** Hidden unless the session's claims grant this capability. */
  cap?: Capability;
}

export interface NavSection {
  label: string;
  items: NavItem[];
}
