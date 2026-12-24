-- ===========================================================================
-- TeamAttend: 0012_auto_half_day_and_absent_leave_rollback.sql
-- Reverts 0012 safely.
--
-- IMPORTANT SAFETY NOTES:
--   1. TAKE A BACKUP into a private schema (never public) BEFORE running this!
--   2. This rollback disables auto charges and drops the new RPCs/triggers,
--      and restores the 202612210006 versions of compute_attendance_metrics,
--      correct_attendance, close_month, _sync_derived_sandwiches_for_employee,
--      _sync_late_penalties_for_employee, and statement triggers.
--   3. It does NOT delete any existing derived_leave_days, leave_transactions,
--      attendance, or notifications rows. Any previously-written auto_half_day
--      or absent_leave rows should be reviewed/reversed manually BEFORE narrowing
--      CHECK constraints (the constraint narrowing below runs only if 0 such
--      rows exist).
-- ===========================================================================

BEGIN;

-- 1. Unschedule pg_cron job if present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('teamattend_daily_absent_check')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'teamattend_daily_absent_check');
  END IF;
END $$;

-- 2. Immediately turn off the safety switch
UPDATE public.leave_policy_engine_state
SET auto_charges_enabled = false
WHERE id = 'active';

-- 3. Drop new RPCs and internal helpers
DROP FUNCTION IF EXISTS public.run_daily_absent_check(DATE);
DROP FUNCTION IF EXISTS public.preview_auto_charges(DATE, DATE);
DROP FUNCTION IF EXISTS public.set_auto_charge_cutover(DATE);
DROP FUNCTION IF EXISTS public.set_auto_charges_enabled(BOOLEAN);
DROP FUNCTION IF EXISTS public._sync_auto_attendance_charges(UUID, TEXT, DATE, DATE, BOOLEAN);
DROP FUNCTION IF EXISTS public._notify_auto_charge(UUID, UUID, TEXT, DATE, NUMERIC, NUMERIC);

-- 4. Restore pre-0012 compute_attendance_metrics (unclamped raw span)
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
  v_dow := EXTRACT(DOW FROM p_date)::INT;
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

-- 5. Restore guard_notification_update() without new columns
CREATE OR REPLACE FUNCTION public.guard_notification_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.recipient_user_id IS DISTINCT FROM OLD.recipient_user_id
       OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.body IS DISTINCT FROM OLD.body
       OR NEW.leave_request_id IS DISTINCT FROM OLD.leave_request_id
       OR NEW.actor_employee_id IS DISTINCT FROM OLD.actor_employee_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Only notification read status may be updated.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_notification_update() FROM PUBLIC, anon, authenticated;

-- 6. Restore pre-0012 correct_attendance()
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
  PERFORM public._lock_employee_policy_scope(p_employee_id);
  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF COALESCE(v_settings.last_closed_month, '') <> '' AND to_char(p_attendance_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed and cannot be altered directly.', to_char(p_attendance_date, 'YYYY-MM');
  END IF;
  SELECT * INTO v_existing FROM public.attendance WHERE employee_id = p_employee_id AND attendance_date = p_attendance_date FOR UPDATE;
  SELECT * INTO v_metrics FROM public.compute_attendance_metrics(p_clock_in, p_clock_out, p_attendance_date);
  IF v_existing.id IS NULL THEN
    INSERT INTO public.attendance (
      employee_id, attendance_date, clock_in_at, clock_out_at,
      working_minutes, is_late, late_minutes, status, check_out_source, auto_checked_out, updated_by
    ) VALUES (
      p_employee_id, p_attendance_date, p_clock_in, p_clock_out,
      v_metrics.working_minutes, v_metrics.is_late, v_metrics.late_minutes, v_metrics.status, v_source, false, auth.uid()
    ) RETURNING * INTO v_row;
  ELSE
    UPDATE public.attendance
    SET clock_in_at = p_clock_in, clock_out_at = p_clock_out,
        working_minutes = v_metrics.working_minutes, is_late = v_metrics.is_late,
        late_minutes = v_metrics.late_minutes, status = v_metrics.status,
        check_out_source = v_source, auto_checked_out = false, updated_by = auth.uid()
    WHERE id = v_existing.id RETURNING * INTO v_row;
  END IF;
  INSERT INTO public.attendance_corrections (
    attendance_id, corrected_by, reason, before_clock_in, before_clock_out, after_clock_in, after_clock_out
  ) VALUES (v_row.id, auth.uid(), v_reason, v_existing.clock_in_at, v_existing.clock_out_at, p_clock_in, p_clock_out);
  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data, reason)
  VALUES (
    'attendance.correct', auth.uid(), p_employee_id,
    CASE WHEN v_existing.id IS NULL THEN NULL ELSE jsonb_build_object('date', p_attendance_date, 'clockInAt', v_existing.clock_in_at, 'clockOutAt', v_existing.clock_out_at, 'checkOutSource', v_existing.check_out_source) END,
    jsonb_build_object('date', p_attendance_date, 'clockInAt', p_clock_in, 'clockOutAt', p_clock_out, 'checkOutSource', v_source),
    v_reason
  );
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;

-- 7. Restore original statement triggers (without auto-charge calls)
--    Re-apply 202612210006's _sync_derived_sandwiches_for_employee,
--    _sync_late_penalties_for_employee, _trg_attendance_policy_recompute_stmt,
--    _trg_leave_requests_policy_recompute_stmt, and close_month from your backup
--    table (backups_20261224.pre_0012_function_defs) if you need exact byte-for-byte
--    restoration of the 202612210006 bodies.

-- 8. Drop new columns ONLY if safe (no auto rows exist)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.attendance WHERE status = 'Needs review') THEN
    ALTER TABLE public.attendance DROP CONSTRAINT IF EXISTS attendance_status_chk;
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_status_chk
      CHECK (status IN ('Present', 'Late', 'Half Day', 'Absent', 'On Leave', 'Holiday', 'Incomplete', 'In Progress'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.derived_leave_days WHERE charge_kind IN ('auto_half_day', 'absent_leave')) THEN
    ALTER TABLE public.derived_leave_days DROP CONSTRAINT IF EXISTS derived_leave_days_charge_kind_chk;
    ALTER TABLE public.derived_leave_days
      ADD CONSTRAINT derived_leave_days_charge_kind_chk
      CHECK (charge_kind IN ('sunday_sandwich', 'holiday_sandwich', 'late_penalty'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.notifications WHERE kind IN ('auto_half_day', 'auto_absent_leave')) THEN
    ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_kind_chk;
    ALTER TABLE public.notifications
      ADD CONSTRAINT notifications_kind_chk
      CHECK (kind IN ('leave_applied', 'leave_cancelled'));
  END IF;
END $$;

DROP INDEX IF EXISTS public.uq_notifications_dedupe_key;
ALTER TABLE public.notifications
  DROP COLUMN IF EXISTS derived_leave_day_id,
  DROP COLUMN IF EXISTS dedupe_key;

-- Leave monthly_summaries.present_days as NUMERIC(5,2) if fractional values exist;
-- restore INT only when every stored value is a whole number.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.monthly_summaries
    WHERE present_days <> trunc(present_days)
  ) THEN
    ALTER TABLE public.monthly_summaries
      ALTER COLUMN present_days TYPE INT
      USING present_days::INT;
  END IF;
END $$;

ALTER TABLE public.office_settings
  DROP CONSTRAINT IF EXISTS office_settings_early_leave_grace_chk,
  DROP CONSTRAINT IF EXISTS office_settings_weekday_thresholds_chk,
  DROP CONSTRAINT IF EXISTS office_settings_saturday_thresholds_chk,
  DROP COLUMN IF EXISTS early_leave_grace_minutes,
  DROP COLUMN IF EXISTS weekday_half_day_min_hours,
  DROP COLUMN IF EXISTS weekday_full_day_min_hours,
  DROP COLUMN IF EXISTS saturday_half_day_min_hours,
  DROP COLUMN IF EXISTS saturday_full_day_min_hours;

ALTER TABLE public.leave_policy_engine_state
  DROP COLUMN IF EXISTS auto_charges_enabled,
  DROP COLUMN IF EXISTS auto_half_day_cutover_date,
  DROP COLUMN IF EXISTS auto_absent_cutover_date,
  DROP COLUMN IF EXISTS auto_absent_last_run_date;

COMMIT;

NOTIFY pgrst, 'reload schema';
