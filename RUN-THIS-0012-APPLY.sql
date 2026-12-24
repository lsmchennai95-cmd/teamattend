-- ===========================================================================
-- TeamAttend: 0012_auto_half_day_and_absent_leave.sql
-- Shift-clamped counted hours, automatic half-day leave, absent-as-leave,
-- safety switch (default FALSE), NULL cutovers, dry-run preview, and
-- idempotent in-app notifications.
--
-- IMPORTANT SAFETY NOTES:
--   1. DO NOT apply until you have backed up the affected tables into a
--      PRIVATE schema (never public):
--        - public.leave_policy_engine_state
--        - public.office_settings
--        - public.attendance
--        - public.derived_leave_days
--        - public.leave_transactions
--        - public.employee_leave_balances
--        - public.monthly_summaries
--        - public.notifications
--   2. auto_charges_enabled defaults to FALSE and both cutover dates default
--      to NULL. Applying this migration writes ZERO leave charges and leaves
--      every historical day (including 14 Dec and 17 Dec) untouched.
--   3. Does NOT edit 0006, 0008, 0009, 0010, 0011, or any salary RPC.
--   4. Does NOT attach any trigger to public.holidays.
--   5. Idempotent: safe to re-run without duplicating objects or data.
-- ===========================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Safety switch & cutover state (default OFF, NULL cutovers)
-- ---------------------------------------------------------------------------
ALTER TABLE public.leave_policy_engine_state
  ADD COLUMN IF NOT EXISTS auto_charges_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_half_day_cutover_date DATE,
  ADD COLUMN IF NOT EXISTS auto_absent_cutover_date DATE,
  ADD COLUMN IF NOT EXISTS auto_absent_last_run_date DATE;

INSERT INTO public.leave_policy_engine_state (id, sandwich_cutover_at)
VALUES ('active', now())
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Configurable strictness & thresholds on public.office_settings
-- ---------------------------------------------------------------------------
ALTER TABLE public.office_settings
  ADD COLUMN IF NOT EXISTS early_leave_grace_minutes INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS weekday_half_day_min_hours NUMERIC(4,2) NOT NULL DEFAULT 3.50,
  ADD COLUMN IF NOT EXISTS weekday_full_day_min_hours NUMERIC(4,2) NOT NULL DEFAULT 7.00,
  ADD COLUMN IF NOT EXISTS saturday_half_day_min_hours NUMERIC(4,2) NOT NULL DEFAULT 2.50,
  ADD COLUMN IF NOT EXISTS saturday_full_day_min_hours NUMERIC(4,2) NOT NULL DEFAULT 4.50;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'office_settings_early_leave_grace_chk'
      AND conrelid = 'public.office_settings'::regclass
  ) THEN
    ALTER TABLE public.office_settings
      ADD CONSTRAINT office_settings_early_leave_grace_chk
      CHECK (early_leave_grace_minutes BETWEEN 0 AND 120);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'office_settings_weekday_thresholds_chk'
      AND conrelid = 'public.office_settings'::regclass
  ) THEN
    ALTER TABLE public.office_settings
      ADD CONSTRAINT office_settings_weekday_thresholds_chk
      CHECK (
        weekday_half_day_min_hours > 0
        AND weekday_full_day_min_hours <= 12
        AND weekday_full_day_min_hours >= weekday_half_day_min_hours
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'office_settings_saturday_thresholds_chk'
      AND conrelid = 'public.office_settings'::regclass
  ) THEN
    ALTER TABLE public.office_settings
      ADD CONSTRAINT office_settings_saturday_thresholds_chk
      CHECK (
        saturday_half_day_min_hours > 0
        AND saturday_full_day_min_hours <= 12
        AND saturday_full_day_min_hours >= saturday_half_day_min_hours
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Expand CHECK constraints (attendance.status, derived_leave_days.charge_kind,
--    notifications.kind) and add idempotent notification linkage columns
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_matches TEXT[];
BEGIN
  -- 3a. attendance.status: add 'Needs review' (abort unless exactly 1 constraint matches)
  SELECT COALESCE(array_agg(c.conname ORDER BY c.conname), '{}')
  INTO v_matches
  FROM pg_constraint c
  WHERE c.conrelid = 'public.attendance'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%status%'
    AND pg_get_constraintdef(c.oid) ILIKE '%In Progress%';

  IF COALESCE(array_length(v_matches, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 attendance.status CHECK constraint, found %: %',
      COALESCE(array_length(v_matches, 1), 0), array_to_string(v_matches, ', ');
  END IF;
  EXECUTE format('ALTER TABLE public.attendance DROP CONSTRAINT %I', v_matches[1]);

  ALTER TABLE public.attendance
    ADD CONSTRAINT attendance_status_chk
    CHECK (
      status IN (
        'Present',
        'Late',
        'Half Day',
        'Absent',
        'On Leave',
        'Holiday',
        'Incomplete',
        'In Progress',
        'Needs review'
      )
    );

  -- 3b. derived_leave_days.charge_kind: add 'auto_half_day', 'absent_leave' (abort unless exactly 1 matches)
  SELECT COALESCE(array_agg(c.conname ORDER BY c.conname), '{}')
  INTO v_matches
  FROM pg_constraint c
  WHERE c.conrelid = 'public.derived_leave_days'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%charge_kind%';

  IF COALESCE(array_length(v_matches, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 derived_leave_days.charge_kind CHECK constraint, found %: %',
      COALESCE(array_length(v_matches, 1), 0), array_to_string(v_matches, ', ');
  END IF;
  EXECUTE format('ALTER TABLE public.derived_leave_days DROP CONSTRAINT %I', v_matches[1]);

  ALTER TABLE public.derived_leave_days
    ADD CONSTRAINT derived_leave_days_charge_kind_chk
    CHECK (
      charge_kind IN (
        'sunday_sandwich',
        'holiday_sandwich',
        'late_penalty',
        'auto_half_day',
        'absent_leave'
      )
    );

  -- Preserve provenance compatibility if migration_tag exists (local baseline vs prod)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'derived_leave_days'
      AND column_name = 'migration_tag'
  ) THEN
    ALTER TABLE public.derived_leave_days
      ALTER COLUMN migration_tag SET DEFAULT 'auto_engine';
  END IF;

  -- 3c. notifications.kind: add 'auto_half_day', 'auto_absent_leave' (abort unless exactly 1 matches)
  SELECT COALESCE(array_agg(c.conname ORDER BY c.conname), '{}')
  INTO v_matches
  FROM pg_constraint c
  WHERE c.conrelid = 'public.notifications'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%kind%';

  IF COALESCE(array_length(v_matches, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 notifications.kind CHECK constraint, found %: %',
      COALESCE(array_length(v_matches, 1), 0), array_to_string(v_matches, ', ');
  END IF;
  EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', v_matches[1]);

  ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_kind_chk
    CHECK (
      kind IN (
        'leave_applied',
        'leave_cancelled',
        'auto_half_day',
        'auto_absent_leave'
      )
    );
END $$;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS derived_leave_day_id UUID REFERENCES public.derived_leave_days(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS dedupe_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_dedupe_key
  ON public.notifications (dedupe_key)
  WHERE dedupe_key IS NOT NULL;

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
       OR NEW.derived_leave_day_id IS DISTINCT FROM OLD.derived_leave_day_id
       OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Only notification read status may be updated.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_notification_update() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Allow fractional half-day counts in public.monthly_summaries.present_days
-- ---------------------------------------------------------------------------
ALTER TABLE public.monthly_summaries
  ALTER COLUMN present_days TYPE NUMERIC(5,2)
  USING present_days::NUMERIC(5,2);

-- ---------------------------------------------------------------------------
-- 5. Internal shift-clamped metrics helper + cutover-gated compute_attendance_metrics
--    When auto_half_day_cutover_date is NULL or p_date < cutover, compute_attendance_metrics
--    runs the EXACT pre-0012 raw unclamped calculation so historical dates never shift.
CREATE OR REPLACE FUNCTION public._compute_shift_clamped_metrics(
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
  v_end_hhmm TEXT;
  v_grace INT;
  v_break_min INT;
  v_break_after_min INT;
  v_early_grace_min INT;
  v_half_min INT;
  v_full_min INT;
  v_in_local TIMESTAMP;
  v_in_minute INT;
  v_start_minute INT;
  v_shift_start_ts TIMESTAMPTZ;
  v_shift_end_ts TIMESTAMPTZ;
  v_early_cutoff_ts TIMESTAMPTZ;
  v_clamped_in TIMESTAMPTZ;
  v_clamped_out TIMESTAMPTZ;
  v_span_min INT;
  v_net_min INT;
BEGIN
  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_dow := EXTRACT(DOW FROM p_date)::INT;
  v_sched := COALESCE(
    v_settings.schedule->(v_dow::TEXT),
    CASE
      WHEN v_dow = 6 THEN '{"working":true,"start":"10:00","end":"15:00","breakMinutes":0,"graceMinutes":15}'::JSONB
      ELSE '{"working":true,"start":"10:00","end":"19:00","breakMinutes":60,"graceMinutes":15}'::JSONB
    END
  );

  v_start_hhmm := COALESCE(v_sched->>'start', '10:00');
  v_end_hhmm := COALESCE(v_sched->>'end', CASE WHEN v_dow = 6 THEN '15:00' ELSE '19:00' END);
  v_grace := COALESCE((v_sched->>'graceMinutes')::INT, 15);
  v_break_min := COALESCE((v_sched->>'breakMinutes')::INT, 0);
  v_break_after_min := ROUND(COALESCE(v_settings.break_deduct_after_hours, 5.0) * 60)::INT;
  v_early_grace_min := GREATEST(0, COALESCE(v_settings.early_leave_grace_minutes, 0));

  IF v_dow = 6 THEN
    v_half_min := ROUND(COALESCE(v_settings.saturday_half_day_min_hours, 2.50) * 60)::INT;
    v_full_min := ROUND(COALESCE(v_settings.saturday_full_day_min_hours, 4.50) * 60)::INT;
  ELSE
    v_half_min := ROUND(COALESCE(v_settings.weekday_half_day_min_hours, 3.50) * 60)::INT;
    v_full_min := ROUND(COALESCE(v_settings.weekday_full_day_min_hours, 7.00) * 60)::INT;
  END IF;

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

  v_shift_start_ts := (p_date::TEXT || ' ' || v_start_hhmm)::TIMESTAMP AT TIME ZONE 'Asia/Kolkata';
  v_shift_end_ts := (p_date::TEXT || ' ' || v_end_hhmm)::TIMESTAMP AT TIME ZONE 'Asia/Kolkata';
  v_early_cutoff_ts := v_shift_end_ts - make_interval(mins => v_early_grace_min);

  v_clamped_in := GREATEST(p_clock_in, v_shift_start_ts);
  v_clamped_out := LEAST(p_clock_out, v_shift_end_ts);

  v_span_min := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_clamped_out - v_clamped_in)) / 60.0)::INT);
  IF v_span_min >= v_break_after_min THEN
    v_net_min := GREATEST(0, v_span_min - v_break_min);
  ELSE
    v_net_min := v_span_min;
  END IF;

  working_minutes := v_net_min;

  IF v_net_min < v_half_min THEN
    status := 'Needs review';
  ELSIF p_clock_out < v_early_cutoff_ts THEN
    status := 'Half Day';
  ELSIF v_net_min < v_full_min THEN
    status := 'Half Day';
  ELSIF is_late THEN
    status := 'Late';
  ELSE
    status := 'Present';
  END IF;

  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public._compute_shift_clamped_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE) FROM PUBLIC, anon, authenticated;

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
  v_half_cutover DATE;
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
  SELECT s.auto_half_day_cutover_date
  INTO v_half_cutover
  FROM public.leave_policy_engine_state s
  WHERE s.id = 'active';

  -- Cutover gate: exact pre-0012 rules while cutover is NULL or p_date < cutover
  IF v_half_cutover IS NOT NULL AND p_date >= v_half_cutover THEN
    RETURN QUERY
      SELECT m.working_minutes, m.is_late, m.late_minutes, m.status
      FROM public._compute_shift_clamped_metrics(p_clock_in, p_clock_out, p_date) m;
    RETURN;
  END IF;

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

REVOKE ALL ON FUNCTION public.compute_attendance_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_attendance_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Super-admin cutover & safety switch RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_auto_charge_cutover(p_date DATE)
RETURNS public.leave_policy_engine_state
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := public.ist_today();
  v_settings public.office_settings%ROWTYPE;
  v_state public.leave_policy_engine_state%ROWTYPE;
  v_updated public.leave_policy_engine_state%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can configure the auto-charge cutover date.'
      USING ERRCODE = '42501';
  END IF;

  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Cutover date is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_date <= v_today THEN
    RAISE EXCEPTION 'Cutover date must be after today (% IST).', v_today
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF COALESCE(v_settings.last_closed_month, '') <> ''
     AND to_char(p_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Cutover date cannot be inside a closed month (%).', to_char(p_date, 'YYYY-MM')
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_state
  FROM public.leave_policy_engine_state
  WHERE id = 'active'
  FOR UPDATE;

  IF v_state.auto_half_day_cutover_date IS NOT NULL AND p_date > v_state.auto_half_day_cutover_date THEN
    RAISE EXCEPTION 'Cannot move an existing auto half-day cutover date (%) later.', v_state.auto_half_day_cutover_date
      USING ERRCODE = '22023';
  END IF;

  IF v_state.auto_absent_cutover_date IS NOT NULL AND p_date > v_state.auto_absent_cutover_date THEN
    RAISE EXCEPTION 'Cannot move an existing auto absent cutover date (%) later.', v_state.auto_absent_cutover_date
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.leave_policy_engine_state
  SET auto_half_day_cutover_date = p_date,
      auto_absent_cutover_date = p_date
  WHERE id = 'active'
  RETURNING * INTO v_updated;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    'policy.auto_charge_cutover_set',
    auth.uid(),
    jsonb_build_object(
      'autoHalfDayCutoverDate', v_state.auto_half_day_cutover_date,
      'autoAbsentCutoverDate', v_state.auto_absent_cutover_date
    ),
    jsonb_build_object(
      'autoHalfDayCutoverDate', v_updated.auto_half_day_cutover_date,
      'autoAbsentCutoverDate', v_updated.auto_absent_cutover_date
    )
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.set_auto_charge_cutover(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_auto_charge_cutover(DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_auto_charges_enabled(p_enabled BOOLEAN)
RETURNS public.leave_policy_engine_state
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_state public.leave_policy_engine_state%ROWTYPE;
  v_updated public.leave_policy_engine_state%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can toggle auto charges.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_state
  FROM public.leave_policy_engine_state
  WHERE id = 'active'
  FOR UPDATE;

  IF COALESCE(p_enabled, false) = true
     AND (v_state.auto_half_day_cutover_date IS NULL OR v_state.auto_absent_cutover_date IS NULL) THEN
    RAISE EXCEPTION 'Set an auto-charge cutover date before enabling auto charges.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.leave_policy_engine_state
  SET auto_charges_enabled = COALESCE(p_enabled, false)
  WHERE id = 'active'
  RETURNING * INTO v_updated;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    'policy.auto_charges_enabled_set',
    auth.uid(),
    jsonb_build_object('autoChargesEnabled', v_state.auto_charges_enabled),
    jsonb_build_object('autoChargesEnabled', v_updated.auto_charges_enabled)
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.set_auto_charges_enabled(BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_auto_charges_enabled(BOOLEAN) TO authenticated;

-- Read-only config RPC for authenticated clients (no secrets, no personal data)
CREATE OR REPLACE FUNCTION public.get_auto_charge_config()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'autoChargesEnabled', COALESCE(s.auto_charges_enabled, false),
    'autoHalfDayCutoverDate', s.auto_half_day_cutover_date,
    'autoAbsentCutoverDate', s.auto_absent_cutover_date
  )
  FROM public.leave_policy_engine_state s
  WHERE s.id = 'active';
$$;

REVOKE ALL ON FUNCTION public.get_auto_charge_config() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_auto_charge_config() TO authenticated, service_role;

-- Internal-only balance helper (identical math to get_employee_leave_balance, NO auth check)
-- Never callable by PUBLIC, anon, or authenticated.
CREATE OR REPLACE FUNCTION public._leave_balance_internal(
  p_employee_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees%ROWTYPE;
  v_today DATE := public.ist_today();
  v_cur_year INT := EXTRACT(YEAR FROM v_today)::INT;
  v_cur_month TEXT := to_char(v_today, 'YYYY-MM');
  v_policy_id UUID;
  v_policy public.leave_policies%ROWTYPE;
  v_ver public.leave_policy_versions%ROWTYPE;
  v_is_trainee_policy BOOLEAN := false;
  v_completed INT := 0;
  v_earned NUMERIC(6,2) := 0;
  v_approved_used NUMERIC(6,2) := 0;
  v_pending_used NUMERIC(6,2) := 0;
  v_derived_paid NUMERIC(6,2) := 0;
  v_derived_lop NUMERIC(6,2) := 0;
  v_lop_used NUMERIC(6,2) := 0;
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
  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id;

  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee record not found.'
      USING ERRCODE = 'P0002';
  END IF;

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

  -- Current-year LOP days from leave_request_days + active derived_leave_days
  SELECT COALESCE(SUM(
    CASE
      WHEN COALESCE(lt.counts_toward_balance, true) = false THEN lrd.portion
      ELSE COALESCE(lrd.lop_portion, CASE WHEN COALESCE(lrd.is_lop, false) THEN lrd.portion ELSE 0 END)
    END
  ), 0)
  INTO v_lop_used
  FROM public.leave_requests lr
  JOIN public.leave_types lt ON lt.id = lr.leave_type_id
  JOIN public.leave_request_days lrd ON lrd.leave_request_id = lr.id
  WHERE lr.employee_id = v_emp.id
    AND lr.status = 'approved'
    AND EXTRACT(YEAR FROM lrd.leave_date)::INT = v_cur_year;

  SELECT COALESCE(SUM(d.lop_portion), 0)
  INTO v_derived_lop
  FROM public.derived_leave_days d
  WHERE d.employee_id = v_emp.id
    AND d.status = 'active'
    AND EXTRACT(YEAR FROM d.charge_date)::INT = v_cur_year;

  v_lop_used := v_lop_used + v_derived_lop;

  IF v_is_trainee_policy THEN
    SELECT
      COALESCE(SUM(CASE WHEN req_stats.status = 'approved' THEN req_stats.year_paid_days ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN req_stats.status = 'pending' THEN req_stats.year_paid_days ELSE 0 END), 0)
    INTO v_approved_used, v_pending_used
    FROM (
      SELECT
        lr.status,
        CASE
          WHEN EXISTS (SELECT 1 FROM public.leave_request_days d2 WHERE d2.leave_request_id = lr.id) THEN
            COALESCE(
              (
                SELECT SUM(
                  COALESCE(lrd.paid_portion, CASE WHEN COALESCE(lrd.is_lop, false) THEN 0 ELSE lrd.portion END)
                )
                FROM public.leave_request_days lrd
                WHERE lrd.leave_request_id = lr.id
                  AND EXTRACT(YEAR FROM lrd.leave_date)::INT = v_cur_year
              ),
              0
            )
          WHEN EXTRACT(YEAR FROM lr.start_date)::INT = v_cur_year THEN COALESCE(lr.paid_days, lr.total_days)
          ELSE 0
        END AS year_paid_days
      FROM public.leave_requests lr
      JOIN public.leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.employee_id = v_emp.id
        AND lr.status IN ('approved', 'pending')
        AND COALESCE(lt.counts_toward_balance, true)
    ) req_stats;

    -- One-place inclusion of active derived paid days (trainee does not read ledger)
    SELECT COALESCE(SUM(d.paid_portion), 0)
    INTO v_derived_paid
    FROM public.derived_leave_days d
    WHERE d.employee_id = v_emp.id
      AND d.status = 'active'
      AND EXTRACT(YEAR FROM d.charge_date)::INT = v_cur_year;

    v_approved_used := v_approved_used + v_derived_paid;
    v_used := v_approved_used + v_pending_used;
    v_completed := public.trainee_year_credit_months(v_emp.joining_date, v_today);
    v_earned := v_completed * COALESCE(v_ver.monthly_leave_credit, 1);
    v_avail := GREATEST(0, v_earned - v_used);
    v_next_credit := public.trainee_next_credit_date(v_emp.joining_date, v_today);
    v_days_to_next := GREATEST(0, v_next_credit - v_today);

    RETURN jsonb_build_object(
      'employeeId', v_emp.id,
      'isTraineePolicy', true,
      'policyId', v_policy.id,
      'policyName', COALESCE(v_policy.name, 'Trainee Default Policy'),
      'monthlyCredit', COALESCE(v_ver.monthly_leave_credit, 1),
      'joinedDate', v_emp.joining_date,
      'asOfDate', v_today,
      'calendarYear', v_cur_year,
      'completedMonths', v_completed,
      'earned', v_earned,
      'approvedUsed', v_approved_used,
      'pendingUsed', v_pending_used,
      'used', v_used,
      'lopUsed', v_lop_used,
      'available', v_avail,
      'nextCreditDate', v_next_credit,
      'daysUntilNextCredit', v_days_to_next
    );
  END IF;

  -- Permanent / non-trainee policy:
  -- Used summary sums request paid days + active derived paid days.
  -- Available reads employee_leave_balances directly (which ALREADY reflects derived debits & reversals),
  -- so derived days are NEVER subtracted twice.
  SELECT
    COALESCE(SUM(CASE WHEN req_stats.status = 'approved' THEN req_stats.paid_days ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN req_stats.status = 'pending' THEN req_stats.paid_days ELSE 0 END), 0)
  INTO v_approved_used, v_pending_used
  FROM (
    SELECT
      lr.status,
      CASE
        WHEN EXISTS (SELECT 1 FROM public.leave_request_days d2 WHERE d2.leave_request_id = lr.id) THEN
          COALESCE(
            (
              SELECT SUM(
                COALESCE(lrd.paid_portion, CASE WHEN COALESCE(lrd.is_lop, false) THEN 0 ELSE lrd.portion END)
              )
              FROM public.leave_request_days lrd
              WHERE lrd.leave_request_id = lr.id
            ),
            0
          )
        ELSE COALESCE(lr.paid_days, lr.total_days)
      END AS paid_days
    FROM public.leave_requests lr
    JOIN public.leave_types lt ON lt.id = lr.leave_type_id
    WHERE lr.employee_id = v_emp.id
      AND lr.status IN ('approved', 'pending')
      AND COALESCE(lt.counts_toward_balance, true)
  ) req_stats;

  SELECT COALESCE(SUM(d.paid_portion), 0)
  INTO v_derived_paid
  FROM public.derived_leave_days d
  WHERE d.employee_id = v_emp.id
    AND d.status = 'active';

  v_approved_used := v_approved_used + v_derived_paid;
  v_used := v_approved_used + v_pending_used;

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
    'calendarYear', v_cur_year,
    'completedMonths', NULL,
    'earned', v_earned,
    'approvedUsed', v_approved_used,
    'pendingUsed', v_pending_used,
    'used', v_used,
    'lopUsed', v_lop_used,
    'available', v_avail,
    'nextCreditDate', NULL,
    'daysUntilNextCredit', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public._leave_balance_internal(UUID) FROM PUBLIC, anon, authenticated;


-- ---------------------------------------------------------------------------
-- 7. Internal idempotent in-app notification helper (no email, push, reason,
--    or salary amounts ever written)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._notify_auto_charge(
  p_employee_id UUID,
  p_derived_id UUID,
  p_charge_kind TEXT,
  p_charge_date DATE,
  p_paid_portion NUMERIC,
  p_lop_portion NUMERIC
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile_id UUID;
  v_notif_kind TEXT;
  v_title TEXT;
  v_body TEXT;
  v_date_label TEXT := to_char(p_charge_date, 'DD Mon YYYY');
  v_dedupe_key TEXT;
BEGIN
  IF p_employee_id IS NULL OR p_derived_id IS NULL THEN
    RETURN;
  END IF;

  SELECT e.profile_id INTO v_profile_id
  FROM public.employees e
  WHERE e.id = p_employee_id;

  IF v_profile_id IS NULL THEN
    RETURN;
  END IF;

  IF p_charge_kind = 'auto_half_day' THEN
    v_notif_kind := 'auto_half_day';
    IF COALESCE(p_lop_portion, 0) > 0 AND COALESCE(p_paid_portion, 0) <= 0 THEN
      v_title := 'Half day marked as LOP';
      v_body := format('Half day on %s: 0.5 day marked as LOP (leave balance was 0).', v_date_label);
    ELSIF COALESCE(p_lop_portion, 0) > 0 THEN
      v_title := 'Half day leave and LOP recorded';
      v_body := format('Half day on %s: %s day from your leave balance, %s day LOP.', v_date_label, p_paid_portion, p_lop_portion);
    ELSE
      v_title := 'Half day leave deducted';
      v_body := format('Half day on %s: 0.5 day taken from your leave balance.', v_date_label);
    END IF;
  ELSIF p_charge_kind = 'absent_leave' THEN
    v_notif_kind := 'auto_absent_leave';
    IF COALESCE(p_lop_portion, 0) > 0 AND COALESCE(p_paid_portion, 0) <= 0 THEN
      v_title := 'Absent day marked as LOP';
      v_body := format('No check-in on %s: 1 day marked as LOP (leave balance was 0).', v_date_label);
    ELSIF COALESCE(p_lop_portion, 0) > 0 THEN
      v_title := 'Absent counted as leave and LOP';
      v_body := format('No check-in on %s: %s day from your leave balance, %s day LOP.', v_date_label, p_paid_portion, p_lop_portion);
    ELSE
      v_title := 'Absent counted as leave';
      v_body := format('No check-in on %s: 1 day taken from your leave balance.', v_date_label);
    END IF;
  ELSE
    RETURN;
  END IF;

  v_dedupe_key := v_notif_kind || ':' || p_derived_id::TEXT;

  INSERT INTO public.notifications (
    recipient_user_id,
    kind,
    title,
    body,
    actor_employee_id,
    derived_leave_day_id,
    dedupe_key
  ) VALUES (
    v_profile_id,
    v_notif_kind,
    v_title,
    v_body,
    p_employee_id,
    p_derived_id,
    v_dedupe_key
  )
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public._notify_auto_charge(UUID, UUID, TEXT, DATE, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Update _sync_derived_sandwiches_for_employee & _sync_late_penalties_for_employee
--    - absent_leave triggers Sunday/holiday sandwich via _compute_non_working_chain
--      and reverses cleanly when absent_leave is reversed.
--    - auto_half_day replaces late_penalty on the same date (max 0.5 lost).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._sync_derived_sandwiches_for_employee(
  p_employee_id UUID,
  p_reason TEXT DEFAULT 'Parent leave request cancelled'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_sun_cutover TIMESTAMPTZ;
  v_hol_cutover TIMESTAMPTZ;
  v_late_cutover_date DATE;
  v_auto_enabled BOOLEAN := false;
  v_absent_cutover DATE;
  v_row public.derived_leave_days%ROWTYPE;

  v_req_rec RECORD;
  v_req_dates DATE[];
  v_req_ids UUID[];
  v_att_ids UUID[];
  v_has_absent_trigger BOOLEAN;
  v_abs_rec RECORD;

  v_att_rec RECORD;
  v_pol public.company_leave_policy_versions%ROWTYPE;
  v_late_from DATE;
  v_late_starts INT;
  v_late_adds_sun BOOLEAN;
  v_second_start TIME;
  v_rank_bucket TEXT;
  v_cur_bucket TEXT := '';
  v_late_rank INT := 0;
  v_in_time TIME;
  v_sun_date DATE;
  v_req_ref UUID;
  v_changed BOOLEAN := false;
  v_late_sun_dates DATE[] := '{}';
  v_late_sun_att_ids JSONB := '[]'::JSONB;
  v_idx INT;
BEGIN
  IF p_employee_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM public._lock_employee_policy_scope(p_employee_id);
  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  SELECT
    sandwich_cutover_at,
    holiday_sandwich_cutover_at,
    (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE,
    COALESCE(auto_charges_enabled, false),
    auto_absent_cutover_date
  INTO v_sun_cutover, v_hol_cutover, v_late_cutover_date, v_auto_enabled, v_absent_cutover
  FROM public.leave_policy_engine_state
  WHERE id = 'active';

  v_sun_cutover := COALESCE(v_sun_cutover, '-infinity'::TIMESTAMPTZ);
  v_hol_cutover := COALESCE(v_hol_cutover, 'infinity'::TIMESTAMPTZ);
  v_late_cutover_date := COALESCE(v_late_cutover_date, DATE '9999-12-31');

  -- Collect Sunday dates still triggered by active late penalties >= starts_at
  FOR v_att_rec IN
    SELECT a.*
    FROM public.attendance a
    WHERE a.employee_id = p_employee_id
      AND a.attendance_date >= v_late_cutover_date
      AND a.is_late = true
      AND a.clock_in_at IS NOT NULL
      AND COALESCE(a.status, '') <> 'Absent'
      AND EXTRACT(DOW FROM a.attendance_date)::INT <> 0
      AND NOT public.is_holiday_date(a.attendance_date)
      AND NOT EXISTS (
        SELECT 1
        FROM public.leave_request_days lrd
        JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
        WHERE lrd.employee_id = p_employee_id
          AND lrd.leave_date = a.attendance_date
          AND lr.status = 'approved'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.derived_leave_days ad
        WHERE ad.employee_id = p_employee_id
          AND ad.charge_date = a.attendance_date
          AND ad.charge_kind = 'auto_half_day'
          AND ad.status = 'active'
      )
    ORDER BY a.attendance_date ASC
  LOOP
    v_pol := public._resolve_company_policy_row(v_att_rec.attendance_date);
    IF v_pol.id IS NULL OR NOT COALESCE((v_pol.settings->'late_penalty'->>'enabled')::BOOLEAN, false) THEN
      CONTINUE;
    END IF;
    v_late_from := COALESCE((v_pol.settings->'late_penalty'->>'count_from')::DATE, v_pol.effective_from);
    IF v_att_rec.attendance_date < v_late_from THEN
      CONTINUE;
    END IF;

    v_late_starts := COALESCE((v_pol.settings->'late_penalty'->>'starts_at')::INT, 3);
    v_late_adds_sun := COALESCE((v_pol.settings->'late_penalty'->>'adds_sunday_on_sat_or_mon_morning')::BOOLEAN, false);
    v_second_start := COALESCE((v_pol.settings->'half_day_sessions'->'second'->>'start')::TIME, TIME '15:00');

    v_rank_bucket := CASE
      WHEN COALESCE((v_pol.settings->'late_penalty'->>'resets_monthly')::BOOLEAN, true)
        THEN to_char(v_att_rec.attendance_date, 'YYYY-MM')
      ELSE 'cumulative'
    END;
    IF v_rank_bucket <> v_cur_bucket THEN
      v_cur_bucket := v_rank_bucket;
      v_late_rank := 0;
    END IF;
    v_late_rank := v_late_rank + 1;

    IF v_late_rank >= v_late_starts AND v_late_adds_sun THEN
      v_sun_date := NULL;
      IF EXTRACT(DOW FROM v_att_rec.attendance_date)::INT = 6 THEN
        v_sun_date := v_att_rec.attendance_date + 1;
      ELSIF EXTRACT(DOW FROM v_att_rec.attendance_date)::INT = 1 THEN
        v_in_time := (v_att_rec.clock_in_at AT TIME ZONE 'Asia/Kolkata')::TIME;
        IF v_in_time < v_second_start THEN
          v_sun_date := v_att_rec.attendance_date - 1;
        END IF;
      END IF;

      IF v_sun_date IS NOT NULL AND (v_last_closed = '' OR to_char(v_sun_date, 'YYYY-MM') > v_last_closed) THEN
        v_idx := array_position(v_late_sun_dates, v_sun_date);
        IF v_idx IS NULL THEN
          v_late_sun_dates := array_append(v_late_sun_dates, v_sun_date);
          v_late_sun_att_ids := v_late_sun_att_ids || jsonb_build_array(jsonb_build_array(v_att_rec.id));
        ELSE
          v_late_sun_att_ids := jsonb_set(
            v_late_sun_att_ids,
            ARRAY[(v_idx - 1)::TEXT],
            (v_late_sun_att_ids->((v_idx - 1)::INT)) || jsonb_build_array(v_att_rec.id)
          );
        END IF;
      END IF;
    END IF;
  END LOOP;

  FOR v_row IN
    SELECT d.*
    FROM public.derived_leave_days d
    WHERE d.employee_id = p_employee_id
      AND d.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
      AND d.status = 'active'
      AND (v_last_closed = '' OR d.month_key > v_last_closed)
    ORDER BY d.charge_date ASC
    FOR UPDATE
  LOOP
    v_req_ids := '{}';

    FOR v_req_rec IN
      SELECT lr.id, lr.duration_mode, lr.session, lr.created_at
      FROM public.leave_requests lr
      WHERE lr.employee_id = p_employee_id
        AND lr.status = 'approved'
        AND EXISTS (
          SELECT 1
          FROM public.leave_request_days lrd
          WHERE lrd.leave_request_id = lr.id
            AND lrd.leave_date BETWEEN (v_row.charge_date - 31) AND (v_row.charge_date + 31)
        )
      ORDER BY lr.id ASC
    LOOP
      IF v_row.charge_kind = 'sunday_sandwich' AND v_req_rec.created_at < v_sun_cutover THEN
        CONTINUE;
      END IF;
      IF v_row.charge_kind = 'holiday_sandwich' AND v_req_rec.created_at < v_hol_cutover THEN
        CONTINUE;
      END IF;

      SELECT COALESCE(array_agg(lrd.leave_date ORDER BY lrd.leave_date), '{}')
      INTO v_req_dates
      FROM public.leave_request_days lrd
      WHERE lrd.leave_request_id = v_req_rec.id;

      IF EXISTS (
        SELECT 1
        FROM public._compute_non_working_chain(
          v_req_dates,
          v_req_rec.duration_mode,
          v_req_rec.session,
          (v_row.charge_kind = 'holiday_sandwich'),
          v_last_closed
        ) c
        WHERE c.charge_date = v_row.charge_date
          AND c.charge_kind = v_row.charge_kind
      ) THEN
        v_req_ids := array_append(v_req_ids, v_req_rec.id);
      END IF;
    END LOOP;

    v_att_ids := '{}';
    IF v_row.charge_kind = 'sunday_sandwich' THEN
      v_idx := array_position(v_late_sun_dates, v_row.charge_date);
      IF v_idx IS NOT NULL THEN
        SELECT COALESCE(array_agg((x)::UUID), '{}')
        INTO v_att_ids
        FROM jsonb_array_elements_text(v_late_sun_att_ids->((v_idx - 1)::INT)) AS x;
      END IF;
    END IF;

    -- Also check active absent_leave rows triggering this sandwich via the SAME chain helper.
    -- Deliberately NOT gated on auto_charges_enabled so switching OFF never reverses existing sandwiches.
    v_has_absent_trigger := false;
    IF v_absent_cutover IS NOT NULL THEN
      FOR v_abs_rec IN
        SELECT ad.charge_date, ad.created_at
        FROM public.derived_leave_days ad
        WHERE ad.employee_id = p_employee_id
          AND ad.charge_kind = 'absent_leave'
          AND ad.status = 'active'
          AND ad.charge_date >= v_absent_cutover
          AND ad.charge_date BETWEEN (v_row.charge_date - 31) AND (v_row.charge_date + 31)
      LOOP
        IF v_row.charge_kind = 'sunday_sandwich' AND v_abs_rec.created_at < v_sun_cutover THEN
          CONTINUE;
        END IF;
        IF v_row.charge_kind = 'holiday_sandwich' AND v_abs_rec.created_at < v_hol_cutover THEN
          CONTINUE;
        END IF;

        IF EXISTS (
          SELECT 1
          FROM public._compute_non_working_chain(
            ARRAY[v_abs_rec.charge_date],
            'full_day'::public.leave_duration_mode,
            NULL,
            (v_row.charge_kind = 'holiday_sandwich'),
            v_last_closed
          ) c
          WHERE c.charge_date = v_row.charge_date
            AND c.charge_kind = v_row.charge_kind
        ) THEN
          v_has_absent_trigger := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;

    IF COALESCE(array_length(v_req_ids, 1), 0) > 0
       OR COALESCE(array_length(v_att_ids, 1), 0) > 0
       OR v_has_absent_trigger THEN
      IF v_row.source_request_ids IS DISTINCT FROM v_req_ids
         OR v_row.source_attendance_ids IS DISTINCT FROM v_att_ids THEN
        UPDATE public.derived_leave_days
        SET source_request_ids = v_req_ids,
            source_attendance_ids = v_att_ids,
            updated_at = now()
        WHERE id = v_row.id;
      END IF;
    ELSE
      UPDATE public.derived_leave_days
      SET status = 'reversed',
          reversed_at = now(),
          reversed_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Parent leave request cancelled'),
          updated_at = now()
      WHERE id = v_row.id;

      IF COALESCE(v_row.paid_portion, 0) > 0 THEN
        v_req_ref := NULL;
        IF COALESCE(array_length(v_row.source_request_ids, 1), 0) >= 1 THEN
          SELECT lr.id INTO v_req_ref FROM public.leave_requests lr WHERE lr.id = v_row.source_request_ids[1];
        END IF;

        INSERT INTO public.leave_transactions (
          employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
        ) VALUES (
          p_employee_id,
          v_row.month_key,
          'reversal',
          v_row.paid_portion,
          v_req_ref,
          CASE WHEN v_row.charge_kind = 'holiday_sandwich' THEN 'Holiday sandwich reversal' ELSE 'Sunday sandwich reversal' END,
          'derived_' || v_row.id::TEXT || '_reversal',
          auth.uid()
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        v_changed := true;
      END IF;

      INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
      VALUES (
        'leave.derived_reverse',
        auth.uid(),
        p_employee_id,
        jsonb_build_object(
          'derivedId', v_row.id,
          'chargeDate', v_row.charge_date,
          'chargeKind', v_row.charge_kind,
          'paidPortion', v_row.paid_portion,
          'lopPortion', v_row.lop_portion
        ),
        jsonb_build_object(
          'derivedId', v_row.id,
          'status', 'reversed',
          'refundedPaidPortion', v_row.paid_portion
        )
      );
    END IF;
  END LOOP;

  IF v_changed THEN
    PERFORM public.recompute_employee_balance(p_employee_id);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._sync_derived_sandwiches_for_employee(UUID, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._sync_late_penalties_for_employee(
  p_employee_id UUID,
  p_reason TEXT DEFAULT 'Attendance late sync'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_late_cutover_date DATE;
  v_auto_half_cutover DATE;

  v_att_rec RECORD;
  v_pol public.company_leave_policy_versions%ROWTYPE;
  v_sun_pol public.company_leave_policy_versions%ROWTYPE;
  v_late_from DATE;
  v_late_starts INT;
  v_late_ded NUMERIC(3,2);
  v_late_resets BOOLEAN;
  v_late_adds_sun BOOLEAN;
  v_second_start TIME;
  v_att_month TEXT;
  v_rank_bucket TEXT;
  v_cur_bucket TEXT := '';
  v_late_rank INT := 0;
  v_in_time TIME;
  v_sun_date DATE;
  v_idx INT;

  v_exp_dates DATE[] := '{}';
  v_exp_kinds TEXT[] := '{}';
  v_exp_portions NUMERIC(3,2)[] := '{}';
  v_exp_pol_ids UUID[] := '{}';
  v_exp_att_ids JSONB := '[]'::JSONB;
  v_exp_codes TEXT[] := '{}';
  v_exp_texts TEXT[] := '{}';

  v_late_sun_dates DATE[] := '{}';
  v_late_sun_att_ids JSONB := '[]'::JSONB;

  v_existing public.derived_leave_days%ROWTYPE;
  v_changed BOOLEAN := false;
  v_bal JSONB;
  v_avail NUMERIC(6,2) := 0;
  v_item RECORD;
  v_att_ids UUID[];
  v_paid NUMERIC(3,2);
  v_lop NUMERIC(3,2);
  v_month_key TEXT;
  v_new_id UUID;
  v_merged_att UUID[];
  v_sun_enabled BOOLEAN;
BEGIN
  IF p_employee_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM public._lock_employee_policy_scope(p_employee_id);
  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id;
  IF v_emp.id IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  SELECT
    (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE,
    auto_half_day_cutover_date
  INTO v_late_cutover_date, v_auto_half_cutover
  FROM public.leave_policy_engine_state
  WHERE id = 'active';

  IF v_late_cutover_date IS NULL THEN
    RETURN;
  END IF;

  FOR v_att_rec IN
    SELECT a.*
    FROM public.attendance a
    WHERE a.employee_id = p_employee_id
      AND a.attendance_date >= v_late_cutover_date
      AND a.is_late = true
      AND a.clock_in_at IS NOT NULL
      AND COALESCE(a.status, '') <> 'Absent'
      AND EXTRACT(DOW FROM a.attendance_date)::INT <> 0
      AND NOT public.is_holiday_date(a.attendance_date)
      AND NOT EXISTS (
        SELECT 1
        FROM public.leave_request_days lrd
        JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
        WHERE lrd.employee_id = p_employee_id
          AND lrd.leave_date = a.attendance_date
          AND lr.status = 'approved'
      )
      -- Rule 5 precedence: active auto_half_day replaces late_penalty on the same date (max 0.5 lost)
      AND NOT EXISTS (
        SELECT 1
        FROM public.derived_leave_days ad
        WHERE ad.employee_id = p_employee_id
          AND ad.charge_date = a.attendance_date
          AND ad.charge_kind = 'auto_half_day'
          AND ad.status = 'active'
          AND v_auto_half_cutover IS NOT NULL
          AND ad.charge_date >= v_auto_half_cutover
      )
    ORDER BY a.attendance_date ASC
  LOOP
    v_pol := public._resolve_company_policy_row(v_att_rec.attendance_date);
    IF v_pol.id IS NULL OR NOT COALESCE((v_pol.settings->'late_penalty'->>'enabled')::BOOLEAN, false) THEN
      CONTINUE;
    END IF;

    v_late_from := COALESCE((v_pol.settings->'late_penalty'->>'count_from')::DATE, v_pol.effective_from);
    IF v_att_rec.attendance_date < v_late_from THEN
      CONTINUE;
    END IF;

    v_late_starts := COALESCE((v_pol.settings->'late_penalty'->>'starts_at')::INT, 3);
    v_late_ded := COALESCE((v_pol.settings->'late_penalty'->>'deduction_per_late')::NUMERIC, 0.5);
    v_late_ded := CASE WHEN v_late_ded >= 1.0 THEN 1.0 ELSE 0.5 END;
    v_late_resets := COALESCE((v_pol.settings->'late_penalty'->>'resets_monthly')::BOOLEAN, true);
    v_late_adds_sun := COALESCE((v_pol.settings->'late_penalty'->>'adds_sunday_on_sat_or_mon_morning')::BOOLEAN, false);
    v_second_start := COALESCE((v_pol.settings->'half_day_sessions'->'second'->>'start')::TIME, TIME '15:00');

    v_att_month := to_char(v_att_rec.attendance_date, 'YYYY-MM');
    v_rank_bucket := CASE WHEN v_late_resets THEN v_att_month ELSE 'cumulative' END;
    IF v_rank_bucket <> v_cur_bucket THEN
      v_cur_bucket := v_rank_bucket;
      v_late_rank := 0;
    END IF;
    v_late_rank := v_late_rank + 1;

    IF v_last_closed <> '' AND v_att_month <= v_last_closed THEN
      CONTINUE;
    END IF;

    IF v_late_rank >= v_late_starts THEN
      v_exp_dates := array_append(v_exp_dates, v_att_rec.attendance_date);
      v_exp_kinds := array_append(v_exp_kinds, 'late_penalty');
      v_exp_portions := array_append(v_exp_portions, v_late_ded);
      v_exp_pol_ids := array_append(v_exp_pol_ids, v_pol.id);
      v_exp_att_ids := v_exp_att_ids || jsonb_build_array(jsonb_build_array(v_att_rec.id));
      v_exp_codes := array_append(v_exp_codes, 'late_penalty_' || v_late_rank::TEXT);
      v_exp_texts := array_append(
        v_exp_texts,
        format(
          'Late #%s on %s — %s day deduction from your leave balance.',
          v_late_rank,
          to_char(v_att_rec.attendance_date, 'DD Mon YYYY'),
          v_late_ded
        )
      );

      IF v_late_adds_sun THEN
        v_sun_date := NULL;
        IF EXTRACT(DOW FROM v_att_rec.attendance_date)::INT = 6 THEN
          v_sun_date := v_att_rec.attendance_date + 1;
        ELSIF EXTRACT(DOW FROM v_att_rec.attendance_date)::INT = 1 THEN
          v_in_time := (v_att_rec.clock_in_at AT TIME ZONE 'Asia/Kolkata')::TIME;
          IF v_in_time < v_second_start THEN
            v_sun_date := v_att_rec.attendance_date - 1;
          END IF;
        END IF;

        IF v_sun_date IS NOT NULL AND (v_last_closed = '' OR to_char(v_sun_date, 'YYYY-MM') > v_last_closed) THEN
          v_idx := array_position(v_late_sun_dates, v_sun_date);
          IF v_idx IS NULL THEN
            v_late_sun_dates := array_append(v_late_sun_dates, v_sun_date);
            v_late_sun_att_ids := v_late_sun_att_ids || jsonb_build_array(jsonb_build_array(v_att_rec.id));
          ELSE
            v_late_sun_att_ids := jsonb_set(
              v_late_sun_att_ids,
              ARRAY[(v_idx - 1)::TEXT],
              (v_late_sun_att_ids->((v_idx - 1)::INT)) || jsonb_build_array(v_att_rec.id)
            );
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  FOR v_idx IN 1 .. COALESCE(array_length(v_late_sun_dates, 1), 0) LOOP
    v_sun_date := v_late_sun_dates[v_idx];
    v_sun_pol := public._resolve_company_policy_row(v_sun_date);
    v_sun_enabled := (v_sun_pol.id IS NOT NULL AND COALESCE((v_sun_pol.settings->'sunday_sandwich'->>'enabled')::BOOLEAN, false));
    IF NOT v_sun_enabled THEN
      CONTINUE;
    END IF;

    v_exp_dates := array_append(v_exp_dates, v_sun_date);
    v_exp_kinds := array_append(v_exp_kinds, 'sunday_sandwich');
    v_exp_portions := array_append(v_exp_portions, 1.0::NUMERIC(3,2));
    v_exp_pol_ids := array_append(v_exp_pol_ids, v_sun_pol.id);
    v_exp_att_ids := v_exp_att_ids || jsonb_build_array(v_late_sun_att_ids->((v_idx - 1)::INT));
    v_exp_codes := array_append(v_exp_codes, 'late_penalty_sunday_sandwich');
    v_exp_texts := array_append(
      v_exp_texts,
      'Late penalty #3+ on Saturday or Monday first half — Sunday counted under company leave policy.'
    );
  END LOOP;

  FOR v_existing IN
    SELECT d.*
    FROM public.derived_leave_days d
    WHERE d.employee_id = p_employee_id
      AND d.charge_kind = 'late_penalty'
      AND d.status = 'active'
      AND (v_last_closed = '' OR d.month_key > v_last_closed)
    ORDER BY d.charge_date ASC
    FOR UPDATE
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM unnest(v_exp_dates, v_exp_kinds) AS e(dt, kd)
      WHERE e.kd = 'late_penalty'
        AND e.dt = v_existing.charge_date
    ) THEN
      UPDATE public.derived_leave_days
      SET status = 'reversed',
          reversed_at = now(),
          reversed_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Late penalty reversed'),
          updated_at = now()
      WHERE id = v_existing.id;

      IF COALESCE(v_existing.paid_portion, 0) > 0 THEN
        INSERT INTO public.leave_transactions (
          employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
        ) VALUES (
          p_employee_id,
          v_existing.month_key,
          'reversal',
          v_existing.paid_portion,
          'Late penalty reversal',
          'derived_' || v_existing.id::TEXT || '_reversal',
          auth.uid()
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;

      INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
      VALUES (
        'leave.derived_reverse',
        auth.uid(),
        p_employee_id,
        jsonb_build_object(
          'derivedId', v_existing.id,
          'chargeDate', v_existing.charge_date,
          'chargeKind', v_existing.charge_kind,
          'paidPortion', v_existing.paid_portion,
          'lopPortion', v_existing.lop_portion
        ),
        jsonb_build_object(
          'derivedId', v_existing.id,
          'status', 'reversed',
          'refundedPaidPortion', v_existing.paid_portion
        )
      );

      v_changed := true;
    END IF;
  END LOOP;

  IF v_changed THEN
    PERFORM public.recompute_employee_balance(p_employee_id);
    v_changed := false;
  END IF;

  PERFORM public._sync_derived_sandwiches_for_employee(p_employee_id, COALESCE(NULLIF(trim(p_reason), ''), 'Late penalty sync'));

  v_bal := public._leave_balance_internal(p_employee_id);
  v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));

  FOR v_item IN
    SELECT
      u.dt,
      u.kd,
      u.pt,
      u.pol_id,
      COALESCE(v_exp_att_ids->((u.ord - 1)::INT), '[]'::JSONB) AS att_ids_json,
      u.rc,
      u.rt
    FROM unnest(v_exp_dates, v_exp_kinds, v_exp_portions, v_exp_pol_ids, v_exp_codes, v_exp_texts)
      WITH ORDINALITY AS u(dt, kd, pt, pol_id, rc, rt, ord)
    ORDER BY u.dt ASC, CASE WHEN u.kd = 'late_penalty' THEN 0 ELSE 1 END ASC
  LOOP
    SELECT COALESCE(array_agg((x)::UUID), '{}')
    INTO v_att_ids
    FROM jsonb_array_elements_text(v_item.att_ids_json) AS x;

    IF v_item.kd = 'sunday_sandwich' THEN
      SELECT d.* INTO v_existing
      FROM public.derived_leave_days d
      WHERE d.employee_id = p_employee_id
        AND d.charge_date = v_item.dt
        AND d.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
        AND d.status = 'active'
      FOR UPDATE;

      IF v_existing.id IS NOT NULL THEN
        IF v_existing.charge_kind = 'sunday_sandwich' THEN
          SELECT COALESCE(array_agg(DISTINCT u_id), '{}')
          INTO v_merged_att
          FROM unnest(COALESCE(v_existing.source_attendance_ids, '{}'::UUID[]) || v_att_ids) AS u_id;

          IF v_existing.source_attendance_ids IS DISTINCT FROM v_merged_att THEN
            UPDATE public.derived_leave_days
            SET source_attendance_ids = v_merged_att,
                updated_at = now()
            WHERE id = v_existing.id;
          END IF;
        END IF;
        CONTINUE;
      END IF;
    ELSE
      SELECT d.* INTO v_existing
      FROM public.derived_leave_days d
      WHERE d.employee_id = p_employee_id
        AND d.charge_date = v_item.dt
        AND d.charge_kind = 'late_penalty'
        AND d.status = 'active'
      FOR UPDATE;

      IF v_existing.id IS NOT NULL THEN
        IF v_existing.source_attendance_ids IS DISTINCT FROM v_att_ids
           OR v_existing.reason_code IS DISTINCT FROM v_item.rc
           OR v_existing.reason_text IS DISTINCT FROM v_item.rt THEN
          UPDATE public.derived_leave_days
          SET source_attendance_ids = v_att_ids,
              reason_code = v_item.rc,
              reason_text = v_item.rt,
              updated_at = now()
          WHERE id = v_existing.id;
        END IF;
        CONTINUE;
      END IF;
    END IF;

    IF v_avail >= 0.5 THEN
      v_paid := LEAST(v_item.pt, floor(v_avail * 2.0) / 2.0);
      v_lop := ROUND((v_item.pt - v_paid)::NUMERIC, 2);
      v_avail := ROUND((v_avail - v_paid)::NUMERIC, 2);
    ELSE
      v_paid := 0;
      v_lop := v_item.pt;
    END IF;

    v_month_key := to_char(v_item.dt, 'YYYY-MM');
    v_new_id := NULL;
    BEGIN
      INSERT INTO public.derived_leave_days (
        employee_id, policy_version_id, charge_date, charge_kind,
        portion, paid_portion, lop_portion,
        source_request_ids, source_attendance_ids,
        reason_code, reason_text, month_key, status, created_by
      ) VALUES (
        p_employee_id,
        v_item.pol_id,
        v_item.dt,
        v_item.kd,
        v_item.pt,
        v_paid,
        v_lop,
        '{}',
        v_att_ids,
        v_item.rc,
        v_item.rt,
        v_month_key,
        'active',
        auth.uid()
      )
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_new_id;
    EXCEPTION WHEN unique_violation THEN
      v_new_id := NULL;
    END;

    IF v_new_id IS NULL THEN
      CONTINUE;
    END IF;

    IF v_paid > 0 THEN
      INSERT INTO public.leave_transactions (
        employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
      ) VALUES (
        p_employee_id,
        v_month_key,
        'leave_used',
        -v_paid,
        CASE WHEN v_item.kd = 'late_penalty' THEN 'Late penalty debit' ELSE 'Sunday sandwich debit' END,
        'derived_' || v_new_id::TEXT || '_debit',
        auth.uid()
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      v_changed := true;
    END IF;

    INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
    VALUES (
      'leave.derived_create',
      auth.uid(),
      p_employee_id,
      jsonb_build_object(
        'derivedId', v_new_id,
        'chargeDate', v_item.dt,
        'chargeKind', v_item.kd,
        'paidPortion', v_paid,
        'lopPortion', v_lop
      )
    );
  END LOOP;

  IF v_changed THEN
    PERFORM public.recompute_employee_balance(p_employee_id);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._sync_late_penalties_for_employee(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Core internal engine: _sync_auto_attendance_charges
--    Handles auto_half_day (0.5) & absent_leave (1.0) + sandwich triggers
--    Strictly guarded by auto_charges_enabled, cutover dates, and closed months.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._sync_auto_attendance_charges(
  p_employee_id UUID,
  p_reason TEXT DEFAULT 'Auto attendance charge sync',
  p_from_date DATE DEFAULT NULL,
  p_to_date DATE DEFAULT NULL,
  p_include_absent BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_state public.leave_policy_engine_state%ROWTYPE;
  v_last_closed TEXT;
  v_today DATE := public.ist_today();
  v_yesterday DATE := v_today - 1;
  v_auto_enabled BOOLEAN := false;
  v_half_cutover DATE;
  v_absent_cutover DATE;
  v_sun_cutover TIMESTAMPTZ;
  v_hol_cutover TIMESTAMPTZ;
  v_range_from DATE;
  v_range_to DATE;

  v_changed BOOLEAN := false;
  v_created INT := 0;
  v_reversed INT := 0;

  v_existing public.derived_leave_days%ROWTYPE;
  v_att public.attendance%ROWTYPE;
  v_metrics RECORD;
  v_has_approved_leave BOOLEAN;
  v_has_any_leave BOOLEAN;
  v_still_qualifies BOOLEAN;
  v_bal JSONB;
  v_avail NUMERIC(6,2) := 0;
  v_paid NUMERIC(3,2);
  v_lop NUMERIC(3,2);
  v_month_key TEXT;
  v_new_id UUID;
  v_pol public.company_leave_policy_versions%ROWTYPE;
  v_dt DATE;
  v_chain_rec RECORD;
  v_chain_new_id UUID;
  v_chain_paid NUMERIC(3,2);
  v_chain_lop NUMERIC(3,2);
  v_chain_month TEXT;
  v_late_existing public.derived_leave_days%ROWTYPE;
  v_late_refunded BOOLEAN := false;
BEGIN
  IF p_employee_id IS NULL THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'no_employee');
  END IF;

  PERFORM public._lock_employee_policy_scope(p_employee_id);
  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id;
  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'employee_not_found');
  END IF;

  SELECT * INTO v_state FROM public.leave_policy_engine_state WHERE id = 'active';
  v_auto_enabled := COALESCE(v_state.auto_charges_enabled, false);

  v_half_cutover := v_state.auto_half_day_cutover_date;
  v_absent_cutover := v_state.auto_absent_cutover_date;
  IF v_half_cutover IS NULL AND v_absent_cutover IS NULL THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'no_cutover');
  END IF;

  -- Note: sections A & B (reversals) and sandwich re-sync ALWAYS run even when
  -- auto_charges_enabled is FALSE. Only creating NEW charges (sections C & D)
  -- requires v_auto_enabled = true.

  v_sun_cutover := COALESCE(v_state.sandwich_cutover_at, '-infinity'::TIMESTAMPTZ);
  v_hol_cutover := COALESCE(v_state.holiday_sandwich_cutover_at, 'infinity'::TIMESTAMPTZ);

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  v_range_to := LEAST(COALESCE(p_to_date, v_today), v_today);

  -- A. Reverse any open-month auto_half_day rows (>= cutover) that no longer qualify
  IF v_half_cutover IS NOT NULL THEN
    FOR v_existing IN
      SELECT d.*
      FROM public.derived_leave_days d
      WHERE d.employee_id = p_employee_id
        AND d.charge_kind = 'auto_half_day'
        AND d.status = 'active'
        AND d.charge_date >= v_half_cutover
        AND (v_last_closed = '' OR d.month_key > v_last_closed)
        AND (p_from_date IS NULL OR d.charge_date >= p_from_date)
        AND (p_to_date IS NULL OR d.charge_date <= p_to_date)
      ORDER BY d.charge_date ASC
      FOR UPDATE
    LOOP
      v_still_qualifies := false;

      SELECT * INTO v_att
      FROM public.attendance a
      WHERE a.employee_id = p_employee_id
        AND a.attendance_date = v_existing.charge_date;

      IF v_att.id IS NOT NULL
         AND v_att.clock_in_at IS NOT NULL
         AND v_att.clock_out_at IS NOT NULL
         AND EXTRACT(DOW FROM v_existing.charge_date)::INT <> 0
         AND NOT public.is_holiday_date(v_existing.charge_date) THEN
        SELECT EXISTS (
          SELECT 1
          FROM public.leave_request_days lrd
          JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
          WHERE lrd.employee_id = p_employee_id
            AND lrd.leave_date = v_existing.charge_date
            AND lr.status = 'approved'
        ) INTO v_has_approved_leave;

        IF NOT v_has_approved_leave THEN
          SELECT * INTO v_metrics
          FROM public.compute_attendance_metrics(v_att.clock_in_at, v_att.clock_out_at, v_att.attendance_date);
          IF v_metrics.status = 'Half Day' THEN
            v_still_qualifies := true;
          END IF;
        END IF;
      END IF;

      IF NOT v_still_qualifies THEN
        UPDATE public.derived_leave_days
        SET status = 'reversed',
            reversed_at = now(),
            reversed_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Attendance updated'),
            updated_at = now()
        WHERE id = v_existing.id;

        IF COALESCE(v_existing.paid_portion, 0) > 0 THEN
          INSERT INTO public.leave_transactions (
            employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
          ) VALUES (
            p_employee_id,
            v_existing.month_key,
            'reversal',
            v_existing.paid_portion,
            'Auto half-day leave reversal',
            'derived_' || v_existing.id::TEXT || '_reversal',
            auth.uid()
          )
          ON CONFLICT (idempotency_key) DO NOTHING;
          v_changed := true;
        END IF;

        INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
        VALUES (
          'leave.derived_reverse',
          auth.uid(),
          p_employee_id,
          jsonb_build_object(
            'derivedId', v_existing.id,
            'chargeDate', v_existing.charge_date,
            'chargeKind', v_existing.charge_kind,
            'paidPortion', v_existing.paid_portion,
            'lopPortion', v_existing.lop_portion
          ),
          jsonb_build_object(
            'derivedId', v_existing.id,
            'status', 'reversed',
            'refundedPaidPortion', v_existing.paid_portion
          )
        );
        v_reversed := v_reversed + 1;
      END IF;
    END LOOP;
  END IF;

  -- B. Reverse any open-month absent_leave rows (>= cutover) that no longer qualify
  IF v_absent_cutover IS NOT NULL THEN
    FOR v_existing IN
      SELECT d.*
      FROM public.derived_leave_days d
      WHERE d.employee_id = p_employee_id
        AND d.charge_kind = 'absent_leave'
        AND d.status = 'active'
        AND d.charge_date >= v_absent_cutover
        AND (v_last_closed = '' OR d.month_key > v_last_closed)
        AND (p_from_date IS NULL OR d.charge_date >= p_from_date)
        AND (p_to_date IS NULL OR d.charge_date <= p_to_date)
      ORDER BY d.charge_date ASC
      FOR UPDATE
    LOOP
      v_still_qualifies := false;

      IF v_existing.charge_date < v_today
         AND v_existing.charge_date >= v_emp.joining_date
         AND EXTRACT(DOW FROM v_existing.charge_date)::INT <> 0
         AND NOT public.is_holiday_date(v_existing.charge_date) THEN
        SELECT EXISTS (
          SELECT 1 FROM public.attendance a
          WHERE a.employee_id = p_employee_id
            AND a.attendance_date = v_existing.charge_date
            AND a.clock_in_at IS NOT NULL
        ) INTO v_still_qualifies;

        IF NOT v_still_qualifies THEN
          SELECT EXISTS (
            SELECT 1
            FROM public.leave_request_days lrd
            JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
            WHERE lrd.employee_id = p_employee_id
              AND lrd.leave_date = v_existing.charge_date
              AND lr.status IN ('approved', 'pending')
          ) INTO v_has_any_leave;
          v_still_qualifies := NOT v_has_any_leave;
        ELSE
          v_still_qualifies := false;
        END IF;
      END IF;

      IF NOT v_still_qualifies THEN
        UPDATE public.derived_leave_days
        SET status = 'reversed',
            reversed_at = now(),
            reversed_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Absence cleared'),
            updated_at = now()
        WHERE id = v_existing.id;

        IF COALESCE(v_existing.paid_portion, 0) > 0 THEN
          INSERT INTO public.leave_transactions (
            employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
          ) VALUES (
            p_employee_id,
            v_existing.month_key,
            'reversal',
            v_existing.paid_portion,
            'Auto absent leave reversal',
            'derived_' || v_existing.id::TEXT || '_reversal',
            auth.uid()
          )
          ON CONFLICT (idempotency_key) DO NOTHING;
          v_changed := true;
        END IF;

        INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
        VALUES (
          'leave.derived_reverse',
          auth.uid(),
          p_employee_id,
          jsonb_build_object(
            'derivedId', v_existing.id,
            'chargeDate', v_existing.charge_date,
            'chargeKind', v_existing.charge_kind,
            'paidPortion', v_existing.paid_portion,
            'lopPortion', v_existing.lop_portion
          ),
          jsonb_build_object(
            'derivedId', v_existing.id,
            'status', 'reversed',
            'refundedPaidPortion', v_existing.paid_portion
          )
        );
        v_reversed := v_reversed + 1;
      END IF;
    END LOOP;
  END IF;

  IF v_changed THEN
    PERFORM public.recompute_employee_balance(p_employee_id);
    v_changed := false;
  END IF;

  -- Re-sync sandwiches after any absent_leave reversals (reverses orphaned sandwiches once)
  PERFORM public._sync_derived_sandwiches_for_employee(p_employee_id, COALESCE(NULLIF(trim(p_reason), ''), 'Auto charge sync'));

  -- C. Create new auto_half_day rows for completed half-day attendance (>= cutover)
  IF v_auto_enabled AND v_half_cutover IS NOT NULL THEN
    v_range_from := GREATEST(v_half_cutover, COALESCE(p_from_date, v_half_cutover));

    -- Precedence Rule 5: if any qualifying auto_half_day date currently has an active
    -- late_penalty, reverse that late_penalty BEFORE allocating auto_half_day so the
    -- refunded balance is immediately available to pay the half day (max 0.5 lost).
    FOR v_att IN
      SELECT a.*
      FROM public.attendance a
      WHERE a.employee_id = p_employee_id
        AND a.attendance_date BETWEEN v_range_from AND v_range_to
        AND a.clock_in_at IS NOT NULL
        AND a.clock_out_at IS NOT NULL
        AND EXTRACT(DOW FROM a.attendance_date)::INT <> 0
        AND NOT public.is_holiday_date(a.attendance_date)
        AND (v_last_closed = '' OR to_char(a.attendance_date, 'YYYY-MM') > v_last_closed)
        AND NOT EXISTS (
          SELECT 1
          FROM public.leave_request_days lrd
          JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
          WHERE lrd.employee_id = p_employee_id
            AND lrd.leave_date = a.attendance_date
            AND lr.status = 'approved'
        )
      ORDER BY a.attendance_date ASC
    LOOP
      SELECT * INTO v_metrics
      FROM public.compute_attendance_metrics(v_att.clock_in_at, v_att.clock_out_at, v_att.attendance_date);
      IF v_metrics.status <> 'Half Day' THEN
        CONTINUE;
      END IF;

      SELECT d.* INTO v_late_existing
      FROM public.derived_leave_days d
      WHERE d.employee_id = p_employee_id
        AND d.charge_date = v_att.attendance_date
        AND d.charge_kind = 'late_penalty'
        AND d.status = 'active'
      FOR UPDATE;

      IF v_late_existing.id IS NOT NULL THEN
        UPDATE public.derived_leave_days
        SET status = 'reversed',
            reversed_at = now(),
            reversed_reason = 'Superseded by auto half-day leave on the same date',
            updated_at = now()
        WHERE id = v_late_existing.id;

        IF COALESCE(v_late_existing.paid_portion, 0) > 0 THEN
          INSERT INTO public.leave_transactions (
            employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
          ) VALUES (
            p_employee_id,
            v_late_existing.month_key,
            'reversal',
            v_late_existing.paid_portion,
            'Late penalty superseded by auto half-day',
            'derived_' || v_late_existing.id::TEXT || '_reversal',
            auth.uid()
          )
          ON CONFLICT (idempotency_key) DO NOTHING;
          v_late_refunded := true;
        END IF;
      END IF;
    END LOOP;

    IF v_late_refunded THEN
      PERFORM public.recompute_employee_balance(p_employee_id);
      v_late_refunded := false;
    END IF;

    v_bal := public._leave_balance_internal(p_employee_id);
    v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));

    FOR v_att IN
      SELECT a.*
      FROM public.attendance a
      WHERE a.employee_id = p_employee_id
        AND a.attendance_date BETWEEN v_range_from AND v_range_to
        AND a.clock_in_at IS NOT NULL
        AND a.clock_out_at IS NOT NULL
        AND EXTRACT(DOW FROM a.attendance_date)::INT <> 0
        AND NOT public.is_holiday_date(a.attendance_date)
        AND (v_last_closed = '' OR to_char(a.attendance_date, 'YYYY-MM') > v_last_closed)
        AND NOT EXISTS (
          SELECT 1
          FROM public.leave_request_days lrd
          JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
          WHERE lrd.employee_id = p_employee_id
            AND lrd.leave_date = a.attendance_date
            AND lr.status = 'approved'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.derived_leave_days ad
          WHERE ad.employee_id = p_employee_id
            AND ad.charge_date = a.attendance_date
            AND ad.charge_kind = 'auto_half_day'
            AND ad.status = 'active'
        )
      ORDER BY a.attendance_date ASC
    LOOP
      SELECT * INTO v_metrics
      FROM public.compute_attendance_metrics(v_att.clock_in_at, v_att.clock_out_at, v_att.attendance_date);
      IF v_metrics.status <> 'Half Day' THEN
        CONTINUE;
      END IF;

      IF v_avail >= 0.5 THEN
        v_paid := 0.50;
        v_lop := 0.00;
        v_avail := ROUND((v_avail - 0.50)::NUMERIC, 2);
      ELSE
        v_paid := 0.00;
        v_lop := 0.50;
      END IF;

      v_month_key := to_char(v_att.attendance_date, 'YYYY-MM');
      v_pol := public._resolve_company_policy_row(v_att.attendance_date);
      v_new_id := NULL;

      BEGIN
        INSERT INTO public.derived_leave_days (
          employee_id, policy_version_id, charge_date, charge_kind,
          portion, paid_portion, lop_portion,
          source_request_ids, source_attendance_ids,
          reason_code, reason_text, month_key, status, created_by
        ) VALUES (
          p_employee_id,
          v_pol.id,
          v_att.attendance_date,
          'auto_half_day',
          0.50,
          v_paid,
          v_lop,
          '{}',
          ARRAY[v_att.id],
          'auto_half_day',
          CASE
            WHEN v_lop > 0 THEN format('Worked half day on %s — 0.5 day marked as LOP (leave balance was 0).', to_char(v_att.attendance_date, 'DD Mon YYYY'))
            ELSE format('Worked half day on %s — 0.5 day taken from your leave balance.', to_char(v_att.attendance_date, 'DD Mon YYYY'))
          END,
          v_month_key,
          'active',
          auth.uid()
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_new_id;
      EXCEPTION WHEN unique_violation THEN
        v_new_id := NULL;
      END;

      IF v_new_id IS NULL THEN
        CONTINUE;
      END IF;

      IF v_paid > 0 THEN
        INSERT INTO public.leave_transactions (
          employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
        ) VALUES (
          p_employee_id,
          v_month_key,
          'leave_used',
          -v_paid,
          'Auto half-day leave debit',
          'derived_' || v_new_id::TEXT || '_debit',
          auth.uid()
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
        v_changed := true;
      END IF;

      INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
      VALUES (
        'leave.derived_create',
        auth.uid(),
        p_employee_id,
        jsonb_build_object(
          'derivedId', v_new_id,
          'chargeDate', v_att.attendance_date,
          'chargeKind', 'auto_half_day',
          'paidPortion', v_paid,
          'lopPortion', v_lop
        )
      );

      PERFORM public._notify_auto_charge(p_employee_id, v_new_id, 'auto_half_day', v_att.attendance_date, v_paid, v_lop);
      v_created := v_created + 1;
    END LOOP;
  END IF;

  -- D. Create new absent_leave rows for past working days (>= cutover, < today IST)
  IF v_auto_enabled AND p_include_absent AND v_absent_cutover IS NOT NULL THEN
    v_range_from := GREATEST(v_absent_cutover, v_emp.joining_date, COALESCE(p_from_date, v_absent_cutover));
    v_range_to := LEAST(COALESCE(p_to_date, v_yesterday), v_yesterday);

    IF v_range_from <= v_range_to THEN
      IF v_changed THEN
        PERFORM public.recompute_employee_balance(p_employee_id);
        v_changed := false;
      END IF;

      v_bal := public._leave_balance_internal(p_employee_id);
      v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));

      v_dt := v_range_from;
      WHILE v_dt <= v_range_to LOOP
        IF EXTRACT(DOW FROM v_dt)::INT <> 0
           AND NOT public.is_holiday_date(v_dt)
           AND (v_last_closed = '' OR to_char(v_dt, 'YYYY-MM') > v_last_closed)
           AND NOT EXISTS (
             SELECT 1 FROM public.attendance a
             WHERE a.employee_id = p_employee_id
               AND a.attendance_date = v_dt
               AND a.clock_in_at IS NOT NULL
           )
           AND NOT EXISTS (
             SELECT 1
             FROM public.leave_request_days lrd
             JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
             WHERE lrd.employee_id = p_employee_id
               AND lrd.leave_date = v_dt
               AND lr.status IN ('approved', 'pending')
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.derived_leave_days ad
             WHERE ad.employee_id = p_employee_id
               AND ad.charge_date = v_dt
               AND ad.charge_kind = 'absent_leave'
               AND ad.status = 'active'
           ) THEN
          IF v_avail >= 0.5 THEN
            v_paid := LEAST(1.00, floor(v_avail * 2.0) / 2.0);
            v_lop := ROUND((1.00 - v_paid)::NUMERIC, 2);
            v_avail := ROUND((v_avail - v_paid)::NUMERIC, 2);
          ELSE
            v_paid := 0.00;
            v_lop := 1.00;
          END IF;

          v_month_key := to_char(v_dt, 'YYYY-MM');
          v_pol := public._resolve_company_policy_row(v_dt);
          v_new_id := NULL;

          BEGIN
            INSERT INTO public.derived_leave_days (
              employee_id, policy_version_id, charge_date, charge_kind,
              portion, paid_portion, lop_portion,
              source_request_ids, source_attendance_ids,
              reason_code, reason_text, month_key, status, created_by
            ) VALUES (
              p_employee_id,
              v_pol.id,
              v_dt,
              'absent_leave',
              1.00,
              v_paid,
              v_lop,
              '{}',
              '{}',
              'auto_absent_leave',
              CASE
                WHEN v_lop >= 1.00 THEN format('No check-in on %s — 1 day marked as LOP (leave balance was 0).', to_char(v_dt, 'DD Mon YYYY'))
                WHEN v_lop > 0 THEN format('No check-in on %s — %s day from your leave balance, %s day LOP.', to_char(v_dt, 'DD Mon YYYY'), v_paid, v_lop)
                ELSE format('No check-in on %s — 1 day taken from your leave balance.', to_char(v_dt, 'DD Mon YYYY'))
              END,
              v_month_key,
              'active',
              auth.uid()
            )
            ON CONFLICT DO NOTHING
            RETURNING id INTO v_new_id;
          EXCEPTION WHEN unique_violation THEN
            v_new_id := NULL;
          END;

          IF v_new_id IS NOT NULL THEN
            IF v_paid > 0 THEN
              INSERT INTO public.leave_transactions (
                employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
              ) VALUES (
                p_employee_id,
                v_month_key,
                'leave_used',
                -v_paid,
                'Auto absent leave debit',
                'derived_' || v_new_id::TEXT || '_debit',
                auth.uid()
              )
              ON CONFLICT (idempotency_key) DO NOTHING;
              v_changed := true;
            END IF;

            INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
            VALUES (
              'leave.derived_create',
              auth.uid(),
              p_employee_id,
              jsonb_build_object(
                'derivedId', v_new_id,
                'chargeDate', v_dt,
                'chargeKind', 'absent_leave',
                'paidPortion', v_paid,
                'lopPortion', v_lop
              )
            );

            PERFORM public._notify_auto_charge(p_employee_id, v_new_id, 'auto_absent_leave', v_dt, v_paid, v_lop);
            v_created := v_created + 1;

            -- Trigger Sunday/holiday sandwich via the EXACT existing chain helper
            FOR v_chain_rec IN
              SELECT *
              FROM public._compute_non_working_chain(
                ARRAY[v_dt],
                'full_day'::public.leave_duration_mode,
                NULL,
                true,
                v_last_closed
              )
              ORDER BY charge_date ASC
            LOOP
              IF v_chain_rec.charge_kind = 'sunday_sandwich' AND now() < v_sun_cutover THEN
                CONTINUE;
              END IF;
              IF v_chain_rec.charge_kind = 'holiday_sandwich' AND now() < v_hol_cutover THEN
                CONTINUE;
              END IF;
              IF EXISTS (
                SELECT 1 FROM public.derived_leave_days sd
                WHERE sd.employee_id = p_employee_id
                  AND sd.charge_date = v_chain_rec.charge_date
                  AND sd.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
                  AND sd.status = 'active'
              ) THEN
                CONTINUE;
              END IF;

              IF v_avail >= 0.5 THEN
                v_chain_paid := LEAST(1.00, floor(v_avail * 2.0) / 2.0);
                v_chain_lop := ROUND((1.00 - v_chain_paid)::NUMERIC, 2);
                v_avail := ROUND((v_avail - v_chain_paid)::NUMERIC, 2);
              ELSE
                v_chain_paid := 0.00;
                v_chain_lop := 1.00;
              END IF;

              v_chain_month := to_char(v_chain_rec.charge_date, 'YYYY-MM');
              v_chain_new_id := NULL;
              BEGIN
                INSERT INTO public.derived_leave_days (
                  employee_id, policy_version_id, charge_date, charge_kind,
                  portion, paid_portion, lop_portion,
                  source_request_ids, source_attendance_ids,
                  reason_code, reason_text, month_key, status, created_by
                ) VALUES (
                  p_employee_id,
                  v_chain_rec.policy_version_id,
                  v_chain_rec.charge_date,
                  v_chain_rec.charge_kind,
                  1.00,
                  v_chain_paid,
                  v_chain_lop,
                  '{}',
                  '{}',
                  v_chain_rec.reason_code,
                  v_chain_rec.reason_text,
                  v_chain_month,
                  'active',
                  auth.uid()
                )
                ON CONFLICT DO NOTHING
                RETURNING id INTO v_chain_new_id;
              EXCEPTION WHEN unique_violation THEN
                v_chain_new_id := NULL;
              END;

              IF v_chain_new_id IS NOT NULL THEN
                IF v_chain_paid > 0 THEN
                  INSERT INTO public.leave_transactions (
                    employee_id, month_key, tx_type, amount, reason, idempotency_key, created_by
                  ) VALUES (
                    p_employee_id,
                    v_chain_month,
                    'leave_used',
                    -v_chain_paid,
                    CASE WHEN v_chain_rec.charge_kind = 'holiday_sandwich' THEN 'Holiday sandwich debit' ELSE 'Sunday sandwich debit' END,
                    'derived_' || v_chain_new_id::TEXT || '_debit',
                    auth.uid()
                  )
                  ON CONFLICT (idempotency_key) DO NOTHING;
                  v_changed := true;
                END IF;

                INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
                VALUES (
                  'leave.derived_create',
                  auth.uid(),
                  p_employee_id,
                  jsonb_build_object(
                    'derivedId', v_chain_new_id,
                    'chargeDate', v_chain_rec.charge_date,
                    'chargeKind', v_chain_rec.charge_kind,
                    'paidPortion', v_chain_paid,
                    'lopPortion', v_chain_lop,
                    'triggerDate', v_dt
                  )
                );
                v_created := v_created + 1;
              END IF;
            END LOOP;
          END IF;
        END IF;

        v_dt := v_dt + 1;
      END LOOP;
    END IF;
  END IF;

  IF v_changed THEN
    PERFORM public.recompute_employee_balance(p_employee_id);
  END IF;

  RETURN jsonb_build_object('skipped', false, 'created', v_created, 'reversed', v_reversed);
END;
$$;

REVOKE ALL ON FUNCTION public._sync_auto_attendance_charges(UUID, TEXT, DATE, DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 10. Admin-only dry-run preview RPC: preview_auto_charges(p_from, p_to)
--     READ-ONLY (STABLE): writes nothing, never returns salary amounts/emails/reasons.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.preview_auto_charges(
  p_from DATE,
  p_to DATE
)
RETURNS TABLE (
  employee_code TEXT,
  charge_date DATE,
  charge_kind TEXT,
  portion NUMERIC(3,2),
  paid_portion NUMERIC(3,2),
  lop_portion NUMERIC(3,2),
  reason_code TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_today DATE := public.ist_today();
  v_end_date DATE;
  v_emp RECORD;
  v_bal JSONB;
  v_avail NUMERIC(6,2);
  v_dt DATE;
  v_att public.attendance%ROWTYPE;
  v_metrics RECORD;
  v_has_approved_leave BOOLEAN;
  v_has_any_leave BOOLEAN;
  v_paid NUMERIC(3,2);
  v_lop NUMERIC(3,2);
  v_chain_rec RECORD;
  v_seen_sandwiches DATE[];
  v_chain_paid NUMERIC(3,2);
  v_chain_lop NUMERIC(3,2);
BEGIN
  IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Admin access required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Provide a valid date range where end date is on or after start date.'
      USING ERRCODE = '22023';
  END IF;

  IF (p_to - p_from) > 62 THEN
    RAISE EXCEPTION 'Dry-run preview supports at most 63 calendar days at a time.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');
  v_end_date := LEAST(p_to, v_today - 1);

  IF p_from > v_end_date THEN
    RETURN;
  END IF;

  FOR v_emp IN
    SELECT e.*
    FROM public.employees e
    JOIN public.user_roles r ON r.user_id = e.profile_id
    WHERE r.role = 'employee'
      AND e.account_status = 'active'
      AND e.joining_date <= v_end_date
    ORDER BY e.employee_code ASC
  LOOP
    v_bal := public._leave_balance_internal(v_emp.id);
    v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));
    v_seen_sandwiches := '{}';

    v_dt := GREATEST(p_from, v_emp.joining_date);
    WHILE v_dt <= v_end_date LOOP
      IF EXTRACT(DOW FROM v_dt)::INT = 0
         OR public.is_holiday_date(v_dt)
         OR (v_last_closed <> '' AND to_char(v_dt, 'YYYY-MM') <= v_last_closed) THEN
        v_dt := v_dt + 1;
        CONTINUE;
      END IF;

      SELECT * INTO v_att
      FROM public.attendance a
      WHERE a.employee_id = v_emp.id
        AND a.attendance_date = v_dt;

      IF v_att.id IS NOT NULL AND v_att.clock_in_at IS NOT NULL THEN
        IF v_att.clock_out_at IS NOT NULL THEN
          SELECT EXISTS (
            SELECT 1
            FROM public.leave_request_days lrd
            JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
            WHERE lrd.employee_id = v_emp.id
              AND lrd.leave_date = v_dt
              AND lr.status = 'approved'
          ) INTO v_has_approved_leave;

          IF NOT v_has_approved_leave THEN
            SELECT * INTO v_metrics
            FROM public._compute_shift_clamped_metrics(v_att.clock_in_at, v_att.clock_out_at, v_dt);

            IF v_metrics.status = 'Needs review' THEN
              employee_code := v_emp.employee_code;
              charge_date := v_dt;
              charge_kind := 'needs_review';
              portion := 0.00;
              paid_portion := 0.00;
              lop_portion := 0.00;
              reason_code := 'below_half_day_min';
              RETURN NEXT;
            ELSIF v_metrics.status = 'Half Day'
                  AND NOT EXISTS (
                    SELECT 1 FROM public.derived_leave_days ad
                    WHERE ad.employee_id = v_emp.id
                      AND ad.charge_date = v_dt
                      AND ad.charge_kind = 'auto_half_day'
                      AND ad.status = 'active'
                  ) THEN
              IF v_avail >= 0.5 THEN
                v_paid := 0.50;
                v_lop := 0.00;
                v_avail := ROUND((v_avail - 0.50)::NUMERIC, 2);
              ELSE
                v_paid := 0.00;
                v_lop := 0.50;
              END IF;

              employee_code := v_emp.employee_code;
              charge_date := v_dt;
              charge_kind := 'auto_half_day';
              portion := 0.50;
              paid_portion := v_paid;
              lop_portion := v_lop;
              reason_code := 'auto_half_day';
              RETURN NEXT;
            END IF;
          END IF;
        END IF;
      ELSE
        SELECT EXISTS (
          SELECT 1
          FROM public.leave_request_days lrd
          JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
          WHERE lrd.employee_id = v_emp.id
            AND lrd.leave_date = v_dt
            AND lr.status IN ('approved', 'pending')
        ) INTO v_has_any_leave;

        IF NOT v_has_any_leave
           AND NOT EXISTS (
             SELECT 1 FROM public.derived_leave_days ad
             WHERE ad.employee_id = v_emp.id
               AND ad.charge_date = v_dt
               AND ad.charge_kind = 'absent_leave'
               AND ad.status = 'active'
           ) THEN
          IF v_avail >= 0.5 THEN
            v_paid := LEAST(1.00, floor(v_avail * 2.0) / 2.0);
            v_lop := ROUND((1.00 - v_paid)::NUMERIC, 2);
            v_avail := ROUND((v_avail - v_paid)::NUMERIC, 2);
          ELSE
            v_paid := 0.00;
            v_lop := 1.00;
          END IF;

          employee_code := v_emp.employee_code;
          charge_date := v_dt;
          charge_kind := 'absent_leave';
          portion := 1.00;
          paid_portion := v_paid;
          lop_portion := v_lop;
          reason_code := 'auto_absent_leave';
          RETURN NEXT;

          FOR v_chain_rec IN
            SELECT *
            FROM public._compute_non_working_chain(
              ARRAY[v_dt],
              'full_day'::public.leave_duration_mode,
              NULL,
              true,
              v_last_closed
            )
            ORDER BY charge_date ASC
          LOOP
            IF v_chain_rec.charge_date = ANY(v_seen_sandwiches) THEN
              CONTINUE;
            END IF;
            IF EXISTS (
              SELECT 1 FROM public.derived_leave_days sd
              WHERE sd.employee_id = v_emp.id
                AND sd.charge_date = v_chain_rec.charge_date
                AND sd.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
                AND sd.status = 'active'
            ) THEN
              CONTINUE;
            END IF;

            v_seen_sandwiches := array_append(v_seen_sandwiches, v_chain_rec.charge_date);

            IF v_avail >= 0.5 THEN
              v_chain_paid := LEAST(1.00, floor(v_avail * 2.0) / 2.0);
              v_chain_lop := ROUND((1.00 - v_chain_paid)::NUMERIC, 2);
              v_avail := ROUND((v_avail - v_chain_paid)::NUMERIC, 2);
            ELSE
              v_chain_paid := 0.00;
              v_chain_lop := 1.00;
            END IF;

            employee_code := v_emp.employee_code;
            charge_date := v_chain_rec.charge_date;
            charge_kind := v_chain_rec.charge_kind;
            portion := 1.00;
            paid_portion := v_chain_paid;
            lop_portion := v_chain_lop;
            reason_code := v_chain_rec.reason_code;
            RETURN NEXT;
          END LOOP;
        END IF;
      END IF;

      v_dt := v_dt + 1;
    END LOOP;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.preview_auto_charges(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_auto_charges(DATE, DATE) TO authenticated;

-- ---------------------------------------------------------------------------
-- 11. Daily catch-up job: run_daily_absent_check (service_role ONLY)
--     Runs after midnight IST (00:15 IST = 18:45 UTC). Never runs for today/future.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_daily_absent_check(
  p_as_of_date DATE DEFAULT (public.ist_today() - 1)
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_state public.leave_policy_engine_state%ROWTYPE;
  v_today DATE := public.ist_today();
  v_yesterday DATE := v_today - 1;
  v_end_date DATE;
  v_start_date DATE;
  v_emp RECORD;
  v_res JSONB;
  v_total_created INT := 0;
  v_total_reversed INT := 0;
  v_emp_count INT := 0;
BEGIN
  SELECT * INTO v_state
  FROM public.leave_policy_engine_state
  WHERE id = 'active'
  FOR UPDATE;

  IF NOT COALESCE(v_state.auto_charges_enabled, false) THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'disabled', 'created', 0, 'reversed', 0);
  END IF;

  IF v_state.auto_absent_cutover_date IS NULL THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'no_cutover', 'created', 0, 'reversed', 0);
  END IF;

  v_end_date := LEAST(COALESCE(p_as_of_date, v_yesterday), v_yesterday);
  IF v_end_date < v_state.auto_absent_cutover_date THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'before_cutover', 'created', 0, 'reversed', 0);
  END IF;

  v_start_date := GREATEST(
    v_state.auto_absent_cutover_date,
    COALESCE(v_state.auto_absent_last_run_date + 1, v_state.auto_absent_cutover_date)
  );

  IF v_start_date > v_end_date THEN
    RETURN jsonb_build_object('skipped', false, 'reason', 'already_caught_up', 'created', 0, 'reversed', 0, 'employees', 0);
  END IF;

  FOR v_emp IN
    SELECT e.id
    FROM public.employees e
    JOIN public.user_roles r ON r.user_id = e.profile_id
    WHERE r.role = 'employee'
      AND e.account_status = 'active'
      AND e.joining_date <= v_end_date
    ORDER BY e.employee_code ASC
  LOOP
    v_res := public._sync_auto_attendance_charges(
      v_emp.id,
      'Daily absent check',
      v_start_date,
      v_end_date,
      true
    );
    v_total_created := v_total_created + COALESCE((v_res->>'created')::INT, 0);
    v_total_reversed := v_total_reversed + COALESCE((v_res->>'reversed')::INT, 0);
    v_emp_count := v_emp_count + 1;
  END LOOP;

  UPDATE public.leave_policy_engine_state
  SET auto_absent_last_run_date = GREATEST(COALESCE(auto_absent_last_run_date, v_end_date), v_end_date)
  WHERE id = 'active';

  RETURN jsonb_build_object(
    'skipped', false,
    'fromDate', v_start_date,
    'toDate', v_end_date,
    'employees', v_emp_count,
    'created', v_total_created,
    'reversed', v_total_reversed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.run_daily_absent_check(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_daily_absent_check(DATE) TO service_role;

-- ---------------------------------------------------------------------------
-- 12. Update correct_attendance() to re-sync auto charges & sandwiches once
-- ---------------------------------------------------------------------------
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
  IF NOT (public.is_admin() OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Only administrators can correct attendance records.'
      USING ERRCODE = '42501';
  END IF;

  IF char_length(v_reason) < 10 THEN
    RAISE EXCEPTION 'Give a correction reason of at least 10 characters.';
  END IF;

  IF p_clock_out IS NOT NULL AND p_clock_out <= p_clock_in THEN
    RAISE EXCEPTION 'Clock-out time must be after clock-in time.';
  END IF;

  PERFORM public._lock_employee_policy_scope(p_employee_id);

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF COALESCE(v_settings.last_closed_month, '') <> ''
     AND to_char(p_attendance_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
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

  -- Re-sync auto charges (reverses absent_leave/auto_half_day & any orphaned sandwich once)
  PERFORM public._sync_auto_attendance_charges(
    p_employee_id,
    'Admin attendance correction',
    p_attendance_date,
    p_attendance_date,
    false
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 13. Update close_month() for fractional present_days & derived auto charges
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_month(p_month_key TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.office_settings%ROWTYPE;
  v_half_cutover DATE;
  v_absent_cutover DATE;
  v_cur_month TEXT;
  v_month_start DATE;
  v_month_end DATE;
  v_days_in_month INT;
  v_emp RECORD;
  v_join_month TEXT;
  v_policy_id UUID;
  v_ver public.leave_policy_versions%ROWTYPE;
  v_present NUMERIC(5,2);
  v_late INT;
  v_half INT;
  v_absent INT;
  v_leave_used NUMERIC(5,2);
  v_derived_paid NUMERIC(5,2);
  v_accrual NUMERIC(5,2);
  v_late_ded NUMERIC(5,2);
  v_opening NUMERIC(6,2);
  v_pre_carry NUMERIC(6,2);
  v_carry NUMERIC(6,2);
  v_carry_reason TEXT;
  v_closing NUMERIC(6,2);
  v_closed_count INT := 0;
BEGIN
  IF NOT (public.is_admin() OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Only administrators can close a month.'
      USING ERRCODE = '42501';
  END IF;

  IF p_month_key !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'Invalid month format.';
  END IF;

  v_cur_month := to_char(public.ist_today(), 'YYYY-MM');
  IF p_month_key >= v_cur_month THEN
    RAISE EXCEPTION 'Only a past month can be closed.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active' FOR UPDATE;
  IF COALESCE(v_settings.last_closed_month, '') <> '' AND p_month_key <= v_settings.last_closed_month THEN
    RAISE EXCEPTION '% is already closed.', p_month_key;
  END IF;

  SELECT auto_half_day_cutover_date, auto_absent_cutover_date
  INTO v_half_cutover, v_absent_cutover
  FROM public.leave_policy_engine_state
  WHERE id = 'active';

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
      COALESCE(SUM(
        CASE
          WHEN status = 'Half Day' AND v_half_cutover IS NOT NULL AND attendance_date >= v_half_cutover THEN 0.50
          WHEN status IN ('Present', 'Late', 'Half Day', 'Incomplete', 'In Progress') THEN 1.00
          ELSE 0.00
        END
      ), 0)::NUMERIC(5,2),
      COUNT(*) FILTER (WHERE is_late = true)::INT,
      COUNT(*) FILTER (WHERE status = 'Half Day')::INT
    INTO v_present, v_late, v_half
    FROM public.attendance
    WHERE employee_id = v_emp.id
      AND attendance_date BETWEEN v_month_start AND v_month_end;

    SELECT COUNT(*)::INT INTO v_absent
    FROM public.derived_leave_days d
    WHERE d.employee_id = v_emp.id
      AND d.charge_kind = 'absent_leave'
      AND d.status = 'active'
      AND d.month_key = p_month_key
      AND v_absent_cutover IS NOT NULL
      AND d.charge_date >= v_absent_cutover;

    SELECT COALESCE(SUM(lt_summary.amount_used), 0) INTO v_leave_used
    FROM (
      SELECT
        CASE WHEN lr.status = 'approved' THEN lr.total_days ELSE 0 END AS amount_used
      FROM public.leave_requests lr
      JOIN public.leave_types ltype ON ltype.id = lr.leave_type_id
      WHERE lr.employee_id = v_emp.id
        AND lr.status = 'approved'
        AND COALESCE(ltype.counts_toward_balance, true)
        AND lr.start_date BETWEEN v_month_start AND v_month_end
    ) lt_summary;

    SELECT COALESCE(SUM(d.paid_portion), 0) INTO v_derived_paid
    FROM public.derived_leave_days d
    WHERE d.employee_id = v_emp.id
      AND d.status = 'active'
      AND d.month_key = p_month_key
      AND (
        (d.charge_kind = 'auto_half_day' AND v_half_cutover IS NOT NULL AND d.charge_date >= v_half_cutover)
        OR (d.charge_kind = 'absent_leave' AND v_absent_cutover IS NOT NULL AND d.charge_date >= v_absent_cutover)
      );

    v_leave_used := v_leave_used + v_derived_paid;

    SELECT COALESCE(SUM(amount), 0) INTO v_opening
    FROM public.leave_transactions
    WHERE employee_id = v_emp.id
      AND month_key < p_month_key;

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

    INSERT INTO public.leave_transactions (
      employee_id, month_key, tx_type, amount, policy_version_id, idempotency_key, created_by
    ) VALUES (
      v_emp.id, p_month_key, 'accrual', v_accrual, v_ver.id,
      v_emp.id::TEXT || '_' || p_month_key || '_accrual', auth.uid()
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    IF p_month_key >= '2026-12' THEN
      v_late_ded := 0;
    ELSE
      v_late_ded := GREATEST(0, v_late - v_ver.allowed_late_count) * v_ver.late_deduction;

      INSERT INTO public.leave_transactions (
        employee_id, month_key, tx_type, amount, policy_version_id, idempotency_key, created_by
      ) VALUES (
        v_emp.id, p_month_key, 'late_deduction', -v_late_ded, v_ver.id,
        v_emp.id::TEXT || '_' || p_month_key || '_late', auth.uid()
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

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
      v_emp.id, p_month_key, v_present, v_late, v_absent, v_half,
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

REVOKE ALL ON FUNCTION public.close_month(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_month(TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 14. Extend existing statement triggers on attendance & leave_requests
--     (NO trigger on public.holidays; errors logged safely without blocking)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._trg_attendance_policy_recompute_stmt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_late_cutover_date DATE;
  v_half_cutover DATE;
  v_absent_cutover DATE;
  v_min_date DATE;
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_rec RECORD;
BEGIN
  IF COALESCE(current_setting('teamattend.skip_att_trigger', true), 'off') = 'on' THEN
    RETURN NULL;
  END IF;

  SELECT
    (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE,
    auto_half_day_cutover_date,
    auto_absent_cutover_date
  INTO v_late_cutover_date, v_half_cutover, v_absent_cutover
  FROM public.leave_policy_engine_state
  WHERE id = 'active';

  IF v_late_cutover_date IS NULL AND v_half_cutover IS NULL AND v_absent_cutover IS NULL THEN
    RETURN NULL;
  END IF;

  v_min_date := LEAST(
    COALESCE(v_late_cutover_date, DATE '9999-12-31'),
    COALESCE(v_half_cutover, DATE '9999-12-31'),
    COALESCE(v_absent_cutover, DATE '9999-12-31')
  );
  IF v_min_date = DATE '9999-12-31' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  IF TG_OP = 'INSERT' THEN
    FOR v_rec IN
      SELECT
        n.employee_id AS emp_id,
        MIN(n.attendance_date) AS min_dt,
        MAX(n.attendance_date) AS max_dt
      FROM new_rows n
      JOIN public.employees e ON e.id = n.employee_id
      WHERE n.attendance_date >= v_min_date
        AND (v_last_closed = '' OR to_char(n.attendance_date, 'YYYY-MM') > v_last_closed)
      GROUP BY n.employee_id
      ORDER BY n.employee_id ASC
    LOOP
      BEGIN
        IF v_half_cutover IS NOT NULL OR v_absent_cutover IS NOT NULL THEN
          PERFORM public._sync_auto_attendance_charges(
            v_rec.emp_id, 'Attendance statement (INSERT)', v_rec.min_dt, v_rec.max_dt, false
          );
        END IF;
        IF v_late_cutover_date IS NOT NULL THEN
          PERFORM public._sync_late_penalties_for_employee(v_rec.emp_id, 'Attendance statement (INSERT)');
        END IF;
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_rec.emp_id,
            jsonb_build_object('op', TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking attendance policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking attendance policy sync error (sqlstate: %)', SQLSTATE;
      END;
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR v_rec IN
      WITH changed_rows AS (
        SELECT
          o.employee_id AS old_employee_id,
          o.attendance_date AS old_attendance_date,
          n.employee_id AS new_employee_id,
          n.attendance_date AS new_attendance_date
        FROM new_rows n
        JOIN old_rows o ON o.id = n.id
        WHERE o.clock_in_at IS DISTINCT FROM n.clock_in_at
           OR o.clock_out_at IS DISTINCT FROM n.clock_out_at
           OR o.is_late IS DISTINCT FROM n.is_late
           OR o.status IS DISTINCT FROM n.status
           OR o.attendance_date IS DISTINCT FROM n.attendance_date
           OR o.employee_id IS DISTINCT FROM n.employee_id
      )
      SELECT
        r.emp_id,
        MIN(r.att_date) AS min_dt,
        MAX(r.att_date) AS max_dt
      FROM (
        SELECT c.new_employee_id AS emp_id, c.new_attendance_date AS att_date FROM changed_rows c
        UNION
        SELECT c.old_employee_id AS emp_id, c.old_attendance_date AS att_date FROM changed_rows c
      ) r
      JOIN public.employees e ON e.id = r.emp_id
      WHERE r.att_date >= v_min_date
        AND (v_last_closed = '' OR to_char(r.att_date, 'YYYY-MM') > v_last_closed)
      GROUP BY r.emp_id
      ORDER BY r.emp_id ASC
    LOOP
      BEGIN
        IF v_half_cutover IS NOT NULL OR v_absent_cutover IS NOT NULL THEN
          PERFORM public._sync_auto_attendance_charges(
            v_rec.emp_id, 'Attendance statement (UPDATE)', v_rec.min_dt, v_rec.max_dt, false
          );
        END IF;
        IF v_late_cutover_date IS NOT NULL THEN
          PERFORM public._sync_late_penalties_for_employee(v_rec.emp_id, 'Attendance statement (UPDATE)');
        END IF;
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_rec.emp_id,
            jsonb_build_object('op', TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking attendance policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking attendance policy sync error (sqlstate: %)', SQLSTATE;
      END;
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR v_rec IN
      SELECT
        o.employee_id AS emp_id,
        MIN(o.attendance_date) AS min_dt,
        MAX(o.attendance_date) AS max_dt
      FROM old_rows o
      JOIN public.employees e ON e.id = o.employee_id
      WHERE o.attendance_date >= v_min_date
        AND (v_last_closed = '' OR to_char(o.attendance_date, 'YYYY-MM') > v_last_closed)
      GROUP BY o.employee_id
      ORDER BY o.employee_id ASC
    LOOP
      BEGIN
        IF v_half_cutover IS NOT NULL OR v_absent_cutover IS NOT NULL THEN
          PERFORM public._sync_auto_attendance_charges(
            v_rec.emp_id, 'Attendance statement (DELETE)', v_rec.min_dt, v_rec.max_dt, false
          );
        END IF;
        IF v_late_cutover_date IS NOT NULL THEN
          PERFORM public._sync_late_penalties_for_employee(v_rec.emp_id, 'Attendance statement (DELETE)');
        END IF;
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_rec.emp_id,
            jsonb_build_object('op', TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking attendance policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking attendance policy sync error (sqlstate: %)', SQLSTATE;
      END;
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._trg_attendance_policy_recompute_stmt() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._trg_leave_requests_policy_recompute_stmt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_late_cutover_date DATE;
  v_half_cutover DATE;
  v_absent_cutover DATE;
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_rec RECORD;
BEGIN
  IF COALESCE(current_setting('teamattend.skip_leave_trigger', true), 'off') = 'on' THEN
    RETURN NULL;
  END IF;

  SELECT
    (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE,
    auto_half_day_cutover_date,
    auto_absent_cutover_date
  INTO v_late_cutover_date, v_half_cutover, v_absent_cutover
  FROM public.leave_policy_engine_state
  WHERE id = 'active';

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  IF TG_OP = 'UPDATE' THEN
    FOR v_rec IN
      SELECT
        n.employee_id,
        MIN(LEAST(o.start_date, n.start_date)) AS min_dt,
        MAX(GREATEST(COALESCE(o.end_date, o.start_date), COALESCE(n.end_date, n.start_date))) AS max_dt,
        BOOL_OR(o.status IN ('pending', 'approved') AND n.status IN ('rejected', 'cancelled')) AS freed_date
      FROM new_rows n
      JOIN old_rows o ON o.id = n.id
      JOIN public.employees e ON e.id = n.employee_id
      WHERE o.status IS DISTINCT FROM n.status
        AND (o.status IN ('approved', 'pending') OR n.status IN ('approved', 'pending'))
        AND (v_last_closed = '' OR to_char(COALESCE(n.end_date, n.start_date), 'YYYY-MM') > v_last_closed)
      GROUP BY n.employee_id
      ORDER BY n.employee_id ASC
    LOOP
      BEGIN
        PERFORM public._sync_derived_sandwiches_for_employee(v_rec.employee_id, 'Leave status updated');
        IF v_half_cutover IS NOT NULL OR v_absent_cutover IS NOT NULL THEN
          PERFORM public._sync_auto_attendance_charges(
            v_rec.employee_id,
            'Leave status updated',
            v_rec.min_dt,
            v_rec.max_dt,
            COALESCE(v_rec.freed_date, false)
          );
        END IF;
        IF v_late_cutover_date IS NOT NULL THEN
          PERFORM public._sync_late_penalties_for_employee(v_rec.employee_id, 'Leave status updated');
        END IF;
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_rec.employee_id,
            jsonb_build_object('op', 'LEAVE_' || TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking leave policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking leave policy sync error (sqlstate: %)', SQLSTATE;
      END;
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._trg_leave_requests_policy_recompute_stmt() FROM PUBLIC, anon, authenticated;

-- Never attach any holiday table triggers.
DROP TRIGGER IF EXISTS trg_holidays_policy_recompute ON public.holidays;

-- ---------------------------------------------------------------------------
-- 15. Optional pg_cron schedule: 00:15 IST = 18:45 UTC daily
--     (If pg_cron is unavailable, use Edge Function supabase/functions/auto-absent-leave)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('teamattend_daily_absent_check')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'teamattend_daily_absent_check');

    PERFORM cron.schedule(
      'teamattend_daily_absent_check',
      '45 18 * * *',
      'SELECT public.run_daily_absent_check();'
    );
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
