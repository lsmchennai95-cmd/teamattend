import {
  collection,
  doc,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
  type Transaction,
} from 'firebase/firestore';
import { COLLECTIONS, collectionRef, requireDb, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import { createAuthAccountForEmployee } from '@/lib/firebase/provisioning';
import {
  normalizeEmployeeInput,
  validateEmployeeEdit,
  type EmployeeEdit,
  type EmployeeInput,
} from '@/services/employees/employeeValidation';
import type { AccountStatus, RegistrationRequest, UserProfile } from '@/types';

type OnError = (error: Error) => void;

/** All user profiles (admin only by rules). */
export function subscribeUsers(onData: (rows: WithId<UserProfile>[]) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<UserProfile>(collectionRef(COLLECTIONS.users), onData, onError, 'users');
}

export function subscribePendingRequests(
  onData: (rows: WithId<RegistrationRequest>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeToQuery<RegistrationRequest>(
    query(collectionRef(COLLECTIONS.registrationRequests), where('status', '==', 'pending')),
    onData,
    onError,
    'registrationRequests?status=pending',
  );
}

export const EMPLOYEE_ID_PREFIX = 'TA-';
export const formatEmployeeId = (n: number): string => `${EMPLOYEE_ID_PREFIX}${String(n).padStart(4, '0')}`;

/**
 * Atomically writes `users/{uid}` (role is always 'employee'), marks the pending registration request
 * approved, and appends an audit entry. A blank employeeId is allocated from `counters/employeeId` in the
 * same transaction (the rules check the counter moved from n to n + 1, so generated IDs are unique).
 * The profile field set matches validEmployeeProfile() in firestore.rules.
 */
async function writeEmployeeProfile(uid: string, input: EmployeeInput, actorUid: string, action: string) {
  const db = requireDb();
  const data = normalizeEmployeeInput(input);
  const counterRef = doc(db, COLLECTIONS.counters, 'employeeId');
  await runTransaction(db, async (tx: Transaction) => {
    let employeeId = data.employeeId;
    if (!employeeId) {
      const counter = await tx.get(counterRef);
      const n = counter.exists() ? (counter.get('next') as number) : 1;
      employeeId = formatEmployeeId(n);
      tx.set(counterRef, { next: n + 1 });
    }
    const profile = {
      uid,
      employeeId,
      name: data.name,
      email: data.email,
      role: 'employee' as const,
      employmentType: data.employmentType,
      joiningDate: data.joiningDate,
      assignedPolicyId: data.assignedPolicyId,
      accountStatus: data.accountStatus,
      ...(data.department ? { department: data.department } : {}),
      ...(data.assignedPolicyId
        ? { leavePolicyAssignments: [{ policyId: data.assignedPolicyId, effectiveFrom: data.joiningDate }] }
        : {}),
    };
    tx.set(doc(db, COLLECTIONS.users, uid), { ...profile, createdAt: serverTimestamp(), createdBy: actorUid });
    tx.update(doc(db, COLLECTIONS.registrationRequests, uid), { status: 'approved' });
    tx.set(doc(collection(db, COLLECTIONS.auditLogs)), {
      action,
      actorUid,
      targetEmployeeUid: uid,
      after: profile,
      timestamp: serverTimestamp(),
    });
  });
}

/**
 * Creates the employee's Firebase Auth account (they receive a "set your password" email)
 * and their profile. If the email already has an account, the person should use /register
 * and be approved from Pending access requests instead.
 */
export async function createEmployee(input: EmployeeInput, actorUid: string): Promise<string> {
  const data = normalizeEmployeeInput(input);
  const uid = await createAuthAccountForEmployee(data.email, data.name);
  await writeEmployeeProfile(uid, data, actorUid, 'employee.create');
  return uid;
}

/** Links a self-registered account (pending request) to a new employee profile. */
export async function approveRegistrationRequest(
  request: RegistrationRequest,
  input: EmployeeInput,
  actorUid: string,
): Promise<void> {
  await writeEmployeeProfile(request.uid, { ...input, email: request.email }, actorUid, 'employee.approve_request');
}

/** Edits an employee profile (name, type, joining date, department) with an audit entry in the same batch. */
export async function updateEmployee(employee: UserProfile, edit: EmployeeEdit, actorUid: string): Promise<void> {
  if (employee.role !== 'employee') throw new Error('Administrator accounts are managed with the Admin SDK scripts.');
  const problems = validateEmployeeEdit(edit);
  if (problems.length) throw new Error(problems.join(' '));
  const next: Record<string, string> = {
    name: edit.name.trim().replace(/\s+/g, ' '),
    employmentType: edit.employmentType,
    joiningDate: edit.joiningDate,
    department: edit.department.trim(),
  };
  const current: Record<string, string> = {
    name: employee.name ?? '',
    employmentType: employee.employmentType ?? '',
    joiningDate: employee.joiningDate ?? '',
    department: employee.department ?? '',
  };
  const changed = Object.keys(next).filter((k) => next[k] !== current[k]);
  if (!changed.length) return;
  const db = requireDb();
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.users, employee.uid), {
    ...Object.fromEntries(changed.map((k) => [k, next[k]])),
    updatedAt: serverTimestamp(),
    updatedBy: actorUid,
  });
  batch.set(doc(collection(db, COLLECTIONS.auditLogs)), {
    action: 'employee.update',
    actorUid,
    targetEmployeeUid: employee.uid,
    before: Object.fromEntries(changed.map((k) => [k, current[k]])),
    after: Object.fromEntries(changed.map((k) => [k, next[k]])),
    timestamp: serverTimestamp(),
  });
  await batch.commit();
}

export async function setEmployeeStatus(
  employee: UserProfile,
  accountStatus: AccountStatus,
  actorUid: string,
): Promise<void> {
  if (employee.role !== 'employee') throw new Error('Administrator accounts are managed with the Admin SDK scripts.');
  const db = requireDb();
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.users, employee.uid), {
    accountStatus,
    updatedAt: serverTimestamp(),
    updatedBy: actorUid,
  });
  batch.set(doc(collection(db, COLLECTIONS.auditLogs)), {
    action: accountStatus === 'active' ? 'employee.activate' : 'employee.deactivate',
    actorUid,
    targetEmployeeUid: employee.uid,
    before: { accountStatus: employee.accountStatus },
    after: { accountStatus },
    timestamp: serverTimestamp(),
  });
  await batch.commit();
}
