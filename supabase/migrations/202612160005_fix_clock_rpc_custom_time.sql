-- TeamAttend: Fix public.clock_in / public.clock_out PostgREST signatures with server-validated p_custom_time
-- Additive, idempotent migration. Apply via Supabase SQL Editor or `supabase db push`.
-- Does not alter historical rows or auto check-out behavior (`run_auto_checkout`).

-- 1. Ensure edit-tracking columns exist on public.attendance
ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS check_out_source TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS auto_checked_out BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS check_in_edited BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS check_in_original TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS check_out_edited BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS check_out_original TIMESTAMPTZ;

-- 2. Drop all existing signatures so only one clean PostgREST RPC signature exists per function
DROP FUNCTION IF EXISTS public.clock_in();
DROP FUNCTION IF EXISTS public.clock_in(TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.clock_out();
DROP FUNCTION IF EXISTS public.clock_out(TIMESTAMPTZ);

-- 3. Replace clock_in(p_custom_time TIMESTAMPTZ DEFAULT NULL)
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

-- 4. Replace clock_out(p_custom_time TIMESTAMPTZ DEFAULT NULL)
CREATE OR REPLACE FUNCTION public.clock_out(p_custom_time TIMESTAMPTZ DEFAULT NULL)
RETURNS public.attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp_id UUID;
  v_today DATE;
  v_now TIMESTAMPTZ := now();
  v_candidate TIMESTAMPTZ;
  v_clock_out TIMESTAMPTZ := v_now;
  v_edited BOOLEAN := false;
  v_original TIMESTAMPTZ := NULL;
  v_existing public.attendance;
  v_metrics RECORD;
  v_row public.attendance;
BEGIN
  IF NOT public.is_active_employee() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only active employees can clock out.';
  END IF;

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

  IF p_custom_time IS NOT NULL THEN
    IF (p_custom_time AT TIME ZONE 'Asia/Kolkata')::DATE <> v_today THEN
      RAISE EXCEPTION 'Check-out time must be on today''s IST date (%).', v_today;
    END IF;

    IF p_custom_time > (v_now + INTERVAL '1 minute') THEN
      RAISE EXCEPTION 'Time can''t be in the future.';
    END IF;

    v_candidate := LEAST(p_custom_time, v_now);

    IF v_candidate <= v_existing.clock_in_at THEN
      RAISE EXCEPTION 'Check-out time must be after check-in time.';
    END IF;

    IF ABS(EXTRACT(EPOCH FROM (v_now - v_candidate))) > 60 THEN
      v_clock_out := v_candidate;
      v_edited := true;
      v_original := v_now;
    END IF;
  END IF;

  SELECT * INTO v_metrics FROM public.compute_attendance_metrics(v_existing.clock_in_at, v_clock_out, v_today);

  UPDATE public.attendance
  SET clock_out_at = v_clock_out,
      working_minutes = v_metrics.working_minutes,
      is_late = v_metrics.is_late,
      late_minutes = v_metrics.late_minutes,
      status = v_metrics.status,
      check_out_source = 'manual',
      auto_checked_out = false,
      check_out_edited = v_edited,
      check_out_original = v_original,
      updated_by = auth.uid()
  WHERE id = v_existing.id
  RETURNING * INTO v_row;

  IF v_edited THEN
    INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data, reason)
    VALUES (
      'attendance.check_out_time_edited',
      auth.uid(),
      v_emp_id,
      jsonb_build_object('date', v_today, 'originalClockOutAt', v_original),
      jsonb_build_object('date', v_today, 'clockOutAt', v_clock_out, 'workingMinutes', v_metrics.working_minutes),
      'Employee edited check-out time at confirmation'
    );
  END IF;

  RETURN v_row;
END;
$$;

-- 5. Preserve strict EXECUTE grants and refresh PostgREST schema cache
REVOKE ALL ON FUNCTION public.clock_in(TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clock_in(TIMESTAMPTZ) TO authenticated;

REVOKE ALL ON FUNCTION public.clock_out(TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clock_out(TIMESTAMPTZ) TO authenticated;

NOTIFY pgrst, 'reload schema';
