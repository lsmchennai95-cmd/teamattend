# Deploying TeamAttend v2 (for the project owner)

These commands are for **you** to run. None were run against production while building v2: every test used the emulators with `demo-*` project ids. Replace `<project-id>` with your Firebase project id. Run everything from the repository root.

## 1. Before you start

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

All must pass. `npm run test:emulator` skips one test when today is a Sunday in India; that is expected.

## 3. Deploy, in this order

| Step                        | Command                                                                                                                                                                                                         | Why this order                                                                                                                                                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Indexes                  | `npx firebase deploy --only firestore:indexes --project <project-id>`                                                                                                                                           | Additive and harmless; new index `leaveDays(employeeUid, date)` needs time to build. Wait until the console shows it **Enabled**.                                                                                                |
| 2. Migration, dry run       | `npm run admin:migrate-v2 -- --project <project-id>`                                                                                                                                                            | Reads only. Prints what it would write and lists **overlapping legacy leave records**, which it will leave unchanged.                                                                                                            |
| 3. Decide on overlaps       | (manual)                                                                                                                                                                                                        | For each listed overlap, decide which record is right. A legacy record without a ledger entry cannot be cancelled from the app; correct it in the console (set `status: 'cancelled'`), then re-run step 2.                       |
| 4. Migration, apply         | `npm run admin:migrate-v2 -- --project <project-id> --apply --yes`                                                                                                                                              | Writes a JSON backup to `./backups/` (git-ignored) **first**, then creates policy `versions/v1`, leave-day markers, `leave_used` entries and, if needed, the employee-id counter. Never overwrites; safe to re-run.              |
| 5. Rules + hosting together | `npm run build` then `npx firebase deploy --only firestore:rules,hosting --project <project-id>`                                                                                                                | The new app writes leave markers the old rules do not allow, and the old app's leave form writes no markers the new rules require. Deploy both at once, then ask users to reload open tabs. Old tabs can still clock in and out. |
| 6. Roles                    | `npm run admin:bootstrap -- --project <project-id> --email <you> --yes` (only if no Super Admin yet); `npm run admin:set-role -- --project <project-id> --email <person> --role admin [--perms policies] --yes` | Claims come only from these scripts. People must sign out and back in afterwards.                                                                                                                                                |
| 7. Office settings          | `npm run admin:seed -- --project <project-id> --yes` (only if `officeSettings/active` is missing)                                                                                                               | Without the document the app uses the defaults (Mon–Fri 10–19, Sat 10–15, grace 15 min, employees record own leave). The Super Admin settings editor arrives in Phase 3. Month close needs the document to exist.                |

**Smoke test after step 5:** an employee clocks in (refused on Sunday or a holiday) and out. They record a one-day leave, and the same day again is refused. As Super Admin, Audit Logs opens. As a plain admin, Audit Logs is hidden and its URL redirects.

**Rollback:** Console → Firestore → Rules → history → publish the previous release. Console → Hosting → release history → Rollback. The migration only _created_ documents. To undo it, delete the documents listed in the backup file's `writes`.

## 4. Diagnosing the HTTP 400 on rules deploy

**What the log shows** (`firebase-deploy-debug.log`, 2026-12-09):

1. `POST …/projects/<id>:test` → **200 `{}`**: "rules file compiled successfully". The syntax was valid.
2. `GET …/releases` → 200.
3. `POST …/projects/<id>/rulesets` → **400 `INVALID_ARGUMENT` "Request contains an invalid argument."**, with no field details in the log.

So the server accepted the rules as code but rejected the request that stores them as a ruleset. Work through these checks in order. Steps a–f only read; nothing changes in production until g.

**Already ruled out locally** for the old file: it was plain ASCII, no byte-order mark, 5.5 KB. The v2 file is also plain ASCII, no BOM, about 35 KB (the limit is 256 KB) and compiles in the emulator. Windows may check it out with CRLF line endings, which the API accepts.

a. **Same CLI, same account, same project.** Run `npx firebase --version`, `npx firebase login:list` and `npx firebase use`. The top of a `--debug` log prints the CLI version: compare it with what produced the failing log. An old global `firebase` on PATH is a common cause of odd API errors. Always use `npx firebase` from this repo (firebase-tools 14.x).

b. **Database mode.** In the console, Firestore must show **Native mode**, and a `(default)` database must exist. Security Rules do not apply to Datastore mode, and a project whose only database is _named_ needs `"database": "<name>"` in `firebase.json`. Read-only check with gcloud: `gcloud firestore databases list --project <project-id>` (look at `type` and `name`).

c. **Get the full error body.** Rules deploys are only accepted with the deploy itself, so do this check when you are ready to deploy (step 5 of §3): `npx firebase deploy --only firestore:rules --project <project-id> --debug > rules-deploy.log 2>&1`. Search `rules-deploy.log` for the `rulesets` response and any `details`, `fieldViolations` or `sourcePosition`. Because v2 is multi-line, a `sourcePosition` now identifies a specific rule instead of one 700-character line.

d. **Compare with the console editor.** Console → Firestore → Rules → paste `firestore.rules` into the editor without publishing. The editor marks errors with line numbers. If it shows none, the problem is in the request (CLI, project, database), not the rules.

e. **Permissions.** A 400 is not a permission error (that would be 403), but confirm your account has _Firebase Rules Admin_ or _Owner_ on the project in Google Cloud IAM.

f. **Quota or project state.** Console → Usage. A project being deleted or moved, or with billing in a suspended state, can reject writes with generic errors.

g. **Publish from the console** as the final check: paste and publish. If the console succeeds where the CLI failed, the cause is local (CLI version, `firebase.json`, account). Note the result, then use the CLI for later deploys.

If the 400 persists with the full `--debug` body in hand, open a Firebase support case and include the request id from the response headers in the log.
