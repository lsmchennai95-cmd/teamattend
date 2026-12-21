-- ===========================================================================
-- TeamAttend: 202612210006 — Step 3: Unified Non-Working Chain Holiday Sandwich + Late Penalty
-- ===========================================================================
-- Scope:
--   1. Separate cutover timestamps on public.leave_policy_engine_state:
--      holiday_sandwich_cutover_at and late_penalty_cutover_at (seeded to now(); ZERO backfill).
--   2. Unified consecutive non-working chain planner (_compute_non_working_chain +
--      _plan_leave_and_sandwich 7-arg):
--      - Non-working days = Sundays (DOW=0) and approved non-optional holidays (is_holiday_date()).
--      - Full day touches day before & after; AM half-day touches day before; PM touches day after.
--      - Walks outward across consecutive non-working days cleanly; Sunday wins if Sunday = holiday.
--      - Option B allocation: requested leave days use balance first, then derived charges by date
--        (within any shared sync run, late_penalty allocates before Sunday/holiday rows).
--      - Frozen split on derived rows (never re-allocated when balance changes later).
--   3. Live idempotent monthly late penalty engine (_sync_late_penalties_for_employee):
--      - Counts from GREATEST(policy.count_from, late_penalty_cutover_at::DATE).
--      - Monthly reset when resets_monthly = true; approved leave (full/half) suppresses date.
--      - 1st & 2nd late = 0; >= starts_at (3rd+) = 0.5 day leave (balance first, then LOP).
--      - Sat late (3rd+) or Mon AM (< 15:00) late (3rd+) ALSO adds Sunday sandwich ONLY (no holiday chain).
--   4. Failure-proof statement triggers on public.attendance (never blocks clock_in/clock_out/
--      correct_attendance/import/auto-checkout; swallows audit error if audit insert also fails).
--   5. Unified lock order: every write path locks public.employees row FOR UPDATE FIRST.
--   6. close_month updated: for >= '2026-12', writes NO late_deduction ledger tx & sets
--      monthly_summaries.late_deduction = 0 while leaving leave_used & credit rules untouched.
-- ===========================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Cutover state (separate Step 3 cutovers seeded to now(), zero backfill)
-- ---------------------------------------------------------------------------
ALTER TABLE public.leave_policy_engine_state
  ADD COLUMN IF NOT EXISTS holiday_sandwich_cutover_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS late_penalty_cutover_at TIMESTAMPTZ;

INSERT INTO public.leave_policy_engine_state (id, sandwich_cutover_at, holiday_sandwich_cutover_at, late_penalty_cutover_at)
VALUES ('active', now(), now(), now())
ON CONFLICT (id) DO NOTHING;

UPDATE public.leave_policy_engine_state
SET
  holiday_sandwich_cutover_at = COALESCE(holiday_sandwich_cutover_at, now()),
  late_penalty_cutover_at = COALESCE(late_penalty_cutover_at, now())
WHERE id = 'active';

-- ---------------------------------------------------------------------------
-- 2. Enforce strict single-direction employee lock ordering (employees row FIRST)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._lock_employee_policy_scope(
  p_employee_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_employee_id IS NULL THEN
    RETURN;
  END IF;
  -- Always lock the employees row FIRST before any advisory lock or child table
  -- so clock_in, clock_out, correct_attendance, submit, cancel, and triggers share one lock order.
  PERFORM 1 FROM public.employees WHERE id = p_employee_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('teamattend_emp_policy:' || p_employee_id::TEXT));
END;
$$;

REVOKE ALL ON FUNCTION public._lock_employee_policy_scope(UUID) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Unified non-working predicate & outward chain helper (shared by planner & cancel sync)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._is_non_working_policy_day(
  p_date DATE
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (EXTRACT(DOW FROM p_date)::INT = 0) OR public.is_holiday_date(p_date);
$$;

REVOKE ALL ON FUNCTION public._is_non_working_policy_day(DATE) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._compute_non_working_chain(
  p_dates DATE[],
  p_duration_mode public.leave_duration_mode,
  p_session public.leave_session DEFAULT NULL,
  p_include_holidays BOOLEAN DEFAULT true,
  p_last_closed_month TEXT DEFAULT ''
)
RETURNS TABLE (
  charge_date DATE,
  charge_kind TEXT,
  policy_version_id UUID,
  reason_code TEXT,
  reason_text TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cur DATE;
  v_probe DATE;
  v_steps INT;
  v_walk_bwd BOOLEAN := (p_duration_mode <> 'half_day') OR (COALESCE(p_session, 'am') = 'am');
  v_walk_fwd BOOLEAN := (p_duration_mode <> 'half_day') OR (p_session = 'pm');
  v_chain_dates DATE[] := '{}';
  v_fwd_touched DATE[] := '{}';
  v_bwd_touched DATE[] := '{}';
  v_dt DATE;
  v_pol public.company_leave_policy_versions%ROWTYPE;

  v_sun_enabled BOOLEAN;
  v_sun_sat_rule BOOLEAN;
  v_sun_mon_full_rule BOOLEAN;
  v_sun_mon_am_rule BOOLEAN;
  v_sun_mon_pm_rule BOOLEAN;
  v_has_sat BOOLEAN;
  v_has_mon BOOLEAN;
  v_triggers BOOLEAN;

  v_hol_enabled BOOLEAN;
  v_hol_before_rule BOOLEAN;
  v_hol_after_rule BOOLEAN;
  v_hit_before BOOLEAN;
  v_hit_after BOOLEAN;
  v_hol_name TEXT;
BEGIN
  IF COALESCE(array_length(p_dates, 1), 0) = 0 THEN
    RETURN;
  END IF;

  FOREACH v_cur IN ARRAY p_dates LOOP
    IF v_walk_bwd THEN
      v_probe := v_cur - 1;
      v_steps := 0;
      WHILE v_steps < 31 AND public._is_non_working_policy_day(v_probe) LOOP
        IF NOT (v_probe = ANY(v_chain_dates)) THEN
          v_chain_dates := array_append(v_chain_dates, v_probe);
        END IF;
        IF NOT (v_probe = ANY(v_bwd_touched)) THEN
          v_bwd_touched := array_append(v_bwd_touched, v_probe);
        END IF;
        v_probe := v_probe - 1;
        v_steps := v_steps + 1;
      END LOOP;
    ELSIF p_duration_mode = 'half_day' AND p_session = 'pm' AND EXTRACT(DOW FROM v_cur)::INT = 1 THEN
      -- Preserve policy-version flag if a later version enables monday_second_half on Mon PM
      v_probe := v_cur - 1;
      v_pol := public._resolve_company_policy_row(v_probe);
      IF v_pol.id IS NOT NULL
         AND COALESCE((v_pol.settings->'sunday_sandwich'->>'enabled')::BOOLEAN, false)
         AND COALESCE((v_pol.settings->'sunday_sandwich'->>'monday_second_half')::BOOLEAN, false) THEN
        IF NOT (v_probe = ANY(v_chain_dates)) THEN
          v_chain_dates := array_append(v_chain_dates, v_probe);
        END IF;
        IF NOT (v_probe = ANY(v_bwd_touched)) THEN
          v_bwd_touched := array_append(v_bwd_touched, v_probe);
        END IF;
      END IF;
    END IF;

    IF v_walk_fwd THEN
      v_probe := v_cur + 1;
      v_steps := 0;
      WHILE v_steps < 31 AND public._is_non_working_policy_day(v_probe) LOOP
        IF NOT (v_probe = ANY(v_chain_dates)) THEN
          v_chain_dates := array_append(v_chain_dates, v_probe);
        END IF;
        IF NOT (v_probe = ANY(v_fwd_touched)) THEN
          v_fwd_touched := array_append(v_fwd_touched, v_probe);
        END IF;
        v_probe := v_probe + 1;
        v_steps := v_steps + 1;
      END LOOP;
    END IF;
  END LOOP;

  FOR v_dt IN
    SELECT DISTINCT x
    FROM unnest(v_chain_dates) AS x
    ORDER BY x ASC
  LOOP
    IF COALESCE(p_last_closed_month, '') <> '' AND to_char(v_dt, 'YYYY-MM') <= p_last_closed_month THEN
      CONTINUE;
    END IF;

    v_pol := public._resolve_company_policy_row(v_dt);
    IF v_pol.id IS NULL THEN
      CONTINUE;
    END IF;

    IF EXTRACT(DOW FROM v_dt)::INT = 0 THEN
      -- Sunday wins if Sunday is also an approved holiday (deduplicated once as sunday_sandwich).
      v_sun_enabled := COALESCE((v_pol.settings->'sunday_sandwich'->>'enabled')::BOOLEAN, false);
      IF NOT v_sun_enabled THEN
        CONTINUE;
      END IF;

      v_sun_sat_rule := COALESCE((v_pol.settings->'sunday_sandwich'->>'saturday_leave')::BOOLEAN, false);
      v_sun_mon_full_rule := COALESCE((v_pol.settings->'sunday_sandwich'->>'monday_full')::BOOLEAN, false);
      v_sun_mon_am_rule := COALESCE((v_pol.settings->'sunday_sandwich'->>'monday_first_half')::BOOLEAN, false);
      v_sun_mon_pm_rule := COALESCE((v_pol.settings->'sunday_sandwich'->>'monday_second_half')::BOOLEAN, false);

      v_has_sat := (v_dt - 1) = ANY(p_dates);
      v_has_mon := (v_dt + 1) = ANY(p_dates);
      v_triggers := false;
      reason_code := NULL;
      reason_text := NULL;

      IF v_has_sat AND v_has_mon THEN
        IF v_sun_sat_rule OR v_sun_mon_full_rule THEN
          v_triggers := true;
          reason_code := 'sat_and_mon_leave';
          reason_text := 'Saturday and Monday leave applied — Sunday counted under company leave policy.';
        END IF;
      ELSIF v_has_sat THEN
        IF v_sun_sat_rule THEN
          v_triggers := true;
          reason_code := 'sat_leave';
          reason_text := 'Saturday leave applied — Sunday counted under company leave policy.';
        END IF;
      ELSIF v_has_mon THEN
        IF p_duration_mode <> 'half_day' THEN
          IF v_sun_mon_full_rule THEN
            v_triggers := true;
            reason_code := 'mon_full_leave';
            reason_text := 'Monday leave applied — Sunday counted under company leave policy.';
          END IF;
        ELSIF COALESCE(p_session, 'am') = 'am' THEN
          IF v_sun_mon_am_rule THEN
            v_triggers := true;
            reason_code := 'mon_am_leave';
            reason_text := 'Monday first-half (AM) leave applied — Sunday counted under company leave policy.';
          END IF;
        ELSIF p_session = 'pm' THEN
          IF v_sun_mon_pm_rule THEN
            v_triggers := true;
            reason_code := 'mon_pm_leave';
            reason_text := 'Monday second-half (PM) leave applied — Sunday counted under company leave policy.';
          END IF;
        END IF;
      ELSE
        -- Chain crossed one or more contiguous holidays into Sunday (e.g. Fri + Sat holiday, or Tue AM + Mon holiday).
        v_triggers := true;
        reason_code := 'holiday_chain_sunday';
        reason_text := 'Leave adjacent to non-working holiday chain — Sunday counted under company leave policy.';
      END IF;

      IF v_triggers THEN
        charge_date := v_dt;
        charge_kind := 'sunday_sandwich';
        policy_version_id := v_pol.id;
        RETURN NEXT;
      END IF;
    ELSIF p_include_holidays THEN
      -- Approved non-optional holiday along the chain (chain already walked past even if disabled).
      v_hol_enabled := COALESCE((v_pol.settings->'holiday_sandwich'->>'enabled')::BOOLEAN, false);
      IF NOT v_hol_enabled THEN
        CONTINUE;
      END IF;

      v_hol_before_rule := COALESCE((v_pol.settings->'holiday_sandwich'->>'day_before')::BOOLEAN, true);
      v_hol_after_rule := COALESCE((v_pol.settings->'holiday_sandwich'->>'day_after')::BOOLEAN, true);
      v_hit_before := v_hol_before_rule AND (v_dt = ANY(v_fwd_touched));
      v_hit_after := v_hol_after_rule AND (v_dt = ANY(v_bwd_touched));

      IF NOT v_hit_before AND NOT v_hit_after THEN
        CONTINUE;
      END IF;

      SELECT COALESCE(min(h.name), 'Holiday')
      INTO v_hol_name
      FROM public.holidays h
      WHERE h.holiday_date = v_dt
        AND h.is_active = true
        AND h.approval_status = 'approved'
        AND h.is_optional = false;

      charge_date := v_dt;
      charge_kind := 'holiday_sandwich';
      policy_version_id := v_pol.id;
      IF v_hit_before AND v_hit_after THEN
        reason_code := 'holiday_before_and_after';
        reason_text := format('Leave adjacent before and after %s — holiday counted under company leave policy.', v_hol_name);
      ELSIF v_hit_before THEN
        reason_code := 'holiday_day_before';
        reason_text := format('Leave before %s — holiday counted under company leave policy.', v_hol_name);
      ELSE
        reason_code := 'holiday_day_after';
        reason_text := format('Leave after %s — holiday counted under company leave policy.', v_hol_name);
      END IF;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public._compute_non_working_chain(
  DATE[], public.leave_duration_mode, public.leave_session, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. _plan_leave_and_sandwich (EXACT 7-arg signature; REVOKEd internally)
--    Unified non-working chain + Option B allocation (requested first, then derived by date).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._plan_leave_and_sandwich(
  p_employee_id UUID,
  p_leave_type_id UUID,
  p_start_date DATE,
  p_end_date DATE,
  p_duration_mode public.leave_duration_mode,
  p_session public.leave_session DEFAULT NULL,
  p_exclude_holidays BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees%ROWTYPE;
  v_leave_type public.leave_types%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_end DATE;
  v_cur DATE;
  v_dates DATE[] := '{}';
  v_conflict DATE;
  v_checked_in_date DATE;
  v_bal JSONB;
  v_avail NUMERIC(6,2) := 0;
  v_remaining NUMERIC(6,2) := 0;
  v_counts_toward BOOLEAN := true;
  v_day_portion NUMERIC(3,2);

  v_sat_pol public.company_leave_policy_versions%ROWTYPE;
  v_display_pol public.company_leave_policy_versions%ROWTYPE;

  v_chain_rec RECORD;
  v_existing_derived public.derived_leave_days%ROWTYPE;
  v_already BOOLEAN;
  v_pol_row public.company_leave_policy_versions%ROWTYPE;
  v_sun_count_once BOOLEAN := true;

  v_der_dates DATE[] := '{}';
  v_der_kinds TEXT[] := '{}';
  v_der_already_flags BOOLEAN[] := '{}';
  v_der_pol_ids UUID[] := '{}';
  v_der_codes TEXT[] := '{}';
  v_der_texts TEXT[] := '{}';
  v_der_existing_ids UUID[] := '{}';

  v_requested_total NUMERIC(5,2) := 0;
  v_additional_sunday NUMERIC(5,2) := 0;
  v_additional_holiday NUMERIC(5,2) := 0;
  v_req_paid NUMERIC(5,2) := 0;
  v_req_lop NUMERIC(5,2) := 0;
  v_der_paid NUMERIC(5,2) := 0;
  v_der_lop NUMERIC(5,2) := 0;
  v_paid_days NUMERIC(5,2) := 0;
  v_lop_days NUMERIC(5,2) := 0;
  v_bal_after NUMERIC(6,2) := 0;

  v_planned_days JSONB := '[]'::JSONB;
  v_planned_sundays JSONB := '[]'::JSONB;
  v_planned_holidays JSONB := '[]'::JSONB;
  v_item RECORD;
  v_item_paid NUMERIC(3,2);
  v_item_lop NUMERIC(3,2);
  v_item_is_lop BOOLEAN;
  v_der_entry JSONB;
BEGIN
  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id;
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee record not found.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';

  SELECT * INTO v_leave_type FROM public.leave_types WHERE id = p_leave_type_id AND is_active = true;
  IF v_leave_type.id IS NULL THEN
    RAISE EXCEPTION 'Selected leave type is invalid or inactive.';
  END IF;

  v_counts_toward := COALESCE(v_leave_type.counts_toward_balance, true);

  IF p_duration_mode = 'half_day' AND NOT v_leave_type.allow_half_day THEN
    RAISE EXCEPTION 'Half-day leave is not enabled for this leave type.';
  END IF;

  v_end := CASE WHEN p_duration_mode = 'multiple_days' THEN COALESCE(p_end_date, p_start_date) ELSE p_start_date END;
  IF p_start_date IS NULL OR v_end < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after the start date.';
  END IF;

  IF (v_end - p_start_date + 1) > 31 THEN
    RAISE EXCEPTION 'One leave request can cover at most 31 calendar days (27 working days).';
  END IF;

  IF COALESCE(v_settings.last_closed_month, '') <> '' AND to_char(p_start_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed.', to_char(p_start_date, 'YYYY-MM');
  END IF;

  -- Working dates in range (Sundays & holidays excluded from requested working days).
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

  IF p_duration_mode = 'half_day' AND EXTRACT(DOW FROM v_dates[1])::INT = 6 THEN
    v_sat_pol := public._resolve_company_policy_row(v_dates[1]);
    IF NOT COALESCE((v_sat_pol.settings->'saturday'->>'allow_half_day')::BOOLEAN, false) THEN
      RAISE EXCEPTION 'Half-day leave is not allowed on Saturdays under company leave policy.'
        USING ERRCODE = 'P0001',
              DETAIL = 'SATURDAY_HALF_DAY_NOT_ALLOWED';
    END IF;
  END IF;

  v_day_portion := CASE WHEN p_duration_mode = 'half_day' THEN 0.5 ELSE 1.0 END;

  SELECT d.leave_date INTO v_conflict
  FROM public.leave_request_days d
  WHERE d.employee_id = v_emp.id
    AND d.leave_date = ANY(v_dates)
  ORDER BY d.leave_date
  LIMIT 1;

  IF p_duration_mode <> 'half_day' THEN
    SELECT a.attendance_date INTO v_checked_in_date
    FROM public.attendance a
    WHERE a.employee_id = v_emp.id
      AND a.attendance_date = ANY(v_dates)
      AND a.clock_in_at IS NOT NULL
    ORDER BY a.attendance_date
    LIMIT 1;
  END IF;

  v_bal := public.get_employee_leave_balance(v_emp.id);
  v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));
  v_remaining := CASE WHEN v_counts_toward THEN v_avail ELSE 0 END;

  FOR v_chain_rec IN
    SELECT *
    FROM public._compute_non_working_chain(
      v_dates,
      p_duration_mode,
      p_session,
      true,
      COALESCE(v_settings.last_closed_month, '')
    )
  LOOP
    SELECT * INTO v_pol_row FROM public.company_leave_policy_versions WHERE id = v_chain_rec.policy_version_id;
    v_sun_count_once := COALESCE((v_pol_row.settings->'sunday_sandwich'->>'count_once')::BOOLEAN, true);

    SELECT d.* INTO v_existing_derived
    FROM public.derived_leave_days d
    WHERE d.employee_id = v_emp.id
      AND d.charge_date = v_chain_rec.charge_date
      AND d.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
      AND d.status = 'active'
    LIMIT 1;

    v_already := (
      v_existing_derived.id IS NOT NULL
      AND (v_chain_rec.charge_kind <> 'sunday_sandwich' OR v_sun_count_once)
    );

    IF NOT v_already THEN
      IF v_chain_rec.charge_kind = 'sunday_sandwich' THEN
        v_additional_sunday := v_additional_sunday + 1.0;
      ELSE
        v_additional_holiday := v_additional_holiday + 1.0;
      END IF;
    END IF;

    IF v_display_pol.id IS NULL AND v_pol_row.id IS NOT NULL THEN
      v_display_pol := v_pol_row;
    END IF;

    v_der_dates := array_append(v_der_dates, v_chain_rec.charge_date);
    v_der_kinds := array_append(v_der_kinds, v_chain_rec.charge_kind);
    v_der_already_flags := array_append(v_der_already_flags, v_already);
    v_der_pol_ids := array_append(v_der_pol_ids, v_chain_rec.policy_version_id);
    v_der_codes := array_append(v_der_codes, v_chain_rec.reason_code);
    v_der_texts := array_append(v_der_texts, v_chain_rec.reason_text);
    v_der_existing_ids := array_append(v_der_existing_ids, v_existing_derived.id);
  END LOOP;

  -- Option B allocation walk: requested days first (by date), then derived chain items (by date).
  FOR v_item IN
    SELECT
      r.item_date,
      r.item_kind,
      r.portion,
      r.already_charged,
      r.policy_version_id,
      r.reason_code,
      r.reason_text,
      r.existing_derived_id
    FROM (
      SELECT
        d.dt AS item_date,
        'requested'::TEXT AS item_kind,
        v_day_portion AS portion,
        false AS already_charged,
        NULL::UUID AS policy_version_id,
        NULL::TEXT AS reason_code,
        NULL::TEXT AS reason_text,
        NULL::UUID AS existing_derived_id
      FROM unnest(v_dates) AS d(dt)

      UNION ALL

      SELECT
        s.dt AS item_date,
        s.kd AS item_kind,
        1.0::NUMERIC(3,2) AS portion,
        s.already_charged,
        s.policy_version_id,
        s.reason_code,
        s.reason_text,
        s.existing_derived_id
      FROM unnest(
        v_der_dates,
        v_der_kinds,
        v_der_already_flags,
        v_der_pol_ids,
        v_der_codes,
        v_der_texts,
        v_der_existing_ids
      ) AS s(dt, kd, already_charged, policy_version_id, reason_code, reason_text, existing_derived_id)
    ) r
    ORDER BY CASE WHEN r.item_kind = 'requested' THEN 0 ELSE 1 END ASC, r.item_date ASC
  LOOP
    IF v_item.item_kind = 'requested' THEN
      v_requested_total := v_requested_total + v_item.portion;

      IF v_counts_toward AND v_remaining >= v_item.portion THEN
        v_item_paid := v_item.portion;
        v_item_lop := 0;
        v_item_is_lop := false;
        v_remaining := ROUND((v_remaining - v_item.portion)::NUMERIC, 2);
      ELSE
        v_item_paid := 0;
        v_item_lop := v_item.portion;
        v_item_is_lop := true;
      END IF;

      v_req_paid := v_req_paid + v_item_paid;
      v_req_lop := v_req_lop + v_item_lop;

      v_planned_days := v_planned_days || jsonb_build_object(
        'date', v_item.item_date,
        'kind', 'requested',
        'portion', v_item.portion,
        'paidPortion', v_item_paid,
        'lopPortion', v_item_lop,
        'isLop', v_item_is_lop
      );
    ELSE
      IF v_item.already_charged THEN
        v_der_entry := jsonb_build_object(
          'date', v_item.item_date,
          'kind', v_item.item_kind,
          'portion', v_item.portion,
          'paidPortion', 0,
          'lopPortion', 0,
          'isLop', false,
          'alreadyCharged', true,
          'policyVersionId', v_item.policy_version_id,
          'reasonCode', v_item.reason_code,
          'reasonText', v_item.reason_text,
          'existingDerivedId', v_item.existing_derived_id,
          'existingSourceIds', COALESCE(
            (
              SELECT to_jsonb(COALESCE(d2.source_request_ids, '{}'::UUID[]))
              FROM public.derived_leave_days d2
              WHERE d2.id = v_item.existing_derived_id
            ),
            '[]'::JSONB
          )
        );
      ELSE
        IF v_counts_toward AND v_remaining >= 0.5 THEN
          v_item_paid := LEAST(v_item.portion, floor(v_remaining * 2.0) / 2.0);
          v_item_lop := ROUND((v_item.portion - v_item_paid)::NUMERIC, 2);
          v_remaining := ROUND((v_remaining - v_item_paid)::NUMERIC, 2);
        ELSE
          v_item_paid := 0;
          v_item_lop := v_item.portion;
        END IF;
        v_item_is_lop := (v_item_lop > 0);

        v_der_paid := v_der_paid + v_item_paid;
        v_der_lop := v_der_lop + v_item_lop;

        v_der_entry := jsonb_build_object(
          'date', v_item.item_date,
          'kind', v_item.item_kind,
          'portion', v_item.portion,
          'paidPortion', v_item_paid,
          'lopPortion', v_item_lop,
          'isLop', v_item_is_lop,
          'alreadyCharged', false,
          'policyVersionId', v_item.policy_version_id,
          'reasonCode', v_item.reason_code,
          'reasonText', v_item.reason_text,
          'existingDerivedId', NULL,
          'existingSourceIds', '[]'::JSONB
        );
      END IF;

      IF v_item.item_kind = 'sunday_sandwich' THEN
        v_planned_sundays := v_planned_sundays || v_der_entry;
      ELSE
        v_planned_holidays := v_planned_holidays || v_der_entry;
      END IF;
    END IF;
  END LOOP;

  v_paid_days := v_req_paid + v_der_paid;
  v_lop_days := v_req_lop + v_der_lop;
  v_bal_after := CASE
    WHEN v_counts_toward THEN GREATEST(0, v_avail - v_paid_days)
    ELSE v_avail
  END;

  IF v_display_pol.id IS NULL THEN
    v_display_pol := public._resolve_company_policy_row(v_dates[1]);
  END IF;
  IF v_display_pol.id IS NULL THEN
    SELECT * INTO v_display_pol
    FROM public.company_leave_policy_versions v
    WHERE v.is_active = true
    ORDER BY v.effective_from ASC, v.version_number ASC
    LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'employeeId', v_emp.id,
    'leaveTypeId', v_leave_type.id,
    'leaveTypeCode', v_leave_type.code,
    'countsTowardBalance', v_counts_toward,
    'requestedDays', v_requested_total,
    'additionalSundayDays', v_additional_sunday,
    'additionalHolidayDays', v_additional_holiday,
    'totalDays', (v_requested_total + v_additional_sunday + v_additional_holiday),
    'availableBefore', v_avail,
    'paidDays', v_paid_days,
    'requestedPaidDays', v_req_paid,
    'derivedPaidDays', v_der_paid,
    'lopDays', v_lop_days,
    'requestedLopDays', v_req_lop,
    'derivedLopDays', v_der_lop,
    'balanceAfter', v_bal_after,
    'hasSandwich', ((v_additional_sunday + v_additional_holiday) > 0),
    'hasConflict', (v_conflict IS NOT NULL OR v_checked_in_date IS NOT NULL),
    'conflictMessage', CASE
      WHEN v_checked_in_date IS NOT NULL THEN 'You have already checked in on this date.'
      WHEN v_conflict IS NOT NULL THEN 'Leave is already recorded on ' || to_char(v_conflict, 'Mon DD, YYYY') || '.'
      ELSE NULL
    END,
    'conflictKind', CASE
      WHEN v_checked_in_date IS NOT NULL THEN 'CHECKIN_ALREADY_RECORDED'
      WHEN v_conflict IS NOT NULL THEN 'DATE_CONFLICT'
      ELSE NULL
    END,
    'policyVersionLabel', v_display_pol.version_label,
    'policyEffectiveFrom', v_display_pol.effective_from,
    'days', v_planned_days,
    'sundays', v_planned_sundays,
    'holidays', v_planned_holidays
  );
END;
$$;

REVOKE ALL ON FUNCTION public._plan_leave_and_sandwich(
  UUID, UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, BOOLEAN
) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Sync helper for open-month Sunday + Holiday sandwich charges (on cancel / late removal)
--    Decision 6: NEVER re-allocates paid_portion/lop_portion of surviving rows!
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

-- ---------------------------------------------------------------------------
-- 6. Live Late Penalty Sync (counts >= GREATEST(count_from, late_penalty_cutover_at))
--    - Adds 0.5d late_penalty from 3rd late in month (suppressed by any approved leave).
--    - Adds ONLY sunday_sandwich on Sat late (#3+) or Mon AM (<15:00) late (#3+).
--    - Allocates new late_penalty BEFORE new sunday_sandwich; freezes existing rows (Decision 6).
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 7. Update submit_leave_request & cancel_leave_request (uniform employee lock order,
--    persists both sunday_sandwich & holiday_sandwich rows, suppresses half-day late penalty)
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
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_plan JSONB;
  v_days JSONB;
  v_sundays JSONB;
  v_holidays JSONB;
  v_elem JSONB;
  v_req public.leave_requests;
  v_req_total NUMERIC(4,2) := 0;
  v_req_paid NUMERIC(4,2) := 0;
  v_req_lop NUMERIC(4,2) := 0;
  v_der_paid NUMERIC(4,2) := 0;
  v_der_lop NUMERIC(4,2) := 0;
  v_first_date DATE;
  v_last_date DATE;
  v_month TEXT;
  v_der_date DATE;
  v_der_kind TEXT;
  v_der_portion NUMERIC(3,2);
  v_der_paid_item NUMERIC(3,2);
  v_der_lop_item NUMERIC(3,2);
  v_der_month TEXT;
  v_existing_derived_id UUID;
  v_derived_id UUID;
  v_emp_name TEXT;
  v_type_label TEXT;
  v_dates_label TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_target_employee_id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Employees cannot submit leave on behalf of another employee.';
    END IF;
  ELSE
    SELECT id INTO p_target_employee_id
    FROM public.employees
    WHERE profile_id = auth.uid() AND account_status = 'active';
  END IF;

  IF p_target_employee_id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_target_employee_id) THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  PERFORM public._lock_employee_policy_scope(p_target_employee_id);
  SELECT * INTO v_emp FROM public.employees WHERE id = p_target_employee_id;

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

  v_plan := public._plan_leave_and_sandwich(
    v_emp.id,
    p_leave_type_id,
    p_start_date,
    p_end_date,
    p_duration_mode,
    p_session,
    p_exclude_holidays
  );

  IF COALESCE((v_plan->>'hasConflict')::BOOLEAN, false) THEN
    IF v_plan->>'conflictKind' = 'CHECKIN_ALREADY_RECORDED' THEN
      RAISE EXCEPTION 'You have already checked in on this date.'
        USING ERRCODE = 'P0001',
              DETAIL = 'CHECKIN_ALREADY_RECORDED';
    END IF;
    RAISE EXCEPTION '%', COALESCE(v_plan->>'conflictMessage', 'Leave conflicts with an existing record.');
  END IF;

  v_days := COALESCE(v_plan->'days', '[]'::JSONB);
  v_sundays := COALESCE(v_plan->'sundays', '[]'::JSONB);
  v_holidays := COALESCE(v_plan->'holidays', '[]'::JSONB);

  v_req_total := COALESCE((v_plan->>'requestedDays')::NUMERIC, 0);
  v_req_paid := COALESCE((v_plan->>'requestedPaidDays')::NUMERIC, 0);
  v_req_lop := COALESCE((v_plan->>'requestedLopDays')::NUMERIC, 0);
  v_der_paid := COALESCE((v_plan->>'derivedPaidDays')::NUMERIC, 0);
  v_der_lop := COALESCE((v_plan->>'derivedLopDays')::NUMERIC, 0);

  SELECT min((d->>'date')::DATE), max((d->>'date')::DATE)
  INTO v_first_date, v_last_date
  FROM jsonb_array_elements(v_days) AS d;

  INSERT INTO public.leave_requests (
    employee_id, leave_type_id, start_date, end_date,
    duration_mode, session, total_days, paid_days, lop_days, reason, status,
    reviewed_by, reviewed_at, created_by
  ) VALUES (
    v_emp.id, p_leave_type_id, v_first_date, v_last_date,
    p_duration_mode, p_session, v_req_total, v_req_paid, v_req_lop, v_reason, 'approved',
    auth.uid(), now(), auth.uid()
  )
  RETURNING * INTO v_req;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_days) LOOP
    INSERT INTO public.leave_request_days (
      leave_request_id, employee_id, leave_date, portion, is_lop
    ) VALUES (
      v_req.id,
      v_emp.id,
      (v_elem->>'date')::DATE,
      (v_elem->>'portion')::NUMERIC(3,2),
      COALESCE((v_elem->>'isLop')::BOOLEAN, false)
    );
  END LOOP;

  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF v_req_paid > 0 THEN
    INSERT INTO public.leave_transactions (
      employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
    ) VALUES (
      v_emp.id, v_month, 'leave_used', -v_req_paid, v_req.id,
      'Applied leave', v_req.id::TEXT || '_used', auth.uid()
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  -- Persist derived Sunday and Holiday sandwich rows in chronological date order
  FOR v_elem IN
    SELECT elem
    FROM (
      SELECT value AS elem FROM jsonb_array_elements(v_sundays)
      UNION ALL
      SELECT value AS elem FROM jsonb_array_elements(v_holidays)
    ) combined
    ORDER BY (combined.elem->>'date')::DATE ASC
  LOOP
    v_der_date := (v_elem->>'date')::DATE;
    v_der_kind := COALESCE(NULLIF(v_elem->>'kind', ''), 'sunday_sandwich');
    v_der_portion := COALESCE((v_elem->>'portion')::NUMERIC(3,2), 1.0);
    v_der_paid_item := COALESCE((v_elem->>'paidPortion')::NUMERIC(3,2), 0);
    v_der_lop_item := COALESCE((v_elem->>'lopPortion')::NUMERIC(3,2), 0);
    v_der_month := to_char(v_der_date, 'YYYY-MM');

    IF COALESCE((v_elem->>'alreadyCharged')::BOOLEAN, false)
       AND NULLIF(v_elem->>'existingDerivedId', '') IS NOT NULL THEN
      v_existing_derived_id := (v_elem->>'existingDerivedId')::UUID;
      UPDATE public.derived_leave_days
      SET source_request_ids = CASE
            WHEN NOT (v_req.id = ANY(source_request_ids)) THEN array_append(source_request_ids, v_req.id)
            ELSE source_request_ids
          END,
          updated_at = now()
      WHERE id = v_existing_derived_id;
    ELSE
      v_derived_id := NULL;
      BEGIN
        INSERT INTO public.derived_leave_days (
          employee_id, policy_version_id, charge_date, charge_kind,
          portion, paid_portion, lop_portion,
          source_request_ids, reason_code, reason_text, month_key, status, created_by
        ) VALUES (
          v_emp.id,
          NULLIF(v_elem->>'policyVersionId', '')::UUID,
          v_der_date,
          v_der_kind,
          v_der_portion,
          v_der_paid_item,
          v_der_lop_item,
          ARRAY[v_req.id],
          COALESCE(v_elem->>'reasonCode', v_der_kind),
          COALESCE(v_elem->>'reasonText', 'Counted under company leave policy.'),
          v_der_month,
          'active',
          auth.uid()
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_derived_id;
      EXCEPTION WHEN unique_violation THEN
        v_derived_id := NULL;
      END;

      IF v_derived_id IS NULL THEN
        UPDATE public.derived_leave_days
        SET source_request_ids = CASE
              WHEN NOT (v_req.id = ANY(source_request_ids)) THEN array_append(source_request_ids, v_req.id)
              ELSE source_request_ids
            END,
            updated_at = now()
        WHERE employee_id = v_emp.id
          AND charge_date = v_der_date
          AND charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
          AND status = 'active';
        CONTINUE;
      END IF;

      IF v_der_paid_item > 0 THEN
        INSERT INTO public.leave_transactions (
          employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
        ) VALUES (
          v_emp.id,
          v_der_month,
          'leave_used',
          -v_der_paid_item,
          v_req.id,
          CASE WHEN v_der_kind = 'holiday_sandwich' THEN 'Holiday sandwich debit' ELSE 'Sunday sandwich debit' END,
          'derived_' || v_derived_id::TEXT || '_debit',
          auth.uid()
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;

      INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
      VALUES (
        'leave.derived_create',
        auth.uid(),
        v_emp.id,
        jsonb_build_object(
          'derivedId', v_derived_id,
          'chargeDate', v_der_date,
          'chargeKind', v_der_kind,
          'paidPortion', v_der_paid_item,
          'lopPortion', v_der_lop_item,
          'sourceRequestId', v_req.id
        )
      );
    END IF;
  END LOOP;

  IF v_req_paid > 0 OR v_der_paid > 0 THEN
    PERFORM public.recompute_employee_balance(v_emp.id);
  END IF;

  -- If an approved leave sits on a date with prior attendance lateness, suppress that late penalty safely
  BEGIN
    PERFORM public._sync_late_penalties_for_employee(v_emp.id, 'Approved leave suppressed late check');
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
      VALUES (
        'policy.sync_error',
        auth.uid(),
        v_emp.id,
        jsonb_build_object('op', 'LEAVE_SUBMIT_LATE_SYNC', 'leaveRequestId', v_req.id, 'sqlstate', SQLSTATE),
        'Non-blocking leave submit late-penalty sync error'
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RAISE WARNING 'Non-blocking leave submit late-penalty sync error for employee % (%: %)', v_emp.id, SQLSTATE, SQLERRM;
  END;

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

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
  VALUES (
    'leave.submit',
    auth.uid(),
    v_emp.id,
    jsonb_build_object(
      'leaveRequestId', v_req.id,
      'leaveTypeId', v_req.leave_type_id,
      'totalDays', v_req_total,
      'paidDays', v_req_paid,
      'lopDays', v_req_lop,
      'derivedPaidDays', v_der_paid,
      'derivedLopDays', v_der_lop,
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

  SELECT * INTO v_emp
  FROM public.employees
  WHERE profile_id = auth.uid()
    AND account_status = 'active';

  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  -- Lock employee row FIRST to match submit / clock_in / clock_out / attendance trigger order
  PERFORM public._lock_employee_policy_scope(v_emp.id);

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
  IF COALESCE(v_settings.last_closed_month, '') <> '' AND v_month <= v_settings.last_closed_month THEN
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

  PERFORM set_config('teamattend.skip_leave_trigger', 'on', true);

  UPDATE public.leave_requests
  SET status = 'cancelled',
      cancel_reason = v_reason,
      cancelled_at = now(),
      cancelled_by = auth.uid(),
      paid_days = COALESCE(paid_days, v_paid_days),
      lop_days = COALESCE(lop_days, v_lop_days)
  WHERE id = v_req.id
  RETURNING * INTO v_updated;

  DELETE FROM public.leave_request_days WHERE leave_request_id = v_req.id;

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

  PERFORM public._sync_derived_sandwiches_for_employee(v_req.employee_id, 'Parent leave request cancelled');

  BEGIN
    PERFORM public._sync_late_penalties_for_employee(v_req.employee_id, 'Leave cancelled late check');
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data, reason)
      VALUES (
        'policy.sync_error',
        auth.uid(),
        v_req.employee_id,
        jsonb_build_object('op', 'LEAVE_CANCEL_LATE_SYNC', 'leaveRequestId', v_req.id, 'sqlstate', SQLSTATE),
        'Non-blocking leave cancel late-penalty sync error'
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RAISE WARNING 'Non-blocking leave cancel late-penalty sync error for employee % (%: %)', v_req.employee_id, SQLSTATE, SQLERRM;
  END;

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

-- ---------------------------------------------------------------------------
-- 8. Ensure clock_out & correct_attendance also acquire employee lock FIRST
-- ---------------------------------------------------------------------------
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

  PERFORM public._lock_employee_policy_scope(v_emp_id);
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

REVOKE ALL ON FUNCTION public.clock_out(TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clock_out(TIMESTAMPTZ) TO authenticated;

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

-- ---------------------------------------------------------------------------
-- 9. Update close_month(): from '2026-12' onward write NO late_deduction ledger row
--    and set monthly_summaries.late_deduction = 0; leave_used & credits untouched.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 10. Failure-proof statement triggers on attendance & leave_requests
--     (NO triggers on public.holidays; errors logged safely without blocking attendance)
-- ---------------------------------------------------------------------------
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

DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_ins ON public.attendance;
CREATE TRIGGER trg_attendance_policy_recompute_ins
  AFTER INSERT ON public.attendance
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._trg_attendance_policy_recompute_stmt();

DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_upd ON public.attendance;
CREATE TRIGGER trg_attendance_policy_recompute_upd
  AFTER UPDATE ON public.attendance
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._trg_attendance_policy_recompute_stmt();

DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_del ON public.attendance;
CREATE TRIGGER trg_attendance_policy_recompute_del
  AFTER DELETE ON public.attendance
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._trg_attendance_policy_recompute_stmt();

-- Safety statement trigger on leave_requests for pending->approved or direct cancellations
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

DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_del ON public.leave_requests;
DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_upd ON public.leave_requests;
CREATE TRIGGER trg_leave_requests_policy_recompute_upd
  AFTER UPDATE ON public.leave_requests
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._trg_leave_requests_policy_recompute_stmt();

-- Never attach any holiday table triggers (Step 3 Decision 3).
DROP TRIGGER IF EXISTS trg_holidays_policy_recompute ON public.holidays;

COMMIT;

NOTIFY pgrst, 'reload schema';
