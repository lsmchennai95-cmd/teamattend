-- TeamAttend: Leave Day Check-in Lock & Start-Date Cancel Enforcement (Functions Only)
-- Idempotent migration for production execution in Supabase SQL Editor.
-- Preserves all existing leave_requests, leave_request_days, attendance, and balance rows.

-- ---------------------------------------------------------------------------
-- 1. clock_in(p_custom_time): block check-in when today (IST) has an active full-day leave
--    Half-day leave and cancelled leave do NOT block check-in.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clock_in(p_custom_time TIMESTAMPTZ DEFAULT NULL)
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
  v_candidate TIMESTAMPTZ;
  v_clock_in TIMESTAMPTZ := v_now;
  v_edited BOOLEAN := false;
  v_original TIMESTAMPTZ := NULL;
  v_metrics RECORD;
  v_row public.attendance;
BEGIN
  IF NOT public.is_active_employee() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only active employees can clock in.';
  END IF;

  -- Lock employee row first (matches submit_leave_request / cancel_leave_request lock order)
  -- so concurrent check-in and leave mutations serialize safely without race conditions.
  SELECT e.id INTO v_emp_id
  FROM public.employees e
  WHERE e.profile_id = auth.uid() AND e.account_status = 'active'
  FOR UPDATE;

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

  -- Reject check-in if employee has an active full-day leave on today's IST date.
  IF EXISTS (
    SELECT 1
    FROM public.leave_request_days lrd
    JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
    WHERE lrd.employee_id = v_emp_id
      AND lrd.leave_date = v_today
      AND lr.status = 'approved'
      AND lr.duration_mode <> 'half_day'
      AND COALESCE(lrd.portion, 1.0) >= 1.0
  ) THEN
    RAISE EXCEPTION 'You are on leave today. Cancel your leave to check in.'
      USING ERRCODE = 'P0001',
            DETAIL = 'LEAVE_DAY_CHECKIN_BLOCKED';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.attendance
    WHERE employee_id = v_emp_id AND attendance_date = v_today
  ) THEN
    RAISE EXCEPTION 'You have already clocked in today (%).', v_today;
  END IF;

  IF p_custom_time IS NOT NULL THEN
    IF (p_custom_time AT TIME ZONE 'Asia/Kolkata')::DATE <> v_today THEN
      RAISE EXCEPTION 'Check-in time must be on today''s IST date (%).', v_today;
    END IF;

    -- Allow a 1-minute server/client clock tolerance; anything further ahead is rejected.
    IF p_custom_time > (v_now + INTERVAL '1 minute') THEN
      RAISE EXCEPTION 'Time can''t be in the future.';
    END IF;

    v_candidate := LEAST(p_custom_time, v_now);

    -- Mark as edited only when the picked time differs from server time by more than 1 minute.
    IF ABS(EXTRACT(EPOCH FROM (v_now - v_candidate))) > 60 THEN
      v_clock_in := v_candidate;
      v_edited := true;
      v_original := v_now;
    END IF;
  END IF;

  -- Compute lateness using final check-in time against active office shift & grace minutes.
  SELECT * INTO v_metrics FROM public.compute_attendance_metrics(v_clock_in, NULL, v_today);

  INSERT INTO public.attendance (
    employee_id, attendance_date, clock_in_at, working_minutes, is_late, late_minutes, status,
    check_in_edited, check_in_original
  )
  VALUES (
    v_emp_id, v_today, v_clock_in, 0, v_metrics.is_late, v_metrics.late_minutes, 'In Progress',
    v_edited, v_original
  )
  RETURNING * INTO v_row;

  IF v_edited THEN
    INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data, reason)
    VALUES (
      'attendance.check_in_time_edited',
      auth.uid(),
      v_emp_id,
      jsonb_build_object('date', v_today, 'originalClockInAt', v_original),
      jsonb_build_object('date', v_today, 'clockInAt', v_clock_in, 'isLate', v_metrics.is_late),
      'Employee edited check-in time at confirmation'
    );
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.clock_in(TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clock_in(TIMESTAMPTZ) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. submit_leave_request(...): reject full-day leave when any date already has a check-in
--    Half-day leave stays allowed; past-date rules remain untouched.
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
  ALLOW_BACKDATE_DAYS CONSTANT INT := 0;
  v_today DATE := public.ist_today();
  v_min_employee_date DATE := v_today - ALLOW_BACKDATE_DAYS;
  v_emp public.employees%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_leave_type public.leave_types%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_is_admin BOOLEAN := public.is_admin();
  v_end DATE;
  v_dates DATE[] := '{}';
  v_cur DATE;
  v_total NUMERIC(4,2) := 0;
  v_conflict DATE;
  v_checked_in_date DATE;
  v_req public.leave_requests;
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_bal JSONB;
  v_avail NUMERIC(6,2) := 0;
  v_remaining NUMERIC(6,2) := 0;
  v_day_portion NUMERIC(3,2);
  v_day_is_lop BOOLEAN;
  v_paid_days NUMERIC(4,2) := 0;
  v_lop_days NUMERIC(4,2) := 0;
  v_month TEXT;
  v_emp_name TEXT;
  v_type_label TEXT;
  v_dates_label TEXT;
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

  IF NOT v_is_admin AND p_start_date < v_min_employee_date THEN
    RAISE EXCEPTION 'Leave can only be applied from today (% IST) onward.',
      to_char(v_min_employee_date, 'Mon DD, YYYY');
  END IF;

  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'Leave reason must be at most 300 characters.';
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

  -- Exclude Sundays and active approved holidays (no sandwich Sunday rule).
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

  v_day_portion := CASE WHEN p_duration_mode = 'half_day' THEN 0.5 ELSE 1.0 END;
  v_total := CASE
    WHEN p_duration_mode = 'half_day' THEN 0.5
    ELSE array_length(v_dates, 1)::NUMERIC(4,2)
  END;

  -- Reject full-day leave if the employee has already checked in on any of the requested dates.
  IF p_duration_mode <> 'half_day' THEN
    SELECT a.attendance_date INTO v_checked_in_date
    FROM public.attendance a
    WHERE a.employee_id = v_emp.id
      AND a.attendance_date = ANY(v_dates)
      AND a.clock_in_at IS NOT NULL
    ORDER BY a.attendance_date
    LIMIT 1;

    IF v_checked_in_date IS NOT NULL THEN
      RAISE EXCEPTION 'You have already checked in on this date.'
        USING ERRCODE = 'P0001',
              DETAIL = 'CHECKIN_ALREADY_RECORDED';
    END IF;
  END IF;

  -- Reject duplicate or overlapping leave dates.
  SELECT d.leave_date INTO v_conflict
  FROM public.leave_request_days d
  WHERE d.employee_id = v_emp.id
    AND d.leave_date = ANY(v_dates)
  ORDER BY d.leave_date
  LIMIT 1;

  IF v_conflict IS NOT NULL THEN
    RAISE EXCEPTION 'Leave is already recorded on %.', to_char(v_conflict, 'Mon DD, YYYY');
  END IF;

  -- Compute available balance under the FOR UPDATE employee lock so concurrent submits cannot overspend.
  IF COALESCE(v_leave_type.counts_toward_balance, true) THEN
    v_bal := public.get_employee_leave_balance(v_emp.id);
    v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));
  ELSE
    v_avail := 0;
  END IF;
  v_remaining := v_avail;

  -- Insert request directly with status = 'approved' (UI labels it "Applied").
  INSERT INTO public.leave_requests (
    employee_id, leave_type_id, start_date, end_date,
    duration_mode, session, total_days, reason, status,
    reviewed_by, reviewed_at, created_by
  ) VALUES (
    v_emp.id, p_leave_type_id, v_dates[1], v_dates[array_length(v_dates, 1)],
    p_duration_mode, p_session, v_total, v_reason, 'approved',
    auth.uid(), now(), auth.uid()
  )
  RETURNING * INTO v_req;

  -- Allocate days chronologically: paid first (`is_lop = false`), overflow becomes LOP (`is_lop = true`).
  FOREACH v_cur IN ARRAY v_dates LOOP
    IF COALESCE(v_leave_type.counts_toward_balance, true) AND v_remaining >= v_day_portion THEN
      v_day_is_lop := false;
      v_remaining := v_remaining - v_day_portion;
      v_paid_days := v_paid_days + v_day_portion;
    ELSE
      v_day_is_lop := true;
      v_lop_days := v_lop_days + v_day_portion;
    END IF;

    INSERT INTO public.leave_request_days (leave_request_id, employee_id, leave_date, portion, is_lop)
    VALUES (v_req.id, v_emp.id, v_cur, v_day_portion, v_day_is_lop);
  END LOOP;

  UPDATE public.leave_requests
  SET paid_days = v_paid_days,
      lop_days = v_lop_days
  WHERE id = v_req.id
  RETURNING * INTO v_req;

  -- Debit only non-LOP paid days from leave_transactions at submit time.
  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF COALESCE(v_leave_type.counts_toward_balance, true) AND v_paid_days > 0 THEN
    INSERT INTO public.leave_transactions (
      employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
    ) VALUES (
      v_emp.id, v_month, 'leave_used', -v_paid_days, v_req.id,
      'Applied leave', v_req.id::TEXT || '_used', auth.uid()
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    PERFORM public.recompute_employee_balance(v_emp.id);
  END IF;

  -- In-app notification for Super Admin & HR/Admin.
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_emp.profile_id;
  v_emp_name := COALESCE(NULLIF(trim(v_profile.full_name), ''), v_emp.employee_code, 'Employee');
  v_type_label := COALESCE(NULLIF(trim(regexp_replace(lower(v_leave_type.name), '\s+leave$', '', 'i')), ''), 'paid');
  v_dates_label := CASE
    WHEN v_req.start_date = v_req.end_date THEN to_char(v_req.start_date, 'DD Mon YYYY')
    ELSE to_char(v_req.start_date, 'DD Mon YYYY') || ' - ' || to_char(v_req.end_date, 'DD Mon YYYY')
  END;

  PERFORM public.notify_leave_admins(
    'leave_applied',
    v_emp_name || ' applied ' || v_type_label || ' leave',
    v_emp_name || ' applied ' || v_type_label || ' leave on ' || v_dates_label,
    v_req.id,
    v_emp.id
  );

  -- Audit log records action and IDs/counts only (no full reason text or personal text).
  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
  VALUES (
    'leave.submit',
    auth.uid(),
    v_emp.id,
    jsonb_build_object(
      'leaveRequestId', v_req.id,
      'leaveTypeId', v_req.leave_type_id,
      'totalDays', v_total,
      'paidDays', v_paid_days,
      'lopDays', v_lop_days,
      'status', 'approved'
    )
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

-- ---------------------------------------------------------------------------
-- 3. cancel_leave_request(p_request_id, p_reason): enforce LEAVE_CANCEL_NOT_ALLOWED
--    when start_date < ist_today(), own request only, 3..200 chars, paid-only refund
-- ---------------------------------------------------------------------------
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
  v_today DATE := public.ist_today();
  v_emp public.employees%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_req public.leave_requests;
  v_leave_type public.leave_types%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_month TEXT;
  v_paid_days NUMERIC(4,2) := 0;
  v_lop_days NUMERIC(4,2) := 0;
  v_day_count INT := 0;
  v_updated public.leave_requests;
  v_emp_name TEXT;
  v_type_label TEXT;
  v_dates_label TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Leave request ID is required.';
  END IF;

  -- Lock employee row first (matches submit_leave_request / clock_in lock order).
  SELECT * INTO v_emp
  FROM public.employees
  WHERE profile_id = auth.uid()
    AND account_status = 'active'
  FOR UPDATE;

  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Leave request not found.';
  END IF;

  IF v_req.employee_id <> v_emp.id THEN
    RAISE EXCEPTION 'You can only cancel your own leave request.';
  END IF;

  IF v_req.status <> 'approved' THEN
    RAISE EXCEPTION 'Only applied leave requests can be cancelled (current status: %).', v_req.status;
  END IF;

  -- Enforce cancel only on the leave start date (IST) or before it.
  IF v_req.start_date < v_today THEN
    RAISE EXCEPTION 'This leave date has passed and cannot be cancelled.'
      USING ERRCODE = 'P0001',
            DETAIL = 'LEAVE_CANCEL_NOT_ALLOWED';
  END IF;

  IF char_length(v_reason) < 3 OR char_length(v_reason) > 200 THEN
    RAISE EXCEPTION 'Cancellation reason must be between 3 and 200 characters.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF v_settings.last_closed_month <> '' AND v_month <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed.', v_month;
  END IF;

  SELECT * INTO v_leave_type FROM public.leave_types WHERE id = v_req.leave_type_id;

  SELECT
    COALESCE(SUM(CASE WHEN NOT COALESCE(d.is_lop, false) THEN d.portion ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN COALESCE(d.is_lop, false) THEN d.portion ELSE 0 END), 0),
    COUNT(*)
  INTO v_paid_days, v_lop_days, v_day_count
  FROM public.leave_request_days d
  WHERE d.leave_request_id = v_req.id;

  IF v_day_count = 0 THEN
    IF COALESCE(v_leave_type.counts_toward_balance, true) THEN
      v_paid_days := COALESCE(v_req.paid_days, v_req.total_days);
      v_lop_days := COALESCE(v_req.lop_days, 0);
    ELSE
      v_paid_days := 0;
      v_lop_days := v_req.total_days;
    END IF;
  END IF;

  IF NOT COALESCE(v_leave_type.counts_toward_balance, true) THEN
    v_paid_days := 0;
    v_lop_days := v_req.total_days;
  END IF;

  UPDATE public.leave_requests
  SET status = 'cancelled',
      cancel_reason = v_reason,
      cancelled_at = now(),
      cancelled_by = auth.uid(),
      paid_days = COALESCE(paid_days, v_paid_days),
      lop_days = COALESCE(lop_days, v_lop_days)
  WHERE id = v_req.id
  RETURNING * INTO v_updated;

  -- Remove locked date rows so calendar clears and dates become re-applicable.
  DELETE FROM public.leave_request_days WHERE leave_request_id = v_req.id;

  -- Refund non-LOP paid days only.
  IF COALESCE(v_leave_type.counts_toward_balance, true) AND v_paid_days > 0 THEN
    INSERT INTO public.leave_transactions (
      employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
    ) VALUES (
      v_req.employee_id, v_month, 'reversal', v_paid_days, v_req.id,
      'Cancelled leave refund', v_req.id::TEXT || '_reversal', auth.uid()
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    PERFORM public.recompute_employee_balance(v_req.employee_id);
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_emp.profile_id;
  v_emp_name := COALESCE(NULLIF(trim(v_profile.full_name), ''), v_emp.employee_code, 'Employee');
  v_type_label := COALESCE(NULLIF(trim(regexp_replace(lower(v_leave_type.name), '\s+leave$', '', 'i')), ''), 'paid');
  v_dates_label := CASE
    WHEN v_req.start_date = v_req.end_date THEN to_char(v_req.start_date, 'DD Mon YYYY')
    ELSE to_char(v_req.start_date, 'DD Mon YYYY') || ' - ' || to_char(v_req.end_date, 'DD Mon YYYY')
  END;

  PERFORM public.notify_leave_admins(
    'leave_cancelled',
    v_emp_name || ' cancelled ' || v_type_label || ' leave',
    v_emp_name || ' cancelled ' || v_type_label || ' leave on ' || v_dates_label || '. Reason: ' || v_reason,
    v_req.id,
    v_emp.id
  );

  -- Audit log records action and IDs/counts only (never store full cancellation reason in audit log).
  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
  VALUES (
    'leave.cancel',
    auth.uid(),
    v_req.employee_id,
    jsonb_build_object('leaveRequestId', v_req.id, 'status', v_req.status, 'totalDays', v_req.total_days),
    jsonb_build_object(
      'leaveRequestId', v_req.id,
      'status', 'cancelled',
      'refundedPaidDays', v_paid_days,
      'lopDays', v_lop_days
    )
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_leave_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_leave_request(UUID, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
