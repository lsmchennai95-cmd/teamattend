export function normalizeBootstrapEmail(rawEmail: unknown): string;

export function bootstrapSuperAdmin(
  options: { email: string; name?: string | boolean; employeeId?: string | boolean },
  deps: { auth: unknown; db: unknown; today?: () => string },
): Promise<{ uid: string; email: string; created: boolean; passwordResetLink: string | null }>;
