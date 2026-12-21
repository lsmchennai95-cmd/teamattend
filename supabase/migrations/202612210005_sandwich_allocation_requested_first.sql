-- ===========================================================================
-- TeamAttend: 202612210005 — Sandwich Allocation Order: Requested First (Option B)
-- ===========================================================================
-- Replaces ONLY public._plan_leave_and_sandwich (exact 7-arg signature;
-- internal helper REVOKEd from PUBLIC, anon, authenticated).
--
-- Change from 202612210004:
--   When balance is short, allocate available leave balance to REQUESTED days
--   first (by date), then charge triggered sandwich Sundays (by date) after
--   them. Examples with 1.0 day left:
--     - Monday full day  -> Monday = 1.0 paid, Sunday = 1.0 LOP
--     - Saturday full day -> Saturday = 1.0 paid, Sunday = 1.0 LOP
--     - Zero balance     -> all LOP
--     - Enough balance   -> all paid
--   Half-day logic and Monday PM (no Sunday) remain unchanged.
-- ===========================================================================

BEGIN;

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
  v_candidate_sundays DATE[] := '{}';
  v_sun DATE;
  v_conflict DATE;
  v_checked_in_date DATE;
  v_bal JSONB;
  v_avail NUMERIC(6,2) := 0;
  v_remaining NUMERIC(6,2) := 0;
  v_counts_toward BOOLEAN := true;
  v_day_portion NUMERIC(3,2);

  v_sat_pol public.company_leave_policy_versions%ROWTYPE;
  v_sun_pol public.company_leave_policy_versions%ROWTYPE;
  v_display_pol public.company_leave_policy_versions%ROWTYPE;

  v_sun_enabled BOOLEAN;
  v_sun_sat_rule BOOLEAN;
  v_sun_mon_full_rule BOOLEAN;
  v_sun_mon_am_rule BOOLEAN;
  v_sun_mon_pm_rule BOOLEAN;
  v_sun_count_once BOOLEAN;
  v_has_sat BOOLEAN;
  v_has_mon BOOLEAN;
  v_sun_triggers BOOLEAN;
  v_reason_code TEXT;
  v_reason_text TEXT;
  v_existing_derived public.derived_leave_days%ROWTYPE;
  v_sun_already BOOLEAN;

  v_sun_dates DATE[] := '{}';
  v_sun_already_flags BOOLEAN[] := '{}';
  v_sun_pol_ids UUID[] := '{}';
  v_sun_codes TEXT[] := '{}';
  v_sun_texts TEXT[] := '{}';
  v_sun_existing_ids UUID[] := '{}';

  v_requested_total NUMERIC(5,2) := 0;
  v_additional_sunday NUMERIC(5,2) := 0;
  v_req_paid NUMERIC(5,2) := 0;
  v_req_lop NUMERIC(5,2) := 0;
  v_der_paid NUMERIC(5,2) := 0;
  v_der_lop NUMERIC(5,2) := 0;
  v_paid_days NUMERIC(5,2) := 0;
  v_lop_days NUMERIC(5,2) := 0;
  v_bal_after NUMERIC(6,2) := 0;

  v_planned_days JSONB := '[]'::JSONB;
  v_planned_sundays JSONB := '[]'::JSONB;
  v_item RECORD;
  v_item_paid NUMERIC(3,2);
  v_item_lop NUMERIC(3,2);
  v_item_is_lop BOOLEAN;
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

  -- Build ordered list of requested working days (exclude Sundays and active holidays).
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

  -- Reject Saturday half-day when policy disallows it.
  IF p_duration_mode = 'half_day' AND EXTRACT(DOW FROM v_dates[1])::INT = 6 THEN
    v_sat_pol := public._resolve_company_policy_row(v_dates[1]);
    IF NOT COALESCE((v_sat_pol.settings->'saturday'->>'allow_half_day')::BOOLEAN, false) THEN
      RAISE EXCEPTION 'Half-day leave is not allowed on Saturdays under company leave policy.'
        USING ERRCODE = 'P0001',
              DETAIL = 'SATURDAY_HALF_DAY_NOT_ALLOWED';
    END IF;
  END IF;

  v_day_portion := CASE WHEN p_duration_mode = 'half_day' THEN 0.5 ELSE 1.0 END;

  -- Conflict checks (returned explicitly so preview and submit behave identically).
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

  -- Available balance BEFORE this request.
  v_bal := public.get_employee_leave_balance(v_emp.id);
  v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));
  v_remaining := CASE WHEN v_counts_toward THEN v_avail ELSE 0 END;

  -- Collect candidate Sundays adjacent to any requested Saturday or Monday.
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

  -- Evaluate each candidate Sunday against the active company leave policy on that Sunday date.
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
      ELSIF COALESCE(p_session, 'am') = 'am' THEN
        IF v_sun_mon_am_rule THEN
          v_sun_triggers := true;
          v_reason_code := 'mon_am_leave';
          v_reason_text := 'Monday first-half (AM) leave applied — Sunday counted under company leave policy.';
        END IF;
      ELSIF p_session = 'pm' THEN
        IF v_sun_mon_pm_rule THEN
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
      AND d.charge_kind = 'sunday_sandwich'
      AND d.status = 'active'
    LIMIT 1;

    v_sun_already := (v_sun_count_once AND v_existing_derived.id IS NOT NULL);
    IF NOT v_sun_already THEN
      v_additional_sunday := v_additional_sunday + 1.0;
    END IF;

    IF v_display_pol.id IS NULL THEN
      v_display_pol := v_sun_pol;
    END IF;

    v_sun_dates := array_append(v_sun_dates, v_sun);
    v_sun_already_flags := array_append(v_sun_already_flags, v_sun_already);
    v_sun_pol_ids := array_append(v_sun_pol_ids, v_sun_pol.id);
    v_sun_codes := array_append(v_sun_codes, v_reason_code);
    v_sun_texts := array_append(v_sun_texts, v_reason_text);
    v_sun_existing_ids := array_append(v_sun_existing_ids, v_existing_derived.id);
  END LOOP;

  -- Option B allocation walk: requested days first (by date), then sandwich Sundays (by date).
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
        'sunday_sandwich'::TEXT AS item_kind,
        1.0::NUMERIC(3,2) AS portion,
        s.already_charged,
        s.policy_version_id,
        s.reason_code,
        s.reason_text,
        s.existing_derived_id
      FROM unnest(
        v_sun_dates,
        v_sun_already_flags,
        v_sun_pol_ids,
        v_sun_codes,
        v_sun_texts,
        v_sun_existing_ids
      ) AS s(dt, already_charged, policy_version_id, reason_code, reason_text, existing_derived_id)
    ) r
    ORDER BY CASE WHEN r.item_kind = 'requested' THEN 0 ELSE 1 END ASC, r.item_date ASC
  LOOP
    IF v_item.item_kind = 'requested' THEN
      v_requested_total := v_requested_total + v_item.portion;

      -- leave_request_days stores boolean is_lop only (no paid_portion/lop_portion columns).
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
    ELSIF v_item.already_charged THEN
      v_planned_sundays := v_planned_sundays || jsonb_build_object(
        'date', v_item.item_date,
        'kind', 'sunday_sandwich',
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

      v_planned_sundays := v_planned_sundays || jsonb_build_object(
        'date', v_item.item_date,
        'kind', 'sunday_sandwich',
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
    'additionalHolidayDays', 0,
    'totalDays', (v_requested_total + v_additional_sunday),
    'availableBefore', v_avail,
    'paidDays', v_paid_days,
    'requestedPaidDays', v_req_paid,
    'derivedPaidDays', v_der_paid,
    'lopDays', v_lop_days,
    'requestedLopDays', v_req_lop,
    'derivedLopDays', v_der_lop,
    'balanceAfter', v_bal_after,
    'hasSandwich', (v_additional_sunday > 0),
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
    'holidays', '[]'::JSONB
  );
END;
$$;

REVOKE ALL ON FUNCTION public._plan_leave_and_sandwich(
  UUID, UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, BOOLEAN
) FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
