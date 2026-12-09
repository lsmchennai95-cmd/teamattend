export class AdminScriptError extends Error {
  constructor(message: string);
}

export function parseArgs(
  argv?: string[],
  options?: { booleanFlags?: string[] },
): Record<string, string | boolean | undefined>;

export function readBooleanFlag(args: Record<string, unknown>, name: string): boolean;

export function fail(message: string): never;

export function assertCredentialsOutsideRepo(keyPath: string): void;

export function buildAuditEntry(input: {
  action: string;
  actorUid: string;
  targetEmployeeUid?: string | null;
  before?: unknown;
  after?: unknown;
}): Record<string, unknown>;

export function isValidIsoDate(value: unknown): boolean;
