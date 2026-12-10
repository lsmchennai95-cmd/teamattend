import { doc, collection } from 'firebase/firestore';
import {
  COLLECTIONS,
  collectionRef,
  readDoc,
  readQuery,
  requireDb,
  subscribeToQuery,
  type Unsubscribe,
  type WithId,
} from '@/lib/firebase';
import { assignPolicyOps, commitOps, createPolicyOps, policyStatusOps, policyVersionOps } from '@/lib/firestoreWrites';
import {
  nextVersionId,
  normalizePolicy,
  validateEffectiveFrom,
  validateVersionInput,
  type Policy,
  type PolicyAssignment,
  type PolicyVersionInput,
} from '@/lib/policies';
import { isDateKey } from '@/lib/time';
import type { LeavePolicy } from '@/types';

/** Leave policy headers; readable by active users. */
export function subscribePolicies(
  onData: (rows: WithId<LeavePolicy>[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return subscribeToQuery<LeavePolicy>(collectionRef(COLLECTIONS.leavePolicies), onData, onError, 'leavePolicies');
}

/** One policy with its full version history. */
export async function loadPolicy(policyId: string): Promise<Policy | null> {
  const db = requireDb();
  const header = await readDoc(doc(db, COLLECTIONS.leavePolicies, policyId), `leavePolicies/${policyId}`);
  if (!header.exists()) return null;
  const versions = await readQuery(
    collection(db, COLLECTIONS.leavePolicies, policyId, 'versions'),
    `leavePolicies/${policyId}/versions`,
  );
  return normalizePolicy(
    policyId,
    header.data(),
    versions.docs.map((v) => ({ id: v.id, data: v.data() })),
  );
}

/** Every policy with versions (a handful of documents). */
export async function loadAllPolicies(): Promise<Policy[]> {
  const headers = await readQuery(collectionRef(COLLECTIONS.leavePolicies), 'leavePolicies');
  const all = await Promise.all(headers.docs.map((h) => loadPolicy(h.id)));
  return all.filter((p): p is Policy => p !== null);
}

const slug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'policy';

/** Create a policy (Super Admin, or an admin with the `policies` permission). */
export async function createPolicy(
  input: { name: string; employmentType: 'Trainee' | 'Permanent'; version: PolicyVersionInput },
  ctx: { actorUid: string; lastClosedMonth: string; today: string },
): Promise<string> {
  const errors = [...validateVersionInput(input.version)];
  const dateError = validateEffectiveFrom(input.version.effectiveFrom, ctx.lastClosedMonth, ctx.today);
  if (dateError) errors.push(dateError);
  if (!input.name.trim()) errors.push('Name the policy.');
  if (errors.length) throw new Error(errors.join(' '));
  const policyId = `${slug(input.name)}-${Date.now().toString(36)}`;
  await commitOps(requireDb(), createPolicyOps({ policyId, ...input, actorUid: ctx.actorUid }));
  return policyId;
}

/** Editing a policy creates the next immutable version, effective from the first of a month. */
export async function addPolicyVersion(
  policy: Policy,
  version: PolicyVersionInput,
  ctx: { actorUid: string; lastClosedMonth: string; today: string },
): Promise<string> {
  const errors = [...validateVersionInput(version)];
  const dateError = validateEffectiveFrom(version.effectiveFrom, ctx.lastClosedMonth, ctx.today);
  if (dateError) errors.push(dateError);
  if (errors.length) throw new Error(errors.join(' '));
  const versionId = nextVersionId(policy);
  const before = policy.versions[policy.versions.length - 1];
  await commitOps(
    requireDb(),
    policyVersionOps({ policyId: policy.id, versionId, version, before, actorUid: ctx.actorUid }),
  );
  return versionId;
}

export async function setPolicyStatus(policy: Policy, status: 'active' | 'inactive', actorUid: string): Promise<void> {
  await commitOps(requireDb(), policyStatusOps({ policyId: policy.id, status, before: policy.status, actorUid }));
}

/** Assign a policy from a date (e.g. trainee → permanent). Earlier assignments stay as history. */
export async function assignPolicy(
  employeeUid: string,
  current: PolicyAssignment[],
  assignment: PolicyAssignment,
  actorUid: string,
): Promise<void> {
  if (!assignment.policyId || !isDateKey(assignment.effectiveFrom))
    throw new Error('Choose a policy and an effective date.');
  await commitOps(requireDb(), assignPolicyOps({ employeeUid, current, assignment, actorUid }));
}
