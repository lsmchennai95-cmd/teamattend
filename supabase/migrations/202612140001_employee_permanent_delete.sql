-- TeamAttend Permanent Employee Deletion & Foreign-Key Purge Policy
-- Backward-compatible migration: allows actor attribution columns to be cleared when an employee
-- profile is permanently purged, and executes all personal-record cleanup atomically.

ALTER TABLE public.attendance_corrections
  ALTER COLUMN corrected_by DROP NOT NULL;

ALTER TABLE public.monthly_summaries
  ALTER COLUMN closed_by DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.admin_purge_employee_data(
  p_target_user_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees;
  v_role public.app_role;
  v_other_active_super_admins INTEGER;
BEGIN
  IF p_target_user_id IS NULL OR p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID and actor user ID are required.';
  END IF;

  IF p_target_user_id = p_actor_user_id THEN
    RAISE EXCEPTION 'You cannot permanently delete your own account.';
  END IF;

  SELECT role INTO v_role FROM public.user_roles WHERE user_id = p_target_user_id FOR UPDATE;
  SELECT * INTO v_emp FROM public.employees WHERE profile_id = p_target_user_id FOR UPDATE;

  IF v_role = 'super_admin' THEN
    SELECT COUNT(*)
    INTO v_other_active_super_admins
    FROM public.user_roles ur
    LEFT JOIN public.employees e ON e.profile_id = ur.user_id
    WHERE ur.role = 'super_admin'
      AND ur.user_id <> p_target_user_id
      AND (e.id IS NULL OR e.account_status = 'active');

    IF v_other_active_super_admins < 1 THEN
      RAISE EXCEPTION 'Cannot delete the last active Super Admin.';
    END IF;
  END IF;

  IF v_emp.id IS NOT NULL THEN
    -- 1. Hard-delete all employee-owned personal attendance, leave, balance, and summary records
    DELETE FROM public.leave_transactions WHERE employee_id = v_emp.id;
    DELETE FROM public.leave_request_days WHERE employee_id = v_emp.id;
    DELETE FROM public.leave_requests WHERE employee_id = v_emp.id;
    DELETE FROM public.employee_leave_balances WHERE employee_id = v_emp.id;
    DELETE FROM public.employee_policy_assignments WHERE employee_id = v_emp.id;
    DELETE FROM public.attendance_corrections
      WHERE attendance_id IN (SELECT id FROM public.attendance WHERE employee_id = v_emp.id);
    DELETE FROM public.attendance WHERE employee_id = v_emp.id;
    DELETE FROM public.monthly_summaries WHERE employee_id = v_emp.id;

    -- 2. Decouple and redact PII from historical audit logs referencing this employee
    UPDATE public.audit_logs
    SET target_employee_id = NULL,
        before_data = CASE
          WHEN before_data IS NULL THEN NULL
          ELSE before_data - 'email' - 'full_name' - 'name'
        END,
        after_data = CASE
          WHEN after_data IS NULL THEN NULL
          ELSE after_data - 'email' - 'full_name' - 'name'
        END
    WHERE target_employee_id = v_emp.id;
  END IF;

  -- 3. Clear attribution foreign keys referencing this user across shared/surviving tables
  UPDATE public.user_roles SET granted_by = NULL WHERE granted_by = p_target_user_id;
  UPDATE public.registration_requests SET reviewed_by = NULL WHERE reviewed_by = p_target_user_id;
  UPDATE public.leave_types SET created_by = NULL WHERE created_by = p_target_user_id;
  UPDATE public.leave_policies SET created_by = NULL WHERE created_by = p_target_user_id;
  UPDATE public.leave_policy_versions SET created_by = NULL WHERE created_by = p_target_user_id;
  UPDATE public.employees SET created_by = NULL WHERE created_by = p_target_user_id;
  UPDATE public.employees SET updated_by = NULL WHERE updated_by = p_target_user_id;
  UPDATE public.employee_policy_assignments SET assigned_by = NULL WHERE assigned_by = p_target_user_id;
  UPDATE public.office_settings SET updated_by = NULL WHERE updated_by = p_target_user_id;
  UPDATE public.holidays SET updated_by = NULL WHERE updated_by = p_target_user_id;
  UPDATE public.attendance SET updated_by = NULL WHERE updated_by = p_target_user_id;
  UPDATE public.attendance_corrections SET corrected_by = NULL WHERE corrected_by = p_target_user_id;
  UPDATE public.leave_requests SET reviewed_by = NULL WHERE reviewed_by = p_target_user_id;
  UPDATE public.leave_requests SET created_by = NULL WHERE created_by = p_target_user_id;
  UPDATE public.leave_transactions SET created_by = NULL WHERE created_by = p_target_user_id;
  UPDATE public.monthly_summaries SET closed_by = NULL WHERE closed_by = p_target_user_id;
  UPDATE public.audit_logs SET actor_user_id = NULL WHERE actor_user_id = p_target_user_id;

  -- 4. Remove identity & profile rows
  DELETE FROM public.registration_requests WHERE user_id = p_target_user_id;
  DELETE FROM public.user_roles WHERE user_id = p_target_user_id;
  IF v_emp.id IS NOT NULL THEN
    DELETE FROM public.employees WHERE id = v_emp.id;
  END IF;
  DELETE FROM public.profiles WHERE id = p_target_user_id;

  -- 5. Append minimal non-PII security audit record
  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, reason, after_data)
  VALUES (
    'employee.delete_permanent',
    p_actor_user_id,
    NULL,
    'Permanent employee deletion executed by Super Admin',
    jsonb_build_object(
      'deletedUserId', p_target_user_id,
      'employeeCode', COALESCE(v_emp.employee_code, ''),
      'policy', 'hard_delete_personal_records'
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'deletedUserId', p_target_user_id,
    'employeeCode', COALESCE(v_emp.employee_code, '')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_purge_employee_data(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_purge_employee_data(UUID, UUID) TO service_role;
