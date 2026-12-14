import {
  validateEffectiveFrom,
  validateVersionInput,
  type Policy,
  type PolicyAssignment,
  type PolicyVersion,
  type PolicyVersionInput,
} from '@/lib/policies';
import { isDateKey } from '@/lib/time';
import type { EmploymentType, LeavePolicy } from '@/types';
import { requireSupabase } from './client';
import { resolveEmployeeDbId } from './employees.service';
import { subscribeTable, toServiceError, type Unsubscribe, type WithId } from './realtime';

interface PolicyDbRow {
  id: string;
  name: string;
  employment_type: 'Trainee' | 'Permanent';
  status: 'active' | 'inactive';
  created_at: string;
  versions?: Array<{
    id: string;
    version_number: number;
    monthly_leave_credit: number;
    allowed_late_count: number;
    late_deduction: number;
    carry_forward_enabled: boolean;
    maximum_carry_forward: number | null;
    exclude_holidays_from_leave: boolean;
    effective_from: string;
    created_by: string | null;
    created_at: string;
  }>;
}

function mapVersion(v: NonNullable<PolicyDbRow['versions']>[number]): PolicyVersion {
  return {
    id: `v${v.version_number}`,
    monthlyLeaveCredit: Number(v.monthly_leave_credit),
    allowedLateCount: v.allowed_late_count,
    lateDeduction: Number(v.late_deduction),
    carryForwardEnabled: v.carry_forward_enabled,
    maximumCarryForward: v.maximum_carry_forward === null ? null : Number(v.maximum_carry_forward),
    excludeHolidaysFromLeave: v.exclude_holidays_from_leave,
    effectiveFrom: v.effective_from,
    createdBy: v.created_by ?? undefined,
  };
}

function mapPolicy(row: PolicyDbRow): Policy {
  const versions = (row.versions ?? [])
    .slice()
    .sort((a, b) => a.version_number - b.version_number)
    .map(mapVersion);
  return {
    id: row.id,
    name: row.name,
    employmentType: row.employment_type,
    status: row.status,
    versions: versions.length
      ? versions
      : [
          {
            id: 'v1',
            monthlyLeaveCredit: 0,
            allowedLateCount: 0,
            lateDeduction: 0.5,
            carryForwardEnabled: true,
            maximumCarryForward: null,
            excludeHolidaysFromLeave: true,
            effectiveFrom: '2026-12-01',
          },
        ],
  };
}

export async function loadAllPolicies(): Promise<Policy[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('leave_policies')
    .select(
      `
      id, name, employment_type, status, created_at,
      versions:leave_policy_versions(
        id, version_number, monthly_leave_credit, allowed_late_count, late_deduction,
        carry_forward_enabled, maximum_carry_forward, exclude_holidays_from_leave,
        effective_from, created_by, created_at
      )
    `,
    )
    .order('created_at', { ascending: true });
  if (error) throw toServiceError(error, 'Could not load leave policies.');
  return ((data ?? []) as unknown as PolicyDbRow[]).map(mapPolicy);
}

export async function loadPolicy(policyId: string): Promise<Policy | null> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('leave_policies')
    .select(
      `
      id, name, employment_type, status, created_at,
      versions:leave_policy_versions(
        id, version_number, monthly_leave_credit, allowed_late_count, late_deduction,
        carry_forward_enabled, maximum_carry_forward, exclude_holidays_from_leave,
        effective_from, created_by, created_at
      )
    `,
    )
    .eq('id', policyId)
    .maybeSingle();
  if (error) throw toServiceError(error, 'Could not load leave policy.');
  return data ? mapPolicy(data as unknown as PolicyDbRow) : null;
}

export function subscribePolicies(
  onData: (rows: WithId<LeavePolicy>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeTable(
    'leave_policies',
    ['leave_policies', 'leave_policy_versions'],
    async () => {
      const all = await loadAllPolicies();
      return all.map((p) => {
        const latest = p.versions[p.versions.length - 1];
        return {
          id: p.id,
          name: p.name,
          employmentType: p.employmentType as EmploymentType,
          monthlyLeaveCredit: latest.monthlyLeaveCredit,
          allowedLateCount: latest.allowedLateCount,
          lateDeduction: latest.lateDeduction,
          carryForwardEnabled: latest.carryForwardEnabled,
          maximumCarryForward: latest.maximumCarryForward ?? undefined,
          effectiveFrom: latest.effectiveFrom,
          status: p.status,
        };
      });
    },
    onData,
    onError,
  );
}

export async function createPolicy(
  input: { name: string; employmentType: 'Trainee' | 'Permanent'; version: PolicyVersionInput },
  ctx: { actorUid: string; lastClosedMonth: string; today: string },
): Promise<string> {
  const errors = [...validateVersionInput(input.version)];
  const dateError = validateEffectiveFrom(input.version.effectiveFrom, ctx.lastClosedMonth, ctx.today);
  if (dateError) errors.push(dateError);
  if (!input.name.trim()) errors.push('Name the policy.');
  if (errors.length) throw new Error(errors.join(' '));

  const client = requireSupabase();
  const { data, error } = await client.rpc('create_leave_policy', {
    p_name: input.name.trim(),
    p_employment_type: input.employmentType,
    p_monthly_leave_credit: input.version.monthlyLeaveCredit,
    p_allowed_late_count: input.version.allowedLateCount,
    p_late_deduction: input.version.lateDeduction,
    p_carry_forward_enabled: input.version.carryForwardEnabled,
    p_maximum_carry_forward: input.version.maximumCarryForward,
    p_exclude_holidays_from_leave: input.version.excludeHolidaysFromLeave,
    p_effective_from: input.version.effectiveFrom,
  });
  if (error) throw toServiceError(error, 'Could not create policy.');
  return String(data);
}

export async function addPolicyVersion(
  policy: Policy,
  version: PolicyVersionInput,
  ctx: { actorUid: string; lastClosedMonth: string; today: string },
): Promise<string> {
  const errors = [...validateVersionInput(version)];
  const dateError = validateEffectiveFrom(version.effectiveFrom, ctx.lastClosedMonth, ctx.today);
  if (dateError) errors.push(dateError);
  if (errors.length) throw new Error(errors.join(' '));

  const client = requireSupabase();
  const { data, error } = await client.rpc('add_leave_policy_version', {
    p_policy_id: policy.id,
    p_monthly_leave_credit: version.monthlyLeaveCredit,
    p_allowed_late_count: version.allowedLateCount,
    p_late_deduction: version.lateDeduction,
    p_carry_forward_enabled: version.carryForwardEnabled,
    p_maximum_carry_forward: version.maximumCarryForward,
    p_exclude_holidays_from_leave: version.excludeHolidaysFromLeave,
    p_effective_from: version.effectiveFrom,
  });
  if (error) throw toServiceError(error, 'Could not create policy version.');
  return `v${Number(data)}`;
}

export async function setPolicyStatus(
  policy: Policy,
  status: 'active' | 'inactive',
  _actorUid: string,
): Promise<void> {
  void _actorUid;
  const client = requireSupabase();
  const { error } = await client.rpc('set_leave_policy_status', {
    p_policy_id: policy.id,
    p_status: status,
  });
  if (error) throw toServiceError(error, 'Could not update policy status.');
}

export async function assignPolicy(
  employeeUid: string,
  _current: PolicyAssignment[],
  assignment: PolicyAssignment,
  _actorUid: string,
): Promise<void> {
  void _current;
  void _actorUid;
  if (!assignment.policyId || !isDateKey(assignment.effectiveFrom)) {
    throw new Error('Choose a policy and an effective date.');
  }
  const client = requireSupabase();
  const empId = await resolveEmployeeDbId(employeeUid);
  const { error } = await client.rpc('assign_employee_policy', {
    p_employee_id: empId,
    p_policy_id: assignment.policyId,
    p_effective_from: assignment.effectiveFrom,
  });
  if (error) throw toServiceError(error, 'Could not assign policy.');
}
