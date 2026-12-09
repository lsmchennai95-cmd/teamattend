import type { Role } from '@/types';

export type Area = 'admin' | 'employee';

/** super_admin and admin share the admin area. */
export const isAdminRole = (role: Role): boolean => role === 'admin' || role === 'super_admin';

export const areaForRole = (role: Role): Area => (isAdminRole(role) ? 'admin' : 'employee');

export const roleLabel = (role: Role): string =>
  role === 'super_admin' ? 'Super Administrator' : role === 'admin' ? 'Administrator' : 'Employee';

export const roleHome = (role: Role): string =>
  areaForRole(role) === 'admin' ? '/admin/dashboard' : '/employee/dashboard';

/** Only honour a post-login redirect that belongs to the user's own area. */
export function safeRedirect(role: Role, from: string | undefined): string {
  const prefix = `/${areaForRole(role)}/`;
  return from && from.startsWith(prefix) ? from : roleHome(role);
}
