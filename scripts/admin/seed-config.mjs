#!/usr/bin/env node
// Creates the configuration collections (officeSettings, leavePolicies, holidays) from seed-config.json.
//
//   npm run admin:seed -- --project <projectId> --yes [--overwrite]
//
// Review scripts/admin/seed-config.json first. Documents that already exist are left untouched
// unless --overwrite is passed. Never writes employee data.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FieldValue } from 'firebase-admin/firestore';
import { buildAuditEntry, fail, initAdmin, isValidIsoDate, parseArgs, readBooleanFlag, runCli } from './_admin.mjs';

const COLLECTIONS = ['officeSettings', 'leavePolicies', 'holidays'];
const HH_MM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const EXPECTED_POLICY_EMPLOYMENT_TYPES = {
  'trainee-default': 'Trainee',
  'permanent-default': 'Permanent',
};

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeHalfDayNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value * 2);
}

function assertValidTimezone(timezone, pathLabel) {
  if (typeof timezone !== 'string' || !timezone.trim() || timezone.trim() !== timezone) {
    fail(`${pathLabel}: timezone must be a non-empty IANA timezone string.`);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    fail(`${pathLabel}: invalid IANA timezone "${timezone}".`);
  }
}

function validateOfficeSettings(id, data) {
  const label = `officeSettings/${id}`;
  if (!isPlainObject(data)) fail(`${label} must be an object.`);
  assertValidTimezone(data.timezone, label);
  if (typeof data.lateAfter !== 'string' || !HH_MM.test(data.lateAfter)) {
    fail(`${label}: lateAfter must use 24-hour HH:mm format.`);
  }
}

function validateLeavePolicy(id, data) {
  const label = `leavePolicies/${id}`;
  if (!isPlainObject(data)) fail(`${label} must be an object.`);

  for (const key of [
    'name',
    'employmentType',
    'monthlyLeaveCredit',
    'allowedLateCount',
    'lateDeduction',
    'carryForwardEnabled',
    'effectiveFrom',
    'status',
  ]) {
    if (data[key] === undefined || data[key] === null) fail(`${label} is missing "${key}".`);
  }

  if (typeof data.name !== 'string' || !data.name.trim()) {
    fail(`${label}: name must be a non-empty string.`);
  }

  if (!['Trainee', 'Permanent'].includes(data.employmentType)) {
    fail(`${label}: invalid employmentType "${data.employmentType}".`);
  }

  const expectedType =
    EXPECTED_POLICY_EMPLOYMENT_TYPES[id] ??
    (id.startsWith('trainee-') ? 'Trainee' : id.startsWith('permanent-') ? 'Permanent' : null);
  if (expectedType && data.employmentType !== expectedType) {
    fail(`${label}: expected employmentType "${expectedType}", got "${data.employmentType}".`);
  }

  if (!isNonNegativeHalfDayNumber(data.monthlyLeaveCredit)) {
    fail(`${label}: monthlyLeaveCredit must be a non-negative number in half-day steps.`);
  }
  if (typeof data.allowedLateCount !== 'number' || !Number.isInteger(data.allowedLateCount) || data.allowedLateCount < 0) {
    fail(`${label}: allowedLateCount must be a non-negative integer.`);
  }
  if (!isNonNegativeHalfDayNumber(data.lateDeduction)) {
    fail(`${label}: lateDeduction must be a non-negative number in half-day steps.`);
  }
  if (typeof data.carryForwardEnabled !== 'boolean') {
    fail(`${label}: carryForwardEnabled must be a boolean.`);
  }

  if (data.maximumCarryForward !== undefined) {
    if (!data.carryForwardEnabled) {
      fail(`${label}: maximumCarryForward cannot be set when carryForwardEnabled is false.`);
    }
    if (!isNonNegativeHalfDayNumber(data.maximumCarryForward)) {
      fail(`${label}: maximumCarryForward must be a non-negative number in half-day steps.`);
    }
  }

  if (!isValidIsoDate(data.effectiveFrom)) {
    fail(`${label}: effectiveFrom must be a valid YYYY-MM-DD date.`);
  }
  if (data.effectiveUntil !== undefined) {
    if (!isValidIsoDate(data.effectiveUntil)) {
      fail(`${label}: effectiveUntil must be a valid YYYY-MM-DD date.`);
    }
    if (data.effectiveUntil < data.effectiveFrom) {
      fail(`${label}: effectiveUntil must be on or after effectiveFrom.`);
    }
  }

  if (!['active', 'inactive'].includes(data.status)) {
    fail(`${label}: status must be "active" or "inactive".`);
  }
}

function validateHoliday(id, data) {
  const label = `holidays/${id}`;
  if (!isPlainObject(data)) fail(`${label} must be an object.`);
  if (typeof data.name !== 'string' || !data.name.trim()) {
    fail(`${label}: name must be a non-empty string.`);
  }
  if (!isValidIsoDate(data.date)) {
    fail(`${label}: date must be a valid YYYY-MM-DD date.`);
  }
  if (data.type !== undefined && (typeof data.type !== 'string' || !data.type.trim())) {
    fail(`${label}: type must be a non-empty string when provided.`);
  }
}

export function validateSeedConfig(config) {
  if (!isPlainObject(config)) fail('Seed configuration must be a JSON object.');

  for (const key of Object.keys(config)) {
    if (key.startsWith('$')) continue;
    if (!COLLECTIONS.includes(key)) fail(`Unknown top-level seed collection "${key}".`);
  }

  for (const collection of COLLECTIONS) {
    const section = config[collection];
    if (section === undefined) continue;
    if (!isPlainObject(section)) fail(`Seed section "${collection}" must be an object.`);

    for (const [id, data] of Object.entries(section)) {
      if (!id || !id.trim()) fail(`Invalid empty document id in "${collection}".`);
      if (collection === 'officeSettings') validateOfficeSettings(id, data);
      else if (collection === 'leavePolicies') validateLeavePolicy(id, data);
      else if (collection === 'holidays') validateHoliday(id, data);
    }
  }
}

export async function seedConfig(config, { db, overwrite = false }) {
  if (typeof overwrite !== 'boolean') fail('overwrite must be a boolean.');
  validateSeedConfig(config);

  let created = 0;
  let skipped = 0;
  const writtenPaths = [];
  const skippedPaths = [];
  const overwrittenBefore = {};

  for (const collection of COLLECTIONS) {
    for (const [id, data] of Object.entries(config[collection] ?? {})) {
      const ref = db.collection(collection).doc(id);
      const docPath = `${collection}/${id}`;
      const payload = { ...data, updatedAt: FieldValue.serverTimestamp() };

      if (overwrite) {
        const existingSnap = await ref.get();
        if (existingSnap.exists) {
          overwrittenBefore[docPath] = existingSnap.data();
        }
        await ref.set(payload);
        created++;
        writtenPaths.push(docPath);
        console.log(`  wrote   ${docPath}`);
        continue;
      }

      try {
        await ref.create(payload);
        created++;
        writtenPaths.push(docPath);
        console.log(`  created ${docPath}`);
      } catch (error) {
        if (error?.code !== 6) throw error; // 6 = ALREADY_EXISTS
        skipped++;
        skippedPaths.push(docPath);
        console.log(`  exists  ${docPath} (kept)`);
      }
    }
  }

  await db.collection('auditLogs').add(
    buildAuditEntry({
      action: 'config.seed',
      actorUid: 'system:seed',
      targetEmployeeUid: null,
      before: Object.keys(overwrittenBefore).length ? overwrittenBefore : null,
      after: {
        created,
        skipped,
        overwrite,
        writtenPaths,
        skippedPaths,
      },
    }),
  );

  return { created, skipped, overwrite, writtenPaths, skippedPaths };
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { booleanFlags: ['yes', 'overwrite'] });
  const overwrite = readBooleanFlag(args, 'overwrite');
  const config = JSON.parse(readFileSync(new URL('./seed-config.json', import.meta.url), 'utf8'));
  validateSeedConfig(config);

  const { db } = initAdmin(args);
  const result = await seedConfig(config, { db, overwrite });
  console.log(`✔ Configuration seeded: ${result.created} written, ${result.skipped} kept.`);
  process.exit(0);
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  runCli(main);
}
