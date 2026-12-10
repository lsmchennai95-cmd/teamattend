import { addMonths, isDateKey, monthFirst, monthLast, monthOfKey } from './time';

/**
 * Versioned leave policies (brief §5). A version is immutable; editing a policy creates the next
 * version with an `effectiveFrom` (always the first day of a month). Each month uses the version in
 * force on that month's first day, so closed months are never recalculated.
 *
 * Field names follow the existing `leavePolicies` documents (see docs/SCHEMA.md §3).
 */

export interface PolicyVersion {
  /** `v1`, `v2`, … */
  id: string;
  monthlyLeaveCredit: number;
  allowedLateCount: number;
  /** Days deducted per late arrival beyond `allowedLateCount`. */
  lateDeduction: number;
  carryForwardEnabled: boolean;
  /** Days; `null` = unlimited carry-forward. */
  maximumCarryForward: number | null;
  excludeHolidaysFromLeave: boolean;
  /** `YYYY-MM-01`. */
  effectiveFrom: string;
  createdBy?: string;
}

export type PolicyVersionInput = Omit<PolicyVersion, 'id' | 'createdBy'>;

export interface Policy {
  id: string;
  name: string;
  employmentType: string;
  status: 'active' | 'inactive';
  /** Oldest first. Never empty: a legacy header with no versions yields an implicit `v1`. */
  versions: PolicyVersion[];
}

export interface PolicyAssignment {
  policyId: string;
  /** `YYYY-MM-DD`. */
  effectiveFrom: string;
}

type Raw = Record<string, unknown>;
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const versionNumber = (id: string) => Number(/^v(\d+)$/.exec(id)?.[1] ?? 0);

/** Reads one version document (or a legacy header) with defaults. */
export function normalizeVersion(id: string, raw: Raw, fallbackEffectiveFrom = '2000-01-01'): PolicyVersion {
  const cap = raw.maximumCarryForward;
  const effective = isDateKey(raw.effectiveFrom) ? monthFirst(monthOfKey(raw.effectiveFrom)) : fallbackEffectiveFrom;
  return {
    id,
    monthlyLeaveCredit: num(raw.monthlyLeaveCredit, 0),
    allowedLateCount: num(raw.allowedLateCount, 0),
    lateDeduction: num(raw.lateDeduction, 0.5),
    carryForwardEnabled: raw.carryForwardEnabled !== false,
    maximumCarryForward: typeof cap === 'number' && Number.isFinite(cap) ? cap : null,
    excludeHolidaysFromLeave: raw.excludeHolidaysFromLeave !== false,
    effectiveFrom: effective,
    createdBy: typeof raw.createdBy === 'string' ? raw.createdBy : undefined,
  };
}

const byEffective = (a: PolicyVersion, b: PolicyVersion) =>
  a.effectiveFrom.localeCompare(b.effectiveFrom) || versionNumber(a.id) - versionNumber(b.id);

/** Header + `versions` subcollection docs → a policy. A header with no versions is treated as `v1`. */
export function normalizePolicy(id: string, header: Raw, versionDocs: { id: string; data: Raw }[]): Policy {
  const versions = versionDocs.length
    ? versionDocs.map((v) => normalizeVersion(v.id, v.data)).sort(byEffective)
    : [normalizeVersion('v1', header)];
  return {
    id,
    name: typeof header.name === 'string' ? header.name : id,
    employmentType: typeof header.employmentType === 'string' ? header.employmentType : '',
    status: header.status === 'inactive' ? 'inactive' : 'active',
    versions,
  };
}

/** Version in force for a month: the latest one effective on or before its first day (else the earliest). */
export function versionInForce(policy: Policy, month: string): PolicyVersion {
  const first = monthFirst(month);
  const applicable = policy.versions.filter((v) => v.effectiveFrom <= first);
  return applicable.length ? applicable[applicable.length - 1] : policy.versions[0];
}

/**
 * Assignment in force for a month: the latest one effective on or before the month's last day.
 * A mid-month change (trainee → permanent) therefore applies to that whole month, and the joining month
 * is covered even when the employee joins after the 1st.
 */
export function assignmentInForce(assignments: PolicyAssignment[], month: string): PolicyAssignment | null {
  const last = monthLast(month);
  const applicable = assignments
    .filter((a) => a.effectiveFrom <= last)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  return applicable.length ? applicable[applicable.length - 1] : null;
}

/** Default effective date for a policy change: the first day of next month. */
export const defaultEffectiveFrom = (today: string): string => monthFirst(addMonths(monthOfKey(today), 1));

/**
 * Earliest allowed effective date: the first day of the oldest open month. With nothing closed yet,
 * the current month is the oldest one a change may reach (earlier months are treated as settled).
 */
export const earliestEffectiveFrom = (lastClosedMonth: string, today: string): string =>
  monthFirst(lastClosedMonth ? addMonths(lastClosedMonth, 1) : monthOfKey(today));

export function validateEffectiveFrom(value: string, lastClosedMonth: string, today: string): string | null {
  if (!isDateKey(value) || !value.endsWith('-01')) return 'Policy changes take effect on the first day of a month.';
  const earliest = earliestEffectiveFrom(lastClosedMonth, today);
  if (value < earliest) return `The earliest allowed date is ${earliest}; closed months cannot change.`;
  return null;
}

export const nextVersionId = (policy: Pick<Policy, 'versions'>): string =>
  `v${Math.max(0, ...policy.versions.map((v) => versionNumber(v.id))) + 1}`;

const halfStep = (n: number) => Number.isFinite(n) && Number.isInteger(n * 2);

export function validateVersionInput(v: PolicyVersionInput): string[] {
  const errors: string[] = [];
  if (!halfStep(v.monthlyLeaveCredit) || v.monthlyLeaveCredit < 0 || v.monthlyLeaveCredit > 31)
    errors.push('Monthly entitlement must be 0–31 days in half-day steps.');
  if (!Number.isInteger(v.allowedLateCount) || v.allowedLateCount < 0 || v.allowedLateCount > 31)
    errors.push('Free lates must be a whole number from 0 to 31.');
  if (!halfStep(v.lateDeduction) || v.lateDeduction < 0 || v.lateDeduction > 5)
    errors.push('Late deduction must be 0–5 days in half-day steps.');
  if (v.maximumCarryForward !== null && (!halfStep(v.maximumCarryForward) || v.maximumCarryForward < 0))
    errors.push('Carry-forward cap must be a non-negative number of days in half-day steps.');
  return errors;
}

export interface VersionChange {
  label: string;
  before: string;
  after: string;
}

const describe = (v: Omit<PolicyVersion, 'id'>) => ({
  'Monthly entitlement': `${v.monthlyLeaveCredit} day(s)`,
  'Free lates per month': String(v.allowedLateCount),
  'Deduction per extra late': `${v.lateDeduction} day(s)`,
  'Carry-forward': !v.carryForwardEnabled
    ? 'None'
    : v.maximumCarryForward === null
      ? 'Unlimited'
      : `Up to ${v.maximumCarryForward} day(s)`,
  'Holidays excluded from leave': v.excludeHolidaysFromLeave ? 'Yes' : 'No',
});

/** Human-readable list of what a new version changes, for the confirmation dialog. */
export function diffVersions(current: PolicyVersion, next: PolicyVersionInput): VersionChange[] {
  const a = describe(current);
  const b = describe(next);
  return (Object.keys(a) as (keyof typeof a)[])
    .filter((k) => a[k] !== b[k])
    .map((label) => ({ label, before: a[label], after: b[label] }));
}

export interface ResolvedPolicy {
  policy: Policy;
  version: PolicyVersion;
}

/**
 * The policy and version that apply to an employee for a month: the assignment in force, or, when the
 * employee has none, the first active policy for their employment type (how v1 profiles with an empty
 * `assignedPolicyId` were meant to work). Null when nothing applies.
 */
export function resolvePolicy(
  assignments: PolicyAssignment[],
  employmentType: string,
  policies: Policy[],
  month: string,
): ResolvedPolicy | null {
  const assigned = assignmentInForce(assignments, month);
  const policy = assigned
    ? policies.find((p) => p.id === assigned.policyId)
    : policies
        .filter((p) => p.status === 'active' && p.employmentType === employmentType)
        .sort((a, b) => a.id.localeCompare(b.id))[0];
  return policy ? { policy, version: versionInForce(policy, month) } : null;
}
