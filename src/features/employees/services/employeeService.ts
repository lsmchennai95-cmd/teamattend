import { collection, doc, query, serverTimestamp, where, writeBatch } from 'firebase/firestore';
import { COLLECTIONS, collectionRef, requireDb, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import { createAuthAccountForEmployee } from '@/lib/firebase/provisioning';
import { normalizeEmployeeInput, type EmployeeInput } from '@/services/employees/employeeValidation';
import type { AccountStatus, RegistrationRequest, UserProfile } from '@/types';

type OnError = (error: Error) => void;

/** All user profiles (admin only by rules). */
export function subscribeUsers(onData: (rows: WithId<UserProfile>[]) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<UserProfile>(collectionRef(COLLECTIONS.users), onData, onError);
}

export function subscribePendingRequests(
  onData: (rows: WithId<RegistrationRequest>[]) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeToQuery<RegistrationRequest>(
    query(collectionRef(COLLECTIONS.registrationRequests), where('status', '==', 'pending')),
    onData,
    onError,
  );
}

/**
 * Atomically writes `users/{uid}` (role is always 'employee'), marks the pending
 * registration request approved, and appends an audit entry.
 * The profile field set matches validEmployeeProfile() in firestore.rules.
 */
async function writeEmployeeProfile(uid: string, input: EmployeeInput, actorUid: string, action: string) {
  const db = requireDb();
  const data = normalizeEmployeeInput(input);
  const profile = {
    uid,
    employeeId: data.employeeId,
    name: data.name,
    email: data.email,
    role: 'employee' as const,
    employmentType: data.employmentType,
    joiningDate: data.joiningDate,
    assignedPolicyId: data.assignedPolicyId,
    accountStatus: data.accountStatus,
  };
  const batch = writeBatch(db);
  batch.set(doc(db, COLLECTIONS.users, uid), { ...profile, createdAt: serverTimestamp(), createdBy: actorUid });
  batch.update(doc(db, COLLECTIONS.registrationRequests, uid), { status: 'approved' });
  batch.set(doc(collection(db, COLLECTIONS.auditLogs)), {
    action,
    actorUid,
    targetEmployeeUid: uid,
    after: profile,
    timestamp: serverTimestamp(),
  });
  await batch.commit();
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
