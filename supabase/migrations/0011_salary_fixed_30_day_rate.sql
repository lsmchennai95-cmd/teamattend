-- Migration: 0011_salary_fixed_30_day_rate.sql
-- Purpose: Switch get_my_salary_report(DATE) to a fixed 30-day pay basis (v_pay_days_basis = 30).
--          Removes the working-days query; adds 'pay_days_basis' and 'paid_days' to returned JSON.
--          Keeps 'working_days' (set to 30) for display/backward compatibility only.
--          Does NOT modify applied migrations 0009 or 0010.
-- DO NOT RUN AUTOMATICALLY — review and approve before executing.

BEGIN;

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
  v_pay_days_basis INT := 30;
  v_working_days INT := 30;
  v_lop_days NUMERIC(6,2) := 0;
  v_lop_days_clamped NUMERIC(6,2) := 0;
  v_paid_days NUMERIC(6,2) := 30;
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
      'pay_days_basis', v_pay_days_basis,
      'paid_days', v_paid_days,
      'working_days', v_working_days,
      'deduction_amount', 0,
      'is_estimate', v_is_estimate
    );
  END IF;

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

  -- Fixed 30-day pay basis: every month divides by 30; 0 LOP pays full salary; Sundays & holidays are paid.
  v_lop_days_clamped := LEAST(v_pay_days_basis::NUMERIC, GREATEST(0, v_lop_days));
  v_paid_days := GREATEST(0, v_pay_days_basis::NUMERIC - v_lop_days_clamped);
  v_day_rate := round(v_sal.monthly_amount / v_pay_days_basis, 2);
  v_lop_amount := LEAST(
    round(v_sal.monthly_amount, 0),
    GREATEST(0, round((v_sal.monthly_amount / v_pay_days_basis) * v_lop_days_clamped, 0))
  );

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
    'pay_days_basis', v_pay_days_basis,
    'paid_days', v_paid_days,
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

COMMIT;
