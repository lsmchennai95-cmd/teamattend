import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
const wantsLive =
  args.includes('--live') ||
  process.env.VITE_FIREBASE_USE_EMULATORS === 'false' ||
  process.env.ALLOW_LIVE_DEV === 'true' ||
  process.env.VITE_ALLOW_LIVE_DEV === 'true';

if (wantsLive) {
  const viteBin = path.resolve('node_modules/vite/bin/vite.js');
  const cleanArgs = args.filter((a) => a !== '--live');
  const res = spawnSync(process.execPath, [viteBin, ...cleanArgs], { stdio: 'inherit' });
  process.exit(res.status ?? 1);
}

const res = spawnSync(process.execPath, ['scripts/dev/dev-emulator.mjs', ...args], { stdio: 'inherit' });
process.exit(res.status ?? 1);
