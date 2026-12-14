#!/usr/bin/env node
// One-time, idempotent v1 → v2 data migration (Firebase Admin SDK).
//
//   npm run admin:migrate-v2 -- --project <projectId>                    # DRY RUN (default): writes nothing
//   npm run admin:migrate-v2 -- --project <projectId> --apply --yes      # writes, after a JSON backup
//
// What it does (nothing is deleted, and no existing field is changed):
//   1. leavePolicies/{id} without a `versions` subcollection: creates versions/v1 from the header's
//      own values and sets the header's latestVersion = 'v1'.
//   2. leaveRecords without a `{recordId}_used` ledger entry: works out the leave days (Sundays
//      skipped; active holidays skipped for multi-day leave), adds them to leaveCalendars/{uid}
//      (date -> recordId, merge: only new keys), adds the new optional `dates` field to the record
//      when it has none, and creates the `leave_used` entry.
//      OVERLAPPING legacy records (two records, or a record and a day already in the calendar, on the
//      same day) are REPORTED AND LEFT UNCHANGED, as are records with no working day. A recomputed
//      duration that differs from the stored one is reported; the stored duration is never modified.
//   3. counters/employeeId missing while profiles already use TA-n IDs: creates it at max(n) + 1 so
//      generated IDs never collide with existing ones.
//
// Safety: --apply writes a JSON backup (source documents + every planned write) to --backup-dir
// (default ./backups, git-ignored) BEFORE writing. New documents are written with create(), so an
// existing one is never overwritten; calendar writes are merges that only add days no record holds;
// `dates` is only added where missing. Re-running plans only what is still missing.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { buildAuditEntry, initAdmin, isValidIsoDate, parseArgs, readBooleanFlag, runCli } from './_admin.mjs';

const ACTOR = 'system:migrate-v2';

const weekday = (key) => new Date(`${key}T00:00:00Z`).getUTCDay();
function eachDate(start, end) {
  const out = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    out.push(
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
    );
  }
  return out;
}

/** Leave days of a legacy record, by the v2 rules. */
export function legacyLeaveDays(record, holidaySet) {
  const start = record.startDate;
  const end = isValidIsoDate(record.endDate) ? record.endDate : start;
  if (!isValidIsoDate(start) || end < start) return [];
  const half = record.leaveType === 'Half Day';
  const multi = record.leaveType === 'Multiple Days';
  const dates = half || !multi ? [start] : eachDate(start, end).slice(0, 62);
  return dates
    .filter((d) => weekday(d) !== 0 && !(multi && holidaySet.has(d)))
    .map((date) => ({ date, portion: half ? 0.5 : 1 }));
}

/** JSON-safe copy: Firestore Timestamps become {__timestamp: ISO string}. */
const toJson = (value) =>
  JSON.parse(
    JSON.stringify(value, (_k, v) => (v instanceof Timestamp ? { __timestamp: v.toDate().toISOString() } : v)),
  );

/** Reads everything and returns the plan. Pure with respect to Firestore: writes nothing. */
export async function planMigration(db) {
  const plan = {
    policies: [],
    leave: [],
    overlaps: [],
    noWorkingDays: [],
    durationMismatches: [],
    writes: [],
    sources: {},
  };

  // 1. Policy versions
  const headers = await db.collection('leavePolicies').get();
  for (const h of headers.docs) {
    const versions = await h.ref.collection('versions').limit(1).get();
    if (!versions.empty) continue;
    const d = h.data();
    const eff = isValidIsoDate(d.effectiveFrom) ? `${d.effectiveFrom.slice(0, 7)}-01` : '2000-01-01';
    const version = {
      monthlyLeaveCredit: typeof d.monthlyLeaveCredit === 'number' ? d.monthlyLeaveCredit : 0,
      allowedLateCount: typeof d.allowedLateCount === 'number' ? d.allowedLateCount : 0,
      lateDeduction: typeof d.lateDeduction === 'number' ? d.lateDeduction : 0.5,
      carryForwardEnabled: d.carryForwardEnabled !== false,
      maximumCarryForward: typeof d.maximumCarryForward === 'number' ? d.maximumCarryForward : null,
      excludeHolidaysFromLeave: true,
      effectiveFrom: eff,
      createdBy: ACTOR,
    };
    plan.policies.push({ policyId: h.id, version });
    plan.sources[`leavePolicies/${h.id}`] = d;
    plan.writes.push({
      op: 'create',
      path: `leavePolicies/${h.id}/versions/v1`,
      data: { ...version, createdAt: 'serverTimestamp' },
    });
    if (!d.latestVersion)
      plan.writes.push({ op: 'update', path: `leavePolicies/${h.id}`, data: { latestVersion: 'v1' } });
  }

  // 2. Leave calendars and leave_used entries
  const [records, calendars, used, holidays] = await Promise.all([
    db.collection('leaveRecords').get(),
    db.collection('leaveCalendars').get(),
    db.collection('leaveTransactions').where('type', '==', 'leave_used').get(),
    db.collection('holidays').get(),
  ]);
  const holidaySet = new Set(
    holidays.docs
      .map((h) => h.data())
      .filter((h) => h.active !== false && isValidIsoDate(h.date))
      .map((h) => h.date),
  );
  const usedIds = new Set(used.docs.map((d) => d.id));
  const claims = new Map(); // `${uid}_${date}` → [owner, ...] ; owner = recordId or 'calendar:<recordId>'
  for (const c of calendars.docs)
    for (const [date, recordId] of Object.entries(c.get('days') ?? {}))
      claims.set(`${c.id}_${date}`, [`calendar:${recordId}`]);

  const candidates = [];
  for (const r of records.docs) {
    const d = r.data();
    if (d.status === 'cancelled' || usedIds.has(`${r.id}_used`)) continue;
    const days = legacyLeaveDays(d, holidaySet);
    if (!days.length) {
      plan.noWorkingDays.push({
        recordId: r.id,
        employeeUid: d.employeeUid,
        startDate: d.startDate,
        endDate: d.endDate,
      });
      continue;
    }
    candidates.push({ id: r.id, data: d, days });
    for (const day of days) {
      const key = `${d.employeeUid}_${day.date}`;
      claims.set(key, [...(claims.get(key) ?? []), r.id]);
    }
  }

  const calendarAdds = new Map(); // uid → { date: recordId }
  for (const c of candidates) {
    const clashes = c.days
      .map((day) => ({ date: day.date, owners: claims.get(`${c.data.employeeUid}_${day.date}`) }))
      .filter((x) => x.owners.length > 1);
    if (clashes.length) {
      plan.overlaps.push({
        recordId: c.id,
        employeeUid: c.data.employeeUid,
        startDate: c.data.startDate,
        endDate: c.data.endDate,
        clashes: clashes.map((x) => ({ date: x.date, with: x.owners.filter((o) => o !== c.id) })),
      });
      continue;
    }
    const duration = c.days.reduce((s, day) => s + day.portion, 0);
    if (duration !== c.data.duration)
      plan.durationMismatches.push({ recordId: c.id, storedDuration: c.data.duration, workingDays: duration });
    plan.sources[`leaveRecords/${c.id}`] = c.data;
    plan.leave.push({ recordId: c.id, employeeUid: c.data.employeeUid, days: c.days.length, duration });
    const adds = calendarAdds.get(c.data.employeeUid) ?? {};
    for (const day of c.days) adds[day.date] = c.id;
    calendarAdds.set(c.data.employeeUid, adds);
    if (!Array.isArray(c.data.dates))
      plan.writes.push({ op: 'update', path: `leaveRecords/${c.id}`, data: { dates: c.days.map((d) => d.date) } });
    plan.writes.push({
      op: 'create',
      path: `leaveTransactions/${c.id}_used`,
      data: {
        employeeUid: c.data.employeeUid,
        month: c.data.startDate.slice(0, 7),
        type: 'leave_used',
        amount: -duration,
        refId: c.id,
        reason: 'v2 migration of a leave record entered before the ledger existed',
        createdBy: ACTOR,
        createdAt: 'serverTimestamp',
      },
    });
  }
  for (const [uid, days] of calendarAdds)
    plan.writes.push({
      op: 'merge',
      path: `leaveCalendars/${uid}`,
      data: { employeeUid: uid, lastRecordId: 'migration-v2', days },
    });

  // 3. Employee ID counter
  const counter = await db.doc('counters/employeeId').get();
  if (!counter.exists) {
    const users = await db.collection('users').get();
    const max = Math.max(0, ...users.docs.map((u) => Number(/^TA-(\d+)$/.exec(u.get('employeeId') ?? '')?.[1] ?? 0)));
    if (max > 0) {
      plan.counter = { next: max + 1 };
      plan.writes.push({ op: 'create', path: 'counters/employeeId', data: { next: max + 1 } });
    }
  }
  return plan;
}

export function summarize(plan) {
  return {
    policyVersionsToCreate: plan.policies.length,
    leaveRecordsToMigrate: plan.leave.length,
    overlappingRecordsLeftUnchanged: plan.overlaps.length,
    recordsWithNoWorkingDay: plan.noWorkingDays.length,
    durationMismatches: plan.durationMismatches.length,
    employeeIdCounterNext: plan.counter?.next ?? null,
    writes: plan.writes.length,
  };
}

/** Writes the backup file, then applies the plan in batches of creates. Returns the backup path. */
export async function applyMigration(db, plan, { backupDir, now = new Date() }) {
  mkdirSync(backupDir, { recursive: true });
  const file = path.join(backupDir, `migrate-v2-${now.toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(
    file,
    JSON.stringify(toJson({ createdAt: now.toISOString(), summary: summarize(plan), ...plan }), null, 2),
  );

  const resolve = (data) =>
    Object.fromEntries(
      Object.entries(data).map(([k, v]) => [k, v === 'serverTimestamp' ? FieldValue.serverTimestamp() : v]),
    );
  for (let i = 0; i < plan.writes.length; i += 400) {
    const batch = db.batch();
    for (const w of plan.writes.slice(i, i + 400)) {
      const ref = db.doc(w.path);
      if (w.op === 'create') batch.create(ref, resolve(w.data));
      else if (w.op === 'merge') batch.set(ref, w.data, { merge: true });
      else batch.update(ref, w.data);
    }
    await batch.commit();
  }
  if (plan.writes.length)
    await db.collection('auditLogs').add(
      buildAuditEntry({
        action: 'migration.v2',
        actorUid: ACTOR,
        after: { ...summarize(plan), backupFile: path.basename(file) },
      }),
    );
  return file;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { booleanFlags: ['yes', 'apply'] });
  const apply = readBooleanFlag(args, 'apply');
  const backupDir = typeof args['backup-dir'] === 'string' ? path.resolve(args['backup-dir']) : path.resolve('backups');
  // Dry runs only read, so they do not need --yes even against a live project.
  const { db } = initAdmin(apply ? args : { ...args, yes: true });

  const plan = await planMigration(db);
  console.log(apply ? '→ Mode: APPLY' : '→ Mode: DRY RUN (nothing will be written; pass --apply to write)');
  console.log(JSON.stringify(summarize(plan), null, 2));
  for (const o of plan.overlaps)
    console.log(
      `  overlap (left unchanged): ${o.recordId} ${o.startDate}..${o.endDate} uid ${o.employeeUid} — ${o.clashes.map((c) => `${c.date} with ${c.with.join('/')}`).join('; ')}`,
    );
  for (const n of plan.noWorkingDays)
    console.log(`  no working day (left unchanged): ${n.recordId} ${n.startDate}..${n.endDate}`);
  for (const m of plan.durationMismatches)
    console.log(
      `  duration differs (record kept as is): ${m.recordId} stored ${m.storedDuration}, working days ${m.workingDays}`,
    );

  if (!apply) process.exit(0);
  if (!plan.writes.length) {
    console.log('✔ Nothing to migrate.');
    process.exit(0);
  }
  const file = await applyMigration(db, plan, { backupDir });
  console.log(`✔ Backup written: ${file}`);
  console.log(`✔ Applied ${plan.writes.length} writes.`);
  process.exit(0);
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  runCli(main);
}
