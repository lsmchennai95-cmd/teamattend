export function legacyLeaveDays(
  record: { startDate: string; endDate?: string; leaveType: string },
  holidaySet: Set<string>,
): { date: string; portion: 1 | 0.5 }[];
export function planMigration(db: unknown): Promise<Record<string, unknown>>;
export function summarize(plan: unknown): Record<string, number>;
export function applyMigration(db: unknown, plan: unknown, options: { backupDir: string; now?: Date }): Promise<string>;
