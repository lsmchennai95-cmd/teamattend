# TeamAttend — Project Audit, Recovery and Restructure

Audit date: 2026-12-09. Covers the state of the repository before the restructure, the root cause of the `ERR_DLOPEN_FAILED` dev-server failure, the decisions taken, and what remains open.

## 1. Existing architecture (before)

| Area           | Finding                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source size    | 9 files in `src/`. Almost all UI and logic sat in one minified 45-line `src/App.tsx` (~25 components and every Firestore call).                        |
| Firebase       | `src/firebase.ts` initialised once, guarded with `getApps()`: correct, but it gave no detail about which variables were missing.                       |
| Types          | `src/types.ts`: `clockInAt`/`clockOutAt` were typed as `string`, but Firestore returns `Timestamp`, so callers needed `as unknown as Timestamp` casts. |
| Business logic | `src/services/leave.ts`: pure monthly leave calculation, late boundary and month key, with 18 passing unit tests. **Not used by the UI.**              |
| Styling        | `src/styles.css` + `src/extra.css`, each minified onto a single line. Tailwind is configured, but the design uses plain CSS classes.                   |
| Config         | All configs minified onto one line. `tsconfig.node.tsbuildinfo` was committed at the root, even though `.gitignore` excludes it.                       |
| Docs           | Six short documents at the repo root that described the scope accurately.                                                                              |
| Git            | Repository initialised, no commits, every file untracked.                                                                                              |

### Routing behaviour found

- Two nested `<Routes>`, plus a catch-all `DataTablePage` that guessed the Firestore collection from the URL.
- `*` redirected to `/` (no not-found page). `/employee/leave-history` was linked but only served by the catch-all.

## 2. Identified problems

### Runtime / tooling

1. **`ERR_DLOPEN_FAILED` on `npm run dev`.** See section 3.
2. Production bundle was a single 1.09 MB chunk, which triggered Vite's size warning.
3. No `typecheck` or `format` script, no Prettier, and no `engines` field.

### Functional bugs

| #   | Bug                                                                                             | Effect                                                              |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| F1  | `/admin/leave-policies` matched `path.includes('leave')` before the policy check                | The page showed **leave records**, not policies                     |
| F2  | `today` was computed once, at module load                                                       | Clock-in used yesterday's date if the tab stayed open past midnight |
| F3  | Admin "On leave" metric was hard-coded to `"0"`                                                 | Showed a wrong value                                                |
| F4  | Employee "Leave used" counted attendance rows with status `On Leave`, which nothing ever writes | Always `0`                                                          |
| F5  | Generic table rendered `String(Timestamp)` and the raw first 7 keys                             | Unreadable columns such as `Timestamp(seconds=…)`                   |
| F6  | Search box and "Filters" button had no behaviour                                                | Controls did nothing                                                |
| F7  | Admin sidebar listed "Office Settings" twice and had no Audit Logs link                         | Navigation errors                                                   |
| F8  | "Remember me" checkbox had no effect                                                            | Misleading control                                                  |
| F9  | Calendar, My Summary and Office Settings mapped to no collection                                | Always-empty pages                                                  |
| F10 | Clock-in wrote `employeeId: profile?.employeeId`                                                | Firestore rejects `undefined` fields; the rules require the field   |
| F11 | After registration the new user stayed signed in and landed on `/login`                         | Confusing state                                                     |
| F12 | Login navigated before the session had resolved                                                 | Race that could bounce the user back to `/login`                    |
| F13 | Errors were shown in the success toast (green check icon)                                       | Misleading feedback                                                 |

### Security / authorization gaps (client side)

| #   | Finding                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S1  | UI admin checks used `profile.role`; Firestore rules use the `admin` custom claim. An account with the admin role but no claim got an admin UI where every query failed. |
| S2  | Inactive accounts (`accountStatus: 'inactive'`) could reach the workspace UI. The rules already deny their reads.                                                        |
| S3  | A post-login `from` redirect was followed even into the other role's area.                                                                                               |

### Rules-level limitations (documented, not changed)

- Lateness, attendance date and `workingMinutes` are computed on the client; the rules check shape and server timestamps but cannot verify these values.
- `leaveRecords` create does not validate `startDate`/`endDate` format or `reason` length.
- Leave balance, carry-forward and audit logs need a trusted writer (Admin SDK / Cloud Functions).

### Dependencies

- `package-lock.json` was internally consistent: Vite 5.4.21 → Rollup 4.70.1, with both `@rollup/rollup-win32-x64-msvc` and `-gnu` installed.
- No unused runtime dependencies: `dayjs`, `firebase`, `lucide-react`, `react`, `react-dom`, `react-router-dom` and `recharts` are all used. `tailwindcss` is wired through PostCSS (`@tailwind` directives in `global.css`).
- `npm audit` reports advisories in the Vite 5 / esbuild dev-server line. Fixing them requires a major Vite upgrade, which was out of scope (see section 8).

## 3. Root cause of `ERR_DLOPEN_FAILED`

```
Error: An Application Control policy has blocked this file.
\\?\D:\Per\teamattend\node_modules\@rollup\rollup-win32-x64-msvc\rollup.win32-x64-msvc.node
code: 'ERR_DLOPEN_FAILED'
```

- `Get-MpComputerStatus` reports **`SmartAppControlState: On`**.
- The `Microsoft-Windows-CodeIntegrity/Operational` log has events 3033/3077/3118 for `node.exe` loading `rollup.win32-x64-msvc.node`.
- Windows **Smart App Control** blocks the unsigned native Rollup addon. The esbuild binary (`esbuild.exe`) is allowed and runs.
- The install was **not** corrupt, there was **no** architecture mismatch (x64 Node, x64 binary), and the Node version is not the cause. `npm ci` or switching to Node 22 would load the same blocked file.

### Fix applied

Rollup ships an official WebAssembly build for platforms where the native binary can't load. In `package.json`:

```json
"overrides": { "rollup": "npm:@rollup/wasm-node@4.70.1" }
```

- **Same Rollup version (4.70.1).** Vite, React and TypeScript versions are unchanged.
- The lockfile was repaired surgically: only the 27 `rollup` / `@rollup/*` entries were removed and re-resolved. All other pins are untouched.
- `node_modules` no longer contains any native `.node` files.
- Trade-off: WASM Rollup is a little slower than native. Builds take about 16 s for this project.
- Alternative: turn Smart App Control off. That is a machine-wide security decision for the device owner, so it was not done.

Node 22 LTS is still recommended (`.nvmrc`), and `engines.node` is set to `>=20.19.0`. The project was validated on the installed Node v24.20.0.

## 4. Proposed (and implemented) architecture

Feature-based layout. See [ARCHITECTURE.md](ARCHITECTURE.md).

```
src/app         bootstrap, providers, router + guards, layouts
src/components  shared presentational UI (ui, common, feedback, navigation, tables)
src/features/*  auth, dashboard, attendance, leave, employees, policies, calendar, reports, settings, audit
src/services    pure business logic (attendance lateness, leave calc/usage, reports/CSV)
src/lib         firebase (config/auth/firestore), constants
src/hooks, contexts, types, utils, styles
tests/unit
docs/
```

## 5. Migration plan (executed)

1. Back up the original source, lockfile and configs outside the repo.
2. Fix the Rollup load failure (section 3) and confirm the **unchanged** code builds, lints and passes tests.
3. Create the `lib/firebase` and `types` layers, plus pure `services` with tests.
4. Split `App.tsx` into feature modules, keeping markup and CSS class names so the design is unchanged.
5. Replace the catch-all `DataTablePage` with one typed page per route, using the shared `DataTable`.
6. Move the stylesheets into `src/styles/`, move the tests into `tests/unit/` and point `index.html` at `src/app/main.tsx`.
7. Remove the superseded files after confirming that nothing references them.
8. Run Prettier, typecheck, lint, test, build, dev server and a headless render check.
9. Move the docs to `docs/` and rewrite them to match the code.

## 6. Files preserved, moved, removed

| Original                                  | Outcome                                                                                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `firestore.rules`                         | **Byte-identical**                                                                                                                                                 |
| `firestore.indexes.json`, `firebase.json` | Reformatted only; content identical (verified)                                                                                                                     |
| `src/services/leave.ts`                   | Split into `services/leave/leaveCalculation.ts` (calculateLeave, monthlyCalculationId) and `services/attendance/lateness.ts` (isLateArrival, now used by clock-in) |
| `src/services/leave.test.ts`              | → `tests/unit/leaveCalculation.test.ts`; all 18 cases kept                                                                                                         |
| `src/styles.css`, `src/extra.css`         | → `src/styles/global.css`, `src/styles/forms.css` (Prettier-formatted, rules unchanged)                                                                            |
| `src/firebase.ts`                         | Removed → `src/lib/firebase/{config,auth,firestore,index}.ts`                                                                                                      |
| `src/types.ts`                            | Removed → `src/types/models.ts` (Timestamp-correct, new collection types)                                                                                          |
| `src/App.tsx`, `src/main.tsx`             | Removed → `src/app/**` and `src/features/**`                                                                                                                       |
| `tsconfig.node.tsbuildinfo`               | Removed (build artifact, already git-ignored)                                                                                                                      |
| Root `*.md` (except README)               | Moved to `docs/` and rewritten                                                                                                                                     |

## 7. Validation results

| Check           | Result                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx tsc -b`    | Pass, 0 errors                                                                                                                                          |
| `npm run lint`  | Pass, 0 problems                                                                                                                                        |
| `npm test`      | 5 files, **47 tests passed**                                                                                                                            |
| `npm run build` | Pass; largest chunk is Firebase (469 kB, 109 kB gzip); no size warning                                                                                  |
| `npm run dev`   | Vite ready in ~0.5 s; all entry and feature modules serve HTTP 200                                                                                      |
| Headless render | `/login` renders with an explicit missing-env message; `/employee/dashboard` redirects to login when signed out; unknown routes show the not-found page |

`npx tsc --noEmit` on the root `tsconfig.json` checks nothing, because the root config uses project references (`"files": []`). The equivalent check is `npm run typecheck` (`tsc -b --noEmit`).

## 8. Remaining issues

1. **No live Firebase test.** There is no `.env.local` in the workspace, so sign-in, Firestore reads and writes, and rule behaviour were not exercised end to end.
2. **Trusted server work (Blaze plan for Cloud Functions):** provisioning `users/{uid}` and the admin claim, the monthly leave ledger (balance, late deduction, carry-forward via `calculateLeave`), office-settings and policy edits, attendance corrections and audit-log writes. The UI shows these collections read-only.
3. **Authoritative lateness.** The client computes it against `DEFAULT_LATE_CUTOFF` (10:15 IST). A modified client can spoof `isLate`, `lateMinutes` or `workingMinutes`.
4. **No rules tests.** `tests/security` was not created: rules tests need `@firebase/rules-unit-testing` and the Firestore emulator (Java).
5. **`npm audit`.** Dev-server advisories in Vite 5 / esbuild. Fixing them needs Vite ≥ 6, a deliberate major upgrade.
6. **Unbounded admin reads.** The admin dashboard "On leave" query and the Leave Records / Reports pages read every leave record. That's fine for a small team; add date-bounded queries or server aggregation as data grows.
