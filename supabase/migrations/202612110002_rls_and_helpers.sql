-- TeamAttend RLS Helper Functions & Row-Level Security Policies (Phase 2 & 3)
-- No permissive USING (true) policies on sensitive tables; privilege checks are always evaluated server-side.

-- ---------------------------------------------------------------------------
-- Security-definer authorization helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_employee_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id
  FROM public.employees e
  WHERE e.profile_id = auth.uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_employee()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.employees e
    WHERE e.profile_id = auth.uid()
      AND e.account_status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles r
    LEFT JOIN public.employees e ON e.profile_id = r.user_id
    WHERE r.user_id = auth.uid()
      AND r.role IN ('admin', 'super_admin')
      AND (e.id IS NULL OR e.account_status = 'active')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles r
    LEFT JOIN public.employees e ON e.profile_id = r.user_id
    WHERE r.user_id = auth.uid()
      AND r.role = 'super_admin'
      AND (e.id IS NULL OR e.account_status = 'active')
  );
$$;

CREATE OR REPLACE FUNCTION public.has_permission(perm TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_super_admin()
    OR EXISTS (
      SELECT 1
      FROM public.user_roles r
      LEFT JOIN public.employees e ON e.profile_id = r.user_id
      WHERE r.user_id = auth.uid()
        AND r.role = 'admin'
        AND (e.id IS NULL OR e.account_status = 'active')
        AND perm = ANY(r.permissions)
    );
$$;

CREATE OR REPLACE FUNCTION public.current_auth_email()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT COALESCE(
    NULLIF(lower(trim(auth.jwt() ->> 'email')), ''),
    (SELECT lower(trim(u.email)) FROM auth.users u WHERE u.id = auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION public.guard_profile_immutable_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Profile ID cannot be modified.';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'Only an administrator can change your email address.';
    END IF;
    IF NEW.legacy_firebase_uid IS DISTINCT FROM OLD.legacy_firebase_uid THEN
      RAISE EXCEPTION 'Legacy migration identifier cannot be modified.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_profiles_guard_immutable
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_immutable_columns();

-- ---------------------------------------------------------------------------
-- Enable Row-Level Security on ALL exposed tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registration_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_policy_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_policy_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_request_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_leave_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
CREATE POLICY profiles_select ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_admin());

CREATE POLICY profiles_insert ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY profiles_update ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid() OR public.is_admin())
  WITH CHECK (
    public.is_admin()
    OR (
      id = auth.uid()
      AND email = public.current_auth_email()
    )
  );

CREATE POLICY profiles_delete ON public.profiles
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- user_roles (authoritative RBAC; editable only by super_admin)
-- ---------------------------------------------------------------------------
CREATE POLICY user_roles_select ON public.user_roles
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

CREATE POLICY user_roles_insert ON public.user_roles
  FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());

CREATE POLICY user_roles_update ON public.user_roles
  FOR UPDATE TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin() AND user_id <> auth.uid());

CREATE POLICY user_roles_delete ON public.user_roles
  FOR DELETE TO authenticated
  USING (public.is_super_admin() AND user_id <> auth.uid());

-- ---------------------------------------------------------------------------
-- registration_requests
-- ---------------------------------------------------------------------------
CREATE POLICY reg_requests_select ON public.registration_requests
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

CREATE POLICY reg_requests_insert ON public.registration_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'pending'
    AND lower(trim(email)) = public.current_auth_email()
  );

CREATE POLICY reg_requests_update ON public.registration_requests
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY reg_requests_delete ON public.registration_requests
  FOR DELETE TO authenticated
  USING (public.is_super_admin());

-- ---------------------------------------------------------------------------
-- employees
-- ---------------------------------------------------------------------------
CREATE POLICY employees_select ON public.employees
  FOR SELECT TO authenticated
  USING ((profile_id = auth.uid() AND account_status = 'active') OR public.is_admin());

CREATE POLICY employees_insert ON public.employees
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY employees_update ON public.employees
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (
    public.is_super_admin()
    OR (
      public.is_admin()
      AND NOT EXISTS (
        SELECT 1 FROM public.user_roles r
        WHERE r.user_id = employees.profile_id
          AND r.role IN ('admin', 'super_admin')
      )
    )
  );

CREATE POLICY employees_delete ON public.employees
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- employee_policy_assignments
-- ---------------------------------------------------------------------------
CREATE POLICY policy_assignments_select ON public.employee_policy_assignments
  FOR SELECT TO authenticated
  USING ((employee_id = public.current_employee_id() AND public.is_active_employee()) OR public.is_admin());

CREATE POLICY policy_assignments_insert ON public.employee_policy_assignments
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY policy_assignments_update ON public.employee_policy_assignments
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY policy_assignments_delete ON public.employee_policy_assignments
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- office_settings & holidays & leave_types
-- ---------------------------------------------------------------------------
CREATE POLICY office_settings_select ON public.office_settings
  FOR SELECT TO authenticated
  USING (public.is_active_employee() OR public.is_admin());

CREATE POLICY office_settings_insert ON public.office_settings
  FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());

CREATE POLICY office_settings_update ON public.office_settings
  FOR UPDATE TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

CREATE POLICY office_settings_delete ON public.office_settings
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY holidays_select ON public.holidays
  FOR SELECT TO authenticated
  USING (public.is_active_employee() OR public.is_admin());

CREATE POLICY holidays_insert ON public.holidays
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY holidays_update ON public.holidays
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY holidays_delete ON public.holidays
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY leave_types_select ON public.leave_types
  FOR SELECT TO authenticated
  USING (public.is_active_employee() OR public.is_admin());

CREATE POLICY leave_types_insert ON public.leave_types
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY leave_types_update ON public.leave_types
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY leave_types_delete ON public.leave_types
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- leave_policies & leave_policy_versions (immutable versions)
-- ---------------------------------------------------------------------------
CREATE POLICY leave_policies_select ON public.leave_policies
  FOR SELECT TO authenticated
  USING (public.is_active_employee() OR public.is_admin());

CREATE POLICY leave_policies_insert ON public.leave_policies
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('policies'));

CREATE POLICY leave_policies_update ON public.leave_policies
  FOR UPDATE TO authenticated
  USING (public.has_permission('policies'))
  WITH CHECK (public.has_permission('policies'));

CREATE POLICY leave_policies_delete ON public.leave_policies
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY leave_policy_versions_select ON public.leave_policy_versions
  FOR SELECT TO authenticated
  USING (public.is_active_employee() OR public.is_admin());

CREATE POLICY leave_policy_versions_insert ON public.leave_policy_versions
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('policies'));

CREATE POLICY leave_policy_versions_update ON public.leave_policy_versions
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY leave_policy_versions_delete ON public.leave_policy_versions
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- attendance & attendance_corrections (all client mutations via SECURITY DEFINER RPCs)
-- ---------------------------------------------------------------------------
CREATE POLICY attendance_select ON public.attendance
  FOR SELECT TO authenticated
  USING ((employee_id = public.current_employee_id() AND public.is_active_employee()) OR public.is_admin());

CREATE POLICY attendance_insert ON public.attendance
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY attendance_update ON public.attendance
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY attendance_delete ON public.attendance
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY attendance_corrections_select ON public.attendance_corrections
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.attendance a
      WHERE a.id = attendance_id
        AND a.employee_id = public.current_employee_id()
        AND public.is_active_employee()
    )
  );

CREATE POLICY attendance_corrections_insert ON public.attendance_corrections
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY attendance_corrections_update ON public.attendance_corrections
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY attendance_corrections_delete ON public.attendance_corrections
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- leave_requests & leave_request_days & balances & ledger & summaries (mutated via RPCs)
-- ---------------------------------------------------------------------------
CREATE POLICY leave_requests_select ON public.leave_requests
  FOR SELECT TO authenticated
  USING ((employee_id = public.current_employee_id() AND public.is_active_employee()) OR public.is_admin());

CREATE POLICY leave_requests_insert ON public.leave_requests
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY leave_requests_update ON public.leave_requests
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY leave_requests_delete ON public.leave_requests
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY leave_request_days_select ON public.leave_request_days
  FOR SELECT TO authenticated
  USING ((employee_id = public.current_employee_id() AND public.is_active_employee()) OR public.is_admin());

CREATE POLICY leave_request_days_insert ON public.leave_request_days
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY leave_request_days_update ON public.leave_request_days
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY leave_request_days_delete ON public.leave_request_days
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY employee_leave_balances_select ON public.employee_leave_balances
  FOR SELECT TO authenticated
  USING ((employee_id = public.current_employee_id() AND public.is_active_employee()) OR public.is_admin());

CREATE POLICY employee_leave_balances_insert ON public.employee_leave_balances
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY employee_leave_balances_update ON public.employee_leave_balances
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY employee_leave_balances_delete ON public.employee_leave_balances
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY leave_transactions_select ON public.leave_transactions
  FOR SELECT TO authenticated
  USING ((employee_id = public.current_employee_id() AND public.is_active_employee()) OR public.is_admin());

CREATE POLICY leave_transactions_insert ON public.leave_transactions
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY leave_transactions_update ON public.leave_transactions
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY leave_transactions_delete ON public.leave_transactions
  FOR DELETE TO authenticated
  USING (false);

CREATE POLICY monthly_summaries_select ON public.monthly_summaries
  FOR SELECT TO authenticated
  USING ((employee_id = public.current_employee_id() AND public.is_active_employee()) OR public.is_admin());

CREATE POLICY monthly_summaries_insert ON public.monthly_summaries
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY monthly_summaries_update ON public.monthly_summaries
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY monthly_summaries_delete ON public.monthly_summaries
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- audit_logs (readable only by super_admin; append-only via server-side functions)
-- ---------------------------------------------------------------------------
CREATE POLICY audit_logs_select ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

CREATE POLICY audit_logs_insert ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY audit_logs_update ON public.audit_logs
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY audit_logs_delete ON public.audit_logs
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- Function execution privilege hardening
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.current_employee_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_employee() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.has_permission(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_auth_email() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.guard_profile_immutable_columns() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.current_employee_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_employee() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_permission(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_auth_email() TO authenticated, service_role;
