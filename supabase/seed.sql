-- Local-only Supabase seed data for Phase 8 verification and E2E testing.
-- NEVER run against a live production project.
-- Local fixture password for all seeded test accounts: LocalDev-Only-Pa55!

DO $$
DECLARE
  v_super_uid UUID := '11111111-1111-4111-8111-111111111101';
  v_admin_uid UUID := '11111111-1111-4111-8111-111111111102';
  v_trainee_uid UUID := '11111111-1111-4111-8111-111111111103';
  v_perm_uid UUID := '11111111-1111-4111-8111-111111111104';
  v_inactive_uid UUID := '11111111-1111-4111-8111-111111111105';
  v_trainee_policy_id UUID;
  v_perm_policy_id UUID;
  v_trainee_emp_id UUID;
  v_perm_emp_id UUID;
  v_inactive_emp_id UUID;
  v_pw_hash TEXT := crypt('LocalDev-Only-Pa55!', gen_salt('bf'));
BEGIN
  -- 1. Local auth.users fixtures (idempotent)
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, recovery_token,
    email_change_token_new, email_change
  ) VALUES
    (v_super_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'superadmin@teamattend.local', v_pw_hash, now(),
     '{"provider":"email","providers":["email"]}', '{"full_name":"Meera Nair"}',
     now(), now(), '', '', '', ''),
    (v_admin_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'admin@teamattend.local', v_pw_hash, now(),
     '{"provider":"email","providers":["email"]}', '{"full_name":"Vikram Rao"}',
     now(), now(), '', '', '', ''),
    (v_trainee_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'trainee@teamattend.local', v_pw_hash, now(),
     '{"provider":"email","providers":["email"]}', '{"full_name":"Arun Kumar"}',
     now(), now(), '', '', '', ''),
    (v_perm_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'permanent@teamattend.local', v_pw_hash, now(),
     '{"provider":"email","providers":["email"]}', '{"full_name":"Priya Menon"}',
     now(), now(), '', '', '', ''),
    (v_inactive_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'inactive@teamattend.local', v_pw_hash, now(),
     '{"provider":"email","providers":["email"]}', '{"full_name":"Former Employee"}',
     now(), now(), '', '', '', '')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.identities (
    id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
  ) VALUES
    (v_super_uid, v_super_uid, jsonb_build_object('sub', v_super_uid, 'email', 'superadmin@teamattend.local'), 'email', v_super_uid::TEXT, now(), now(), now()),
    (v_admin_uid, v_admin_uid, jsonb_build_object('sub', v_admin_uid, 'email', 'admin@teamattend.local'), 'email', v_admin_uid::TEXT, now(), now(), now()),
    (v_trainee_uid, v_trainee_uid, jsonb_build_object('sub', v_trainee_uid, 'email', 'trainee@teamattend.local'), 'email', v_trainee_uid::TEXT, now(), now(), now()),
    (v_perm_uid, v_perm_uid, jsonb_build_object('sub', v_perm_uid, 'email', 'permanent@teamattend.local'), 'email', v_perm_uid::TEXT, now(), now(), now()),
    (v_inactive_uid, v_inactive_uid, jsonb_build_object('sub', v_inactive_uid, 'email', 'inactive@teamattend.local'), 'email', v_inactive_uid::TEXT, now(), now(), now())
  ON CONFLICT DO NOTHING;

  -- 2. Profiles & roles
  INSERT INTO public.profiles (id, email, full_name) VALUES
    (v_super_uid, 'superadmin@teamattend.local', 'Meera Nair'),
    (v_admin_uid, 'admin@teamattend.local', 'Vikram Rao'),
    (v_trainee_uid, 'trainee@teamattend.local', 'Arun Kumar'),
    (v_perm_uid, 'permanent@teamattend.local', 'Priya Menon'),
    (v_inactive_uid, 'inactive@teamattend.local', 'Former Employee')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role, permissions) VALUES
    (v_super_uid, 'super_admin', ARRAY['policies']),
    (v_admin_uid, 'admin', ARRAY[]::TEXT[]),
    (v_trainee_uid, 'employee', ARRAY[]::TEXT[]),
    (v_perm_uid, 'employee', ARRAY[]::TEXT[]),
    (v_inactive_uid, 'employee', ARRAY[]::TEXT[])
  ON CONFLICT (user_id) DO NOTHING;

  -- 3. Default policy IDs
  SELECT id INTO v_trainee_policy_id FROM public.leave_policies WHERE slug = 'trainee-default';
  SELECT id INTO v_perm_policy_id FROM public.leave_policies WHERE slug = 'permanent-default';

  -- 4. Employee records
  INSERT INTO public.employees (
    profile_id, employee_code, employment_type, department, joining_date, account_status, assigned_policy_id
  ) VALUES
    (v_trainee_uid, 'TA-0001', 'Trainee', 'Engineering', DATE '2026-11-01', 'active', v_trainee_policy_id),
    (v_perm_uid, 'TA-0002', 'Permanent', 'Operations', DATE '2026-11-01', 'active', v_perm_policy_id),
    (v_inactive_uid, 'TA-0003', 'Trainee', 'Support', DATE '2026-11-01', 'inactive', v_trainee_policy_id)
  ON CONFLICT (profile_id) DO NOTHING;

  SELECT id INTO v_trainee_emp_id FROM public.employees WHERE profile_id = v_trainee_uid;
  SELECT id INTO v_perm_emp_id FROM public.employees WHERE profile_id = v_perm_uid;
  SELECT id INTO v_inactive_emp_id FROM public.employees WHERE profile_id = v_inactive_uid;

  INSERT INTO public.employee_leave_balances (employee_id, available_days, used_days) VALUES
    (v_trainee_emp_id, 0, 0),
    (v_perm_emp_id, 0, 0),
    (v_inactive_emp_id, 0, 0)
  ON CONFLICT (employee_id) DO NOTHING;

  INSERT INTO public.employee_policy_assignments (employee_id, policy_id, effective_from) VALUES
    (v_trainee_emp_id, v_trainee_policy_id, DATE '2026-11-01'),
    (v_perm_emp_id, v_perm_policy_id, DATE '2026-11-01')
  ON CONFLICT (employee_id, effective_from) DO NOTHING;

  -- Advance sequential employee code past TA-0003
  PERFORM setval('public.employee_code_seq', GREATEST(4, (SELECT last_value FROM public.employee_code_seq)), true);

  -- 5. Sample holiday in 2026
  INSERT INTO public.holidays (holiday_date, name, holiday_type, is_active) VALUES
    (DATE '2026-12-25', 'Christmas Day', 'public', true)
  ON CONFLICT (holiday_date) DO NOTHING;
END;
$$;
