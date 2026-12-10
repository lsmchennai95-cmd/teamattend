// Seeds the LOCAL Firebase emulators with demo data for development, manual QA, or walkthroughs.
//
//   npm run emulators               (terminal 1: Auth + Firestore emulators on demo-teamattend)
//   npm run dev:seed                (terminal 2: wipes & seeds emulator data, prints test logins)
//   npm run dev:emulator            (terminal 3: Vite app at http://localhost:5173 pointed at emulators)
//
// Safety: refuses any non-demo project id, refuses GOOGLE_APPLICATION_CREDENTIALS, and refuses any
// non-local emulator host so it can NEVER touch a live Firebase project.
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

function parseCliProject(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--project' && argv[i + 1]) return argv[i + 1];
    if (argv[i]?.startsWith('--project=')) return argv[i].slice('--project='.length);
  }
  return undefined;
}

const PROJECT = parseCliProject(process.argv.slice(2)) ?? process.env.SEED_PROJECT ?? process.env.FIREBASE_PROJECT_ID ?? 'demo-teamattend';
if (!PROJECT.startsWith('demo-')) {
  console.error(`Refusing to seed "${PROJECT}": dev:seed is emulator-only and requires a demo-* project id.`);
  process.exit(1);
}
if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error('Refusing to run dev:seed with GOOGLE_APPLICATION_CREDENTIALS set. Unset it first.');
  process.exit(1);
}

const fsHost = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const isLocalHost = (host) => /^(127\.0\.0\.1|localhost):\d+$/.test(host);
if (!isLocalHost(fsHost) || !isLocalHost(authHost)) {
  console.error(`Refusing non-local emulator host (${fsHost} / ${authHost}).`);
  process.exit(1);
}
process.env.FIRESTORE_EMULATOR_HOST = fsHost;
process.env.FIREBASE_AUTH_EMULATOR_HOST = authHost;

export const PASSWORD = 'Emulator-Only-Pa55!';
export const ACCOUNTS = {
  super: { uid: 'super1', email: 'super@example.test', name: 'Sana Super', role: 'super_admin', type: 'Permanent' },
  admin: { uid: 'admin1', email: 'admin@example.test', name: 'Ajay Admin', role: 'admin', type: 'Permanent' },
  priya: { uid: 'priya', email: 'priya@example.test', name: 'Priya Permanent', role: 'employee', type: 'Permanent' },
  arun: { uid: 'arun', email: 'arun@example.test', name: 'Arun Trainee', role: 'employee', type: 'Trainee' },
  meera: { uid: 'meera', email: 'meera@example.test', name: 'Meera Inactive', role: 'employee', type: 'Permanent' },
};

// IST wall-clock time on a date → UTC instant.
const ist = (date, hhmm) => new Date(`${date}T${hhmm}:00+05:30`);
const ts = (date, hhmm) => Timestamp.fromDate(ist(date, hhmm));

async function wipe() {
  try {
    await fetch(`http://${fsHost}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
      method: 'DELETE',
    });
    await fetch(`http://${authHost}/emulator/v1/projects/${PROJECT}/accounts`, {
      method: 'DELETE',
    });
  } catch (error) {
    console.error(`Could not reach local Firebase emulators (${fsHost}, ${authHost}). Start them with: npm run emulators`);
    throw error;
  }
}

const DAY = { working: true, start: '10:00', end: '19:00', breakMinutes: 60, graceMinutes: 15 };
const SETTINGS = {
  timezone: 'Asia/Kolkata',
  schedule: {
    0: { working: false, start: '10:00', end: '10:00', breakMinutes: 0, graceMinutes: 0 },
    1: DAY,
    2: DAY,
    3: DAY,
    4: DAY,
    5: DAY,
    6: { working: true, start: '10:00', end: '15:00', breakMinutes: 0, graceMinutes: 15 },
  },
  halfDayMaxHours: 4,
  breakDeductAfterHours: 5,
  employeesCanRecordOwnLeave: true,
  prorateFirstMonth: false,
  lastClosedMonth: '',
};

const HOLIDAYS = [
  { id: '2026-11-24', name: 'Office foundation day', date: '2026-11-24' },
  { id: '2026-12-25', name: 'Christmas', date: '2026-12-25' },
  { id: '2027-01-26', name: 'Republic Day', date: '2027-01-26' },
];

const datesBetween = (from, to) => {
  const out = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1))
    out.push(d.toISOString().slice(0, 10));
  return out;
};
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

async function main() {
  initializeApp({ projectId: PROJECT });
  const auth = getAuth();
  const db = getFirestore();
  await wipe();

  for (const a of Object.values(ACCOUNTS)) {
    await auth.createUser({ uid: a.uid, email: a.email, password: PASSWORD, displayName: a.name });
    const isStaff = a.role !== 'employee';
    await db.doc(`users/${a.uid}`).set({
      uid: a.uid,
      employeeId: `TA-${a.uid.toUpperCase()}`,
      name: a.name,
      email: a.email,
      role: a.role,
      employmentType: a.type,
      department: isStaff ? 'Operations' : 'Engineering',
      joiningDate: isStaff ? '2026-01-05' : '2026-11-01',
      assignedPolicyId: a.type === 'Trainee' ? 'trainee' : 'permanent',
      accountStatus: a.uid === 'meera' ? 'inactive' : 'active',
      createdAt: Timestamp.now(),
    });
  }
  await auth.setCustomUserClaims('super1', { admin: true, role: 'super_admin' });
  await auth.setCustomUserClaims('admin1', { admin: true, role: 'admin', perms: [] });

  await db.doc('officeSettings/active').set(SETTINGS);

  const policies = {
    permanent: { name: 'Permanent leave policy', employmentType: 'Permanent', monthlyLeaveCredit: 2, allowedLateCount: 4 },
    trainee: { name: 'Trainee leave policy', employmentType: 'Trainee', monthlyLeaveCredit: 1, allowedLateCount: 2 },
  };
  for (const [id, p] of Object.entries(policies)) {
    await db.doc(`leavePolicies/${id}`).set({
      name: p.name,
      employmentType: p.employmentType,
      status: 'active',
      latestVersion: 'v1',
      createdAt: Timestamp.now(),
    });
    await db.doc(`leavePolicies/${id}/versions/v1`).set({
      monthlyLeaveCredit: p.monthlyLeaveCredit,
      allowedLateCount: p.allowedLateCount,
      lateDeduction: 0.5,
      carryForwardEnabled: true,
      maximumCarryForward: null,
      excludeHolidaysFromLeave: true,
      effectiveFrom: '2026-01-01',
      createdBy: 'seed',
      createdAt: Timestamp.now(),
    });
  }

  for (const h of HOLIDAYS)
    await db.doc(`holidays/${h.id}`).set({ name: h.name, date: h.date, type: 'office', active: true });

  // Attendance from 2026-11-02 to 2026-12-09 on working days. Priya: late on a few days, one leave, one missing day.
  // Arun: late on 2 days in Dec (within/at free allowance), one half day in Nov.
  const lateDays = {
    priya: ['2026-11-03', '2026-11-10', '2026-11-17', '2026-11-26', '2026-12-03'],
    arun: ['2026-11-04', '2026-11-11', '2026-11-18', '2026-12-02', '2026-12-07'],
  };
  const batch = db.batch();
  let n = 0;
  for (const date of datesBetween('2026-11-02', '2026-12-09')) {
    const dow = weekday(date);
    if (dow === 0 || HOLIDAYS.some((h) => h.date === date)) continue;
    for (const uid of ['priya', 'arun']) {
      if (uid === 'priya' && (date === '2026-11-12' || date === '2026-11-19')) continue;
      if (uid === 'arun' && date === '2026-11-25') continue;
      const late = lateDays[uid].includes(date);
      const halfDay = uid === 'arun' && date === '2026-11-20';
      const inAt = late ? '10:35' : '09:50';
      const outAt = halfDay ? '13:00' : dow === 6 ? '15:05' : '19:05';
      batch.set(db.doc(`attendance/${uid}_${date}`), {
        employeeUid: uid,
        employeeId: `TA-${uid.toUpperCase()}`,
        attendanceDate: date,
        clockInAt: ts(date, inAt),
        clockOutAt: ts(date, outAt),
        createdAt: ts(date, inAt),
      });
      n += 1;
    }
  }
  await batch.commit();

  const leaveSeeds = [
    {
      id: 'seed-leave-priya-1112',
      uid: 'priya',
      date: '2026-11-12',
      reason: 'Doctor appointment',
    },
    {
      id: 'seed-leave-arun-1125',
      uid: 'arun',
      date: '2026-11-25',
      reason: 'Personal errand',
    },
  ];
  for (const item of leaveSeeds) {
    await db.doc(`leaveRecords/${item.id}`).set({
      employeeUid: item.uid,
      startDate: item.date,
      endDate: item.date,
      leaveType: 'Full Day',
      duration: 1,
      reason: item.reason,
      status: 'recorded',
      dates: [item.date],
      createdBy: item.uid,
      createdAt: ts(item.date, '09:00'),
    });
    await db.doc(`leaveCalendars/${item.uid}`).set({
      employeeUid: item.uid,
      lastRecordId: item.id,
      days: { [item.date]: item.id },
    });
    await db.doc(`leaveTransactions/${item.id}_used`).set({
      employeeUid: item.uid,
      month: item.date.slice(0, 7),
      type: 'leave_used',
      amount: -1,
      refId: item.id,
      createdBy: item.uid,
      createdAt: ts(item.date, '09:00'),
    });
  }

  console.log(`Seeded EMULATOR project "${PROJECT}": ${Object.keys(ACCOUNTS).length} accounts, 2 policies (with v1),`);
  console.log(`${HOLIDAYS.length} holidays, ${n} attendance days, ${leaveSeeds.length} leave records.`);
  console.log(`\nTest logins (password for all accounts: ${PASSWORD}):`);
  for (const a of Object.values(ACCOUNTS)) {
    const status = a.uid === 'meera' ? 'inactive' : 'active';
    console.log(`  ${a.role.padEnd(12)} | ${a.type.padEnd(9)} | ${status.padEnd(8)} | ${a.email}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
