import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, writeBatch, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, describe, it } from 'vitest';

/**
 * Evidence that the Firestore emulator enforces the rules document-access limits that production
 * enforces (10 lookups per write or read, 20 per batched write). The leave design in firestore.rules
 * depends on staying under them, so the v2 rules tests are only meaningful if the emulator checks them.
 * Each lookup below targets a DIFFERENT document; repeated lookups of one document are cached.
 */
let env: RulesTestEnvironment;

const lookups = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => `exists(/databases/$(database)/documents/${prefix}/d${i})`).join(' || ');
const RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /ten/{id} { allow get: if !(${lookups(10, 'a')}); }
    match /eleven/{id} { allow get: if !(${lookups(11, 'a')}); }
    match /batch/{id} {
      allow write: if !exists(/databases/$(database)/documents/x/$(id))
        && !exists(/databases/$(database)/documents/y/$(id))
        && !exists(/databases/$(database)/documents/z/$(id));
    }
  }
}`;

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-rules-limits', firestore: { rules: RULES } });
});
afterAll(async () => env?.cleanup());

const db = () => env.unauthenticatedContext().firestore() as unknown as Firestore;
const batchOf = (writes: number) => {
  const d = db();
  const b = writeBatch(d);
  for (let i = 0; i < writes; i++) b.set(doc(d, 'batch', `k${i}`), { i });
  return b.commit();
};

describe('emulator enforces the rules document-access limits', () => {
  it('10 different lookups in one request: allowed', () => assertSucceeds(getDoc(doc(db(), 'ten', 'a'))));
  it('11 different lookups in one request: refused', () => assertFails(getDoc(doc(db(), 'eleven', 'a'))));
  it('batch of 6 writes x 3 different lookups = 18: allowed', () => assertSucceeds(batchOf(6)));
  it('batch of 7 writes x 3 different lookups = 21: refused', () => assertFails(batchOf(7)));
});
