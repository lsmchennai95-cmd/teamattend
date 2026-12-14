export const STAGING_PROJECT_REF: string;
export const STAGING_ORIGIN: string;
export const ALLOWED_BOOTSTRAP_EMAIL: string;

export function parseBootstrapArgs(argv?: string[]): {
  email: string;
  name: string;
  joiningDate: string;
};

export function assertStagingBootstrapEnv(env?: Record<string, string | undefined>): {
  url: string;
  serviceKey: string;
};

export function bootstrapStagingSuperAdmin(params: {
  admin: unknown;
  email: string;
  fullName?: string;
  joiningDate?: string;
  password?: string;
  expectedEmail?: string;
}): Promise<{
  uid: string;
  employeeId: string;
  employeeCode: string;
  email: string;
  role: string;
}>;
