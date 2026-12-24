-- ===========================================================================
-- TeamAttend: 0012_auto_half_day_and_absent_leave_rollback.sql
-- SELF-CONTAINED rollback for 0012 (requires NO backup table).
--
-- Contains the exact verbatim pre-0012 function definitions from:
--   - 202612110003_domain_rpcs.sql (compute_attendance_metrics)
--   - 202612190001_instant_leave_cancel_lop_notifications.sql (guard_notification_update)
--   - 202612210006_step3_holiday_sandwich_and_late_penalty.sql (
--       _sync_derived_sandwiches_for_employee,
--       _sync_late_penalties_for_employee,
--       correct_attendance,
--       close_month,
--       _trg_attendance_policy_recompute_stmt,
--       _trg_leave_requests_policy_recompute_stmt 
--     )
--
-- SAFETY NOTES:
--   1. Does NOT delete any existing derived_leave_days, leave_transactions,
--      attendance, or notifications rows.
--   2. CHECK constraints are narrowed back ONLY when zero 0012-only rows exist.
--   3. monthly_summaries.present_days is narrowed back to INT ONLY when every
--      stored value is a whole number. 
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

-- 2. Disable safety switch if column exists
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'leave_policy_engine_state'
      AND column_name = 'auto_charges_enabled'
  ) THEN
    EXECUTE 'UPDATE public.leave_policy_engine_state SET auto_charges_enabled = false WHERE id = ''active''';
  END IF;
END $$;

-- 3. Drop new RPCs and internal helpers created by 0012
DROP FUNCTION IF EXISTS public.run_daily_absent_check(DATE);
DROP FUNCTION IF EXISTS public.preview_auto_charges(DATE, DATE);
DROP FUNCTION IF EXISTS public.set_auto_charge_cutover(DATE);
DROP FUNCTION IF EXISTS public.set_auto_charges_enabled(BOOLEAN);
DROP FUNCTION IF EXISTS public.get_auto_charge_config();
DROP FUNCTION IF EXISTS public._sync_auto_attendance_charges(UUID, TEXT, DATE, DATE, BOOLEAN);
DROP FUNCTION IF EXISTS public._notify_auto_charge(UUID, UUID, TEXT, DATE, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public._leave_balance_internal(UUID);
DROP FUNCTION IF EXISTS public._compute_shift_clamped_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE);

-- 4. Restore exact pre-0012 compute_attendance_metrics (202612110003)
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
REVOKE ALL ON FUNCTION public.compute_attendance_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_attendance_metrics(TIMESTAMPTZ, TIMESTAMPTZ, DATE) TO authenticated, service_role;

-- 5. Restore exact pre-0012 guard_notification_update (202612190001)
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

-- 6. Restore exact pre-0012 _sync_derived_sandwiches_for_employee (202612210006)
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
  v_row public.derived_leave_days%ROWTYPE;

  v_req_rec RECORD;
  v_req_dates DATE[];
  v_req_ids UUID[];
  v_att_ids UUID[];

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
    late_penalty_cutover_at
  INTO v_sun_cutover, v_hol_cutover, v_late_cutover_date
  FROM (
    SELECT
      sandwich_cutover_at,
      holiday_sandwich_cutover_at,
      (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE AS late_penalty_cutover_at
    FROM public.leave_policy_engine_state
    WHERE id = 'active'
  ) s;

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
            (v_late_sun_att_ids->(v_idx - 1)) || jsonb_build_array(v_att_rec.id)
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
        FROM jsonb_array_elements_text(v_late_sun_att_ids->(v_idx - 1)) AS x;
      END IF;
    END IF;

    IF COALESCE(array_length(v_req_ids, 1), 0) > 0 OR COALESCE(array_length(v_att_ids, 1), 0) > 0 THEN
      -- Still triggered: preserve frozen paid/lop split and update triggering source IDs cleanly.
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

-- 7. Restore exact pre-0012 _sync_late_penalties_for_employee (202612210006)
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

  SELECT (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE
  INTO v_late_cutover_date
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
          'Late #%s on %s — %s day deduction under company leave policy.',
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
              (v_late_sun_att_ids->(v_idx - 1)) || jsonb_build_array(v_att_rec.id)
            );
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- Append Sunday sandwich rows expected from late penalty #3+ (only when policy enabled on Sunday)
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
    v_exp_att_ids := v_exp_att_ids || jsonb_build_array(v_late_sun_att_ids->(v_idx - 1));
    v_exp_codes := array_append(v_exp_codes, 'late_penalty_sunday_sandwich');
    v_exp_texts := array_append(
      v_exp_texts,
      'Late penalty #3+ on Saturday or Monday first half — Sunday counted under company leave policy.'
    );
  END LOOP;

  -- 1. Reverse open-month active late_penalty rows no longer wanted (refund paid_portion once)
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

  -- Also clean up any orphaned late-triggered Sunday sandwiches safely (preserving leave-triggered ones)
  PERFORM public._sync_derived_sandwiches_for_employee(p_employee_id, COALESCE(NULLIF(trim(p_reason), ''), 'Late penalty sync'));

  -- 2. Insert NEW wanted late_penalty + late-triggered sunday_sandwich rows
  --    (late_penalty ordered before sunday_sandwich on the same date/run; surviving rows NEVER change split)
  v_bal := public.get_employee_leave_balance(p_employee_id);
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
        -- Preserve frozen split (Decision 6); refresh rank label/attendance linkage only.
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

-- 8. Restore exact pre-0012 correct_attendance (202612210006)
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

REVOKE ALL ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;

-- 9. Restore exact pre-0012 close_month (202612210006)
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
        CASE WHEN lr.status = 'approved' THEN lr.total_days ELSE 0 END AS amount_used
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
      -- Live late penalty engine owns 2026-12+; never double-deduct at month close.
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

REVOKE ALL ON FUNCTION public.close_month(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_month(TEXT) TO authenticated;

-- 10. Restore exact pre-0012 statement triggers (202612210006)
CREATE OR REPLACE FUNCTION public._trg_attendance_policy_recompute_stmt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_late_cutover_date DATE;
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_emp_id UUID;
BEGIN
  IF COALESCE(current_setting('teamattend.skip_att_trigger', true), 'off') = 'on' THEN
    RETURN NULL;
  END IF;

  SELECT (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE
  INTO v_late_cutover_date
  FROM public.leave_policy_engine_state
  WHERE id = 'active';

  IF v_late_cutover_date IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  IF TG_OP = 'INSERT' THEN
    FOR v_emp_id IN
      SELECT DISTINCT n.employee_id
      FROM new_rows n
      JOIN public.employees e ON e.id = n.employee_id
      WHERE n.attendance_date >= v_late_cutover_date
        AND (v_last_closed = '' OR to_char(n.attendance_date, 'YYYY-MM') > v_last_closed)
      ORDER BY n.employee_id ASC
    LOOP
      BEGIN
        PERFORM public._sync_late_penalties_for_employee(v_emp_id, 'Attendance statement (INSERT)');
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_emp_id,
            jsonb_build_object('op', TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking attendance policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking attendance policy sync error for employee % (%: %)', v_emp_id, SQLSTATE, SQLERRM;
      END;
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR v_emp_id IN
      WITH changed_rows AS (
        SELECT
          o.employee_id AS old_employee_id,
          o.attendance_date AS old_attendance_date,
          n.employee_id AS new_employee_id,
          n.attendance_date AS new_attendance_date
        FROM new_rows n
        JOIN old_rows o ON o.id = n.id
        WHERE o.clock_in_at IS DISTINCT FROM n.clock_in_at
           OR o.is_late IS DISTINCT FROM n.is_late
           OR o.status IS DISTINCT FROM n.status
           OR o.attendance_date IS DISTINCT FROM n.attendance_date
           OR o.employee_id IS DISTINCT FROM n.employee_id
      )
      SELECT DISTINCT r.emp_id
      FROM (
        SELECT c.new_employee_id AS emp_id, c.new_attendance_date AS att_date FROM changed_rows c
        UNION
        SELECT c.old_employee_id AS emp_id, c.old_attendance_date AS att_date FROM changed_rows c
      ) r
      JOIN public.employees e ON e.id = r.emp_id
      WHERE r.att_date >= v_late_cutover_date
        AND (v_last_closed = '' OR to_char(r.att_date, 'YYYY-MM') > v_last_closed)
      ORDER BY r.emp_id ASC
    LOOP
      BEGIN
        PERFORM public._sync_late_penalties_for_employee(v_emp_id, 'Attendance statement (UPDATE)');
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_emp_id,
            jsonb_build_object('op', TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking attendance policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking attendance policy sync error for employee % (%: %)', v_emp_id, SQLSTATE, SQLERRM;
      END;
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR v_emp_id IN
      SELECT DISTINCT o.employee_id
      FROM old_rows o
      JOIN public.employees e ON e.id = o.employee_id
      WHERE o.attendance_date >= v_late_cutover_date
        AND (v_last_closed = '' OR to_char(o.attendance_date, 'YYYY-MM') > v_last_closed)
      ORDER BY o.employee_id ASC
    LOOP
      BEGIN
        PERFORM public._sync_late_penalties_for_employee(v_emp_id, 'Attendance statement (DELETE)');
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_emp_id,
            jsonb_build_object('op', TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking attendance policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking attendance policy sync error for employee % (%: %)', v_emp_id, SQLSTATE, SQLERRM;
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
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_emp_id UUID;
BEGIN
  IF COALESCE(current_setting('teamattend.skip_leave_trigger', true), 'off') = 'on' THEN
    RETURN NULL;
  END IF;

  SELECT (late_penalty_cutover_at AT TIME ZONE 'Asia/Kolkata')::DATE
  INTO v_late_cutover_date
  FROM public.leave_policy_engine_state
  WHERE id = 'active';

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  IF TG_OP = 'UPDATE' THEN
    FOR v_emp_id IN
      SELECT DISTINCT n.employee_id
      FROM new_rows n
      JOIN old_rows o ON o.id = n.id
      JOIN public.employees e ON e.id = n.employee_id
      WHERE (o.status = 'approved' OR n.status = 'approved')
        AND o.status IS DISTINCT FROM n.status
        AND (v_last_closed = '' OR to_char(COALESCE(n.end_date, n.start_date), 'YYYY-MM') > v_last_closed)
      ORDER BY n.employee_id ASC
    LOOP
      BEGIN
        PERFORM public._sync_derived_sandwiches_for_employee(v_emp_id, 'Leave status updated');
        IF v_late_cutover_date IS NOT NULL THEN
          PERFORM public._sync_late_penalties_for_employee(v_emp_id, 'Leave status updated');
        END IF;
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
          VALUES (
            'policy.sync_error',
            auth.uid(),
            v_emp_id,
            jsonb_build_object('op', 'LEAVE_' || TG_OP, 'sqlstate', SQLSTATE),
            'Non-blocking leave policy sync error'
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE WARNING 'Non-blocking leave policy sync error for employee % (%: %)', v_emp_id, SQLSTATE, SQLERRM;
      END;
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._trg_leave_requests_policy_recompute_stmt() FROM PUBLIC, anon, authenticated;

-- 11. Narrow CHECK constraints ONLY if no 0012-only rows exist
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

  -- attendance_check_out_source_chk is never dropped or modified by 0012, so rollback
  -- leaves it untouched (preserved if present before 0012, unchanged if absent before).
  -- To restore it separately when missing on production, run:
  --   supabase/rollbacks/0012a_restore_check_out_source_chk.sql
END $$;

DROP INDEX IF EXISTS public.uq_notifications_dedupe_key;
ALTER TABLE public.notifications
  DROP COLUMN IF EXISTS derived_leave_day_id,
  DROP COLUMN IF EXISTS dedupe_key;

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
