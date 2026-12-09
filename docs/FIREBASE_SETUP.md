# Firebase setup

These steps take an **empty** Firebase project to a working TeamAttend workspace with one super administrator. Run them in order. Commands are run from the repository root.

## 1. Project and web app

1. In the [Firebase console](https://console.firebase.google.com/), open the project (e.g. `teamattend-d5487`).
2. Under **Project settings → Your apps**, register a **Web app** if there isn't one. Copy its config values.

## 2. Authentication

- **Authentication → Sign-in method:** enable **Email/Password**.
- **Authentication → Settings → Authorized domains:** keep `localhost` and add your Hosting domain.

## 3. Firestore database

**Firestore Database → Create database** in **production mode**, in a region near your users. The database starts empty; no collections need to be created by hand.

## 4. Web app environment variables

Create `.env.local` (or `.env`; both are git-ignored) from `.env.example`:

| Variable                            | Required                                                    |
| ----------------------------------- | ----------------------------------------------------------- |
| `VITE_FIREBASE_API_KEY`             | yes                                                         |
| `VITE_FIREBASE_AUTH_DOMAIN`         | yes                                                         |
| `VITE_FIREBASE_PROJECT_ID`          | yes                                                         |
| `VITE_FIREBASE_APP_ID`              | yes                                                         |
| `VITE_FIREBASE_STORAGE_BUCKET`      | no                                                          |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | no                                                          |
| `VITE_FIREBASE_USE_EMULATORS`       | no. `true` only for local emulator use, never in production |

- These are public web identifiers. **Never put service-account keys in `VITE_*` variables.**
- If a required value is missing, the sign-in page names it.

## 5. Deploy Firestore rules and indexes

```sh
npx firebase login
npx firebase deploy --only firestore:rules,firestore:indexes --project teamattend-d5487
```

`firebase-tools` is a dev dependency, so `npx firebase` needs no global install. Deploy the rules **before** anyone signs in.

## 6. Admin SDK credentials (trusted machine only)

The super admin can only be created with the Firebase Admin SDK. Browser code can never grant admin rights.

1. **Project settings → Service accounts → Generate new private key.** This downloads a JSON key.
2. Store it **outside this repository**, for example `C:\secure\teamattend-admin.json`. The scripts refuse a key located inside the project folder, and `.gitignore` blocks common key file names.
3. Point the current terminal at it:
   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\secure\teamattend-admin.json"
   ```
   In bash: `export GOOGLE_APPLICATION_CREDENTIALS=/secure/teamattend-admin.json`.
4. Treat the key like a password. Delete it, or revoke it under Service accounts, once provisioning is done.

## 7. Create the super administrator

```sh
npm run admin:bootstrap -- --project teamattend-d5487 --email <super-admin-email> --name "<Full Name>" --yes
```

The script:

1. Finds the Auth user by email, or creates it if it doesn't exist. It never sets a password.
2. Sets custom claims `{ admin: true, role: "super_admin" }`. Firestore rules check these.
3. Writes `users/{firebaseUID}` with `role: "super_admin"` and `accountStatus: "active"`. It marks any pending registration request for that account approved and writes an `auditLogs` entry.
4. Refuses to run if a **different** account is already super admin. Re-running it for the same account is safe.
5. If it created the account, it prints a **one-time password-setup link**. Open it and choose a password. If the account already existed, use your existing password, and sign out and back in if you were signed in.

Without `--yes`, the script stops before touching the live project.

## 8. Seed configuration (office settings, leave policies, holidays)

1. Review and edit `scripts/admin/seed-config.json`:
   - Leave credits and late rules are pre-filled from the business rules in `tests/unit/leaveCalculation.test.ts`.
   - Set `effectiveFrom`. Add `maximumCarryForward` if carry-forward should be capped.
   - Add holidays.
2. Run:
   ```sh
   npm run admin:seed -- --project teamattend-d5487 --yes
   ```
   Existing documents are kept unless you pass `--overwrite`. No employee data is written.

## 9. Sign in and add employees

1. `npm run dev`, then open http://localhost:5173 and sign in as the super admin. You land on **/admin/dashboard**.
2. **Admin → Employees → Add employee.** This creates the employee's sign-in account and profile. The employee receives a "set your password" email.
3. People who signed up at `/register` appear under **Pending access requests**. Verify them, then click **Approve**.

## 10. Verify (optional, recommended)

```sh
npm run test:emulator
```

This runs the security-rules tests and the full bootstrap → login → provisioning flow against local emulators (`demo-teamattend` project; your live project is never touched). It requires **Java 11+** on `PATH`. To use the app itself against emulators, run `npm run emulators` and set `VITE_FIREBASE_USE_EMULATORS=true`.

## Billing

Everything above works on the free **Spark** plan: Auth, Firestore, Hosting, Admin SDK scripts run from your machine, and in-app employee provisioning. Cloud Functions, which would need **Blaze**, are not used. Firebase quotas change; check current terms.
