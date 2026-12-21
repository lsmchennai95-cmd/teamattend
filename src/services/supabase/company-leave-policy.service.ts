import {
  normalizeCompanyLeavePolicySettings,
  validateCompanyLeavePolicySave,
  type CompanyLeavePolicySettings,
  type CompanyLeavePolicyVersion,
} from '@/lib/companyLeavePolicy';
import { officeToday } from '@/utils/date';
import { requireSupabase } from './client';
import { notifyTablesChanged, subscribeTable, toServiceError, type Unsubscribe } from './realtime';

interface CompanyPolicyVersionRow {
  id: string;
  version_number: number;
  version_label: string;
  effective_from: string;
  settings: unknown;
  change_reason: string;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
}

interface ActivePolicyRpcResult {
  id: string;
  versionNumber: number;
  versionLabel: string;
  effectiveFrom: string;
  isActive: boolean;
  isInEffectOnDate: boolean;
  appliesTo: string;
  changeReason: string;
  createdBy: string | null;
  createdAt: string;
  settings: unknown;
  latestVersion?: {
    id: string;
    versionNumber: number;
    versionLabel: string;
    effectiveFrom: string;
    settings: unknown;
    changeReason: string;
    createdAt: string;
  } | null;
}

function mapTableRow(r: CompanyPolicyVersionRow, asOfDate = officeToday()): CompanyLeavePolicyVersion {
  return {
    id: r.id,
    versionNumber: Number(r.version_number),
    versionLabel: r.version_label,
    effectiveFrom: r.effective_from,
    isActive: r.is_active,
    isInEffectOnDate: r.effective_from <= asOfDate,
    appliesTo: 'All employees',
    changeReason: r.change_reason,
    createdBy: r.created_by,
    createdAt: r.created_at,
    settings: normalizeCompanyLeavePolicySettings(r.settings),
  };
}

function mapRpcPayload(d: ActivePolicyRpcResult): CompanyLeavePolicyVersion {
  return {
    id: d.id,
    versionNumber: Number(d.versionNumber),
    versionLabel: d.versionLabel,
    effectiveFrom: d.effectiveFrom,
    isActive: Boolean(d.isActive),
    isInEffectOnDate: Boolean(d.isInEffectOnDate),
    appliesTo: d.appliesTo || 'All employees',
    changeReason: d.changeReason || '',
    createdBy: d.createdBy ?? null,
    createdAt: d.createdAt,
    settings: normalizeCompanyLeavePolicySettings(d.settings),
    latestVersion: d.latestVersion
      ? {
          id: d.latestVersion.id,
          versionNumber: Number(d.latestVersion.versionNumber),
          versionLabel: d.latestVersion.versionLabel,
          effectiveFrom: d.latestVersion.effectiveFrom,
          settings: normalizeCompanyLeavePolicySettings(d.latestVersion.settings),
          changeReason: d.latestVersion.changeReason,
          createdAt: d.latestVersion.createdAt,
        }
      : null,
  };
}

export async function fetchActiveCompanyLeavePolicy(
  date?: string,
): Promise<CompanyLeavePolicyVersion> {
  const client = requireSupabase();
  const targetDate = date || officeToday();
  const { data, error } = await client.rpc('get_active_leave_policy', {
    p_date: targetDate,
  });
  if (error) throw toServiceError(error, 'Could not load active company leave policy.');
  return mapRpcPayload(data as ActivePolicyRpcResult);
}

export async function fetchCompanyLeavePolicyHistory(): Promise<CompanyLeavePolicyVersion[]> {
  const client = requireSupabase();
  const today = officeToday();
  const { data, error } = await client
    .from('company_leave_policy_versions')
    .select(
      'id, version_number, version_label, effective_from, settings, change_reason, is_active, created_by, created_at',
    )
    .order('version_number', { ascending: false });
  if (error) throw toServiceError(error, 'Could not load leave policy version history.');
  return ((data ?? []) as CompanyPolicyVersionRow[]).map((r) => mapTableRow(r, today));
}

export function subscribeCompanyLeavePolicy(
  date: string,
  onData: (policy: CompanyLeavePolicyVersion) => void,
  onError: (e: Error) => void,
): Unsubscribe {
  return subscribeTable(
    `company_leave_policy:${date}`,
    ['company_leave_policy_versions'],
    () => fetchActiveCompanyLeavePolicy(date),
    onData,
    onError,
  );
}

export async function saveCompanyLeavePolicy(params: {
  settings: CompanyLeavePolicySettings;
  effectiveFrom: string;
  reason: string;
  today?: string;
  lastClosedMonth?: string;
}): Promise<CompanyLeavePolicyVersion> {
  const today = params.today ?? officeToday();
  const errors = validateCompanyLeavePolicySave({
    settings: params.settings,
    effectiveFrom: params.effectiveFrom,
    reason: params.reason,
    today,
    lastClosedMonth: params.lastClosedMonth,
  });
  if (errors.length > 0) {
    throw new Error(errors.join(' '));
  }

  const client = requireSupabase();
  const { data, error } = await client.rpc('save_leave_policy', {
    p_settings: {
      ...params.settings,
      sunday_sandwich: {
        ...params.settings.sunday_sandwich,
        count_once: true,
      },
    },
    p_effective_from: params.effectiveFrom,
    p_reason: params.reason.trim(),
  });
  if (error) throw toServiceError(error, 'Could not save company leave policy settings.');

  notifyTablesChanged(['company_leave_policy_versions', 'audit_logs']);
  return mapTableRow(data as CompanyPolicyVersionRow, today);
}
