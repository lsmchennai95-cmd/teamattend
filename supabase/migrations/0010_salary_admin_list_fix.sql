BEGIN;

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
  IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.is_super_admin()) THEN
    RAISE EXCEPTION 'Admin access required.' USING ERRCODE = '42501';
  END IF;

  v_month_start := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::DATE)::DATE;
  SELECT * INTO v_rates FROM public.salary_settings s WHERE s.id = 'active';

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

COMMIT;
