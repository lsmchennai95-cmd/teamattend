export const KNOWN_PERMS: string[];
export function parseRoleOptions(raw: unknown): { email: string; role: 'admin' | 'employee'; perms: string[] };
export function nextClaims(
  current: Record<string, unknown> | undefined,
  role: 'admin' | 'employee',
  perms: string[],
): Record<string, unknown>;
export function setRole(
  options: Record<string, unknown>,
  deps: { auth: unknown; db: unknown },
): Promise<{ uid: string; email: string; role: string; perms: string[]; claims: Record<string, unknown> }>;
