# TeamAttend Hosted Staging Integration Testing (`tdehjttjaweplncqnynx`)

This project preserves **localhost-only (`127.0.0.1` / `localhost`) defaults** for integration and E2E tests. Running against the dedicated hosted Supabase staging project requires **explicit dual opt-in** (`SUPABASE_TEST_MODE=staging` + `ALLOW_HOSTED_STAGING_TESTS=true`) and rejects every other remote URL.

## Strict Safety Guards

- **Allowed local target (default):** `http://127.0.0.1:54321` / `http://localhost:*`
- **Allowed hosted target (staging mode only):** `https://tdehjttjaweplncqnynx.supabase.co`
- **Rejected:** production URLs, any other `*.supabase.co` project reference, non-HTTPS URLs, or real employee account emails.

## Step-by-Step Staging Execution Order

### 1. Apply SQL migrations to staging (`tdehjttjaweplncqnynx`)
Apply migrations `0001` through `0005` in exact chronological order via the Supabase Dashboard SQL Editor:
1. `supabase/migrations/202612110001_initial_schema.sql`
2. `supabase/migrations/202612110002_rls_and_helpers.sql`
3. `supabase/migrations/202612110003_domain_rpcs.sql`
4. `supabase/migrations/202612110004_seed_defaults.sql`
5. `supabase/migrations/202612110005_admin_rpcs.sql`

*(Optionally deploy `supabase/functions/admin-provision/index.ts` and configure `SUPABASE_STAGING_EDGE_DEPLOYED=true` only after deployment succeeds.)*

### 2. Set ephemeral PowerShell test environment variables
Never commit service keys or passwords to Git or place `SUPABASE_SERVICE_ROLE_KEY` in `.env` (`VITE_*`):

```powershell
$env:SUPABASE_TEST_MODE = "staging"
$env:ALLOW_HOSTED_STAGING_TESTS = "true"
$env:SUPABASE_STAGING_URL = "https://tdehjttjaweplncqnynx.supabase.co"
$env:SUPABASE_STAGING_ANON_KEY = "<STAGING_ANON_KEY>"
$env:SUPABASE_STAGING_SERVICE_KEY = "<STAGING_SERVICE_ROLE_KEY>"
$env:SUPABASE_STAGING_TEST_PASSWORD = "<DEDICATED_STAGING_TEST_PASSWORD>"
# Set to "true" ONLY after admin-provision Edge Function is deployed:
$env:SUPABASE_STAGING_EDGE_DEPLOYED = "false"
```

### 3. Provision dedicated synthetic test accounts
Provisions only synthetic `@teamattend.test` accounts (`staging-superadmin`, `staging-admin`, `staging-trainee` `TA-STG1`, `staging-permanent` `TA-STG2`, `staging-inactive` `TA-STG3`) and resets any leftover synthetic records:

```powershell
npm run staging:accounts
```

### 4. Run PostgreSQL RLS, RPC & Realtime integration tests
Runs `tests/integration/supabaseRlsAndRpc.integration.ts` with preflight checks and automatic `afterAll` cleanup:

```powershell
npm run test:supabase-integration
```

### 5. Clean up staging test data (optional standalone run)
```powershell
npm run staging:cleanup
```
