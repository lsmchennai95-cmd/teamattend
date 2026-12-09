export function validateSeedConfig(config: unknown): void;

export function seedConfig(
  config: unknown,
  deps: { db: unknown; overwrite?: boolean },
): Promise<{
  created: number;
  skipped: number;
  overwrite: boolean;
  writtenPaths: string[];
  skippedPaths: string[];
}>;
