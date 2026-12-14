# Staging Super Admin Bootstrap Guide (`tdehjttjaweplncqnynx`)

Target account: `bubloo.world2026@gmail.com` (`super_admin`)

## Why All Four Database Records Are Required

Inspecting `0001`–`0005`, `loadSessionDetails()` (`src/services/supabase/auth.service.ts`), and `<RequireRole>` (`src/app/router/ProtectedRoute.tsx`):
1. `auth.users` handles Supabase authentication.
2. `public.profiles` stores `email` and `full_name` (`FK -> auth.users(id)`).
3. `public.user_roles` grants `role = 'super_admin'` and `permissions = ARRAY['policies']` (checked by `is_super_admin()`, `is_admin()`, `has_permission('policies')`, `admin-provision`, and `loadSessionDetails`).
4. `public.employees` (`account_status = 'active'`) + `public.employee_leave_balances`: Required by `loadSessionDetails()` (`if (!profRes.data || !empRes.data) return { profile: null, ... }`) so `<RequireRole>` permits entry into `/admin/dashboard` instead of stopping at `"Profile setup required"`. Because `user_roles.role` is `'super_admin'` (not `'employee'`), `close_month` and team employee rosters still exclude the Super Admin.

Neither `admin-provision` nor any SQL RPC exposes first-user bootstrap (to prevent self-escalation). Use **either** Option A (Dashboard + guarded SQL) or Option B (`npm run staging:bootstrap-super-admin`).

---

## Option A: Supabase Dashboard + One-Time Guarded SQL Editor Block

1. In Supabase Studio (`tdehjttjaweplncqnynx`) -> **Authentication -> Users -> Add user**, create `bubloo.world2026@gmail.com` with **Auto Confirm User** enabled and a strong password chosen at creation time.
2. In **SQL Editor -> New query**, run this idempotent, escalation-safe block (refuses if any other `super_admin` already exists):

```sql
BEGIN;

DO $$
DECLARE
  v_email TEXT := 'bubloo.world2026@gmail.com';
  v_uid UUID;
  v_emp_id UUID;
  v_emp_code TEXT;
BEGIN
  SELECT id INTO v_uid
  FROM auth.users
  WHERE lower(trim(email)) = v_email
  LIMIT 1;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Auth user % not found. Create it in Authentication -> Users first.', v_email;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE role = 'super_admin' AND user_id <> v_uid
  ) THEN
    RAISE EXCEPTION 'A Super Admin already exists. Refusing to create a second Super Admin.';
  END IF;

  INSERT INTO public.profiles (id, email, full_name)
  VALUES (v_uid, v_email, 'Super Admin')
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

  INSERT INTO public.user_roles (user_id, role, permissions, granted_by)
  VALUES (v_uid, 'super_admin', ARRAY['policies']::TEXT[], v_uid)
  ON CONFLICT (user_id) DO UPDATE
    SET role = 'super_admin',
        permissions = ARRAY['policies']::TEXT[];

  SELECT id, employee_code INTO v_emp_id, v_emp_code
  FROM public.employees
  WHERE profile_id = v_uid;

  IF v_emp_id IS NULL THEN
    v_emp_code := public.next_employee_code();
    INSERT INTO public.employees (
      profile_id, employee_code, employment_type, department,
      joining_date, account_status, created_by
    ) VALUES (
      v_uid, v_emp_code, 'Permanent', 'Administration',
      public.ist_today(), 'active', v_uid
    )
    RETURNING id INTO v_emp_id;
  END IF;

  INSERT INTO public.employee_leave_balances (employee_id, available_days, used_days)
  VALUES (v_emp_id, 0, 0)
  ON CONFLICT (employee_id) DO NOTHING;

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
  VALUES (
    'bootstrap.super_admin',
    v_uid,
    v_emp_id,
    jsonb_build_object('email', v_email, 'role', 'super_admin', 'employeeCode', v_emp_code),
    'Initial staging Super Admin bootstrap'
  );
END;
$$;

COMMIT;
```

---

## Option B: Hardened Staging-Only Script

Set ephemeral shell variables (never commit service-role keys or passwords):

```powershell
$env:SUPABASE_TEST_MODE = "staging"
$env:ALLOW_HOSTED_STAGING_TESTS = "true"
$env:SUPABASE_STAGING_URL = "https://tdehjttjaweplncqnynx.supabase.co"
$env:SUPABASE_STAGING_SERVICE_KEY = "<STAGING_SERVICE_ROLE_KEY>"
$env:BOOTSTRAP_SUPER_ADMIN_PASSWORD = "<STRONG_INITIAL_PASSWORD>"

npm run staging:bootstrap-super-admin -- --email bubloo.world2026@gmail.com --name "Super Admin"
```

*(Clear `$env:BOOTSTRAP_SUPER_ADMIN_PASSWORD` and `$env:SUPABASE_STAGING_SERVICE_KEY` from your shell afterward.)*

---

## Verification Steps

1. **Database verification (SQL Editor, read-only)**:
   ```sql
   SELECT p.id, p.email, r.role, r.permissions, e.employee_code, e.account_status
   FROM public.profiles p
   JOIN public.user_roles r ON r.user_id = p.id
   JOIN public.employees e ON e.profile_id = p.id
   WHERE p.email = 'bubloo.world2026@gmail.com';
   ```
   Expected: 1 row with `role = 'super_admin'`, `permissions = {policies}`, `account_status = 'active'`.
2. **Application login verification**:
   - Configure `.env` with `VITE_SUPABASE_URL=https://tdehjttjaweplncqnynx.supabase.co` and the staging `VITE_SUPABASE_ANON_KEY`, then run `npm run dev`.
   - Sign in as `bubloo.world2026@gmail.com` at `/login`.
   - Verify redirect to `/admin/dashboard`, sidebar displays **Audit Logs** and **Office Settings** (Super Admin-only routes), and `/admin/audit-logs` loads the `bootstrap.super_admin` audit record without permission errors.
