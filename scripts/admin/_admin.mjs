// Shared setup for trusted Firebase Admin SDK scripts. Run these ONLY from a trusted machine.
// Credentials: GOOGLE_APPLICATION_CREDENTIALS must point to a service-account JSON stored OUTSIDE this repository.
// Emulators: when FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST are set, no credentials are used.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class AdminScriptError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AdminScriptError';
  }
}

function normalizePathForCompare(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function parseBooleanLiteral(raw, flagName) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new AdminScriptError(`Flag --${flagName} does not accept value "${raw}". Use --${flagName} or --no-${flagName}.`);
}

export function parseArgs(argv = process.argv.slice(2), options = {}) {
  const booleanSet = new Set(options.booleanFlags ?? []);
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const rawBody = token.slice(2);
    const eqIdx = rawBody.indexOf('=');
    if (eqIdx !== -1) {
      const key = rawBody.slice(0, eqIdx);
      const val = rawBody.slice(eqIdx + 1);
      args[key] = booleanSet.has(key) ? parseBooleanLiteral(val, key) : val;
      continue;
    }
    if (rawBody.startsWith('no-') && booleanSet.has(rawBody.slice(3))) {
      args[rawBody.slice(3)] = false;
      continue;
    }
    const key = rawBody;
    const next = argv[i + 1];
    if (booleanSet.has(key)) {
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = parseBooleanLiteral(next, key);
        i++;
      } else {
        args[key] = true;
      }
      continue;
    }
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

export function readBooleanFlag(args, name) {
  const value = args[name];
  if (value === undefined || value === false) return false;
  if (value === true) return true;
  throw new AdminScriptError(`Invalid value for --${name}: expected a boolean flag.`);
}

export function fail(message) {
  throw new AdminScriptError(message);
}

export function runCli(fn) {
  Promise.resolve()
    .then(fn)
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n✖ ${message}\n`);
      process.exit(1);
    });
}

export function assertCredentialsOutsideRepo(keyPath) {
  const resolved = path.resolve(keyPath);
  if (!existsSync(resolved)) fail(`Service-account file not found: ${resolved}`);
  const repoReal = normalizePathForCompare(realpathSync(repoRoot));
  const keyReal = normalizePathForCompare(realpathSync(resolved));
  const rel = path.relative(repoReal, keyReal);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    fail('The service-account key is inside the repository. Move it outside the project folder first.');
  }
}

/** Initialises the Admin SDK once and returns { auth, db, projectId, emulated }. */
export function initAdmin(args) {
  const projectId = typeof args.project === 'string' && args.project.trim() ? args.project.trim() : process.env.FIREBASE_PROJECT_ID;
  if (!projectId) fail('Set the target project with --project <id> (or FIREBASE_PROJECT_ID).');

  const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
  if (!emulated) {
    const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!keyPath) fail('GOOGLE_APPLICATION_CREDENTIALS is not set. See docs/FIREBASE_SETUP.md, step 6.');
    assertCredentialsOutsideRepo(keyPath);
    if (projectId.startsWith('demo-')) fail('demo-* project ids are for the emulator only.');
    if (!readBooleanFlag(args, 'yes')) {
      fail(`This will modify the LIVE Firebase project "${projectId}". Re-run with --yes to confirm.`);
    }
  }

  if (!getApps().length) initializeApp(emulated ? { projectId } : { credential: applicationDefault(), projectId });
  console.log(`→ Target: ${emulated ? 'EMULATOR' : 'LIVE'} project "${projectId}"`);
  return { auth: getAuth(), db: getFirestore(), projectId, emulated };
}

/** Builds a standardized auditLogs entry matching firestore.rules schema. */
export function buildAuditEntry({ action, actorUid, targetEmployeeUid = null, before = null, after = null }) {
  if (typeof action !== 'string' || !action.trim() || action.length > 60) {
    fail(`Invalid audit action: "${action}".`);
  }
  if (typeof actorUid !== 'string' || !actorUid.trim()) {
    fail('Audit actorUid must be a non-empty string.');
  }
  if (targetEmployeeUid !== null && (typeof targetEmployeeUid !== 'string' || !targetEmployeeUid.trim())) {
    fail('Audit targetEmployeeUid must be null or a non-empty string.');
  }
  return {
    action,
    actorUid,
    targetEmployeeUid,
    before,
    after,
    timestamp: FieldValue.serverTimestamp(),
  };
}

/** Validates a YYYY-MM-DD string as a real calendar date. */
export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Today's date (YYYY-MM-DD) in the office timezone. */
export const officeToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
