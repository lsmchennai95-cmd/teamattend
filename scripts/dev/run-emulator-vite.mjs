import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

const seed = spawnSync(process.execPath, [path.resolve('scripts/dev/seed-emulator.mjs')], {
  stdio: 'inherit',
});
if (seed.status !== 0) {
  process.exit(seed.status ?? 1);
}

const viteBin = path.resolve('node_modules/vite/bin/vite.js');
const extraArgs = process.argv.slice(2);
const vite = spawn(process.execPath, [viteBin, '--mode', 'emulator', ...extraArgs], {
  stdio: 'inherit',
});

const forwardSignal = (signal) => {
  if (!vite.killed) vite.kill(signal);
};
process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

vite.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 0);
});
