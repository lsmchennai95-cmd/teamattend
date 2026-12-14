/**
 * Capabilities derived from Firebase custom claims (brief §7). Route guards, navigation and buttons all use
 * this one table. It is a convenience only: firestore.rules enforce the same table with the same claims.
 *
 * Claims (set only by scripts/admin): `admin: true` for every administrator, `role: 'super_admin' | 'admin'`,
 * and optional `perms: string[]` (e.g. `'policies'`). The `users/{uid}.role` field is a display mirror and
 * is never consulted here.
 */

export interface Claims {
  isAdmin: boolean;
  isSuperAdmin: boolean;
  perms: string[];
}

export const NO_CLAIMS: Claims = { isAdmin: false, isSuperAdmin: false, perms: [] };

export const PERMS = { policies: 'policies' } as const;

export function claimsFromToken(claims: Record<string, unknown>): Claims {
  const isAdmin = claims.admin === true;
  return {
    isAdmin,
    isSuperAdmin: isAdmin && claims.role === 'super_admin',
    perms: isAdmin && Array.isArray(claims.perms) ? claims.perms.filter((p): p is string => typeof p === 'string') : [],
  };
}

export function capabilities(c: Claims) {
  const admin = c.isAdmin;
  const superAdmin = c.isSuperAdmin;
  return {
    manageAdmins: superAdmin,
    manageEmployees: admin,
    editOfficeSettings: superAdmin,
    editPolicies: superAdmin || (admin && c.perms.includes(PERMS.policies)),
    assignPolicies: admin,
    correctAttendance: admin,
    manageLeave: admin,
    manageHolidays: admin,
    viewAuditLogs: superAdmin,
    closeMonth: admin,
    exportAll: admin,
  };
}

export type Capabilities = ReturnType<typeof capabilities>;
export type Capability = keyof Capabilities;

export const can = (c: Claims, capability: Capability): boolean => capabilities(c)[capability];
