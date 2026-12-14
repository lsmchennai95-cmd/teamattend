# Deployment

> **v2 upgrade:** follow [DEPLOY.md](DEPLOY.md) for the deployment order, the data migration and how to diagnose the rules-deploy HTTP 400. This page keeps the general build and hosting notes.

## Prerequisites

- Node.js 22 LTS (see `.nvmrc`; any version ≥ 20.19 works).
- Firebase CLI (`npm i -g firebase-tools`) and a project linked with `firebase use`.

## Environment configuration

- Vite **embeds** `VITE_*` values into the bundle at build time. Create `.env.production.local` (git-ignored) with the production web-app values before building, or export them in CI.
- Never put Admin SDK credentials in these files.

## Build

```sh
npm ci
npm run typecheck && npm run lint && npm test
npm run build      # outputs dist/
npm run preview    # optional local check of dist/
```

## Firebase Hosting

`firebase.json` serves `dist/`. It rewrites every path to `/index.html` so client-side routes such as `/admin/reports` work on reload.

```sh
firebase deploy --only firestore:rules,firestore:indexes   # when rules or indexes change
firebase deploy --only hosting
```

## Production checklist

- [ ] Rules and indexes deployed and reviewed.
- [ ] First admin provisioned with the custom claim (see [SECURITY.md](SECURITY.md#admin-provisioning)).
- [ ] Hosting domain added to **Authentication → Authorized domains**.
- [ ] Production `VITE_FIREBASE_*` values used for the build.
- [ ] Trusted jobs (leave ledger, corrections, audit) scheduled or run, if you use them.

## Windows note

If `npm run dev` or `npm run build` fails with `ERR_DLOPEN_FAILED` from Rollup, Windows Smart App Control is blocking native `.node` addons. This project avoids that by pinning Rollup to `@rollup/wasm-node` through `overrides` in `package.json`. Keep that override if you upgrade Vite, and match its version to the Rollup version Vite requires. See [PROJECT_AUDIT.md](PROJECT_AUDIT.md#3-root-cause-of-err_dlopen_failed).
