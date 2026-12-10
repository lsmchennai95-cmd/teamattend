#!/usr/bin/env node
// Builds the TEST copy of firestore.rules used by tests/security/v2.rules.test.ts.
//
//   npm run rules:test-copy      # writes tests/security/.generated/firestore.test.rules (git-ignored)
//
// The copy is generated from the real firestore.rules every time the tests run, so it cannot drift.
// It differs from the real file in exactly two places, and the build FAILS if either anchor is
// missing or appears more than once:
//   1. istNow() adds a day offset read from the test-only document __testClock/offset (field `days`,
//      default 0). Every date rule (today, Sunday, holiday, same-day clock-out, open month) uses
//      istNow(), so the REAL clock-in and clock-out rules can be run "on a Sunday" or "on a holiday"
//      on any day of the week. request.time itself is not changed.
//   2. Probe paths before the catch-all, which call the real helper functions directly.
// Nothing else is touched. The deployed rules never contain either change.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const IST_NOW_BODY = "return request.time + duration.value(330, 'm');";
export const CATCH_ALL = 'match /{document=**} {';
export const PROBED_FUNCTIONS = ['isSunday', 'isHoliday', 'istToday', 'isOpenDate'];

const TEST_CLOCK = `
    // TEST COPY ONLY: simulated date offset in whole days (scripts/test/build-test-rules.mjs).
    function testClockOffsetDays() {
      return exists(/databases/$(database)/documents/__testClock/offset)
        ? get(/databases/$(database)/documents/__testClock/offset).data.days
        : 0;
    }
`;

const PROBES = `
    // TEST COPY ONLY: probes that call the real helper functions.
    match /__probeSunday/{dateKey} { allow get: if isSunday(dateKey); }
    match /__probeHoliday/{dateKey} { allow get: if isHoliday(dateKey); }
    match /__probeToday/{dateKey} { allow get: if dateKey == istToday(); }
    match /__probeOpenDate/{dateKey} { allow get: if isOpenDate(dateKey); }

    `;

const count = (haystack, needle) => haystack.split(needle).length - 1;

function replaceOnce(source, anchor, replacement, what) {
  const n = count(source, anchor);
  if (n !== 1)
    throw new Error(`build-test-rules: expected exactly one ${what} in firestore.rules, found ${n}: ${anchor}`);
  return source.replace(anchor, replacement);
}

/** Returns the test copy of `source` (the text of firestore.rules). Throws if an anchor drifted. */
export function buildTestRules(source) {
  for (const fn of [...PROBED_FUNCTIONS, 'istNow'])
    if (count(source, `function ${fn}(`) !== 1)
      throw new Error(`build-test-rules: firestore.rules must define function ${fn}() exactly once`);

  let out = replaceOnce(
    source,
    `function istNow() {\n      ${IST_NOW_BODY}`,
    `${TEST_CLOCK.trimStart()}\n    function istNow() {\n      return request.time + duration.value(330, 'm') + duration.value(testClockOffsetDays(), 'd');`,
    'istNow() body',
  );
  out = replaceOnce(out, CATCH_ALL, `${PROBES.trimStart()}${CATCH_ALL}`, 'catch-all match');
  const hash = createHash('sha256').update(source).digest('hex');
  return `// GENERATED TEST COPY of firestore.rules (sha256 ${hash}). Do not deploy. Do not edit.\n${out}`;
}

function main() {
  const source = readFileSync('firestore.rules', 'utf8');
  const target = path.resolve('tests/security/.generated/firestore.test.rules');
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, buildTestRules(source));
  console.log(`✔ Wrote ${path.relative(process.cwd(), target)}`);
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) main();
