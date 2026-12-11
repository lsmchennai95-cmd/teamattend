import { spawnSync } from 'node:child_process';
import path from 'node:path';

const firebaseBin = path.resolve('node_modules/firebase-tools/lib/bin/firebase.js');
const extraArgs = process.argv.slice(2).join(' ');
const inner = extraArgs
  ? `node scripts/dev/run-emulator-vite.mjs ${extraArgs}`
  : 'node scripts/dev/run-emulator-vite.mjs';

const res = spawnSync(
  process.execPath,
  [firebaseBin, 'emulators:exec', '--only', 'auth,firestore', '--project', 'demo-teamattend', inner],
  { stdio: 'inherit' },
);

process.exit(res.status ?? 1);
