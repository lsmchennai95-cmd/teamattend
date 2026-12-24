-- Migration: 0009_salary.sql
-- Purpose: Employee-entered monthly salary history, super-admin deduction rates (TDS / PF),
--          strict RLS (no direct table access), and SECURITY DEFINER RPCs.
-- DO NOT RUN AUTOMATICALLY — review and back up before applying.
-- Verified tables:
--   public.employees (id, profile_id, employee_code, employment_type, account_status)
--   public.profiles (id, full_name)
--   public.user_roles (user_id, role)
--   public.office_settings (id = 'active', schedule, last_closed_month)
--   public.holidays + public.is_holiday_date(DATE)
--   public.derived_leave_days (employee_id, charge_date, lop_portion, month_key, status)
--   public.leave_requests (id, employee_id, status)
--   public.leave_request_days (leave_request_id, employee_id, leave_date, portion, is_lop[, lop_portion])
--   public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
-- Frozen migrations untouched: 0006 and 0008.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Tables: employee_salaries (history per month) & salary_settings (TDS/PF rates)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employee_salaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  monthly_amount NUMERIC(12,2) NOT NULL CHECK (monthly_amount > 0 AND monthly_amount <= 10000000),
  effective_from DATE NOT NULL CHECK (effective_from = date_trunc('month', effective_from)::DATE),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  UNIQUE (employee_id, effective_from)
);

CREATE INDEX IF NOT EXISTS idx_employee_salaries_emp_eff
  ON public.employee_salaries (employee_id, effective_from DESC);

CREATE TABLE IF NOT EXISTS public.salary_settings (
  id TEXT PRIMARY KEY DEFAULT 'active' CHECK (id = 'active'),
  tds_rate_pct NUMERIC(5,2) NOT NULL DEFAULT 2.00 CHECK (tds_rate_pct >= 0 AND tds_rate_pct <= 50),
  pf_rate_pct NUMERIC(5,2) NOT NULL DEFAULT 12.00 CHECK (pf_rate_pct >= 0 AND pf_rate_pct <= 50),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.salary_settings (id, tds_rate_pct, pf_rate_pct)
VALUES ('active', 2.00, 12.00)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Strict Row-Level Security: NO direct access for PUBLIC, anon, authenticated
--    All reads and writes must go exclusively through the RPCs below.
-- ---------------------------------------------------------------------------
ALTER TABLE public.employee_salaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salary_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.employee_salaries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.salary_settings FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. RPC: set_my_salary(p_amount numeric, p_effective_from date)
--    Employee sets or updates their OWN monthly salary.
--    Server enforces:
--      - p_effective_from forced to the 1st day of its month
--      - Future months rejected (Asia/Kolkata current month) with ERRCODE 22023
--      - Closed months (<= office_settings.last_closed_month) rejected with ERRCODE 22023
--      - SET lock_timeout = '5s' prevents blocking other requests
--      - Zero salary amounts ever appear in audit_logs, RAISE messages, or RAISE NOTICE
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_my_salary(
  p_amount NUMERIC,
  p_effective_from DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_emp public.employees%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_eff DATE;
  v_eff_month TEXT;
  v_today_ist DATE := (now() AT TIME ZONE 'Asia/Kolkata')::DATE;
  v_existing public.employee_salaries%ROWTYPE;
  v_saved public.employee_salaries%ROWTYPE;
  v_had_existing BOOLEAN := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 10000000 THEN
    RAISE EXCEPTION 'Please enter a valid monthly salary amount within the allowed limit.' USING ERRCODE = '22023';
  END IF;

  IF p_effective_from IS NULL THEN
    RAISE EXCEPTION 'Effective month is required.' USING ERRCODE = '22023';
  END IF;

  -- Force effective_from to the 1st day of the chosen month.
  v_eff := date_trunc('month', p_effective_from)::DATE;
  v_eff_month := to_char(v_eff, 'YYYY-MM');

  IF v_eff > date_trunc('month', v_today_ist)::DATE THEN
    RAISE EXCEPTION 'Effective month cannot be in the future.' USING ERRCODE = '22023';
  END IF;

  -- Lock the caller's own employee row FIRST (matches repository lock ordering).
  SELECT *
    INTO v_emp
    FROM public.employees
   WHERE profile_id = v_uid
     AND account_status = 'active'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active employee record not found for caller.' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_settings
    FROM public.office_settings
   WHERE id = 'active';

  IF COALESCE(v_settings.last_closed_month, '') <> ''
     AND v_eff_month <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Cannot set or update salary for a closed month (%).', v_eff_month USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.employee_salaries
   WHERE employee_id = v_emp.id
     AND effective_from = v_eff
   FOR UPDATE;

  v_had_existing := FOUND;

  INSERT INTO public.employee_salaries (
    employee_id,
    monthly_amount,
    effective_from,
    created_at,
    created_by
  )
  VALUES (
    v_emp.id,
    round(p_amount, 2),
    v_eff,
    now(),
    v_uid
  )
  ON CONFLICT (employee_id, effective_from) DO UPDATE
    SET monthly_amount = EXCLUDED.monthly_amount,
        created_at = now(),
        created_by = v_uid
  RETURNING * INTO v_saved;

  -- Audit log deliberately omits any salary amount.
  INSERT INTO public.audit_logs (
    action,
    actor_user_id,
    target_employee_id,
    before_data,
    after_data
  )
  VALUES (
    CASE WHEN v_had_existing THEN 'salary.updated' ELSE 'salary.added' END,
    v_uid,
    v_emp.id,
    jsonb_build_object(
      'had_entry', v_had_existing,
      'effective_from', to_char(v_eff, 'YYYY-MM-DD')
    ),
    jsonb_build_object(
      'effective_from', to_char(v_eff, 'YYYY-MM-DD'),
      'effective_month', v_eff_month
    )
  );

  RETURN jsonb_build_object(
    'id', v_saved.id,
    'effective_from', to_char(v_saved.effective_from, 'YYYY-MM-DD'),
    'updated_at', v_saved.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_my_salary(NUMERIC, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_my_salary(NUMERIC, DATE) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. RPC: get_my_salary_report(p_month date)
--    Computes the caller's own salary estimate / closed report for p_month.
--    Deduction type is read live from public.employees.employment_type:
--      Trainee   -> TDS (tds_rate_pct)
--      Permanent -> PF  (pf_rate_pct)
--      Otherwise -> NULL (rate 0, deduction_amount 0; never falls back to TDS or PF)
--    Working days match Attendance: office_settings.schedule (Sun always off)
--    minus approved active non-optional holidays via public.is_holiday_date().
--    LOP days deduplicate per calendar date across active derived_leave_days and
--    approved leave_request_days (schema-safe via to_jsonb, capped at 1.00/date).
--    Rounding: whole rupees, half up (PostgreSQL ROUND on non-negative NUMERIC).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_salary_report(
  p_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_emp public.employees%ROWTYPE;
  v_name TEXT;
  v_settings public.office_settings%ROWTYPE;
  v_rates public.salary_settings%ROWTYPE;
  v_month_start DATE;
  v_month_end DATE;
  v_month_key TEXT;
  v_first_eff DATE;
  v_sal public.employee_salaries%ROWTYPE;
  v_emp_type TEXT;
  v_deduction_type TEXT;
  v_rate NUMERIC(5,2);
  v_working_days INT := 0;
  v_lop_days NUMERIC(6,2) := 0;
  v_day_rate NUMERIC(12,2) := 0;
  v_lop_amount NUMERIC(12,0) := 0;
  v_earned NUMERIC(12,0) := 0;
  v_deduction_amount NUMERIC(12,0) := 0;
  v_net NUMERIC(12,0) := 0;
  v_is_estimate BOOLEAN := true;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_month IS NULL THEN
    RAISE EXCEPTION 'Month is required.' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_emp
    FROM public.employees
   WHERE profile_id = v_uid
     AND account_status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active employee record not found for caller.' USING ERRCODE = '42501';
  END IF;

  SELECT p.full_name INTO v_name FROM public.profiles p WHERE p.id = v_emp.profile_id;
  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  SELECT * INTO v_rates FROM public.salary_settings WHERE id = 'active';

  v_month_start := date_trunc('month', p_month)::DATE;
  v_month_end := (v_month_start + INTERVAL '1 month - 1 day')::DATE;
  v_month_key := to_char(v_month_start, 'YYYY-MM');

  v_emp_type := v_emp.employment_type::TEXT;
  IF v_emp_type = 'Trainee' THEN
    v_deduction_type := 'TDS';
    v_rate := COALESCE(v_rates.tds_rate_pct, 2.00);
  ELSIF v_emp_type = 'Permanent' THEN
    v_deduction_type := 'PF';
    v_rate := COALESCE(v_rates.pf_rate_pct, 12.00);
  ELSE
    v_deduction_type := NULL;
    v_rate := 0.00;
  END IF;

  v_is_estimate := NOT (
    COALESCE(v_settings.last_closed_month, '') <> ''
    AND v_month_key <= v_settings.last_closed_month
  );

  SELECT MIN(es.effective_from)
    INTO v_first_eff
    FROM public.employee_salaries es
   WHERE es.employee_id = v_emp.id;

  SELECT *
    INTO v_sal
    FROM public.employee_salaries es
   WHERE es.employee_id = v_emp.id
     AND es.effective_from <= v_month_start
   ORDER BY es.effective_from DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'has_salary', false,
      'is_before_first_salary', (v_first_eff IS NOT NULL AND v_month_start < v_first_eff),
      'first_effective_from', CASE WHEN v_first_eff IS NOT NULL THEN to_char(v_first_eff, 'YYYY-MM-DD') ELSE NULL END,
      'month', v_month_key,
      'employee_id', v_emp.id,
      'employee_code', v_emp.employee_code,
      'employee_name', COALESCE(v_name, ''),
      'employment_type', v_emp_type,
      'deduction_type', v_deduction_type,
      'rate', v_rate,
      'deduction_amount', 0,
      'is_estimate', v_is_estimate
    );
  END IF;

  -- Working days for the month (identical rule to Attendance page: schedule.working & Sun off & not mandatory holiday)
  SELECT COUNT(*)::INT
    INTO v_working_days
    FROM generate_series(v_month_start, v_month_end, INTERVAL '1 day') AS g(dt)
   WHERE EXTRACT(DOW FROM g.dt)::INT <> 0
     AND COALESCE((v_settings.schedule -> (EXTRACT(DOW FROM g.dt)::INT::TEXT) ->> 'working')::BOOLEAN, true)
     AND NOT public.is_holiday_date(g.dt::DATE);

  -- LOP days deduplicated strictly once per calendar date across:
  --   1. active derived_leave_days (sandwich / late penalty LOP portions)
  --   2. approved leave_request_days (handles both is_lop and optional lop_portion column)
  SELECT round(COALESCE(SUM(per_date.lop_val), 0), 2)
    INTO v_lop_days
    FROM (
      SELECT
        raw_lop.dt,
        LEAST(1.00, MAX(raw_lop.lop_val)) AS lop_val
      FROM (
        SELECT
          d.charge_date AS dt,
          GREATEST(0, COALESCE(d.lop_portion, 0)) AS lop_val
        FROM public.derived_leave_days d
        WHERE d.employee_id = v_emp.id
          AND d.month_key = v_month_key
          AND d.status = 'active'
          AND d.charge_date BETWEEN v_month_start AND v_month_end
        UNION ALL
        SELECT
          lrd.leave_date AS dt,
          GREATEST(
            0,
            COALESCE(
              (to_jsonb(lrd) ->> 'lop_portion')::NUMERIC,
              CASE WHEN COALESCE((to_jsonb(lrd) ->> 'is_lop')::BOOLEAN, false) THEN lrd.portion ELSE 0 END
            )
          ) AS lop_val
        FROM public.leave_request_days lrd
        JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
        WHERE lrd.employee_id = v_emp.id
          AND lr.status = 'approved'
          AND lrd.leave_date BETWEEN v_month_start AND v_month_end
      ) raw_lop
      GROUP BY raw_lop.dt
    ) per_date;

  IF v_working_days > 0 THEN
    v_day_rate := round(v_sal.monthly_amount / v_working_days, 2);
    v_lop_amount := LEAST(
      round(v_sal.monthly_amount, 0),
      GREATEST(0, round((v_sal.monthly_amount / v_working_days) * v_lop_days, 0))
    );
  ELSE
    v_day_rate := 0;
    v_lop_amount := 0;
  END IF;

  v_earned := GREATEST(0, round(v_sal.monthly_amount, 0) - v_lop_amount);
  IF v_deduction_type IS NULL THEN
    v_deduction_amount := 0;
  ELSE
    v_deduction_amount := LEAST(v_earned, GREATEST(0, round((v_rate / 100.0) * v_earned, 0)));
  END IF;
  v_net := GREATEST(0, v_earned - v_deduction_amount);

  RETURN jsonb_build_object(
    'has_salary', true,
    'is_before_first_salary', false,
    'first_effective_from', to_char(v_first_eff, 'YYYY-MM-DD'),
    'effective_from', to_char(v_sal.effective_from, 'YYYY-MM-DD'),
    'month', v_month_key,
    'employee_id', v_emp.id,
    'employee_code', v_emp.employee_code,
    'employee_name', COALESCE(v_name, ''),
    'employment_type', v_emp_type,
    'salary', round(v_sal.monthly_amount, 0),
    'deduction_type', v_deduction_type,
    'rate', v_rate,
    'working_days', v_working_days,
    'lop_days', v_lop_days,
    'day_rate', v_day_rate,
    'lop_amount', v_lop_amount,
    'earned', v_earned,
    'deduction_amount', v_deduction_amount,
    'net', v_net,
    'is_estimate', v_is_estimate,
    'updated_at', v_sal.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_salary_report(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_salary_report(DATE) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. RPC: admin_list_salaries()
--    Read-only list for admin and super_admin roles.
--    Role check runs at the very start (raises 42501 when auth.uid() is null or not admin).
--    Returns deduction_type = NULL and rate = 0 if employment_type is not Trainee or Permanent.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_salaries()
RETURNS TABLE (
  id UUID,
  name TEXT,
  code TEXT,
  type TEXT,
  monthly_amount NUMERIC,
  deduction_type TEXT,
  rate NUMERIC,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_month_start DATE;
  v_rates public.salary_settings%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.' USING ERRCODE = '42501';
  END IF;

  v_month_start := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::DATE)::DATE;
  SELECT * INTO v_rates FROM public.salary_settings WHERE id = 'active';

  RETURN QUERY
  SELECT
    e.id,
    p.full_name AS name,
    e.employee_code AS code,
    e.employment_type::TEXT AS type,
    sal.monthly_amount,
    CASE
      WHEN e.employment_type::TEXT = 'Trainee' THEN 'TDS'
      WHEN e.employment_type::TEXT = 'Permanent' THEN 'PF'
      ELSE NULL
    END AS deduction_type,
    CASE
      WHEN e.employment_type::TEXT = 'Trainee' THEN COALESCE(v_rates.tds_rate_pct, 2.00)
      WHEN e.employment_type::TEXT = 'Permanent' THEN COALESCE(v_rates.pf_rate_pct, 12.00)
      ELSE 0.00
    END AS rate,
    sal.created_at AS updated_at
  FROM public.employees e
  JOIN public.profiles p ON p.id = e.profile_id
  LEFT JOIN LATERAL (
    SELECT es.monthly_amount, es.created_at
      FROM public.employee_salaries es
     WHERE es.employee_id = e.id
       AND es.effective_from <= v_month_start
     ORDER BY es.effective_from DESC
     LIMIT 1
  ) sal ON true
  ORDER BY p.full_name ASC, e.employee_code ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_salaries() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_salaries() TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. RPC: set_salary_rates(p_tds numeric, p_pf numeric)
--    Super admin only. Role check runs at the very start (raises 42501 when auth.uid() is null).
--    Audits the deduction rates only (never any salary amount).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_salary_rates(
  p_tds NUMERIC,
  p_pf NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_before public.salary_settings%ROWTYPE;
  v_after public.salary_settings%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Super admin access required.' USING ERRCODE = '42501';
  END IF;

  v_uid := auth.uid();

  IF p_tds IS NULL OR p_tds < 0 OR p_tds > 50 THEN
    RAISE EXCEPTION 'TDS rate must be between 0 and 50.' USING ERRCODE = '22023';
  END IF;

  IF p_pf IS NULL OR p_pf < 0 OR p_pf > 50 THEN
    RAISE EXCEPTION 'PF rate must be between 0 and 50.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_before FROM public.salary_settings WHERE id = 'active' FOR UPDATE;

  INSERT INTO public.salary_settings (id, tds_rate_pct, pf_rate_pct, updated_at, updated_by)
  VALUES ('active', round(p_tds, 2), round(p_pf, 2), now(), v_uid)
  ON CONFLICT (id) DO UPDATE
    SET tds_rate_pct = EXCLUDED.tds_rate_pct,
        pf_rate_pct = EXCLUDED.pf_rate_pct,
        updated_at = now(),
        updated_by = v_uid
  RETURNING * INTO v_after;

  INSERT INTO public.audit_logs (
    action,
    actor_user_id,
    before_data,
    after_data
  )
  VALUES (
    'salary.rates_updated',
    v_uid,
    jsonb_build_object(
      'tds_rate_pct', v_before.tds_rate_pct,
      'pf_rate_pct', v_before.pf_rate_pct
    ),
    jsonb_build_object(
      'tds_rate_pct', v_after.tds_rate_pct,
      'pf_rate_pct', v_after.pf_rate_pct
    )
  );

  RETURN jsonb_build_object(
    'tds_rate_pct', v_after.tds_rate_pct,
    'pf_rate_pct', v_after.pf_rate_pct,
    'updated_at', v_after.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_salary_rates(NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_salary_rates(NUMERIC, NUMERIC) TO authenticated;

COMMIT;
