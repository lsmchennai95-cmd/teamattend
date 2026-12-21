-- ===========================================================================
-- TeamAttend: 202612210003 — Fix JSONB BIGINT Subscript (42883) & Array Alignment
-- ===========================================================================
-- Replaces ONLY the two broken internal helper functions from 202612210002
-- using CREATE OR REPLACE FUNCTION with identical signatures and ACLs.
-- Does NOT modify 202612210002 or touch tables, rows, balances, or ledger entries.
--
-- Fixes included:
--   1. public._plan_leave_and_sandwich (8-arg):
--      - Casts WITH ORDINALITY (bigint) subscript (u.ord - 1)::INT for jsonb ->.
--      - Wraps extraction in COALESCE(..., '[]'::JSONB).
--      - Fixes v_item_existing_sources || '[]'::JSONB -> jsonb_build_array('[]'::JSONB)
--        so requested days append an actual empty nested array element instead of 0 elements.
--   2. public._recompute_employee_policy_charges (2-arg):
--      - Casts WITH ORDINALITY (bigint) subscript (u.ord - 1)::INT for BOTH
--        v_exp_req_ids and v_exp_att_ids jsonb -> extractions.
--      - Wraps both extractions in COALESCE(..., '[]'::JSONB).
--
-- IMPORTANT PRODUCTION NOTE:
--   This file replaces the 8-arg signature defined in 202612210002.
--   If production has a pre-existing 7-arg _plan_leave_and_sandwich overload
--   called by preview_leave_policy / submit_leave_request, verify that caller
--   mapping before running — do NOT drop the 7-arg overload blindly.
-- ===========================================================================

BEGIN;
CREATE OR REPLACE FUNCTION public._plan_leave_and_sandwich(
  p_employee_id UUID,
  p_leave_type_id UUID,
  p_start_date DATE,
  p_end_date DATE,
  p_duration_mode public.leave_duration_mode,
  p_session public.leave_session DEFAULT NULL,
  p_exclude_holidays BOOLEAN DEFAULT true,
  p_ignore_request_id UUID DEFAULT NULL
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

  v_sat_pol public.company_leave_policy_versions%ROWTYPE;
  v_sun_pol public.company_leave_policy_versions%ROWTYPE;
  v_hol_pol public.company_leave_policy_versions%ROWTYPE;
  v_display_pol public.company_leave_policy_versions%ROWTYPE;

  v_candidate_sundays DATE[] := '{}';
  v_sun DATE;
  v_has_sat BOOLEAN;
  v_has_mon BOOLEAN;
  v_sun_enabled BOOLEAN;
  v_sun_sat_rule BOOLEAN;
  v_sun_mon_full_rule BOOLEAN;
  v_sun_mon_am_rule BOOLEAN;
  v_sun_mon_pm_rule BOOLEAN;
  v_sun_count_once BOOLEAN;
  v_sun_triggers BOOLEAN;
  v_sun_already BOOLEAN;

  v_min_scan DATE;
  v_max_scan DATE;
  v_hol_rec RECORD;
  v_bounds RECORD;
  v_hol_enabled BOOLEAN;
  v_hol_before BOOLEAN;
  v_hol_after BOOLEAN;
  v_hol_hit_before BOOLEAN;
  v_hol_hit_after BOOLEAN;
  v_hol_already BOOLEAN;

  v_existing_derived public.derived_leave_days%ROWTYPE;
  v_reason_code TEXT;
  v_reason_text TEXT;

  v_requested_total NUMERIC(5,2) := 0;
  v_additional_sunday NUMERIC(5,2) := 0;
  v_additional_holiday NUMERIC(5,2) := 0;
  v_total_req NUMERIC(5,2) := 0;
  v_paid_days NUMERIC(5,2) := 0;
  v_lop_days NUMERIC(5,2) := 0;
  v_req_paid NUMERIC(5,2) := 0;
  v_req_lop NUMERIC(5,2) := 0;
  v_der_paid NUMERIC(5,2) := 0;
  v_der_lop NUMERIC(5,2) := 0;
  v_bal_after NUMERIC(6,2) := 0;

  v_item_dates DATE[] := '{}';
  v_item_kinds TEXT[] := '{}';
  v_item_portions NUMERIC(3,2)[] := '{}';
  v_item_already BOOLEAN[] := '{}';
  v_item_pol_ids UUID[] := '{}';
  v_item_reason_codes TEXT[] := '{}';
  v_item_reason_texts TEXT[] := '{}';
  v_item_existing_ids UUID[] := '{}';
  v_item_existing_sources JSONB := '[]'::JSONB;
  v_claimed_sandwich_dates DATE[] := '{}';

  v_planned_days JSONB := '[]'::JSONB;
  v_planned_sundays JSONB := '[]'::JSONB;
  v_planned_holidays JSONB := '[]'::JSONB;
  v_item_portion NUMERIC(3,2);
  v_item_paid NUMERIC(3,2);
  v_item_lop NUMERIC(3,2);
  v_rec RECORD;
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

  -- Enforce explicit Saturday half-day rule (never silently treat as 0.5)
  IF p_duration_mode = 'half_day' AND EXTRACT(DOW FROM v_dates[1])::INT = 6 THEN
    v_sat_pol := public._resolve_company_policy_row(v_dates[1]);
    IF NOT COALESCE((v_sat_pol.settings->'saturday'->>'allow_half_day')::BOOLEAN, false) THEN
      RAISE EXCEPTION 'Half-day leave is not allowed on Saturdays under company leave policy.'
        USING ERRCODE = 'P0001',
              DETAIL = 'SATURDAY_HALF_DAY_NOT_ALLOWED';
    END IF;
  END IF;

  -- Conflict checks (returned explicitly so preview can report or submit can raise)
  SELECT d.leave_date INTO v_conflict
  FROM public.leave_request_days d
  WHERE d.employee_id = v_emp.id
    AND d.leave_date = ANY(v_dates)
    AND (p_ignore_request_id IS NULL OR d.leave_request_id <> p_ignore_request_id)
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

  -- Available balance BEFORE this request
  v_bal := public.get_employee_leave_balance(v_emp.id);
  v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));
  v_remaining := CASE WHEN v_counts_toward THEN v_avail ELSE 0 END;

  -- Requested working days: Saturday full-day leave ALWAYS counts as 1.0 full day
  FOREACH v_cur IN ARRAY v_dates LOOP
    v_item_portion := CASE WHEN p_duration_mode = 'half_day' THEN 0.5 ELSE 1.0 END;
    v_requested_total := v_requested_total + v_item_portion;
    v_item_dates := array_append(v_item_dates, v_cur);
    v_item_kinds := array_append(v_item_kinds, 'requested');
    v_item_portions := array_append(v_item_portions, v_item_portion);
    v_item_already := array_append(v_item_already, false);
    v_item_pol_ids := array_append(v_item_pol_ids, NULL::UUID);
    v_item_reason_codes := array_append(v_item_reason_codes, NULL::TEXT);
    v_item_reason_texts := array_append(v_item_reason_texts, NULL::TEXT);
    v_item_existing_ids := array_append(v_item_existing_ids, NULL::UUID);
    v_item_existing_sources := v_item_existing_sources || jsonb_build_array('[]'::JSONB);
  END LOOP;

  -- -------------------------------------------------------------------------
  -- A. Evaluate Sunday Sandwich triggers (adjacent Saturday or Monday)
  -- -------------------------------------------------------------------------
  FOREACH v_cur IN ARRAY v_dates LOOP
    IF EXTRACT(DOW FROM v_cur)::INT = 6 THEN
      v_sun := v_cur + 1;
      IF NOT (v_sun = ANY(v_candidate_sundays)) THEN
        v_candidate_sundays := array_append(v_candidate_sundays, v_sun);
      END IF;
    ELSIF EXTRACT(DOW FROM v_cur)::INT = 1 THEN
      v_sun := v_cur - 1;
      IF NOT (v_sun = ANY(v_candidate_sundays)) THEN
        v_candidate_sundays := array_append(v_candidate_sundays, v_sun);
      END IF;
    END IF;
  END LOOP;

  FOREACH v_sun IN ARRAY v_candidate_sundays LOOP
    IF COALESCE(v_settings.last_closed_month, '') <> '' AND to_char(v_sun, 'YYYY-MM') <= v_settings.last_closed_month THEN
      CONTINUE;
    END IF;

    v_sun_pol := public._resolve_company_policy_row(v_sun);
    IF v_sun_pol.id IS NULL THEN
      CONTINUE;
    END IF;

    v_sun_enabled := COALESCE((v_sun_pol.settings->'sunday_sandwich'->>'enabled')::BOOLEAN, false);
    IF NOT v_sun_enabled THEN
      CONTINUE;
    END IF;

    v_sun_sat_rule := COALESCE((v_sun_pol.settings->'sunday_sandwich'->>'saturday_leave')::BOOLEAN, false);
    v_sun_mon_full_rule := COALESCE((v_sun_pol.settings->'sunday_sandwich'->>'monday_full')::BOOLEAN, false);
    v_sun_mon_am_rule := COALESCE((v_sun_pol.settings->'sunday_sandwich'->>'monday_first_half')::BOOLEAN, false);
    v_sun_mon_pm_rule := COALESCE((v_sun_pol.settings->'sunday_sandwich'->>'monday_second_half')::BOOLEAN, false);
    v_sun_count_once := COALESCE((v_sun_pol.settings->'sunday_sandwich'->>'count_once')::BOOLEAN, true);

    v_has_sat := (v_sun - 1) = ANY(v_dates);
    v_has_mon := (v_sun + 1) = ANY(v_dates);

    v_sun_triggers := false;
    v_reason_code := NULL;
    v_reason_text := NULL;

    IF v_has_sat AND v_has_mon THEN
      IF v_sun_sat_rule OR v_sun_mon_full_rule THEN
        v_sun_triggers := true;
        v_reason_code := 'sat_and_mon_leave';
        v_reason_text := 'Saturday and Monday leave applied — Sunday counted under company leave policy.';
      END IF;
    ELSIF v_has_sat THEN
      IF v_sun_sat_rule THEN
        v_sun_triggers := true;
        v_reason_code := 'sat_leave';
        v_reason_text := 'Saturday leave applied — Sunday counted under company leave policy.';
      END IF;
    ELSIF v_has_mon THEN
      IF p_duration_mode <> 'half_day' THEN
        IF v_sun_mon_full_rule THEN
          v_sun_triggers := true;
          v_reason_code := 'mon_full_leave';
          v_reason_text := 'Monday leave applied — Sunday counted under company leave policy.';
        END IF;
      ELSE
        IF COALESCE(p_session, 'am') = 'am' AND v_sun_mon_am_rule THEN
          v_sun_triggers := true;
          v_reason_code := 'mon_am_leave';
          v_reason_text := 'Monday first-half (AM) leave applied — Sunday counted under company leave policy.';
        ELSIF p_session = 'pm' AND v_sun_mon_pm_rule THEN
          v_sun_triggers := true;
          v_reason_code := 'mon_pm_leave';
          v_reason_text := 'Monday second-half (PM) leave applied — Sunday counted under company leave policy.';
        END IF;
      END IF;
    END IF;

    IF NOT v_sun_triggers THEN
      CONTINUE;
    END IF;

    SELECT d.* INTO v_existing_derived
    FROM public.derived_leave_days d
    WHERE d.employee_id = v_emp.id
      AND d.charge_date = v_sun
      AND d.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
      AND d.status = 'active'
    LIMIT 1;

    v_sun_already := (v_sun_count_once AND v_existing_derived.id IS NOT NULL);
    IF NOT v_sun_already THEN
      v_additional_sunday := v_additional_sunday + 1.0;
    END IF;

    IF v_display_pol.id IS NULL THEN
      v_display_pol := v_sun_pol;
    END IF;

    v_claimed_sandwich_dates := array_append(v_claimed_sandwich_dates, v_sun);
    v_item_dates := array_append(v_item_dates, v_sun);
    v_item_kinds := array_append(v_item_kinds, 'sunday_sandwich');
    v_item_portions := array_append(v_item_portions, 1.0::NUMERIC(3,2));
    v_item_already := array_append(v_item_already, v_sun_already);
    v_item_pol_ids := array_append(v_item_pol_ids, v_sun_pol.id);
    v_item_reason_codes := array_append(v_item_reason_codes, v_reason_code);
    v_item_reason_texts := array_append(v_item_reason_texts, v_reason_text);
    v_item_existing_ids := array_append(v_item_existing_ids, v_existing_derived.id);
    v_item_existing_sources := v_item_existing_sources
      || jsonb_build_array(to_jsonb(COALESCE(v_existing_derived.source_request_ids, '{}'::UUID[])));
  END LOOP;

  -- -------------------------------------------------------------------------
  -- B. Evaluate Admin Holiday Calendar sandwiches (adjacent W_prev or W_next)
  --    Deduplicates consecutive holidays AND any date already claimed by Sunday sandwich.
  -- -------------------------------------------------------------------------
  v_min_scan := v_dates[1] - 14;
  v_max_scan := v_dates[array_length(v_dates, 1)] + 14;

  FOR v_hol_rec IN
    SELECT DISTINCT h.holiday_date, min(h.name) AS holiday_name
    FROM public.holidays h
    WHERE h.holiday_date BETWEEN v_min_scan AND v_max_scan
      AND h.is_active = true
      AND h.approval_status = 'approved'
      AND h.is_optional = false
    GROUP BY h.holiday_date
    ORDER BY h.holiday_date ASC
  LOOP
    IF COALESCE(v_settings.last_closed_month, '') <> '' AND to_char(v_hol_rec.holiday_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
      CONTINUE;
    END IF;

    -- Skip if already claimed on the exact same calendar date (e.g., Sunday-holiday overlap)
    IF v_hol_rec.holiday_date = ANY(v_claimed_sandwich_dates) THEN
      CONTINUE;
    END IF;

    v_hol_pol := public._resolve_company_policy_row(v_hol_rec.holiday_date);
    IF v_hol_pol.id IS NULL THEN
      CONTINUE;
    END IF;

    v_hol_enabled := COALESCE((v_hol_pol.settings->'holiday_sandwich'->>'enabled')::BOOLEAN, false);
    IF NOT v_hol_enabled THEN
      CONTINUE;
    END IF;

    v_hol_before := COALESCE((v_hol_pol.settings->'holiday_sandwich'->>'day_before')::BOOLEAN, false);
    v_hol_after := COALESCE((v_hol_pol.settings->'holiday_sandwich'->>'day_after')::BOOLEAN, false);

    SELECT * INTO v_bounds FROM public._holiday_adjacent_working_days(v_hol_rec.holiday_date);

    v_hol_hit_before := (v_hol_before AND v_bounds.prev_working_date IS NOT NULL AND v_bounds.prev_working_date = ANY(v_dates));
    v_hol_hit_after := (v_hol_after AND v_bounds.next_working_date IS NOT NULL AND v_bounds.next_working_date = ANY(v_dates));

    IF NOT v_hol_hit_before AND NOT v_hol_hit_after THEN
      CONTINUE;
    END IF;

    IF v_hol_hit_before AND v_hol_hit_after THEN
      v_reason_code := 'holiday_before_and_after';
      v_reason_text := format('Leave adjacent before and after %s — holiday counted under company leave policy.', v_hol_rec.holiday_name);
    ELSIF v_hol_hit_before THEN
      v_reason_code := 'holiday_day_before';
      v_reason_text := format('Leave before %s — holiday counted under company leave policy.', v_hol_rec.holiday_name);
    ELSE
      v_reason_code := 'holiday_day_after';
      v_reason_text := format('Leave after %s — holiday counted under company leave policy.', v_hol_rec.holiday_name);
    END IF;

    SELECT d.* INTO v_existing_derived
    FROM public.derived_leave_days d
    WHERE d.employee_id = v_emp.id
      AND d.charge_date = v_hol_rec.holiday_date
      AND d.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
      AND d.status = 'active'
    LIMIT 1;

    v_hol_already := (v_existing_derived.id IS NOT NULL);
    IF NOT v_hol_already THEN
      v_additional_holiday := v_additional_holiday + 1.0;
    END IF;

    IF v_display_pol.id IS NULL THEN
      v_display_pol := v_hol_pol;
    END IF;

    v_claimed_sandwich_dates := array_append(v_claimed_sandwich_dates, v_hol_rec.holiday_date);
    v_item_dates := array_append(v_item_dates, v_hol_rec.holiday_date);
    v_item_kinds := array_append(v_item_kinds, 'holiday_sandwich');
    v_item_portions := array_append(v_item_portions, 1.0::NUMERIC(3,2));
    v_item_already := array_append(v_item_already, v_hol_already);
    v_item_pol_ids := array_append(v_item_pol_ids, v_hol_pol.id);
    v_item_reason_codes := array_append(v_item_reason_codes, v_reason_code);
    v_item_reason_texts := array_append(v_item_reason_texts, v_reason_text);
    v_item_existing_ids := array_append(v_item_existing_ids, v_existing_derived.id);
    v_item_existing_sources := v_item_existing_sources
      || jsonb_build_array(to_jsonb(COALESCE(v_existing_derived.source_request_ids, '{}'::UUID[])));
  END LOOP;

  -- -------------------------------------------------------------------------
  -- C. Walk chronologically (item_date ASC) and allocate paid vs LOP in 0.5 steps
  --    Ensures 0.5 remaining balance is NEVER stranded on either requested or derived days.
  -- -------------------------------------------------------------------------
  FOR v_rec IN
    SELECT
      u.item_date,
      u.item_kind,
      u.portion,
      u.already_charged,
      u.policy_version_id,
      u.reason_code,
      u.reason_text,
      u.existing_derived_id,
      COALESCE(v_item_existing_sources->((u.ord - 1)::INT), '[]'::JSONB) AS existing_sources
    FROM unnest(
      v_item_dates,
      v_item_kinds,
      v_item_portions,
      v_item_already,
      v_item_pol_ids,
      v_item_reason_codes,
      v_item_reason_texts,
      v_item_existing_ids
    ) WITH ORDINALITY AS u(
      item_date,
      item_kind,
      portion,
      already_charged,
      policy_version_id,
      reason_code,
      reason_text,
      existing_derived_id,
      ord
    )
    ORDER BY u.item_date ASC, CASE WHEN u.item_kind = 'requested' THEN 0 ELSE 1 END ASC
  LOOP
    IF v_rec.item_kind IN ('sunday_sandwich', 'holiday_sandwich') AND v_rec.already_charged THEN
      IF v_rec.item_kind = 'sunday_sandwich' THEN
        v_planned_sundays := v_planned_sundays || jsonb_build_object(
          'date', v_rec.item_date,
          'kind', 'sunday_sandwich',
          'portion', v_rec.portion,
          'paidPortion', 0,
          'lopPortion', 0,
          'isLop', false,
          'alreadyCharged', true,
          'policyVersionId', v_rec.policy_version_id,
          'reasonCode', v_rec.reason_code,
          'reasonText', v_rec.reason_text,
          'existingDerivedId', v_rec.existing_derived_id,
          'existingSourceIds', v_rec.existing_sources
        );
      ELSE
        v_planned_holidays := v_planned_holidays || jsonb_build_object(
          'date', v_rec.item_date,
          'kind', 'holiday_sandwich',
          'portion', v_rec.portion,
          'paidPortion', 0,
          'lopPortion', 0,
          'isLop', false,
          'alreadyCharged', true,
          'policyVersionId', v_rec.policy_version_id,
          'reasonCode', v_rec.reason_code,
          'reasonText', v_rec.reason_text,
          'existingDerivedId', v_rec.existing_derived_id,
          'existingSourceIds', v_rec.existing_sources
        );
      END IF;
      CONTINUE;
    END IF;

    IF v_counts_toward AND v_remaining >= 0.5 THEN
      v_item_paid := LEAST(v_rec.portion, floor(v_remaining * 2.0) / 2.0);
      v_item_lop := ROUND((v_rec.portion - v_item_paid)::NUMERIC, 2);
      v_remaining := ROUND((v_remaining - v_item_paid)::NUMERIC, 2);
    ELSE
      v_item_paid := 0;
      v_item_lop := v_rec.portion;
    END IF;

    IF v_rec.item_kind = 'requested' THEN
      v_req_paid := v_req_paid + v_item_paid;
      v_req_lop := v_req_lop + v_item_lop;

      v_planned_days := v_planned_days || jsonb_build_object(
        'date', v_rec.item_date,
        'kind', 'requested',
        'portion', v_rec.portion,
        'paidPortion', v_item_paid,
        'lopPortion', v_item_lop,
        'isLop', (v_item_lop > 0)
      );
    ELSE
      v_der_paid := v_der_paid + v_item_paid;
      v_der_lop := v_der_lop + v_item_lop;

      IF v_rec.item_kind = 'sunday_sandwich' THEN
        v_planned_sundays := v_planned_sundays || jsonb_build_object(
          'date', v_rec.item_date,
          'kind', 'sunday_sandwich',
          'portion', v_rec.portion,
          'paidPortion', v_item_paid,
          'lopPortion', v_item_lop,
          'isLop', (v_item_lop > 0),
          'alreadyCharged', false,
          'policyVersionId', v_rec.policy_version_id,
          'reasonCode', v_rec.reason_code,
          'reasonText', v_rec.reason_text,
          'existingDerivedId', NULL,
          'existingSourceIds', '[]'::JSONB
        );
      ELSE
        v_planned_holidays := v_planned_holidays || jsonb_build_object(
          'date', v_rec.item_date,
          'kind', 'holiday_sandwich',
          'portion', v_rec.portion,
          'paidPortion', v_item_paid,
          'lopPortion', v_item_lop,
          'isLop', (v_item_lop > 0),
          'alreadyCharged', false,
          'policyVersionId', v_rec.policy_version_id,
          'reasonCode', v_rec.reason_code,
          'reasonText', v_rec.reason_text,
          'existingDerivedId', NULL,
          'existingSourceIds', '[]'::JSONB
        );
      END IF;
    END IF;
  END LOOP;

  v_paid_days := v_req_paid + v_der_paid;
  v_lop_days := v_req_lop + v_der_lop;
  v_total_req := v_requested_total + v_additional_sunday + v_additional_holiday;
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
    'totalDays', v_total_req,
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
  UUID, UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, BOOLEAN, UUID
) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._recompute_employee_policy_charges(
  p_employee_id UUID,
  p_reason TEXT DEFAULT 'Policy engine recompute'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employees%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_cutover TIMESTAMPTZ;
  v_min_eff DATE;
  v_last_closed TEXT;
  v_today DATE := public.ist_today();
  v_cur_year INT := EXTRACT(YEAR FROM v_today)::INT;

  v_exp_dates DATE[] := '{}';
  v_exp_kinds TEXT[] := '{}';
  v_exp_portions NUMERIC(3,2)[] := '{}';
  v_exp_pol_ids UUID[] := '{}';
  v_exp_req_ids JSONB := '[]'::JSONB;
  v_exp_att_ids JSONB := '[]'::JSONB;
  v_exp_codes TEXT[] := '{}';
  v_exp_texts TEXT[] := '{}';

  v_late_sundays DATE[] := '{}';
  v_late_sunday_att_ids JSONB := '[]'::JSONB;
  v_claimed_sandwich DATE[] := '{}';

  v_att_rec RECORD;
  v_pol public.company_leave_policy_versions%ROWTYPE;
  v_late_enabled BOOLEAN;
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
  v_sat_date DATE;
  v_mon_date DATE;

  v_sun_rec RECORD;
  v_has_sat BOOLEAN;
  v_has_mon_full BOOLEAN;
  v_has_mon_am BOOLEAN;
  v_has_mon_pm BOOLEAN;
  v_req_ids UUID[];
  v_att_ids UUID[];
  v_reason_code TEXT;
  v_reason_text TEXT;

  v_hol_rec RECORD;
  v_bounds RECORD;
  v_prev_req_ids UUID[];
  v_next_req_ids UUID[];
  v_merged_req_ids UUID[];

  v_existing public.derived_leave_days%ROWTYPE;
  v_changed BOOLEAN := false;
  v_bal JSONB;
  v_is_trainee BOOLEAN := false;
  v_avail NUMERIC(6,2) := 0;
  v_surviving_open_paid NUMERIC(6,2) := 0;
  v_pool NUMERIC(6,2) := 0;
  v_exp_rec RECORD;
  v_new_id UUID;
  v_old_paid NUMERIC(3,2);
  v_old_lop NUMERIC(3,2);
  v_paid NUMERIC(3,2);
  v_lop NUMERIC(3,2);
  v_realloc_seq BIGINT;
  v_month_key TEXT;
  v_idx INT;
  v_req_ref UUID;
BEGIN
  IF p_employee_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM public._lock_employee_policy_scope(p_employee_id);
  SELECT * INTO v_emp FROM public.employees WHERE id = p_employee_id;
  IF v_emp.id IS NULL THEN
    RETURN;
  END IF;

  SELECT MIN(v.effective_from) INTO v_min_eff
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true;

  IF v_min_eff IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  SELECT sandwich_cutover_at INTO v_cutover
  FROM public.leave_policy_engine_state
  WHERE id = 'active';
  v_cutover := COALESCE(v_cutover, '-infinity'::TIMESTAMPTZ);

  -- -------------------------------------------------------------------------
  -- 1. Evaluate late penalties in open months >= policy count_from
  --    Option A: any approved leave (full or half day) on the date suppresses late penalty.
  --    Note: iterates chronologically across BOTH closed and open months >= v_min_eff
  --    so mid-month/carry counts stay aligned, while ONLY open months emit charges.
  -- -------------------------------------------------------------------------
  FOR v_att_rec IN
    SELECT a.*
    FROM public.attendance a
    WHERE a.employee_id = p_employee_id
      AND a.attendance_date >= v_min_eff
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
    IF v_pol.id IS NULL THEN
      CONTINUE;
    END IF;

    v_late_enabled := COALESCE((v_pol.settings->'late_penalty'->>'enabled')::BOOLEAN, false);
    IF NOT v_late_enabled THEN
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

    -- Skip emitting mutations for closed months while preserving cumulative rank when resets_monthly = false
    IF v_last_closed <> '' AND v_att_month <= v_last_closed THEN
      CONTINUE;
    END IF;

    IF v_late_rank >= v_late_starts THEN
      v_exp_dates := array_append(v_exp_dates, v_att_rec.attendance_date);
      v_exp_kinds := array_append(v_exp_kinds, 'late_penalty');
      v_exp_portions := array_append(v_exp_portions, v_late_ded);
      v_exp_pol_ids := array_append(v_exp_pol_ids, v_pol.id);
      v_exp_req_ids := v_exp_req_ids || jsonb_build_array('[]'::JSONB);
      v_exp_att_ids := v_exp_att_ids || jsonb_build_array(jsonb_build_array(v_att_rec.id));
      v_exp_codes := array_append(v_exp_codes, 'late_penalty_' || v_late_rank::TEXT);
      v_exp_texts := array_append(
        v_exp_texts,
        format('Late #%s on %s — %s day deduction under company leave policy.',
          v_late_rank, to_char(v_att_rec.attendance_date, 'DD Mon YYYY'), v_late_ded)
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
          v_idx := array_position(v_late_sundays, v_sun_date);
          IF v_idx IS NULL THEN
            v_late_sundays := array_append(v_late_sundays, v_sun_date);
            v_late_sunday_att_ids := v_late_sunday_att_ids || jsonb_build_array(jsonb_build_array(v_att_rec.id));
          ELSE
            v_late_sunday_att_ids := jsonb_set(
              v_late_sunday_att_ids,
              ARRAY[(v_idx - 1)::TEXT],
              (v_late_sunday_att_ids->(v_idx - 1)) || jsonb_build_array(v_att_rec.id)
            );
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- -------------------------------------------------------------------------
  -- 2. Evaluate expected Sunday sandwiches (from post-cutover leaves + late triggers)
  -- -------------------------------------------------------------------------
  FOR v_sun_rec IN
    SELECT DISTINCT s.sun_dt
    FROM (
      SELECT CASE WHEN EXTRACT(DOW FROM lrd.leave_date)::INT = 6 THEN lrd.leave_date + 1 ELSE lrd.leave_date - 1 END AS sun_dt
      FROM public.leave_request_days lrd
      JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
      WHERE lrd.employee_id = p_employee_id
        AND lr.status = 'approved'
        AND lr.created_at >= v_cutover
        AND EXTRACT(DOW FROM lrd.leave_date)::INT IN (1, 6)
      UNION
      SELECT unnest(v_late_sundays) AS sun_dt
    ) s
    WHERE s.sun_dt >= v_min_eff
      AND (v_last_closed = '' OR to_char(s.sun_dt, 'YYYY-MM') > v_last_closed)
    ORDER BY s.sun_dt ASC
  LOOP
    v_pol := public._resolve_company_policy_row(v_sun_rec.sun_dt);
    IF v_pol.id IS NULL OR NOT COALESCE((v_pol.settings->'sunday_sandwich'->>'enabled')::BOOLEAN, false) THEN
      CONTINUE;
    END IF;

    v_sat_date := v_sun_rec.sun_dt - 1;
    v_mon_date := v_sun_rec.sun_dt + 1;

    SELECT
      COALESCE(bool_or(lrd.leave_date = v_sat_date), false),
      COALESCE(bool_or(lrd.leave_date = v_mon_date AND lr.duration_mode <> 'half_day'), false),
      COALESCE(bool_or(lrd.leave_date = v_mon_date AND lr.duration_mode = 'half_day' AND COALESCE(lr.session, 'am') = 'am'), false),
      COALESCE(bool_or(lrd.leave_date = v_mon_date AND lr.duration_mode = 'half_day' AND lr.session = 'pm'), false)
    INTO v_has_sat, v_has_mon_full, v_has_mon_am, v_has_mon_pm
    FROM public.leave_request_days lrd
    JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
    WHERE lrd.employee_id = p_employee_id
      AND lr.status = 'approved'
      AND lr.created_at >= v_cutover
      AND lrd.leave_date IN (v_sat_date, v_mon_date);

    SELECT COALESCE(array_agg(DISTINCT lr.id), '{}')
    INTO v_req_ids
    FROM public.leave_request_days lrd
    JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
    WHERE lrd.employee_id = p_employee_id
      AND lr.status = 'approved'
      AND lr.created_at >= v_cutover
      AND (
        (lrd.leave_date = v_sat_date AND COALESCE((v_pol.settings->'sunday_sandwich'->>'saturday_leave')::BOOLEAN, false))
        OR (lrd.leave_date = v_mon_date AND lr.duration_mode <> 'half_day' AND COALESCE((v_pol.settings->'sunday_sandwich'->>'monday_full')::BOOLEAN, false))
        OR (lrd.leave_date = v_mon_date AND lr.duration_mode = 'half_day' AND COALESCE(lr.session, 'am') = 'am' AND COALESCE((v_pol.settings->'sunday_sandwich'->>'monday_first_half')::BOOLEAN, false))
        OR (lrd.leave_date = v_mon_date AND lr.duration_mode = 'half_day' AND lr.session = 'pm' AND COALESCE((v_pol.settings->'sunday_sandwich'->>'monday_second_half')::BOOLEAN, false))
      );

    v_att_ids := '{}';
    v_idx := array_position(v_late_sundays, v_sun_rec.sun_dt);
    IF v_idx IS NOT NULL THEN
      SELECT COALESCE(array_agg((x)::UUID), '{}')
      INTO v_att_ids
      FROM jsonb_array_elements_text(v_late_sunday_att_ids->(v_idx - 1)) AS x;
    END IF;

    IF COALESCE(array_length(v_req_ids, 1), 0) = 0 AND COALESCE(array_length(v_att_ids, 1), 0) = 0 THEN
      CONTINUE;
    END IF;

    IF COALESCE(array_length(v_req_ids, 1), 0) > 0 AND COALESCE(array_length(v_att_ids, 1), 0) > 0 THEN
      v_reason_code := 'leave_and_late_sunday_sandwich';
      v_reason_text := 'Leave and late penalty trigger — Sunday counted under company leave policy.';
    ELSIF COALESCE(array_length(v_att_ids, 1), 0) > 0 THEN
      v_reason_code := 'late_penalty_sunday_sandwich';
      v_reason_text := 'Late penalty #3+ on Saturday or Monday first half — Sunday counted under company leave policy.';
    ELSIF v_has_sat AND (v_has_mon_full OR v_has_mon_am OR v_has_mon_pm) THEN
      v_reason_code := 'sat_and_mon_leave';
      v_reason_text := 'Saturday and Monday leave applied — Sunday counted under company leave policy.';
    ELSIF v_has_sat THEN
      v_reason_code := 'sat_leave';
      v_reason_text := 'Saturday leave applied — Sunday counted under company leave policy.';
    ELSIF v_has_mon_full THEN
      v_reason_code := 'mon_full_leave';
      v_reason_text := 'Monday leave applied — Sunday counted under company leave policy.';
    ELSIF v_has_mon_am THEN
      v_reason_code := 'mon_am_leave';
      v_reason_text := 'Monday first-half (AM) leave applied — Sunday counted under company leave policy.';
    ELSE
      v_reason_code := 'mon_pm_leave';
      v_reason_text := 'Monday second-half (PM) leave applied — Sunday counted under company leave policy.';
    END IF;

    v_claimed_sandwich := array_append(v_claimed_sandwich, v_sun_rec.sun_dt);
    v_exp_dates := array_append(v_exp_dates, v_sun_rec.sun_dt);
    v_exp_kinds := array_append(v_exp_kinds, 'sunday_sandwich');
    v_exp_portions := array_append(v_exp_portions, 1.0::NUMERIC(3,2));
    v_exp_pol_ids := array_append(v_exp_pol_ids, v_pol.id);
    v_exp_req_ids := v_exp_req_ids || jsonb_build_array(to_jsonb(v_req_ids));
    v_exp_att_ids := v_exp_att_ids || jsonb_build_array(to_jsonb(v_att_ids));
    v_exp_codes := array_append(v_exp_codes, v_reason_code);
    v_exp_texts := array_append(v_exp_texts, v_reason_text);
  END LOOP;

  -- -------------------------------------------------------------------------
  -- 3. Evaluate expected Government/Admin Holiday sandwiches in open months
  -- -------------------------------------------------------------------------
  FOR v_hol_rec IN
    SELECT DISTINCT h.holiday_date, min(h.name) AS holiday_name
    FROM public.holidays h
    WHERE h.holiday_date >= v_min_eff
      AND h.is_active = true
      AND h.approval_status = 'approved'
      AND h.is_optional = false
      AND (v_last_closed = '' OR to_char(h.holiday_date, 'YYYY-MM') > v_last_closed)
      AND EXISTS (
        SELECT 1
        FROM public.leave_request_days lrd
        JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
        WHERE lrd.employee_id = p_employee_id
          AND lr.status = 'approved'
          AND lr.created_at >= v_cutover
          AND lrd.leave_date BETWEEN (h.holiday_date - 14) AND (h.holiday_date + 14)
      )
    GROUP BY h.holiday_date
    ORDER BY h.holiday_date ASC
  LOOP
    IF v_hol_rec.holiday_date = ANY(v_claimed_sandwich) THEN
      CONTINUE;
    END IF;

    v_pol := public._resolve_company_policy_row(v_hol_rec.holiday_date);
    IF v_pol.id IS NULL OR NOT COALESCE((v_pol.settings->'holiday_sandwich'->>'enabled')::BOOLEAN, false) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_bounds FROM public._holiday_adjacent_working_days(v_hol_rec.holiday_date);
    v_prev_req_ids := '{}';
    v_next_req_ids := '{}';

    IF COALESCE((v_pol.settings->'holiday_sandwich'->>'day_before')::BOOLEAN, false)
       AND v_bounds.prev_working_date IS NOT NULL THEN
      SELECT COALESCE(array_agg(DISTINCT lr.id), '{}')
      INTO v_prev_req_ids
      FROM public.leave_request_days lrd
      JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
      WHERE lrd.employee_id = p_employee_id
        AND lr.status = 'approved'
        AND lr.created_at >= v_cutover
        AND lrd.leave_date = v_bounds.prev_working_date;
    END IF;

    IF COALESCE((v_pol.settings->'holiday_sandwich'->>'day_after')::BOOLEAN, false)
       AND v_bounds.next_working_date IS NOT NULL THEN
      SELECT COALESCE(array_agg(DISTINCT lr.id), '{}')
      INTO v_next_req_ids
      FROM public.leave_request_days lrd
      JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
      WHERE lrd.employee_id = p_employee_id
        AND lr.status = 'approved'
        AND lr.created_at >= v_cutover
        AND lrd.leave_date = v_bounds.next_working_date;
    END IF;

    SELECT COALESCE(array_agg(DISTINCT u_id), '{}')
    INTO v_merged_req_ids
    FROM (
      SELECT unnest(v_prev_req_ids) AS u_id
      UNION
      SELECT unnest(v_next_req_ids) AS u_id
    ) merged;

    IF COALESCE(array_length(v_merged_req_ids, 1), 0) = 0 THEN
      CONTINUE;
    END IF;

    IF COALESCE(array_length(v_prev_req_ids, 1), 0) > 0 AND COALESCE(array_length(v_next_req_ids, 1), 0) > 0 THEN
      v_reason_code := 'holiday_before_and_after';
      v_reason_text := format('Leave adjacent before and after %s — holiday counted under company leave policy.', v_hol_rec.holiday_name);
    ELSIF COALESCE(array_length(v_prev_req_ids, 1), 0) > 0 THEN
      v_reason_code := 'holiday_day_before';
      v_reason_text := format('Leave before %s — holiday counted under company leave policy.', v_hol_rec.holiday_name);
    ELSE
      v_reason_code := 'holiday_day_after';
      v_reason_text := format('Leave after %s — holiday counted under company leave policy.', v_hol_rec.holiday_name);
    END IF;

    v_claimed_sandwich := array_append(v_claimed_sandwich, v_hol_rec.holiday_date);
    v_exp_dates := array_append(v_exp_dates, v_hol_rec.holiday_date);
    v_exp_kinds := array_append(v_exp_kinds, 'holiday_sandwich');
    v_exp_portions := array_append(v_exp_portions, 1.0::NUMERIC(3,2));
    v_exp_pol_ids := array_append(v_exp_pol_ids, v_pol.id);
    v_exp_req_ids := v_exp_req_ids || jsonb_build_array(to_jsonb(v_merged_req_ids));
    v_exp_att_ids := v_exp_att_ids || jsonb_build_array('[]'::JSONB);
    v_exp_codes := array_append(v_exp_codes, v_reason_code);
    v_exp_texts := array_append(v_exp_texts, v_reason_text);
  END LOOP;

  -- -------------------------------------------------------------------------
  -- 4. Reverse orphaned open-month active derived rows first (append-only reversals)
  -- -------------------------------------------------------------------------
  FOR v_existing IN
    SELECT d.*
    FROM public.derived_leave_days d
    WHERE d.employee_id = p_employee_id
      AND d.status = 'active'
      AND d.migration_tag = '202612210002_step2b'
      AND (v_last_closed = '' OR d.month_key > v_last_closed)
    ORDER BY d.charge_date ASC
    FOR UPDATE
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM unnest(v_exp_dates, v_exp_kinds, v_exp_portions) AS e(dt, kd, pt)
      WHERE e.dt = v_existing.charge_date
        AND e.kd = v_existing.charge_kind
        AND e.pt = v_existing.portion
    ) THEN
      UPDATE public.derived_leave_days
      SET status = 'reversed',
          reversed_at = now(),
          reversed_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Policy recompute reversal')
      WHERE id = v_existing.id;

      IF COALESCE(v_existing.paid_portion, 0) > 0 THEN
        v_req_ref := NULL;
        IF array_length(v_existing.source_request_ids, 1) >= 1 THEN
          SELECT lr.id INTO v_req_ref FROM public.leave_requests lr WHERE lr.id = v_existing.source_request_ids[1];
        END IF;

        INSERT INTO public.leave_transactions (
          employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
        ) VALUES (
          p_employee_id,
          v_existing.month_key,
          'reversal',
          v_existing.paid_portion,
          v_req_ref,
          CASE
            WHEN v_existing.charge_kind = 'late_penalty' THEN 'Late penalty reversal'
            WHEN v_existing.charge_kind = 'holiday_sandwich' THEN 'Holiday sandwich reversal'
            ELSE 'Sunday sandwich reversal'
          END,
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

  -- Compute post-reversal balance + sum of surviving open-month paid derived rows
  -- so open-month derived deductions can be chronologically reallocated when an earlier
  -- derived deduction was reversed or added.
  v_bal := public.get_employee_leave_balance(p_employee_id);
  v_is_trainee := COALESCE((v_bal->>'isTraineePolicy')::BOOLEAN, false);
  v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));

  SELECT COALESCE(SUM(d.paid_portion), 0)
  INTO v_surviving_open_paid
  FROM public.derived_leave_days d
  WHERE d.employee_id = p_employee_id
    AND d.status = 'active'
    AND d.migration_tag = '202612210002_step2b'
    AND (v_last_closed = '' OR d.month_key > v_last_closed)
    AND (NOT v_is_trainee OR EXTRACT(YEAR FROM d.charge_date)::INT = v_cur_year);

  v_pool := v_avail + v_surviving_open_paid;

  -- -------------------------------------------------------------------------
  -- 5. Reallocate surviving rows & insert missing charges chronologically
  --    Preserves append-only ledger history; inserts reversal + adjusted debit if paid_portion changes.
  -- -------------------------------------------------------------------------
  FOR v_exp_rec IN
    SELECT
      u.dt,
      u.kd,
      u.pt,
      u.pol_id,
      COALESCE(v_exp_req_ids->((u.ord - 1)::INT), '[]'::JSONB) AS req_ids_json,
      COALESCE(v_exp_att_ids->((u.ord - 1)::INT), '[]'::JSONB) AS att_ids_json,
      u.rc,
      u.rt
    FROM unnest(v_exp_dates, v_exp_kinds, v_exp_portions, v_exp_pol_ids, v_exp_codes, v_exp_texts)
      WITH ORDINALITY AS u(dt, kd, pt, pol_id, rc, rt, ord)
    ORDER BY u.dt ASC, CASE WHEN u.kd = 'late_penalty' THEN 0 ELSE 1 END ASC
  LOOP
    SELECT COALESCE(array_agg((x)::UUID), '{}') INTO v_req_ids
    FROM jsonb_array_elements_text(v_exp_rec.req_ids_json) AS x;

    SELECT COALESCE(array_agg((x)::UUID), '{}') INTO v_att_ids
    FROM jsonb_array_elements_text(v_exp_rec.att_ids_json) AS x;

    -- Preserve any pre-existing or unrelated-migration active derived row without consuming Step 2B pool
    IF EXISTS (
      SELECT 1
      FROM public.derived_leave_days d_other
      WHERE d_other.employee_id = p_employee_id
        AND d_other.charge_date = v_exp_rec.dt
        AND d_other.status = 'active'
        AND d_other.migration_tag <> '202612210002_step2b'
        AND (
          d_other.charge_kind = v_exp_rec.kd
          OR (
            v_exp_rec.kd IN ('sunday_sandwich', 'holiday_sandwich')
            AND d_other.charge_kind IN ('sunday_sandwich', 'holiday_sandwich')
          )
        )
    ) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_existing
    FROM public.derived_leave_days d
    WHERE d.employee_id = p_employee_id
      AND d.charge_date = v_exp_rec.dt
      AND d.charge_kind = v_exp_rec.kd
      AND d.status = 'active'
      AND d.migration_tag = '202612210002_step2b'
    FOR UPDATE;

    -- For Trainee future-year rows (outside current IST calendar year), retain original split
    IF v_is_trainee AND EXTRACT(YEAR FROM v_exp_rec.dt)::INT <> v_cur_year THEN
      IF v_existing.id IS NOT NULL THEN
        v_paid := v_existing.paid_portion;
        v_lop := v_existing.lop_portion;
      ELSE
        v_paid := 0;
        v_lop := v_exp_rec.pt;
      END IF;
    ELSE
      IF v_pool >= 0.5 THEN
        v_paid := LEAST(v_exp_rec.pt, floor(v_pool * 2.0) / 2.0);
        v_lop := ROUND((v_exp_rec.pt - v_paid)::NUMERIC, 2);
        v_pool := ROUND((v_pool - v_paid)::NUMERIC, 2);
      ELSE
        v_paid := 0;
        v_lop := v_exp_rec.pt;
      END IF;
    END IF;

    IF v_existing.id IS NOT NULL THEN
      v_old_paid := COALESCE(v_existing.paid_portion, 0);
      v_old_lop := COALESCE(v_existing.lop_portion, 0);

      IF v_old_paid IS DISTINCT FROM v_paid OR v_old_lop IS DISTINCT FROM v_lop THEN
        UPDATE public.derived_leave_days
        SET paid_portion = v_paid,
            lop_portion = v_lop,
            source_request_ids = v_req_ids,
            source_attendance_ids = v_att_ids,
            reason_code = v_exp_rec.rc,
            reason_text = v_exp_rec.rt
        WHERE id = v_existing.id;

        SELECT COUNT(*) + 1 INTO v_realloc_seq
        FROM public.leave_transactions lt
        WHERE lt.employee_id = p_employee_id
          AND lt.idempotency_key LIKE ('derived_' || v_existing.id::TEXT || '_%');

        v_req_ref := NULL;
        IF array_length(v_req_ids, 1) >= 1 THEN
          SELECT lr.id INTO v_req_ref FROM public.leave_requests lr WHERE lr.id = v_req_ids[1];
        END IF;

        IF v_old_paid > 0 THEN
          INSERT INTO public.leave_transactions (
            employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
          ) VALUES (
            p_employee_id,
            v_existing.month_key,
            'reversal',
            v_old_paid,
            v_req_ref,
            'Derived balance reallocation reversal',
            'derived_' || v_existing.id::TEXT || '_realloc_rev_' || v_realloc_seq::TEXT,
            auth.uid()
          )
          ON CONFLICT (idempotency_key) DO NOTHING;
        END IF;

        IF v_paid > 0 THEN
          INSERT INTO public.leave_transactions (
            employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
          ) VALUES (
            p_employee_id,
            v_existing.month_key,
            'leave_used',
            -v_paid,
            v_req_ref,
            'Derived balance reallocation debit',
            'derived_' || v_existing.id::TEXT || '_realloc_deb_' || (v_realloc_seq + 1)::TEXT,
            auth.uid()
          )
          ON CONFLICT (idempotency_key) DO NOTHING;
        END IF;

        INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
        VALUES (
          'leave.derived_reallocate',
          auth.uid(),
          p_employee_id,
          jsonb_build_object(
            'derivedId', v_existing.id,
            'chargeDate', v_existing.charge_date,
            'chargeKind', v_existing.charge_kind,
            'paidPortion', v_old_paid,
            'lopPortion', v_old_lop
          ),
          jsonb_build_object(
            'derivedId', v_existing.id,
            'paidPortion', v_paid,
            'lopPortion', v_lop
          )
        );

        v_changed := true;
      ELSIF v_existing.source_request_ids IS DISTINCT FROM v_req_ids
         OR v_existing.source_attendance_ids IS DISTINCT FROM v_att_ids
         OR v_existing.reason_code IS DISTINCT FROM v_exp_rec.rc
         OR v_existing.reason_text IS DISTINCT FROM v_exp_rec.rt THEN
        UPDATE public.derived_leave_days
        SET source_request_ids = v_req_ids,
            source_attendance_ids = v_att_ids,
            reason_code = v_exp_rec.rc,
            reason_text = v_exp_rec.rt
        WHERE id = v_existing.id;
      END IF;

      CONTINUE;
    END IF;

    v_month_key := to_char(v_exp_rec.dt, 'YYYY-MM');

    v_new_id := NULL;
    BEGIN
      INSERT INTO public.derived_leave_days (
        employee_id, policy_version_id, charge_date, charge_kind,
        portion, paid_portion, lop_portion,
        source_request_ids, source_attendance_ids,
        reason_code, reason_text, month_key, status, migration_tag, created_by
      ) VALUES (
        p_employee_id,
        v_exp_rec.pol_id,
        v_exp_rec.dt,
        v_exp_rec.kd,
        v_exp_rec.pt,
        v_paid,
        v_lop,
        v_req_ids,
        v_att_ids,
        v_exp_rec.rc,
        v_exp_rec.rt,
        v_month_key,
        'active',
        '202612210002_step2b',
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
      v_req_ref := NULL;
      IF array_length(v_req_ids, 1) >= 1 THEN
        SELECT lr.id INTO v_req_ref FROM public.leave_requests lr WHERE lr.id = v_req_ids[1];
      END IF;

      INSERT INTO public.leave_transactions (
        employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
      ) VALUES (
        p_employee_id,
        v_month_key,
        'leave_used',
        -v_paid,
        v_req_ref,
        CASE
          WHEN v_exp_rec.kd = 'late_penalty' THEN 'Late penalty debit'
          WHEN v_exp_rec.kd = 'holiday_sandwich' THEN 'Holiday sandwich debit'
          ELSE 'Sunday sandwich debit'
        END,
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
        'chargeDate', v_exp_rec.dt,
        'chargeKind', v_exp_rec.kd,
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

REVOKE ALL ON FUNCTION public._recompute_employee_policy_charges(UUID, TEXT) FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
