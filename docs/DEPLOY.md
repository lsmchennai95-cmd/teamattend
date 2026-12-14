# Deploying TeamAttend v2 (for the project owner)

These commands are for **you** to run. None were run against production while building v2: every test used the emulators with `demo-*` project ids. Replace `<project-id>` with your Firebase project id. Run everything from the repository root.

## 1. Before you start

### Local development safety (emulators by default)

- `npm run dev` defaults to the local Firebase Emulator Suite (`demo-teamattend`): it starts Auth (`9099`) and Firestore (`8080`), runs `npm run dev:seed`, and starts Vite in `--mode emulator`.
- `npm run dev:emulator` runs that same emulator + seed + Vite workflow explicitly.
- Vite and `npm run dev -- --live` / `npm run dev:live` **refuse to start** against the live project (`teamattend-d5487`) unless you explicitly set `ALLOW_LIVE_DEV=true` (PowerShell: `$env:ALLOW_LIVE_DEV='true'`). Production builds (`npm run build`) continue to work normally without setting `ALLOW_LIVE_DEV`.

1. **Check which rules are live.** The last rules deploy (2026-12-09) failed with HTTP 400 (see §4), so production may still run older or default rules. Open Firebase console → Firestore → Rules and note the date of the active release.
2. Use the Firebase CLI from this repo (`npx firebase --version`), signed in to the right account (`npx firebase login:list`) and targeting the right project (`npx firebase use`).
3. Keep the Admin SDK service-account key **outside** this folder and point `GOOGLE_APPLICATION_CREDENTIALS` at it (scripts refuse a key inside the repo).

## 2. Verify the build locally

```sh
npm ci
npm run typecheck
npm run lint
npm test                 # unit tests
npm run test:emulator    # rules + script integration tests (needs Java 11+)
npm run build
```

All must pass. The original rules suite (`tests/security/firestore.rules.test.ts`) skips one clock-in test when today is a Sunday in India; that is expected. The v2 suite runs every test on any day (it uses a generated test copy of the rules with a test clock, see `scripts/test/build-test-rules.mjs`).

## 3. Deploy, in this order

| Step                        | Command                                                                                                                                                                                                         | Why this order                                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Indexes                  | `npx firebase deploy --only firestore:indexes --project <project-id>`                                                                                                                                           | Additive and harmless. Adds three `auditLogs` indexes (audit viewer filters) and excludes `leaveCalendars.days` from indexing. Wait until the console shows the new indexes **Enabled**.                                                                                                                                                                   |
| 2. Migration, dry run       | `npm run admin:migrate-v2 -- --project <project-id>`                                                                                                                                                            | Reads only. Prints what it would write and lists **overlapping legacy leave records**, which it will leave unchanged.                                                                                                                                                                                                                                      |
| 3. Decide on overlaps       | (manual)                                                                                                                                                                                                        | For each listed overlap, decide which record is right. A legacy record without a ledger entry cannot be cancelled from the app; correct it in the console (set `status: 'cancelled'`), then re-run step 2.                                                                                                                                                 |
| 4. Migration, apply         | `npm run admin:migrate-v2 -- --project <project-id> --apply --yes`                                                                                                                                              | Writes a JSON backup to `./backups/` (git-ignored) **first**, then creates policy `versions/v1`, adds legacy leave days to `leaveCalendars/{uid}`, adds the optional `dates` field to legacy leave records that lack it, creates their `leave_used` entries and, if needed, the employee-id counter. Never overwrites or removes anything; safe to re-run. |
| 5. Rules + hosting together | `npm run build` then `npx firebase deploy --only firestore:rules,hosting --project <project-id>`                                                                                                                | The new app writes leave calendar days the old rules do not allow, and the old app's leave form writes no `dates` or calendar days, which the new rules require. Deploy both at once, then ask users to reload open tabs. Old tabs can still clock in and out.                                                                                             |
| 6. Roles                    | `npm run admin:bootstrap -- --project <project-id> --email <you> --yes` (only if no Super Admin yet); `npm run admin:set-role -- --project <project-id> --email <person> --role admin [--perms policies] --yes` | Claims come only from these scripts. People must sign out and back in afterwards.                                                                                                                                                                                                                                                                          |
| 7. Office settings          | `npm run admin:seed -- --project <project-id> --yes` (only if `officeSettings/active` is missing), or save once in **Settings → Office settings** as Super Admin                                                | Without the document the app uses the defaults (Mon–Fri 10–19, Sat 10–15, grace 15 min, employees record own leave). Month close needs the document to exist.                                                                                                                                                                                              |

**Smoke test after step 5:** an employee clocks in (refused on Sunday or a holiday) and out. They record a one-day leave, and the same day again is refused. As Super Admin, Audit Logs opens. As a plain admin, Audit Logs is hidden and its URL redirects.

**Rollback:** Console → Firestore → Rules → history → publish the previous release. Console → Hosting → release history → Rollback. The migration only created documents, merged new days into `leaveCalendars`, and added `dates` to legacy leave records. To undo it, use the backup file's `writes`: delete the created documents and calendars, and remove the added `dates` fields.

## 4. Diagnosing the HTTP 400 on rules deploy

**What the log shows** (`firebase-deploy-debug.log`, 2026-12-09):

1. `POST …/projects/<id>:test` → **200 `{}`**: "rules file compiled successfully". The syntax was valid.
2. `GET …/releases` → 200.
3. `POST …/projects/<id>/rulesets` → **400 `INVALID_ARGUMENT` "Request contains an invalid argument."**, with no field details in the log.

So the server accepted the rules as code but rejected the request that stores them as a ruleset. Work through these checks in order. Steps a–f only read; nothing changes in production until g.

**Already ruled out locally** for the old file: it was plain ASCII, no byte-order mark, 5.5 KB. The v2 file is also plain ASCII, no BOM, about 35 KB (the limit is 256 KB) and compiles in the emulator. Windows may check it out with CRLF line endings, which the API accepts.

a. **Same CLI, same account, same project.** Run `npx firebase --version`, `npx firebase login:list` and `npx firebase use`. The top of a `--debug` log prints the CLI version: compare it with what produced the failing log. An old global `firebase` on PATH is a common cause of odd API errors. Always use `npx firebase` from this repo (firebase-tools 14.x).

b. **Database mode and edition.** In the console, Firestore must show **Native mode**, and a `(default)` database must exist. Security Rules do not apply to Datastore mode, and a project whose only database is _named_ needs `"database": "<name>"` in `firebase.json`. Read-only checks: `npx firebase firestore:databases:list --project <project-id>` and `npx firebase firestore:databases:get "(default)" --project <project-id>` (look at `type`, `name` and `databaseEdition`; compare with the throwaway project below, which uses Standard edition).

c. **Get the full error body.** Rules deploys are only accepted with the deploy itself, so do this check when you are ready to deploy (step 5 of §3): `npx firebase deploy --only firestore:rules --project <project-id> --debug > rules-deploy.log 2>&1`. Search `rules-deploy.log` for the `rulesets` response and any `details`, `fieldViolations` or `sourcePosition`. Because v2 is multi-line, a `sourcePosition` now identifies a specific rule instead of one 700-character line.

d. **Compare with the console editor.** Console → Firestore → Rules → paste `firestore.rules` into the editor without publishing. The editor marks errors with line numbers. If it shows none, the problem is in the request (CLI, project, database), not the rules.

e. **Permissions.** A 400 is not a permission error (that would be 403), but confirm your account has _Firebase Rules Admin_ or _Owner_ on the project in Google Cloud IAM.

f. **Quota or project state.** Console → Usage. A project being deleted or moved, or with billing in a suspended state, can reject writes with generic errors.

g. **Publish from the console** as the final check: paste and publish. If the console succeeds where the CLI failed, the cause is local (CLI version, `firebase.json`, account). Note the result, then use the CLI for later deploys.

### 4.1 Reproduce on a throwaway project (production untouched)

Use a new, empty Firebase project so nothing you do can affect production. Copy and paste the commands in order (PowerShell or bash; the comment lines start with `#`). Replace `ta-rules-test-123` with your own id: 6–30 lowercase letters, digits and hyphens, unique across Google Cloud.

```sh
# 0. Confirm the CLI from this repo and who you are signed in as.
npx firebase --version
npx firebase login:list

# 1. Create the throwaway project (Spark is fine; no billing needed).
npx firebase projects:create ta-rules-test-123 --display-name "TeamAttend rules test"

# 2. Create its Firestore database in Native mode, Standard edition, Mumbai region.
npx firebase firestore:databases:create "(default)" --location asia-south1 --project ta-rules-test-123
npx firebase firestore:databases:get "(default)" --project ta-rules-test-123

# 3. Deploy ONLY the v2 rules, with the full HTTP log.
npx firebase deploy --only firestore:rules --project ta-rules-test-123 --debug > rules-test-v2.log 2>&1

# 4. Deploy the OLD rules that failed in production (from the first commit), same way.
#    (Node copies the bytes exactly; PowerShell's ">" would re-encode the file as UTF-16.)
node -e "require('fs').writeFileSync('old-firestore.rules', require('child_process').execSync('git show c512aff:firestore.rules'))"
node -e "const f=require('./firebase.json'); f.firestore.rules='old-firestore.rules'; require('fs').writeFileSync('firebase.oldrules.json', JSON.stringify(f,null,2))"
npx firebase deploy --only firestore:rules --project ta-rules-test-123 --config firebase.oldrules.json --debug > rules-test-old.log 2>&1
```

**Read the result.** Each deploy prints `Deploy complete!` or an error at the end of its log. To see the response to the `rulesets` request, search the log:

- PowerShell: `Select-String -Path rules-test-v2.log -Pattern "rulesets" -Context 0,25`
- bash: `grep -n -A25 "rulesets" rules-test-v2.log`

How to read the outcomes:

| Old rules on throwaway | v2 rules on throwaway | Meaning and next step                                                                                                                                                                                                                     |
| ---------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| succeed                | succeed               | The rules are fine. The cause is specific to the production project: database mode or edition (check b), IAM (e), project state (f), or the CLI or account used that day (a). Compare `firestore:databases:get` output for both projects. |
| 400                    | 400                   | Reproduced away from production. The cause is local (CLI version, account, network proxy) or in the request. Send the `rulesets` response body and its request id with a Firebase support case.                                           |
| 400                    | succeed               | Something in the old file triggered it and v2 does not. Deploying v2 to production (step 5 of §3) should work; still do it with `--debug`.                                                                                                |
| succeed                | 400                   | Something in v2 triggers it. Send me the `rulesets` response body from `rules-test-v2.log`; it should name a position or field.                                                                                                           |

**Clean up** after you have the logs:

```sh
# Remove the temporary files (they are not part of the app).
rm old-firestore.rules firebase.oldrules.json rules-test-v2.log rules-test-old.log
# PowerShell: Remove-Item old-firestore.rules, firebase.oldrules.json, rules-test-v2.log, rules-test-old.log

# Delete the throwaway project. The Firebase CLI has no delete command; use one of:
#   Console: Project settings -> General -> Delete project
#   gcloud:  gcloud projects delete ta-rules-test-123
```

Never pass your production project id to these commands. Every command above names `ta-rules-test-123` explicitly, so the project selected with `firebase use` is not involved.

If the 400 persists with the full `--debug` body in hand, open a Firebase support case and include the request id from the response headers in the log.
