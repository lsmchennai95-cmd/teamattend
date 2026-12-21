-- TeamAttend: Step 1 — Company Leave Policy Versions (Sandwich & Late Penalty Settings)
-- Idempotent migration for production execution in Supabase SQL Editor.
-- Does NOT modify existing `public.leave_policy_versions`, `leave_requests`, `leave_request_days`,
-- `attendance`, `employee_leave_balances`, or leave/attendance business RPCs.

-- ---------------------------------------------------------------------------
-- 1. Immutable versioned company policy table (applies to everyone by date)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_leave_policy_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_number INT NOT NULL UNIQUE CHECK (version_number >= 1),
  version_label TEXT NOT NULL UNIQUE CHECK (char_length(trim(version_label)) BETWEEN 1 AND 24),
  effective_from DATE NOT NULL,
  settings JSONB NOT NULL,
  change_reason TEXT NOT NULL CHECK (char_length(trim(change_reason)) BETWEEN 3 AND 300),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_company_leave_policy_versions_eff
  ON public.company_leave_policy_versions (effective_from DESC, version_number DESC)
  WHERE is_active = true;

ALTER TABLE public.company_leave_policy_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_leave_policy_versions_select ON public.company_leave_policy_versions;
CREATE POLICY company_leave_policy_versions_select ON public.company_leave_policy_versions
  FOR SELECT TO authenticated
  USING (public.is_active_employee() OR public.is_admin());

-- Writes occur strictly through save_leave_policy() SECURITY DEFINER RPC; old rows are immutable.
DROP POLICY IF EXISTS company_leave_policy_versions_insert ON public.company_leave_policy_versions;
CREATE POLICY company_leave_policy_versions_insert ON public.company_leave_policy_versions
  FOR INSERT TO authenticated
  WITH CHECK (false);

DROP POLICY IF EXISTS company_leave_policy_versions_update ON public.company_leave_policy_versions;
CREATE POLICY company_leave_policy_versions_update ON public.company_leave_policy_versions
  FOR UPDATE TO authenticated
  USING (false);

DROP POLICY IF EXISTS company_leave_policy_versions_delete ON public.company_leave_policy_versions;
CREATE POLICY company_leave_policy_versions_delete ON public.company_leave_policy_versions
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- 2. Seed Version 1.0 (effective 21 Dec 2026, applies to all employees)
-- ---------------------------------------------------------------------------
INSERT INTO public.company_leave_policy_versions (
  version_number,
  version_label,
  effective_from,
  settings,
  change_reason,
  is_active
)
VALUES (
  1,
  '1.0',
  DATE '2026-12-21',
  '{
    "sunday_sandwich": {
      "enabled": true,
      "saturday_leave": true,
      "monday_full": true,
      "monday_first_half": true,
      "monday_second_half": false,
      "count_once": true
    },
    "holiday_sandwich": {
      "enabled": true,
      "day_before": true,
      "day_after": true
    },
    "saturday": {
      "start": "10:00",
      "end": "15:00",
      "full_day_leave_counts_as": 1.0,
      "allow_half_day": false
    },
    "late_penalty": {
      "enabled": true,
      "starts_at": 3,
      "deduction_per_late": 0.5,
      "count_from": "2026-12-21",
      "resets_monthly": true,
      "adds_sunday_on_sat_or_mon_morning": true
    },
    "deduction_order": ["balance", "lop"],
    "leave_types_covered": ["casual", "sick"],
    "half_day_sessions": {
      "first": { "start": "10:00", "end": "15:00" },
      "second": { "start": "15:00", "end": "19:00" }
    }
  }'::JSONB,
  'Initial company leave policy (Version 1.0 effective 21 Dec 2026)',
  true
)
ON CONFLICT (version_number) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Read Active Policy RPC: get_active_leave_policy(p_date)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_active_leave_policy(
  p_date DATE DEFAULT public.ist_today()
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_service BOOLEAN := (COALESCE(current_setting('role', true), '') = 'service_role');
  v_target_date DATE := COALESCE(p_date, public.ist_today());
  v_row public.company_leave_policy_versions%ROWTYPE;
  v_latest public.company_leave_policy_versions%ROWTYPE;
BEGIN
  IF NOT v_is_service AND NOT public.is_active_employee() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Authentication required to read leave policy.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true
    AND v.effective_from <= v_target_date
  ORDER BY v.effective_from DESC, v.version_number DESC
  LIMIT 1;

  IF v_row.id IS NULL THEN
    SELECT * INTO v_row
    FROM public.company_leave_policy_versions v
    WHERE v.is_active = true
    ORDER BY v.effective_from ASC, v.version_number ASC
    LIMIT 1;
  END IF;

  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'No company leave policy version configured.';
  END IF;

  SELECT * INTO v_latest
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true
  ORDER BY v.effective_from DESC, v.version_number DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'versionNumber', v_row.version_number,
    'versionLabel', v_row.version_label,
    'effectiveFrom', v_row.effective_from,
    'isActive', v_row.is_active,
    'isInEffectOnDate', (v_row.effective_from <= v_target_date),
    'appliesTo', 'All employees',
    'changeReason', v_row.change_reason,
    'createdBy', v_row.created_by,
    'createdAt', v_row.created_at,
    'settings', v_row.settings,
    'latestVersion', CASE
      WHEN v_latest.id IS NOT NULL AND v_latest.id <> v_row.id THEN jsonb_build_object(
        'id', v_latest.id,
        'versionNumber', v_latest.version_number,
        'versionLabel', v_latest.version_label,
        'effectiveFrom', v_latest.effective_from,
        'settings', v_latest.settings,
        'changeReason', v_latest.change_reason,
        'createdAt', v_latest.created_at
      )
      ELSE NULL
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_active_leave_policy(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_leave_policy(DATE) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Super Admin Save Policy RPC: save_leave_policy(p_settings, p_effective_from, p_reason)
--    Validates every field, appends a new immutable version, and writes audit_logs.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_leave_policy(
  p_settings JSONB,
  p_effective_from DATE,
  p_reason TEXT
)
RETURNS public.company_leave_policy_versions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := public.ist_today();
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_settings public.office_settings%ROWTYPE;
  v_prev public.company_leave_policy_versions%ROWTYPE;
  v_next_num INT;
  v_next_label TEXT;
  v_row public.company_leave_policy_versions;

  -- Parsed & validated sub-objects
  v_sun JSONB;
  v_hol JSONB;
  v_sat JSONB;
  v_late JSONB;
  v_order JSONB;
  v_types JSONB;
  v_sessions JSONB;
  v_sat_start TEXT;
  v_sat_end TEXT;
  v_sat_full NUMERIC(4,2);
  v_sat_half BOOLEAN;
  v_late_starts INT;
  v_late_ded NUMERIC(4,2);
  v_late_from DATE;
  v_first_start TEXT;
  v_first_end TEXT;
  v_second_start TEXT;
  v_second_end TEXT;
  v_covered TEXT[];
  v_ord_arr TEXT[];
  v_normalized JSONB;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can modify company leave policy settings.'
      USING ERRCODE = '42501';
  END IF;

  IF p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' THEN
    RAISE EXCEPTION 'Policy settings payload must be a JSON object.';
  END IF;

  IF p_effective_from IS NULL THEN
    RAISE EXCEPTION 'Effective date is required.';
  END IF;

  IF p_effective_from < v_today THEN
    RAISE EXCEPTION 'Effective date must be today (% IST) or later.', to_char(v_today, 'DD Mon YYYY');
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  IF COALESCE(v_settings.last_closed_month, '') <> ''
     AND to_char(p_effective_from, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Effective date cannot be in closed month %.', v_settings.last_closed_month;
  END IF;

  IF char_length(v_reason) < 3 OR char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'Change reason must be between 3 and 300 characters.';
  END IF;

  -- Validate sunday_sandwich
  v_sun := p_settings->'sunday_sandwich';
  IF v_sun IS NULL OR jsonb_typeof(v_sun) <> 'object'
     OR jsonb_typeof(v_sun->'enabled') <> 'boolean'
     OR jsonb_typeof(v_sun->'saturday_leave') <> 'boolean'
     OR jsonb_typeof(v_sun->'monday_full') <> 'boolean'
     OR jsonb_typeof(v_sun->'monday_first_half') <> 'boolean'
     OR jsonb_typeof(v_sun->'monday_second_half') <> 'boolean' THEN
    RAISE EXCEPTION 'Invalid sunday_sandwich settings.';
  END IF;

  IF (v_sun ? 'count_once') AND v_sun->'count_once' <> 'true'::JSONB THEN
    RAISE EXCEPTION 'Sunday sandwich count_once cannot be disabled.';
  END IF;

  -- Validate holiday_sandwich
  v_hol := p_settings->'holiday_sandwich';
  IF v_hol IS NULL OR jsonb_typeof(v_hol) <> 'object'
     OR jsonb_typeof(v_hol->'enabled') <> 'boolean'
     OR jsonb_typeof(v_hol->'day_before') <> 'boolean'
     OR jsonb_typeof(v_hol->'day_after') <> 'boolean' THEN
    RAISE EXCEPTION 'Invalid holiday_sandwich settings.';
  END IF;

  -- Validate saturday
  v_sat := p_settings->'saturday';
  IF v_sat IS NULL OR jsonb_typeof(v_sat) <> 'object'
     OR jsonb_typeof(v_sat->'allow_half_day') <> 'boolean' THEN
    RAISE EXCEPTION 'Invalid saturday settings.';
  END IF;

  v_sat_start := COALESCE(v_sat->>'start', '');
  v_sat_end := COALESCE(v_sat->>'end', '');
  IF v_sat_start !~ '^([01]\d|2[0-3]):[0-5]\d$' OR v_sat_end !~ '^([01]\d|2[0-3]):[0-5]\d$' OR v_sat_end <= v_sat_start THEN
    RAISE EXCEPTION 'Saturday shift hours must use valid HH:MM times with end after start.';
  END IF;

  BEGIN
    v_sat_full := (v_sat->>'full_day_leave_counts_as')::NUMERIC(4,2);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Saturday full-day leave weight must be numeric.';
  END;
  IF v_sat_full IS NULL OR v_sat_full NOT IN (0.5, 1.0, 1.5, 2.0) THEN
    RAISE EXCEPTION 'Saturday full-day leave count must be between 0.5 and 2.0.';
  END IF;
  v_sat_half := (v_sat->>'allow_half_day')::BOOLEAN;

  -- Validate late_penalty
  v_late := p_settings->'late_penalty';
  IF v_late IS NULL OR jsonb_typeof(v_late) <> 'object'
     OR jsonb_typeof(v_late->'enabled') <> 'boolean'
     OR jsonb_typeof(v_late->'resets_monthly') <> 'boolean'
     OR jsonb_typeof(v_late->'adds_sunday_on_sat_or_mon_morning') <> 'boolean' THEN
    RAISE EXCEPTION 'Invalid late_penalty settings.';
  END IF;

  BEGIN
    v_late_starts := (v_late->>'starts_at')::INT;
    v_late_ded := (v_late->>'deduction_per_late')::NUMERIC(4,2);
    v_late_from := (v_late->>'count_from')::DATE;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Invalid late_penalty numeric or count_from date values.';
  END;
  IF v_late_starts IS NULL OR v_late_starts < 1 OR v_late_starts > 31 THEN
    RAISE EXCEPTION 'Late penalty threshold (starts_at) must be between 1 and 31.';
  END IF;
  IF v_late_ded IS NULL OR v_late_ded <= 0 OR v_late_ded > 2 THEN
    RAISE EXCEPTION 'Late deduction per late must be greater than 0 and at most 2.0 days.';
  END IF;
  IF v_late_from IS NULL THEN
    RAISE EXCEPTION 'Late penalty count_from date is required.';
  END IF;

  -- Validate deduction_order
  v_order := p_settings->'deduction_order';
  IF v_order IS NULL OR jsonb_typeof(v_order) <> 'array' OR jsonb_array_length(v_order) <> 2 THEN
    RAISE EXCEPTION 'deduction_order must contain exactly two entries: balance and lop.';
  END IF;
  SELECT array_agg(elem) INTO v_ord_arr
  FROM jsonb_array_elements_text(v_order) AS elem;
  IF NOT (v_ord_arr @> ARRAY['balance', 'lop'] AND array_length(v_ord_arr, 1) = 2) THEN
    RAISE EXCEPTION 'deduction_order must contain both "balance" and "lop".';
  END IF;

  -- Validate leave_types_covered against active paid leave_types
  v_types := p_settings->'leave_types_covered';
  IF v_types IS NULL OR jsonb_typeof(v_types) <> 'array' OR jsonb_array_length(v_types) < 1 THEN
    RAISE EXCEPTION 'Select at least one leave type covered by this policy.';
  END IF;
  SELECT array_agg(DISTINCT elem) INTO v_covered
  FROM jsonb_array_elements_text(v_types) AS elem;
  IF EXISTS (
    SELECT 1
    FROM unnest(v_covered) AS c
    WHERE NOT EXISTS (
      SELECT 1 FROM public.leave_types lt WHERE lt.code = c AND lt.is_active = true
    )
  ) THEN
    RAISE EXCEPTION 'One or more covered leave type codes are invalid or inactive.';
  END IF;

  -- Validate half_day_sessions
  v_sessions := p_settings->'half_day_sessions';
  IF v_sessions IS NULL OR jsonb_typeof(v_sessions->'first') <> 'object' OR jsonb_typeof(v_sessions->'second') <> 'object' THEN
    RAISE EXCEPTION 'Invalid half_day_sessions settings.';
  END IF;
  v_first_start := COALESCE(v_sessions->'first'->>'start', '');
  v_first_end := COALESCE(v_sessions->'first'->>'end', '');
  v_second_start := COALESCE(v_sessions->'second'->>'start', '');
  v_second_end := COALESCE(v_sessions->'second'->>'end', '');
  IF v_first_start !~ '^([01]\d|2[0-3]):[0-5]\d$' OR v_first_end !~ '^([01]\d|2[0-3]):[0-5]\d$' OR v_first_end <= v_first_start
     OR v_second_start !~ '^([01]\d|2[0-3]):[0-5]\d$' OR v_second_end !~ '^([01]\d|2[0-3]):[0-5]\d$' OR v_second_end <= v_second_start THEN
    RAISE EXCEPTION 'Half-day session windows must have valid HH:MM times with end after start.';
  END IF;

  v_normalized := jsonb_build_object(
    'sunday_sandwich', jsonb_build_object(
      'enabled', (v_sun->>'enabled')::BOOLEAN,
      'saturday_leave', (v_sun->>'saturday_leave')::BOOLEAN,
      'monday_full', (v_sun->>'monday_full')::BOOLEAN,
      'monday_first_half', (v_sun->>'monday_first_half')::BOOLEAN,
      'monday_second_half', (v_sun->>'monday_second_half')::BOOLEAN,
      'count_once', true
    ),
    'holiday_sandwich', jsonb_build_object(
      'enabled', (v_hol->>'enabled')::BOOLEAN,
      'day_before', (v_hol->>'day_before')::BOOLEAN,
      'day_after', (v_hol->>'day_after')::BOOLEAN
    ),
    'saturday', jsonb_build_object(
      'start', v_sat_start,
      'end', v_sat_end,
      'full_day_leave_counts_as', v_sat_full,
      'allow_half_day', v_sat_half
    ),
    'late_penalty', jsonb_build_object(
      'enabled', (v_late->>'enabled')::BOOLEAN,
      'starts_at', v_late_starts,
      'deduction_per_late', v_late_ded,
      'count_from', to_char(v_late_from, 'YYYY-MM-DD'),
      'resets_monthly', (v_late->>'resets_monthly')::BOOLEAN,
      'adds_sunday_on_sat_or_mon_morning', (v_late->>'adds_sunday_on_sat_or_mon_morning')::BOOLEAN
    ),
    'deduction_order', to_jsonb(v_ord_arr),
    'leave_types_covered', to_jsonb(v_covered),
    'half_day_sessions', jsonb_build_object(
      'first', jsonb_build_object('start', v_first_start, 'end', v_first_end),
      'second', jsonb_build_object('start', v_second_start, 'end', v_second_end)
    )
  );

  SELECT * INTO v_prev
  FROM public.company_leave_policy_versions
  ORDER BY version_number DESC
  LIMIT 1
  FOR UPDATE;

  v_next_num := COALESCE(v_prev.version_number, 0) + 1;
  v_next_label := v_next_num::TEXT || '.0';

  INSERT INTO public.company_leave_policy_versions (
    version_number,
    version_label,
    effective_from,
    settings,
    change_reason,
    is_active,
    created_by
  ) VALUES (
    v_next_num,
    v_next_label,
    p_effective_from,
    v_normalized,
    v_reason,
    true,
    auth.uid()
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data, reason)
  VALUES (
    'policy.company_settings_save',
    auth.uid(),
    CASE WHEN v_prev.id IS NULL THEN NULL ELSE jsonb_build_object(
      'versionNumber', v_prev.version_number,
      'versionLabel', v_prev.version_label,
      'effectiveFrom', v_prev.effective_from,
      'settings', v_prev.settings
    ) END,
    jsonb_build_object(
      'versionNumber', v_row.version_number,
      'versionLabel', v_row.version_label,
      'effectiveFrom', v_row.effective_from,
      'settings', v_row.settings
    ),
    v_reason
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.save_leave_policy(JSONB, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_leave_policy(JSONB, DATE, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
