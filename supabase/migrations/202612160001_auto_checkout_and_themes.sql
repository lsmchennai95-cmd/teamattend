-- TeamAttend: Auto Check-out & Holiday Themes Migration
-- Additive, idempotent migration. Apply via Supabase SQL Editor or `supabase db push`.

-- 1. Office Settings: weekday (Mon-Fri) and Saturday auto check-out cutoff times (IST HH:mm)
ALTER TABLE public.office_settings
  ADD COLUMN IF NOT EXISTS auto_checkout_weekday TEXT NOT NULL DEFAULT '19:10',
  ADD COLUMN IF NOT EXISTS auto_checkout_saturday TEXT NOT NULL DEFAULT '15:10';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'office_settings_auto_checkout_weekday_chk'
  ) THEN
    ALTER TABLE public.office_settings
      ADD CONSTRAINT office_settings_auto_checkout_weekday_chk
      CHECK (auto_checkout_weekday ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'office_settings_auto_checkout_saturday_chk'
  ) THEN
    ALTER TABLE public.office_settings
      ADD CONSTRAINT office_settings_auto_checkout_saturday_chk
      CHECK (auto_checkout_saturday ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  END IF;
END $$;

-- 2. Holidays: optional festival theme hint ('diwali' | 'christmas')
ALTER TABLE public.holidays
  ADD COLUMN IF NOT EXISTS theme TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'holidays_theme_chk'
  ) THEN
    ALTER TABLE public.holidays
      ADD CONSTRAINT holidays_theme_chk
      CHECK (theme IS NULL OR theme IN ('diwali', 'christmas'));
  END IF;
END $$;

-- 3. Attendance: track check-out source ('manual' | 'auto' | 'admin') & auto_checked_out flag
ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS check_out_source TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS auto_checked_out BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'attendance_check_out_source_chk'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_check_out_source_chk
      CHECK (check_out_source IN ('manual', 'auto', 'admin'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_attendance_open_checkout
  ON public.attendance (attendance_date)
  WHERE clock_out_at IS NULL;

-- 4. Update clock_out() so employee self check-outs record source = 'manual'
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
      check_out_source = 'manual',
      auto_checked_out = false,
      updated_by = auth.uid()
  WHERE id = v_existing.id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.clock_out() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.clock_out() TO authenticated;

-- 5. Update correct_attendance() so admin corrections mark source = 'admin' and clear auto flag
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
  v_source TEXT := CASE WHEN p_clock_out IS NULL THEN 'manual' ELSE 'admin' END;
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
      working_minutes, is_late, late_minutes, status,
      check_out_source, auto_checked_out, updated_by
    )
    VALUES (
      p_employee_id, p_attendance_date, p_clock_in, p_clock_out,
      v_metrics.working_minutes, v_metrics.is_late, v_metrics.late_minutes, v_metrics.status,
      v_source, false, auth.uid()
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
        check_out_source = v_source,
        auto_checked_out = false,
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
         ELSE jsonb_build_object(
           'date', p_attendance_date,
           'clockInAt', v_existing.clock_in_at,
           'clockOutAt', v_existing.clock_out_at,
           'checkOutSource', v_existing.check_out_source
         )
    END,
    jsonb_build_object(
      'date', p_attendance_date,
      'clockInAt', p_clock_in,
      'clockOutAt', p_clock_out,
      'checkOutSource', v_source
    ),
    v_reason
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;

-- 6. Update save_office_settings() to accept weekday/Saturday auto check-out cutoffs
CREATE OR REPLACE FUNCTION public.save_office_settings(
  p_schedule JSONB,
  p_half_day_max_hours NUMERIC,
  p_break_deduct_after_hours NUMERIC,
  p_employees_can_record_own_leave BOOLEAN,
  p_prorate_first_month BOOLEAN,
  p_auto_checkout_weekday TEXT DEFAULT NULL,
  p_auto_checkout_saturday TEXT DEFAULT NULL
)
RETURNS public.office_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.office_settings;
  v_row public.office_settings;
  v_weekday TEXT;
  v_saturday TEXT;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can update office settings.';
  END IF;

  IF COALESCE((p_schedule->'0'->>'working')::BOOLEAN, true) <> false THEN
    RAISE EXCEPTION 'Sunday must remain a non-working weekly holiday.';
  END IF;

  SELECT * INTO v_before FROM public.office_settings WHERE id = 'active' FOR UPDATE;

  v_weekday := COALESCE(NULLIF(trim(COALESCE(p_auto_checkout_weekday, '')), ''), v_before.auto_checkout_weekday, '19:10');
  v_saturday := COALESCE(NULLIF(trim(COALESCE(p_auto_checkout_saturday, '')), ''), v_before.auto_checkout_saturday, '15:10');

  IF v_weekday !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RAISE EXCEPTION 'Weekday auto check-out time must be HH:mm (IST).';
  END IF;

  IF v_saturday !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RAISE EXCEPTION 'Saturday auto check-out time must be HH:mm (IST).';
  END IF;

  UPDATE public.office_settings
  SET schedule = p_schedule,
      half_day_max_hours = p_half_day_max_hours,
      break_deduct_after_hours = p_break_deduct_after_hours,
      employees_can_record_own_leave = p_employees_can_record_own_leave,
      prorate_first_month = p_prorate_first_month,
      auto_checkout_weekday = v_weekday,
      auto_checkout_saturday = v_saturday,
      updated_by = auth.uid(),
      updated_at = now()
  WHERE id = 'active'
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES ('settings.update', auth.uid(), to_jsonb(v_before), to_jsonb(v_row));

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.save_office_settings(JSONB, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_office_settings(JSONB, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN, TEXT, TEXT) TO authenticated;

-- Drop legacy 5-arg overload if present so PostgREST resolves cleanly without ambiguity
DROP FUNCTION IF EXISTS public.save_office_settings(JSONB, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN);

-- 7. Scheduled idempotent auto check-out processor (weekday/Saturday IST cutoffs + catch-up)
CREATE OR REPLACE FUNCTION public.run_auto_checkout(p_now TIMESTAMPTZ DEFAULT now())
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.office_settings%ROWTYPE;
  v_today_ist DATE := (p_now AT TIME ZONE 'Asia/Kolkata')::DATE;
  v_weekday_cutoff TEXT;
  v_saturday_cutoff TEXT;
  v_row public.attendance%ROWTYPE;
  v_isodow INT;
  v_cutoff_hhmm TEXT;
  v_cutoff_ts TIMESTAMPTZ;
  v_metrics RECORD;
  v_checked_out INT := 0;
  v_flagged INT := 0;
BEGIN
  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_weekday_cutoff := COALESCE(NULLIF(trim(v_settings.auto_checkout_weekday), ''), '19:10');
  v_saturday_cutoff := COALESCE(NULLIF(trim(v_settings.auto_checkout_saturday), ''), '15:10');

  FOR v_row IN
    SELECT *
    FROM public.attendance
    WHERE clock_out_at IS NULL
      AND attendance_date <= v_today_ist
    ORDER BY attendance_date ASC
    FOR UPDATE SKIP LOCKED
  LOOP
    v_isodow := EXTRACT(ISODOW FROM v_row.attendance_date)::INT; -- 1=Mon .. 6=Sat, 7=Sun
    v_cutoff_hhmm := CASE WHEN v_isodow = 6 THEN v_saturday_cutoff ELSE v_weekday_cutoff END;
    v_cutoff_ts := (v_row.attendance_date::TEXT || ' ' || v_cutoff_hhmm)::TIMESTAMP AT TIME ZONE 'Asia/Kolkata';

    IF p_now < v_cutoff_ts THEN
      CONTINUE;
    END IF;

    -- Skip closed months
    IF COALESCE(v_settings.last_closed_month, '') <> ''
       AND to_char(v_row.attendance_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
      CONTINUE;
    END IF;

    -- Post-cutoff clock-in: leave open and flag as Incomplete for admin correction
    IF v_row.clock_in_at >= v_cutoff_ts THEN
      IF v_row.status <> 'Incomplete' THEN
        UPDATE public.attendance
        SET status = 'Incomplete',
            updated_at = now()
        WHERE id = v_row.id;

        INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
        VALUES (
          'attendance.auto_checkout_flagged',
          NULL,
          v_row.employee_id,
          jsonb_build_object(
            'date', v_row.attendance_date,
            'clockInAt', v_row.clock_in_at,
            'cutoffAt', v_cutoff_ts,
            'status', 'Incomplete'
          ),
          'Clocked in at or after auto check-out cutoff; flagged for admin correction'
        );
      END IF;
      v_flagged := v_flagged + 1;
      CONTINUE;
    END IF;

    SELECT * INTO v_metrics
    FROM public.compute_attendance_metrics(v_row.clock_in_at, v_cutoff_ts, v_row.attendance_date);

    UPDATE public.attendance
    SET clock_out_at = v_cutoff_ts,
        working_minutes = v_metrics.working_minutes,
        is_late = v_metrics.is_late,
        late_minutes = v_metrics.late_minutes,
        status = v_metrics.status,
        check_out_source = 'auto',
        auto_checked_out = true,
        updated_at = now()
    WHERE id = v_row.id;

    INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
    VALUES (
      'attendance.auto_checkout',
      NULL,
      v_row.employee_id,
      jsonb_build_object(
        'date', v_row.attendance_date,
        'clockInAt', v_row.clock_in_at,
        'clockOutAt', v_cutoff_ts,
        'workingMinutes', v_metrics.working_minutes,
        'status', v_metrics.status,
        'checkOutSource', 'auto'
      ),
      'Scheduled auto check-out at office cutoff'
    );

    v_checked_out := v_checked_out + 1;
  END LOOP;

  RETURN jsonb_build_object('autoCheckedOut', v_checked_out, 'flaggedOpen', v_flagged);
END;
$$;

REVOKE ALL ON FUNCTION public.run_auto_checkout(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_auto_checkout(TIMESTAMPTZ) TO service_role;

-- 8. Optional pg_cron schedule every 5 minutes (covers 19:10 IST / 15:10 IST & missed days)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('teamattend_auto_checkout')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'teamattend_auto_checkout');

    PERFORM cron.schedule(
      'teamattend_auto_checkout',
      '*/5 * * * *',
      'SELECT public.run_auto_checkout();'
    );
  END IF;
END $$;
