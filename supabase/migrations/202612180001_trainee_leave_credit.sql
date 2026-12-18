-- TeamAttend: Anniversary-Based Trainee Leave Credit & Authoritative Balance RPC
-- Idempotent migration (safe to run more than once in Supabase SQL Editor).
-- IMPORTANT: Take a backup of `leave_requests`, `leave_request_days`,
-- `employee_leave_balances`, and `leave_policies` BEFORE running this migration.
-- Does NOT rewrite, cancel, or delete any existing leave requests or closed months.

-- ---------------------------------------------------------------------------
-- 1. Clamped Monthly Anniversary & Completed Months Helpers (Asia/Kolkata)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clamped_month_anniversary(
  p_joined DATE,
  p_months INT
)
RETURNS DATE
LANGUAGE plpgsql
IMMUTABLE   
SET search_path = public
AS $$
DECLARE
  v_join_day INT;
  v_target_month_first DATE;
  v_month_last_day INT;
BEGIN
  IF p_joined IS NULL OR p_months IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_months <= 0 THEN
    RETURN p_joined;
  END IF;

  v_join_day := EXTRACT(DAY FROM p_joined)::INT;
  v_target_month_first := (date_trunc('month', p_joined)::DATE + (p_months || ' months')::INTERVAL)::DATE;
  v_month_last_day := EXTRACT(DAY FROM (v_target_month_first + INTERVAL '1 month - 1 day')::DATE)::INT;

  RETURN (v_target_month_first + (LEAST(v_join_day, v_month_last_day) - 1))::DATE;
END;
$$;

REVOKE ALL ON FUNCTION public.clamped_month_anniversary(DATE, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clamped_month_anniversary(DATE, INT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.trainee_completed_months(
  p_joined DATE,
  p_today DATE DEFAULT NULL
)
RETURNS INT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_ref DATE := COALESCE(p_today, (now() AT TIME ZONE 'Asia/Kolkata')::DATE);
  v_months INT;
  v_next DATE;
BEGIN
  IF p_joined IS NULL OR p_joined > v_ref THEN
    RETURN 0;
  END IF;

  v_months := (EXTRACT(YEAR FROM v_ref)::INT - EXTRACT(YEAR FROM p_joined)::INT) * 12
            + (EXTRACT(MONTH FROM v_ref)::INT - EXTRACT(MONTH FROM p_joined)::INT);

  -- Adjust upward or downward using clamped monthly anniversary dates so e.g.
  -- 31 Jan -> 28 Feb completes month 1, while 21 Oct -> 20 Nov is 0 months.
  WHILE v_months > 0 AND public.clamped_month_anniversary(p_joined, v_months) > v_ref LOOP
    v_months := v_months - 1;
  END LOOP;

  LOOP
    v_next := public.clamped_month_anniversary(p_joined, v_months + 1);
    EXIT WHEN v_next > v_ref;
    v_months := v_months + 1;
  END LOOP;

  RETURN GREATEST(0, v_months);
END;
$$;

REVOKE ALL ON FUNCTION public.trainee_completed_months(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trainee_completed_months(DATE, DATE) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Single Source of Truth: get_employee_leave_balance(p_employee_id)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_employee_leave_balance(
  p_employee_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_is_admin BOOLEAN := public.is_admin();
  v_is_service BOOLEAN := (COALESCE(current_setting('role', true), '') = 'service_role');
  v_emp public.employees%ROWTYPE;
  v_today DATE := public.ist_today();
  v_cur_month TEXT := to_char(v_today, 'YYYY-MM');
  v_policy_id UUID;
  v_policy public.leave_policies%ROWTYPE;
  v_ver public.leave_policy_versions%ROWTYPE;
  v_is_trainee_policy BOOLEAN := false;
  v_completed INT := 0;
  v_earned NUMERIC(6,2) := 0;
  v_approved_used NUMERIC(6,2) := 0;
  v_pending_used NUMERIC(6,2) := 0;
  v_used NUMERIC(6,2) := 0;
  v_avail NUMERIC(6,2) := 0;
  v_next_credit DATE;
  v_days_to_next INT;
  v_ledger_avail NUMERIC(6,2) := 0;
  v_ledger_used NUMERIC(6,2) := 0;
  v_settings public.office_settings%ROWTYPE;
  v_month_iter DATE;
  v_month_key TEXT;
  v_month_end DATE;
  v_join_month TEXT;
  v_first_open_month TEXT;
  v_open_accrual NUMERIC(6,2) := 0;
BEGIN
  IF p_employee_id IS NULL THEN
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'Authentication required to inspect leave balance.'
        USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_emp
    FROM public.employees
    WHERE profile_id = v_actor;
  ELSE
    SELECT * INTO v_emp
    FROM public.employees
    WHERE id = p_employee_id;
    IF v_emp.id IS NOT NULL AND NOT v_is_service AND NOT v_is_admin AND v_emp.profile_id <> v_actor THEN
      RAISE EXCEPTION 'Employees can only read their own leave balance.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee record not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Resolve active policy as of today (matching policy resolution order across the app)
  SELECT a.policy_id INTO v_policy_id
  FROM public.employee_policy_assignments a
  WHERE a.employee_id = v_emp.id
    AND a.effective_from <= v_today
  ORDER BY a.effective_from DESC
  LIMIT 1;

  v_policy_id := COALESCE(v_policy_id, v_emp.assigned_policy_id);
  IF v_policy_id IS NULL THEN
    SELECT p.id INTO v_policy_id
    FROM public.leave_policies p
    WHERE p.employment_type = v_emp.employment_type
      AND p.status = 'active'
    ORDER BY p.created_at ASC
    LIMIT 1;
  END IF;

  IF v_policy_id IS NOT NULL THEN
    SELECT * INTO v_policy FROM public.leave_policies WHERE id = v_policy_id;
    SELECT * INTO v_ver
    FROM public.leave_policy_versions v
    WHERE v.policy_id = v_policy_id
      AND v.effective_from <= date_trunc('month', v_today)::DATE
    ORDER BY v.effective_from DESC, v.version_number DESC
    LIMIT 1;

    IF v_ver.id IS NULL THEN
      SELECT * INTO v_ver
      FROM public.leave_policy_versions v
      WHERE v.policy_id = v_policy_id
      ORDER BY v.effective_from ASC, v.version_number ASC
      LIMIT 1;
    END IF;
  END IF;

  v_is_trainee_policy := (
    v_policy.employment_type = 'Trainee'
    OR lower(COALESCE(v_policy.name, '')) LIKE '%trainee%'
    OR (v_policy.id IS NULL AND v_emp.employment_type = 'Trainee')
  );

  SELECT
    COALESCE(SUM(CASE WHEN lr.status = 'approved' THEN lr.total_days ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN lr.status = 'pending' THEN lr.total_days ELSE 0 END), 0)
  INTO v_approved_used, v_pending_used
  FROM public.leave_requests lr
  JOIN public.leave_types lt ON lt.id = lr.leave_type_id
  WHERE lr.employee_id = v_emp.id
    AND lr.status IN ('approved', 'pending')
    AND COALESCE(lt.counts_toward_balance, true);

  v_used := v_approved_used + v_pending_used;

  IF v_is_trainee_policy THEN
    v_completed := public.trainee_completed_months(v_emp.joining_date, v_today);
    v_earned := v_completed * COALESCE(v_ver.monthly_leave_credit, 1);
    v_avail := GREATEST(0, v_earned - v_used);
    v_next_credit := public.clamped_month_anniversary(v_emp.joining_date, v_completed + 1);
    v_days_to_next := GREATEST(0, v_next_credit - v_today);

    RETURN jsonb_build_object(
      'employeeId', v_emp.id,
      'isTraineePolicy', true,
      'policyId', v_policy.id,
      'policyName', COALESCE(v_policy.name, 'Trainee Default Policy'),
      'monthlyCredit', COALESCE(v_ver.monthly_leave_credit, 1),
      'joinedDate', v_emp.joining_date,
      'asOfDate', v_today,
      'completedMonths', v_completed,
      'earned', v_earned,
      'approvedUsed', v_approved_used,
      'pendingUsed', v_pending_used,
      'used', v_used,
      'available', v_avail,
      'nextCreditDate', v_next_credit,
      'daysUntilNextCredit', v_days_to_next
    );
  END IF;

  -- Non-trainee policy: preserve existing ledger + open-month accrual calculation
  SELECT COALESCE(available_days, 0), COALESCE(used_days, 0)
  INTO v_ledger_avail, v_ledger_used
  FROM public.employee_leave_balances
  WHERE employee_id = v_emp.id;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_join_month := to_char(v_emp.joining_date, 'YYYY-MM');
  IF COALESCE(v_settings.last_closed_month, '') <> '' THEN
    v_first_open_month := to_char(
      (to_date(v_settings.last_closed_month || '-01', 'YYYY-MM-DD') + INTERVAL '1 month')::DATE,
      'YYYY-MM'
    );
  ELSE
    v_first_open_month := v_join_month;
  END IF;

  IF v_first_open_month < v_join_month THEN
    v_first_open_month := v_join_month;
  END IF;

  IF v_first_open_month <= v_cur_month THEN
    v_month_iter := to_date(v_first_open_month || '-01', 'YYYY-MM-DD');
    WHILE to_char(v_month_iter, 'YYYY-MM') <= v_cur_month LOOP
      v_month_key := to_char(v_month_iter, 'YYYY-MM');
      v_month_end := (v_month_iter + INTERVAL '1 month - 1 day')::DATE;
      IF v_month_key = v_join_month AND COALESCE(v_settings.prorate_first_month, false) THEN
        v_open_accrual := v_open_accrual + floor(
          COALESCE(v_ver.monthly_leave_credit, 0)
          * (((v_month_end - v_emp.joining_date + 1)::NUMERIC) / EXTRACT(DAY FROM v_month_end)::NUMERIC)
          * 2.0
        ) / 2.0;
      ELSE
        v_open_accrual := v_open_accrual + COALESCE(v_ver.monthly_leave_credit, 0);
      END IF;
      v_month_iter := (v_month_iter + INTERVAL '1 month')::DATE;
    END LOOP;
  END IF;

  v_earned := GREATEST(0, COALESCE(v_ledger_avail, 0) + COALESCE(v_ledger_used, 0) + v_open_accrual);
  v_avail := GREATEST(0, COALESCE(v_ledger_avail, 0) + v_open_accrual - v_pending_used);

  RETURN jsonb_build_object(
    'employeeId', v_emp.id,
    'isTraineePolicy', false,
    'policyId', v_policy.id,
    'policyName', v_policy.name,
    'monthlyCredit', COALESCE(v_ver.monthly_leave_credit, 0),
    'joinedDate', v_emp.joining_date,
    'asOfDate', v_today,
    'completedMonths', NULL,
    'earned', v_earned,
    'approvedUsed', v_approved_used,
    'pendingUsed', v_pending_used,
    'used', v_used,
    'available', v_avail,
    'nextCreditDate', NULL,
    'daysUntilNextCredit', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_employee_leave_balance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_employee_leave_balance(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Enforce Trainee Available Balance Check inside submit_leave_request()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_leave_request(
  p_leave_type_id UUID,
  p_start_date DATE,
  p_end_date DATE,
  p_duration_mode public.leave_duration_mode,
  p_session public.leave_session DEFAULT NULL,
  p_reason TEXT DEFAULT '',
  p_target_employee_id UUID DEFAULT NULL,
  p_exclude_holidays BOOLEAN DEFAULT true
)
RETURNS public.leave_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees%ROWTYPE;
  v_leave_type public.leave_types%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_is_admin BOOLEAN := public.is_admin();
  v_end DATE;
  v_dates DATE[] := '{}';
  v_cur DATE;
  v_total NUMERIC(4,2) := 0;
  v_conflict DATE;
  v_req public.leave_requests;
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_bal JSONB;
  v_avail NUMERIC(6,2) := 0;
BEGIN
  IF p_target_employee_id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Employees cannot submit leave on behalf of another employee.';
    END IF;
    SELECT * INTO v_emp FROM public.employees WHERE id = p_target_employee_id FOR UPDATE;
  ELSE
    SELECT * INTO v_emp FROM public.employees WHERE profile_id = auth.uid() AND account_status = 'active' FOR UPDATE;
  END IF;

  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF NOT v_is_admin AND COALESCE(v_settings.employees_can_record_own_leave, true) = false THEN
    RAISE EXCEPTION 'Leave is managed by your administrator.';
  END IF;

  IF v_is_admin AND char_length(v_reason) < 10 THEN
    RAISE EXCEPTION 'Administrator entries require a reason of at least 10 characters.';
  END IF;

  SELECT * INTO v_leave_type FROM public.leave_types WHERE id = p_leave_type_id AND is_active = true;
  IF v_leave_type.id IS NULL THEN
    RAISE EXCEPTION 'Selected leave type is invalid or inactive.';
  END IF;

  IF p_duration_mode = 'half_day' AND NOT v_leave_type.allow_half_day THEN
    RAISE EXCEPTION 'Half-day leave is not enabled for this leave type.';
  END IF;

  v_end := CASE WHEN p_duration_mode = 'multiple_days' THEN COALESCE(p_end_date, p_start_date) ELSE p_start_date END;
  IF v_end < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after the start date.';
  END IF;

  IF (v_end - p_start_date + 1) > 31 THEN
    RAISE EXCEPTION 'One leave request can cover at most 31 calendar days (27 working days).';
  END IF;

  IF v_settings.last_closed_month <> '' AND to_char(p_start_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed.', to_char(p_start_date, 'YYYY-MM');
  END IF;

  v_cur := p_start_date;
  WHILE v_cur <= v_end LOOP
    IF EXTRACT(DOW FROM v_cur)::INT <> 0 AND (NOT p_exclude_holidays OR NOT public.is_holiday_date(v_cur)) THEN
      v_dates := array_append(v_dates, v_cur);
    END IF;
    v_cur := v_cur + 1;
  END LOOP;

  IF COALESCE(array_length(v_dates, 1), 0) = 0 THEN
    RAISE EXCEPTION 'No working days found in the selected range.';
  END IF;

  v_total := CASE
    WHEN p_duration_mode = 'half_day' THEN 0.5
    ELSE array_length(v_dates, 1)::NUMERIC(4,2)
  END;

  -- Lock leave_request_days to prevent duplicate/overlapping pending or approved leave
  SELECT d.leave_date INTO v_conflict
  FROM public.leave_request_days d
  WHERE d.employee_id = v_emp.id
    AND d.leave_date = ANY(v_dates)
  ORDER BY d.leave_date
  LIMIT 1;

  IF v_conflict IS NOT NULL THEN
    RAISE EXCEPTION 'Leave is already recorded or pending on %.', to_char(v_conflict, 'Mon DD, YYYY');
  END IF;

  -- Block requests on counted leave types that exceed the employee's available balance
  IF COALESCE(v_leave_type.counts_toward_balance, true) THEN
    v_bal := public.get_employee_leave_balance(v_emp.id);
    IF COALESCE((v_bal->>'isTraineePolicy')::BOOLEAN, false) THEN
      v_avail := COALESCE((v_bal->>'available')::NUMERIC, 0);
      IF v_total > v_avail THEN
        RAISE EXCEPTION 'Insufficient leave balance: % day(s) available, % day(s) requested.',
          trim(trailing '.' from trim(trailing '0' from v_avail::TEXT)),
          trim(trailing '.' from trim(trailing '0' from v_total::TEXT));
      END IF;
    END IF;
  END IF;

  INSERT INTO public.leave_requests (
    employee_id, leave_type_id, start_date, end_date,
    duration_mode, session, total_days, reason, status, created_by
  ) VALUES (
    v_emp.id, p_leave_type_id, v_dates[1], v_dates[array_length(v_dates, 1)],
    p_duration_mode, p_session, v_total, v_reason, 'pending', auth.uid()
  )
  RETURNING * INTO v_req;

  FOREACH v_cur IN ARRAY v_dates LOOP
    INSERT INTO public.leave_request_days (leave_request_id, employee_id, leave_date, portion)
    VALUES (v_req.id, v_emp.id, v_cur, CASE WHEN p_duration_mode = 'half_day' THEN 0.5 ELSE 1.0 END);
  END LOOP;

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
  VALUES (
    'leave.submit',
    auth.uid(),
    v_emp.id,
    jsonb_build_object('leaveRequestId', v_req.id, 'dates', v_dates, 'totalDays', v_total, 'status', 'pending'),
    NULLIF(v_reason, '')
  );

  RETURN v_req;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_leave_request(
  UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, TEXT, UUID, BOOLEAN
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_leave_request(
  UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, TEXT, UUID, BOOLEAN
) TO authenticated;

NOTIFY pgrst, 'reload schema';
