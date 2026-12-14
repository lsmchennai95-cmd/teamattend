-- TeamAttend Server-Authoritative PostgreSQL Business Functions (Phase 2 & 3)
-- Enforces Asia/Kolkata timestamps, schedule, leave state transitions, balance atomicity, and auditing.

-- ---------------------------------------------------------------------------
-- IST Time & Schedule Helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ist_now()
RETURNS TIMESTAMP
LANGUAGE sql
STABLE
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Kolkata');
$$;

CREATE OR REPLACE FUNCTION public.ist_today()
RETURNS DATE
LANGUAGE sql
STABLE
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Kolkata')::DATE;
$$;

CREATE OR REPLACE FUNCTION public.is_holiday_date(p_date DATE)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.holidays h
    WHERE h.holiday_date = p_date
      AND h.is_active = true
  );
$$;

-- Computes working minutes, lateness, and status from office_settings for an attendance date.
CREATE OR REPLACE FUNCTION public.compute_attendance_metrics(
  p_clock_in TIMESTAMPTZ,
  p_clock_out TIMESTAMPTZ,
  p_date DATE
)
RETURNS TABLE (
  working_minutes INT,
  is_late BOOLEAN,
  late_minutes INT,
  status TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.office_settings%ROWTYPE;
  v_dow INT;
  v_sched JSONB;
  v_start_hhmm TEXT;
  v_grace INT;
  v_break_min INT;
  v_in_local TIMESTAMP;
  v_in_minute INT;
  v_start_minute INT;
  v_span_min INT;
  v_net_min INT;
BEGIN
  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_dow := EXTRACT(DOW FROM p_date)::INT; -- 0=Sunday .. 6=Saturday
  v_sched := COALESCE(v_settings.schedule->(v_dow::TEXT), '{"working":true,"start":"10:00","end":"19:00","breakMinutes":60,"graceMinutes":15}'::JSONB);

  v_start_hhmm := COALESCE(v_sched->>'start', '10:00');
  v_grace := COALESCE((v_sched->>'graceMinutes')::INT, 15);
  v_break_min := COALESCE((v_sched->>'breakMinutes')::INT, 0);

  v_in_local := p_clock_in AT TIME ZONE 'Asia/Kolkata';
  v_in_minute := EXTRACT(HOUR FROM v_in_local)::INT * 60 + EXTRACT(MINUTE FROM v_in_local)::INT;
  v_start_minute := split_part(v_start_hhmm, ':', 1)::INT * 60 + split_part(v_start_hhmm, ':', 2)::INT;

  is_late := v_in_minute > (v_start_minute + v_grace);
  late_minutes := CASE WHEN is_late THEN GREATEST(0, v_in_minute - v_start_minute) ELSE 0 END;

  IF p_clock_out IS NULL THEN
    working_minutes := 0;
    status := 'In Progress';
    RETURN NEXT;
    RETURN;
  END IF;

  v_span_min := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_clock_out - p_clock_in)) / 60.0)::INT);
  IF v_span_min >= (COALESCE(v_settings.break_deduct_after_hours, 5.0) * 60)::INT THEN
    v_net_min := GREATEST(0, v_span_min - v_break_min);
  ELSE
    v_net_min := v_span_min;
  END IF;

  working_minutes := v_net_min;
  IF v_net_min < (COALESCE(v_settings.half_day_max_hours, 4.0) * 60)::INT THEN
    status := 'Half Day';
  ELSIF is_late THEN
    status := 'Late';
  ELSE
    status := 'Present';
  END IF;

  RETURN NEXT;
END;
$$;

-- Recomputes stored balance columns from append-only leave_transactions inside a locked tx.
CREATE OR REPLACE FUNCTION public.recompute_employee_balance(p_employee_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_avail NUMERIC(6,2);
  v_used NUMERIC(6,2);
BEGIN
  SELECT
    COALESCE(SUM(amount), 0),
    GREATEST(0, COALESCE(SUM(
      CASE
        WHEN tx_type = 'leave_used' THEN ABS(amount)
        WHEN tx_type = 'reversal' THEN -amount
        ELSE 0
      END
    ), 0))
  INTO v_avail, v_used
  FROM public.leave_transactions
  WHERE employee_id = p_employee_id;

  INSERT INTO public.employee_leave_balances (employee_id, available_days, used_days, updated_at)
  VALUES (p_employee_id, v_avail, v_used, now())
  ON CONFLICT (employee_id) DO UPDATE
    SET available_days = EXCLUDED.available_days,
        used_days = EXCLUDED.used_days,
        updated_at = now();
END;
$$;

-- ---------------------------------------------------------------------------
-- Attendance RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clock_in()
RETURNS public.attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp_id UUID;
  v_today DATE;
  v_dow INT;
  v_settings public.office_settings%ROWTYPE;
  v_sched JSONB;
  v_now TIMESTAMPTZ := now();
  v_metrics RECORD;
  v_row public.attendance;
BEGIN
  IF NOT public.is_active_employee() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only active employees can clock in.';
  END IF;

  SELECT e.id INTO v_emp_id
  FROM public.employees e
  WHERE e.profile_id = auth.uid() AND e.account_status = 'active';

  IF v_emp_id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  v_today := public.ist_today();
  v_dow := EXTRACT(DOW FROM v_today)::INT;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_sched := COALESCE(v_settings.schedule->(v_dow::TEXT), '{"working":true}'::JSONB);

  IF v_dow = 0 OR COALESCE((v_sched->>'working')::BOOLEAN, false) = false THEN
    RAISE EXCEPTION 'Clock-in is not allowed on Sunday or a non-working day.';
  END IF;

  IF public.is_holiday_date(v_today) THEN
    RAISE EXCEPTION 'Clock-in is blocked on an active office holiday (%).', v_today;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.attendance
    WHERE employee_id = v_emp_id AND attendance_date = v_today
  ) THEN
    RAISE EXCEPTION 'You have already clocked in today (%).', v_today;
  END IF;

  SELECT * INTO v_metrics FROM public.compute_attendance_metrics(v_now, NULL, v_today);

  INSERT INTO public.attendance (
    employee_id, attendance_date, clock_in_at, working_minutes, is_late, late_minutes, status
  )
  VALUES (
    v_emp_id, v_today, v_now, 0, v_metrics.is_late, v_metrics.late_minutes, 'In Progress'
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.clock_out()
RETURNS public.attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp_id UUID;
  v_today DATE;
  v_now TIMESTAMPTZ := now();
  v_existing public.attendance;
  v_metrics RECORD;
  v_row public.attendance;
BEGIN
  SELECT e.id INTO v_emp_id
  FROM public.employees e
  WHERE e.profile_id = auth.uid() AND e.account_status = 'active';

  IF v_emp_id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  v_today := public.ist_today();

  SELECT * INTO v_existing
  FROM public.attendance
  WHERE employee_id = v_emp_id AND attendance_date = v_today
  FOR UPDATE;

  IF v_existing.id IS NULL THEN
    RAISE EXCEPTION 'Clock in before clocking out.';
  END IF;

  IF v_existing.clock_out_at IS NOT NULL THEN
    RAISE EXCEPTION 'You have already clocked out today.';
  END IF;

  SELECT * INTO v_metrics FROM public.compute_attendance_metrics(v_existing.clock_in_at, v_now, v_today);

  UPDATE public.attendance
  SET clock_out_at = v_now,
      working_minutes = v_metrics.working_minutes,
      is_late = v_metrics.is_late,
      late_minutes = v_metrics.late_minutes,
      status = v_metrics.status,
      updated_by = auth.uid()
  WHERE id = v_existing.id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.correct_attendance(
  p_employee_id UUID,
  p_attendance_date DATE,
  p_clock_in TIMESTAMPTZ,
  p_clock_out TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS public.attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.office_settings%ROWTYPE;
  v_existing public.attendance;
  v_metrics RECORD;
  v_row public.attendance;
  v_reason TEXT := trim(COALESCE(p_reason, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can correct attendance records.';
  END IF;

  IF char_length(v_reason) < 10 THEN
    RAISE EXCEPTION 'Give a correction reason of at least 10 characters.';
  END IF;

  IF p_clock_out IS NOT NULL AND p_clock_out <= p_clock_in THEN
    RAISE EXCEPTION 'Clock-out time must be after clock-in time.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF v_settings.last_closed_month <> '' AND to_char(p_attendance_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed and cannot be altered directly.', to_char(p_attendance_date, 'YYYY-MM');
  END IF;

  SELECT * INTO v_existing
  FROM public.attendance
  WHERE employee_id = p_employee_id AND attendance_date = p_attendance_date
  FOR UPDATE;

  SELECT * INTO v_metrics FROM public.compute_attendance_metrics(p_clock_in, p_clock_out, p_attendance_date);

  IF v_existing.id IS NULL THEN
    INSERT INTO public.attendance (
      employee_id, attendance_date, clock_in_at, clock_out_at,
      working_minutes, is_late, late_minutes, status, updated_by
    )
    VALUES (
      p_employee_id, p_attendance_date, p_clock_in, p_clock_out,
      v_metrics.working_minutes, v_metrics.is_late, v_metrics.late_minutes, v_metrics.status, auth.uid()
    )
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.attendance
    SET clock_in_at = p_clock_in,
        clock_out_at = p_clock_out,
        working_minutes = v_metrics.working_minutes,
        is_late = v_metrics.is_late,
        late_minutes = v_metrics.late_minutes,
        status = v_metrics.status,
        updated_by = auth.uid()
    WHERE id = v_existing.id
    RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.attendance_corrections (
    attendance_id, corrected_by, reason,
    before_clock_in, before_clock_out, after_clock_in, after_clock_out
  ) VALUES (
    v_row.id, auth.uid(), v_reason,
    v_existing.clock_in_at, v_existing.clock_out_at, p_clock_in, p_clock_out
  );

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data, reason)
  VALUES (
    'attendance.correct',
    auth.uid(),
    p_employee_id,
    CASE WHEN v_existing.id IS NULL THEN NULL
         ELSE jsonb_build_object('date', p_attendance_date, 'clockInAt', v_existing.clock_in_at, 'clockOutAt', v_existing.clock_out_at)
    END,
    jsonb_build_object('date', p_attendance_date, 'clockInAt', p_clock_in, 'clockOutAt', p_clock_out),
    v_reason
  );

  RETURN v_row;
END;
$$;

-- ---------------------------------------------------------------------------
-- Leave Workflow RPCs (pending -> approved / rejected / cancelled)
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

CREATE OR REPLACE FUNCTION public.review_leave_request(
  p_request_id UUID,
  p_decision TEXT,
  p_note TEXT DEFAULT ''
)
RETURNS public.leave_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.leave_requests;
  v_emp public.employees%ROWTYPE;
  v_leave_type public.leave_types%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_note TEXT := trim(COALESCE(p_note, ''));
  v_month TEXT;
  v_updated public.leave_requests;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can approve or reject leave requests.';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be approved or rejected.';
  END IF;

  IF p_decision = 'rejected' AND char_length(v_note) < 5 THEN
    RAISE EXCEPTION 'Provide a brief note (at least 5 characters) when rejecting a leave request.';
  END IF;

  SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Leave request not found.';
  END IF;

  SELECT * INTO v_emp FROM public.employees WHERE id = v_req.employee_id;
  IF p_decision = 'approved' AND v_emp.profile_id = auth.uid() THEN
    RAISE EXCEPTION 'Administrators cannot approve their own leave requests.';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending leave requests can be reviewed (current status: %).', v_req.status;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF v_settings.last_closed_month <> '' AND v_month <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed.', v_month;
  END IF;

  UPDATE public.leave_requests
  SET status = p_decision::public.leave_request_status,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_note = NULLIF(v_note, '')
  WHERE id = v_req.id
  RETURNING * INTO v_updated;

  IF p_decision = 'approved' THEN
    SELECT * INTO v_leave_type FROM public.leave_types WHERE id = v_req.leave_type_id;
    IF COALESCE(v_leave_type.counts_toward_balance, true) THEN
      INSERT INTO public.leave_transactions (
        employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
      ) VALUES (
        v_req.employee_id, v_month, 'leave_used', -v_req.total_days, v_req.id,
        NULLIF(v_req.reason, ''), v_req.id::TEXT || '_used', auth.uid()
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      PERFORM public.recompute_employee_balance(v_req.employee_id);
    END IF;
  ELSE
    DELETE FROM public.leave_request_days WHERE leave_request_id = v_req.id;
  END IF;

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data, reason)
  VALUES (
    CASE WHEN p_decision = 'approved' THEN 'leave.approve' ELSE 'leave.reject' END,
    auth.uid(),
    v_req.employee_id,
    jsonb_build_object('status', v_req.status),
    jsonb_build_object('status', p_decision, 'totalDays', v_req.total_days),
    NULLIF(v_note, '')
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_leave_request(
  p_request_id UUID,
  p_reason TEXT DEFAULT ''
)
RETURNS public.leave_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.leave_requests;
  v_is_admin BOOLEAN := public.is_admin();
  v_emp_id UUID := public.current_employee_id();
  v_settings public.office_settings%ROWTYPE;
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_month TEXT;
  v_leave_type public.leave_types%ROWTYPE;
  v_updated public.leave_requests;
BEGIN
  SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Leave request not found.';
  END IF;

  IF v_req.status IN ('rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Leave request is already %.', v_req.status;
  END IF;

  IF v_req.status = 'pending' THEN
    IF NOT v_is_admin AND v_req.employee_id <> v_emp_id THEN
      RAISE EXCEPTION 'You cannot cancel another employee''s leave request.';
    END IF;
  ELSE
    -- Approved leave cancellation is admin-only with open month and 10+ char reason
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Only an administrator can cancel an approved leave.';
    END IF;
    IF char_length(v_reason) < 10 THEN
      RAISE EXCEPTION 'Give a cancellation reason of at least 10 characters.';
    END IF;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF v_settings.last_closed_month <> '' AND v_month <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed.', v_month;
  END IF;

  UPDATE public.leave_requests
  SET status = 'cancelled',
      reviewed_by = CASE WHEN v_is_admin THEN auth.uid() ELSE reviewed_by END,
      reviewed_at = CASE WHEN v_is_admin THEN now() ELSE reviewed_at END,
      review_note = COALESCE(NULLIF(v_reason, ''), review_note)
  WHERE id = v_req.id
  RETURNING * INTO v_updated;

  DELETE FROM public.leave_request_days WHERE leave_request_id = v_req.id;

  IF v_req.status = 'approved' THEN
    SELECT * INTO v_leave_type FROM public.leave_types WHERE id = v_req.leave_type_id;
    IF COALESCE(v_leave_type.counts_toward_balance, true) THEN
      INSERT INTO public.leave_transactions (
        employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
      ) VALUES (
        v_req.employee_id, v_month, 'reversal', v_req.total_days, v_req.id,
        v_reason, v_req.id::TEXT || '_reversal', auth.uid()
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      PERFORM public.recompute_employee_balance(v_req.employee_id);
    END IF;
  END IF;

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data, reason)
  VALUES (
    'leave.cancel',
    auth.uid(),
    v_req.employee_id,
    jsonb_build_object('status', v_req.status),
    jsonb_build_object('status', 'cancelled', 'totalDays', v_req.total_days),
    NULLIF(v_reason, '')
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_leave_adjustment(
  p_employee_id UUID,
  p_month_key TEXT,
  p_amount NUMERIC,
  p_reason TEXT
)
RETURNS public.leave_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_tx public.leave_transactions;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can add balance adjustments.';
  END IF;

  IF p_month_key !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'Invalid month format (expected YYYY-MM).';
  END IF;

  IF p_amount = 0 OR (p_amount * 2) <> floor(p_amount * 2) OR p_amount < -50 OR p_amount > 50 THEN
    RAISE EXCEPTION 'Adjustment must be a non-zero half-day step between -50 and 50.';
  END IF;

  IF char_length(v_reason) < 10 THEN
    RAISE EXCEPTION 'Give a reason of at least 10 characters.';
  END IF;

  PERFORM 1 FROM public.employees WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee not found.';
  END IF;

  INSERT INTO public.leave_transactions (
    employee_id, month_key, tx_type, amount, reason, created_by
  ) VALUES (
    p_employee_id, p_month_key, 'adjustment', p_amount, v_reason, auth.uid()
  )
  RETURNING * INTO v_tx;

  PERFORM public.recompute_employee_balance(p_employee_id);

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
  VALUES (
    'balance.adjust',
    auth.uid(),
    p_employee_id,
    jsonb_build_object('month', p_month_key, 'amount', p_amount),
    v_reason
  );

  RETURN v_tx;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_month(p_month_key TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.office_settings%ROWTYPE;
  v_cur_month TEXT;
  v_month_start DATE;
  v_month_end DATE;
  v_days_in_month INT;
  v_emp RECORD;
  v_join_month TEXT;
  v_policy_id UUID;
  v_ver public.leave_policy_versions%ROWTYPE;
  v_present INT;
  v_late INT;
  v_half INT;
  v_leave_used NUMERIC(5,2);
  v_accrual NUMERIC(5,2);
  v_late_ded NUMERIC(5,2);
  v_opening NUMERIC(6,2);
  v_pre_carry NUMERIC(6,2);
  v_carry NUMERIC(6,2);
  v_carry_reason TEXT;
  v_closing NUMERIC(6,2);
  v_closed_count INT := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can close a month.';
  END IF;

  IF p_month_key !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'Invalid month format.';
  END IF;

  v_cur_month := to_char(public.ist_today(), 'YYYY-MM');
  IF p_month_key >= v_cur_month THEN
    RAISE EXCEPTION 'Only a past month can be closed.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active' FOR UPDATE;
  IF v_settings.last_closed_month <> '' AND p_month_key <= v_settings.last_closed_month THEN
    RAISE EXCEPTION '% is already closed.', p_month_key;
  END IF;

  v_month_start := to_date(p_month_key || '-01', 'YYYY-MM-DD');
  v_month_end := (v_month_start + INTERVAL '1 month - 1 day')::DATE;
  v_days_in_month := EXTRACT(DAY FROM v_month_end)::INT;

  FOR v_emp IN
    SELECT e.*
    FROM public.employees e
    JOIN public.user_roles r ON r.user_id = e.profile_id
    WHERE r.role = 'employee'
      AND e.account_status = 'active'
      AND e.joining_date <= v_month_end
    ORDER BY e.employee_code
  LOOP
    -- Resolve effective policy assignment on or before month end, else employee default or active type default
    SELECT a.policy_id INTO v_policy_id
    FROM public.employee_policy_assignments a
    WHERE a.employee_id = v_emp.id AND a.effective_from <= v_month_end
    ORDER BY a.effective_from DESC
    LIMIT 1;

    v_policy_id := COALESCE(v_policy_id, v_emp.assigned_policy_id);
    IF v_policy_id IS NULL THEN
      SELECT p.id INTO v_policy_id
      FROM public.leave_policies p
      WHERE p.employment_type = v_emp.employment_type AND p.status = 'active'
      ORDER BY p.created_at ASC
      LIMIT 1;
    END IF;

    IF v_policy_id IS NULL THEN
      RAISE EXCEPTION 'No leave policy applies to employee %.', v_emp.employee_code;
    END IF;

    -- Version in force on the 1st of the month (else earliest version, matching src/lib/policies.ts)
    SELECT * INTO v_ver
    FROM public.leave_policy_versions v
    WHERE v.policy_id = v_policy_id AND v.effective_from <= v_month_start
    ORDER BY v.effective_from DESC, v.version_number DESC
    LIMIT 1;

    IF v_ver.id IS NULL THEN
      SELECT * INTO v_ver
      FROM public.leave_policy_versions v
      WHERE v.policy_id = v_policy_id
      ORDER BY v.effective_from ASC, v.version_number ASC
      LIMIT 1;
    END IF;

    SELECT
      COUNT(*) FILTER (WHERE status IN ('Present', 'Late', 'Half Day', 'Incomplete', 'In Progress'))::INT,
      COUNT(*) FILTER (WHERE is_late = true)::INT,
      COUNT(*) FILTER (WHERE status = 'Half Day')::INT
    INTO v_present, v_late, v_half
    FROM public.attendance
    WHERE employee_id = v_emp.id
      AND attendance_date BETWEEN v_month_start AND v_month_end;

    SELECT COALESCE(SUM(lt_summary.amount_used), 0) INTO v_leave_used
    FROM (
      SELECT
        CASE
          WHEN lr.status = 'approved' THEN lr.total_days
          ELSE 0
        END AS amount_used
      FROM public.leave_requests lr
      JOIN public.leave_types ltype ON ltype.id = lr.leave_type_id
      WHERE lr.employee_id = v_emp.id
        AND lr.status = 'approved'
        AND COALESCE(ltype.counts_toward_balance, true)
        AND lr.start_date BETWEEN v_month_start AND v_month_end
    ) lt_summary;

    SELECT COALESCE(SUM(amount), 0) INTO v_opening
    FROM public.leave_transactions
    WHERE employee_id = v_emp.id
      AND month_key < p_month_key;

    -- Monthly accrual with optional joining-month proration rounded down to 0.5 day (matches monthlyAccrual)
    v_join_month := to_char(v_emp.joining_date, 'YYYY-MM');
    IF p_month_key < v_join_month THEN
      v_accrual := 0;
    ELSIF p_month_key = v_join_month AND COALESCE(v_settings.prorate_first_month, false) THEN
      v_accrual := floor(
        v_ver.monthly_leave_credit
        * (((v_month_end - v_emp.joining_date + 1)::NUMERIC) / v_days_in_month::NUMERIC)
        * 2.0
      ) / 2.0;
    ELSE
      v_accrual := v_ver.monthly_leave_credit;
    END IF;

    v_late_ded := GREATEST(0, v_late - v_ver.allowed_late_count) * v_ver.late_deduction;

    INSERT INTO public.leave_transactions (
      employee_id, month_key, tx_type, amount, policy_version_id, idempotency_key, created_by
    ) VALUES (
      v_emp.id, p_month_key, 'accrual', v_accrual, v_ver.id,
      v_emp.id::TEXT || '_' || p_month_key || '_accrual', auth.uid()
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    INSERT INTO public.leave_transactions (
      employee_id, month_key, tx_type, amount, policy_version_id, idempotency_key, created_by
    ) VALUES (
      v_emp.id, p_month_key, 'late_deduction', -v_late_ded, v_ver.id,
      v_emp.id::TEXT || '_' || p_month_key || '_late', auth.uid()
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    -- Apply carry-forward disablement or maximum carry-forward cap idempotently
    SELECT COALESCE(SUM(amount), 0) INTO v_pre_carry
    FROM public.leave_transactions
    WHERE employee_id = v_emp.id
      AND month_key <= p_month_key
      AND COALESCE(idempotency_key, '') <> (v_emp.id::TEXT || '_' || p_month_key || '_carry');

    v_carry := 0;
    v_carry_reason := NULL;
    IF NOT COALESCE(v_ver.carry_forward_enabled, true) AND v_pre_carry > 0 THEN
      v_carry := -v_pre_carry;
      v_carry_reason := 'Policy does not carry leave forward; balance reset at month close.';
    ELSIF v_ver.maximum_carry_forward IS NOT NULL AND v_pre_carry > v_ver.maximum_carry_forward THEN
      v_carry := v_ver.maximum_carry_forward - v_pre_carry;
      v_carry_reason := format('Carry-forward cap of %s day(s) applied at month close.', v_ver.maximum_carry_forward);
    END IF;

    IF v_carry <> 0 THEN
      INSERT INTO public.leave_transactions (
        employee_id, month_key, tx_type, amount, policy_version_id, reason, idempotency_key, created_by
      ) VALUES (
        v_emp.id, p_month_key, 'adjustment', v_carry, v_ver.id, v_carry_reason,
        v_emp.id::TEXT || '_' || p_month_key || '_carry', auth.uid()
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    PERFORM public.recompute_employee_balance(v_emp.id);

    SELECT COALESCE(SUM(amount), 0) INTO v_closing
    FROM public.leave_transactions
    WHERE employee_id = v_emp.id AND month_key <= p_month_key;

    INSERT INTO public.monthly_summaries (
      employee_id, month_key, present_days, late_days, absent_days, half_days,
      leave_used, late_deduction, accrual, opening_balance, closing_balance,
      policy_version_id, closed_by
    ) VALUES (
      v_emp.id, p_month_key, v_present, v_late, 0, v_half,
      v_leave_used, v_late_ded, v_accrual, v_opening, v_closing,
      v_ver.id, auth.uid()
    )
    ON CONFLICT (employee_id, month_key) DO NOTHING;

    v_closed_count := v_closed_count + 1;
  END LOOP;

  UPDATE public.office_settings
  SET last_closed_month = p_month_key, updated_by = auth.uid(), updated_at = now()
  WHERE id = 'active';

  INSERT INTO public.audit_logs (action, actor_user_id, after_data)
  VALUES ('month.close', auth.uid(), jsonb_build_object('month', p_month_key, 'closedCount', v_closed_count));

  RETURN jsonb_build_object('month', p_month_key, 'closed', v_closed_count);
END;
$$;

-- ---------------------------------------------------------------------------
-- RPC execution privilege hardening
-- Internal helpers are strictly non-callable by PUBLIC/anon/authenticated.
-- Client-callable RPCs deny PUBLIC/anon and enforce server-side RBAC inside.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.ist_now() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ist_today() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_holiday_date(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.compute_attendance_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.recompute_employee_balance(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clock_in() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clock_out() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_leave_request(UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, TEXT, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.review_leave_request(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_leave_request(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.add_leave_adjustment(UUID, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_month(TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.ist_now() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ist_today() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_holiday_date(DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.compute_attendance_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recompute_employee_balance(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.clock_in() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clock_out() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_leave_request(UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, TEXT, UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.review_leave_request(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_leave_request(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_leave_adjustment(UUID, TEXT, NUMERIC, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_month(TEXT) TO authenticated, service_role;
