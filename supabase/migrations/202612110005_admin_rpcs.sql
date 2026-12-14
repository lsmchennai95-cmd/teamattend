-- TeamAttend Audited Admin RPCs (Phase 2/4 completion)
-- Keeps audit_logs strictly append-only inside SECURITY DEFINER server functions.

-- ---------------------------------------------------------------------------
-- Employee updates & status toggles
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_employee_profile(
  p_employee_id UUID,
  p_full_name TEXT,
  p_employment_type public.employment_type,
  p_joining_date DATE,
  p_department TEXT DEFAULT ''
)
RETURNS public.employees
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees;
  v_role public.app_role;
  v_before JSONB;
  v_after JSONB;
  v_name TEXT := trim(regexp_replace(COALESCE(p_full_name, ''), '\s+', ' ', 'g'));
  v_dept TEXT := trim(COALESCE(p_department, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can update employee profiles.';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'Employee name must be 2–100 characters.';
  END IF;

  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id FOR UPDATE;
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee not found.';
  END IF;

  SELECT role INTO v_role FROM public.user_roles WHERE user_id = v_emp.profile_id;
  IF v_role IS DISTINCT FROM 'employee' THEN
    RAISE EXCEPTION 'Administrator profiles are managed by Super Admin role tooling.';
  END IF;

  SELECT jsonb_build_object(
    'name', p.full_name,
    'employmentType', v_emp.employment_type,
    'joiningDate', v_emp.joining_date,
    'department', v_emp.department
  )
  INTO v_before
  FROM public.profiles p
  WHERE p.id = v_emp.profile_id;

  UPDATE public.profiles SET full_name = v_name WHERE id = v_emp.profile_id;

  UPDATE public.employees
  SET employment_type = p_employment_type,
      joining_date = p_joining_date,
      department = v_dept,
      updated_by = auth.uid()
  WHERE id = v_emp.id
  RETURNING * INTO v_emp;

  v_after := jsonb_build_object(
    'name', v_name,
    'employmentType', v_emp.employment_type,
    'joiningDate', v_emp.joining_date,
    'department', v_emp.department
  );

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
  VALUES ('employee.update', auth.uid(), v_emp.id, v_before, v_after);

  RETURN v_emp;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_employee_account_status(
  p_employee_id UUID,
  p_status public.account_status
)
RETURNS public.employees
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees;
  v_role public.app_role;
  v_prev public.account_status;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can activate or deactivate employees.';
  END IF;

  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id FOR UPDATE;
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee not found.';
  END IF;

  SELECT role INTO v_role FROM public.user_roles WHERE user_id = v_emp.profile_id;
  IF v_role IS DISTINCT FROM 'employee' THEN
    RAISE EXCEPTION 'Administrator accounts cannot be deactivated here.';
  END IF;

  v_prev := v_emp.account_status;
  IF v_prev = p_status THEN
    RETURN v_emp;
  END IF;

  UPDATE public.employees
  SET account_status = p_status,
      updated_by = auth.uid()
  WHERE id = v_emp.id
  RETURNING * INTO v_emp;

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
  VALUES (
    CASE WHEN p_status = 'active' THEN 'employee.activate' ELSE 'employee.deactivate' END,
    auth.uid(),
    v_emp.id,
    jsonb_build_object('accountStatus', v_prev),
    jsonb_build_object('accountStatus', p_status)
  );

  RETURN v_emp;
END;
$$;

-- ---------------------------------------------------------------------------
-- Leave Types (Admin managed)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_leave_type(
  p_id UUID DEFAULT NULL,
  p_code TEXT DEFAULT '',
  p_name TEXT DEFAULT '',
  p_description TEXT DEFAULT '',
  p_counts_toward_balance BOOLEAN DEFAULT true,
  p_allow_half_day BOOLEAN DEFAULT true,
  p_is_active BOOLEAN DEFAULT true
)
RETURNS public.leave_types
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code TEXT := lower(trim(regexp_replace(COALESCE(p_code, ''), '[^a-zA-Z0-9_-]+', '-', 'g')));
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_desc TEXT := trim(COALESCE(p_description, ''));
  v_before public.leave_types;
  v_row public.leave_types;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can manage leave types.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'Leave type name must be 1–80 characters.';
  END IF;

  IF p_id IS NULL THEN
    IF v_code !~ '^[a-z0-9_-]{2,40}$' THEN
      RAISE EXCEPTION 'Code must be 2–40 lowercase letters, digits, hyphens, or underscores.';
    END IF;

    INSERT INTO public.leave_types (
      code, name, description, counts_toward_balance, allow_half_day, is_active, created_by
    ) VALUES (
      v_code, v_name, v_desc, p_counts_toward_balance, p_allow_half_day, p_is_active, auth.uid()
    )
    RETURNING * INTO v_row;

    INSERT INTO public.audit_logs (action, actor_user_id, after_data)
    VALUES ('leave_type.create', auth.uid(), to_jsonb(v_row));
  ELSE
    SELECT * INTO v_before FROM public.leave_types WHERE id = p_id FOR UPDATE;
    IF v_before.id IS NULL THEN
      RAISE EXCEPTION 'Leave type not found.';
    END IF;

    UPDATE public.leave_types
    SET name = v_name,
        description = v_desc,
        counts_toward_balance = p_counts_toward_balance,
        allow_half_day = p_allow_half_day,
        is_active = p_is_active
    WHERE id = p_id
    RETURNING * INTO v_row;

    INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
    VALUES ('leave_type.update', auth.uid(), to_jsonb(v_before), to_jsonb(v_row));
  END IF;

  RETURN v_row;
END;
$$;

-- ---------------------------------------------------------------------------
-- Office Settings & Holidays
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_office_settings(
  p_schedule JSONB,
  p_half_day_max_hours NUMERIC,
  p_break_deduct_after_hours NUMERIC,
  p_employees_can_record_own_leave BOOLEAN,
  p_prorate_first_month BOOLEAN
)
RETURNS public.office_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.office_settings;
  v_row public.office_settings;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can update office settings.';
  END IF;

  IF COALESCE((p_schedule->'0'->>'working')::BOOLEAN, true) <> false THEN
    RAISE EXCEPTION 'Sunday must remain a non-working weekly holiday.';
  END IF;

  SELECT * INTO v_before FROM public.office_settings WHERE id = 'active' FOR UPDATE;

  UPDATE public.office_settings
  SET schedule = p_schedule,
      half_day_max_hours = p_half_day_max_hours,
      break_deduct_after_hours = p_break_deduct_after_hours,
      employees_can_record_own_leave = p_employees_can_record_own_leave,
      prorate_first_month = p_prorate_first_month,
      updated_by = auth.uid(),
      updated_at = now()
  WHERE id = 'active'
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES ('settings.update', auth.uid(), to_jsonb(v_before), to_jsonb(v_row));

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_holiday(
  p_date DATE,
  p_name TEXT,
  p_active BOOLEAN DEFAULT true,
  p_holiday_type TEXT DEFAULT 'public'
)
RETURNS public.holidays
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_before public.holidays;
  v_row public.holidays;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can manage holidays.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'Holiday name must be 1–80 characters.';
  END IF;

  SELECT * INTO v_before FROM public.holidays WHERE holiday_date = p_date FOR UPDATE;

  INSERT INTO public.holidays (holiday_date, name, holiday_type, is_active, updated_by)
  VALUES (p_date, v_name, COALESCE(NULLIF(trim(p_holiday_type), ''), 'public'), p_active, auth.uid())
  ON CONFLICT (holiday_date) DO UPDATE
    SET name = EXCLUDED.name,
        holiday_type = EXCLUDED.holiday_type,
        is_active = EXCLUDED.is_active,
        updated_by = auth.uid()
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    'holiday.save',
    auth.uid(),
    CASE WHEN v_before.id IS NULL THEN NULL ELSE to_jsonb(v_before) END,
    to_jsonb(v_row)
  );

  RETURN v_row;
END;
$$;

-- ---------------------------------------------------------------------------
-- Leave Policies, Versions & Employee Policy Assignment
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_leave_policy(
  p_name TEXT,
  p_employment_type public.employment_type,
  p_monthly_leave_credit NUMERIC,
  p_allowed_late_count INT,
  p_late_deduction NUMERIC,
  p_carry_forward_enabled BOOLEAN,
  p_maximum_carry_forward NUMERIC,
  p_exclude_holidays_from_leave BOOLEAN,
  p_effective_from DATE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_slug TEXT;
  v_policy_id UUID;
  v_settings public.office_settings;
BEGIN
  IF NOT public.has_permission('policies') THEN
    RAISE EXCEPTION 'Policy management permission is required.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'Policy name must be 1–100 characters.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF v_settings.last_closed_month <> '' AND to_char(p_effective_from, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Effective date cannot be in closed month %.', v_settings.last_closed_month;
  END IF;

  v_slug := trim(both '-' FROM regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
  v_slug := left(COALESCE(NULLIF(v_slug, ''), 'policy'), 36) || '-' || substr(gen_random_uuid()::TEXT, 1, 6);

  INSERT INTO public.leave_policies (slug, name, employment_type, status, created_by)
  VALUES (v_slug, v_name, p_employment_type, 'active', auth.uid())
  RETURNING id INTO v_policy_id;

  INSERT INTO public.leave_policy_versions (
    policy_id, version_number, monthly_leave_credit, allowed_late_count,
    late_deduction, carry_forward_enabled, maximum_carry_forward,
    exclude_holidays_from_leave, effective_from, created_by
  ) VALUES (
    v_policy_id, 1, p_monthly_leave_credit, p_allowed_late_count,
    p_late_deduction, p_carry_forward_enabled, p_maximum_carry_forward,
    p_exclude_holidays_from_leave, p_effective_from, auth.uid()
  );

  INSERT INTO public.audit_logs (action, actor_user_id, after_data)
  VALUES (
    'policy.create',
    auth.uid(),
    jsonb_build_object('policyId', v_policy_id, 'name', v_name, 'employmentType', p_employment_type, 'version', 'v1')
  );

  RETURN v_policy_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_leave_policy_version(
  p_policy_id UUID,
  p_monthly_leave_credit NUMERIC,
  p_allowed_late_count INT,
  p_late_deduction NUMERIC,
  p_carry_forward_enabled BOOLEAN,
  p_maximum_carry_forward NUMERIC,
  p_exclude_holidays_from_leave BOOLEAN,
  p_effective_from DATE
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_policy public.leave_policies;
  v_next_ver INT;
  v_prev public.leave_policy_versions;
  v_settings public.office_settings;
BEGIN
  IF NOT public.has_permission('policies') THEN
    RAISE EXCEPTION 'Policy management permission is required.';
  END IF;

  SELECT * INTO v_policy FROM public.leave_policies WHERE id = p_policy_id FOR UPDATE;
  IF v_policy.id IS NULL THEN
    RAISE EXCEPTION 'Leave policy not found.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF v_settings.last_closed_month <> '' AND to_char(p_effective_from, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Effective date cannot be in closed month %.', v_settings.last_closed_month;
  END IF;

  SELECT * INTO v_prev
  FROM public.leave_policy_versions
  WHERE policy_id = p_policy_id
  ORDER BY version_number DESC
  LIMIT 1;

  v_next_ver := COALESCE(v_prev.version_number, 0) + 1;

  INSERT INTO public.leave_policy_versions (
    policy_id, version_number, monthly_leave_credit, allowed_late_count,
    late_deduction, carry_forward_enabled, maximum_carry_forward,
    exclude_holidays_from_leave, effective_from, created_by
  ) VALUES (
    p_policy_id, v_next_ver, p_monthly_leave_credit, p_allowed_late_count,
    p_late_deduction, p_carry_forward_enabled, p_maximum_carry_forward,
    p_exclude_holidays_from_leave, p_effective_from, auth.uid()
  );

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    'policy.version',
    auth.uid(),
    to_jsonb(v_prev),
    jsonb_build_object(
      'policyId', p_policy_id,
      'versionNumber', v_next_ver,
      'monthlyLeaveCredit', p_monthly_leave_credit,
      'allowedLateCount', p_allowed_late_count,
      'lateDeduction', p_late_deduction,
      'effectiveFrom', p_effective_from
    )
  );

  RETURN v_next_ver;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_leave_policy_status(
  p_policy_id UUID,
  p_status public.policy_status
)
RETURNS public.leave_policies
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.leave_policies;
  v_row public.leave_policies;
BEGIN
  IF NOT public.has_permission('policies') THEN
    RAISE EXCEPTION 'Policy management permission is required.';
  END IF;

  SELECT * INTO v_before FROM public.leave_policies WHERE id = p_policy_id FOR UPDATE;
  IF v_before.id IS NULL THEN
    RAISE EXCEPTION 'Leave policy not found.';
  END IF;

  UPDATE public.leave_policies SET status = p_status WHERE id = p_policy_id RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    CASE WHEN p_status = 'active' THEN 'policy.activate' ELSE 'policy.deactivate' END,
    auth.uid(),
    jsonb_build_object('policyId', p_policy_id, 'status', v_before.status),
    jsonb_build_object('policyId', p_policy_id, 'status', p_status)
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_employee_policy(
  p_employee_id UUID,
  p_policy_id UUID,
  p_effective_from DATE
)
RETURNS public.employee_policy_assignments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees;
  v_settings public.office_settings;
  v_row public.employee_policy_assignments;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can assign leave policies.';
  END IF;

  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id FOR UPDATE;
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee not found.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF v_settings.last_closed_month <> '' AND to_char(p_effective_from, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Effective date cannot be in closed month %.', v_settings.last_closed_month;
  END IF;

  INSERT INTO public.employee_policy_assignments (employee_id, policy_id, effective_from, assigned_by)
  VALUES (p_employee_id, p_policy_id, p_effective_from, auth.uid())
  ON CONFLICT (employee_id, effective_from) DO UPDATE
    SET policy_id = EXCLUDED.policy_id,
        assigned_by = auth.uid()
  RETURNING * INTO v_row;

  UPDATE public.employees
  SET assigned_policy_id = p_policy_id, updated_by = auth.uid()
  WHERE id = p_employee_id;

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
  VALUES (
    'policy.assign',
    auth.uid(),
    p_employee_id,
    jsonb_build_object('policyId', p_policy_id, 'effectiveFrom', p_effective_from)
  );

  RETURN v_row;
END;
$$;

-- ---------------------------------------------------------------------------
-- Supabase Realtime publication (idempotent)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t TEXT;
  tables TEXT[] := ARRAY[
    'profiles',
    'user_roles',
    'registration_requests',
    'leave_types',
    'leave_policies',
    'leave_policy_versions',
    'employees',
    'employee_policy_assignments',
    'office_settings',
    'holidays',
    'attendance',
    'attendance_corrections',
    'leave_requests',
    'leave_request_days',
    'employee_leave_balances',
    'leave_transactions',
    'monthly_summaries',
    'audit_logs'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY tables LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Admin RPC execution privilege hardening
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.next_employee_code() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_employee_profile(UUID, TEXT, public.employment_type, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_employee_account_status(UUID, public.account_status) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_leave_type(UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_office_settings(JSONB, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_holiday(DATE, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_leave_policy(TEXT, public.employment_type, NUMERIC, INT, NUMERIC, BOOLEAN, NUMERIC, BOOLEAN, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.add_leave_policy_version(UUID, NUMERIC, INT, NUMERIC, BOOLEAN, NUMERIC, BOOLEAN, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_leave_policy_status(UUID, public.policy_status) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assign_employee_policy(UUID, UUID, DATE) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.next_employee_code() TO service_role;
GRANT EXECUTE ON FUNCTION public.update_employee_profile(UUID, TEXT, public.employment_type, DATE, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_employee_account_status(UUID, public.account_status) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_leave_type(UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_office_settings(JSONB, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_holiday(DATE, TEXT, BOOLEAN, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leave_policy(TEXT, public.employment_type, NUMERIC, INT, NUMERIC, BOOLEAN, NUMERIC, BOOLEAN, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_leave_policy_version(UUID, NUMERIC, INT, NUMERIC, BOOLEAN, NUMERIC, BOOLEAN, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_leave_policy_status(UUID, public.policy_status) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assign_employee_policy(UUID, UUID, DATE) TO authenticated, service_role;
