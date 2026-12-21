-- TeamAttend: Step 2 Part B (Final Production-Hardened) — Company Leave Policy Engine
-- Implements Sunday Sandwich, Government/Admin Holiday Sandwich, Third-Late Half-Day Penalty,
-- Chronological Partial-Balance (0.5) Allocation, Derived Reallocation on Reversal,
-- Policy Preview, Statement-Level/Batch Triggers, Deadlock-Safe Employee Locking,
-- & Full Leave Approval / Attendance Correction / Holiday Date Correction Integration.
--
-- Idempotent migration for production execution in Supabase SQL Editor.
-- Zero backfill: creates no derived_leave_days rows for historical leaves or pre-effective attendance.
-- Preserves close_month(), historical derived/ledger rows (append-only, never deleted),
-- existing stored balances (incl. TA-0015 / TA-0021), Trainee accrual, & Permanent accrual.

-- ---------------------------------------------------------------------------
-- 1. Cutover state so historical requests (created before migration runs) are never backfilled
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.leave_policy_engine_state (
  id TEXT PRIMARY KEY DEFAULT 'active' CHECK (id = 'active'),
  sandwich_cutover_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.leave_policy_engine_state (id, sandwich_cutover_at)
VALUES ('active', now())
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.leave_policy_engine_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leave_policy_engine_state_select_none ON public.leave_policy_engine_state;
CREATE POLICY leave_policy_engine_state_select_none ON public.leave_policy_engine_state
  FOR SELECT TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- 2. Partial balance columns on leave_request_days so 0.5-day balances are never stranded
--    Existing rows keep exact (is_lop, portion) parity without altering stored balances.
-- ---------------------------------------------------------------------------
ALTER TABLE public.leave_request_days
  ADD COLUMN IF NOT EXISTS paid_portion NUMERIC(3,2),
  ADD COLUMN IF NOT EXISTS lop_portion NUMERIC(3,2);

UPDATE public.leave_request_days
SET
  paid_portion = CASE WHEN COALESCE(is_lop, false) THEN 0.00 ELSE portion END,
  lop_portion = CASE WHEN COALESCE(is_lop, false) THEN portion ELSE 0.00 END
WHERE paid_portion IS NULL
   OR lop_portion IS NULL;

ALTER TABLE public.leave_request_days
  ALTER COLUMN paid_portion SET DEFAULT 0.00,
  ALTER COLUMN lop_portion SET DEFAULT 0.00,
  ALTER COLUMN paid_portion SET NOT NULL,
  ALTER COLUMN lop_portion SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_leave_request_days_portion_sum'
      AND conrelid = 'public.leave_request_days'::regclass
  ) THEN
    ALTER TABLE public.leave_request_days
      ADD CONSTRAINT chk_leave_request_days_portion_sum
      CHECK (paid_portion >= 0 AND lop_portion >= 0 AND paid_portion + lop_portion = portion);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Derived leave days ledger table (Sunday sandwich, holiday sandwich, late penalty)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.derived_leave_days (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  policy_version_id UUID REFERENCES public.company_leave_policy_versions(id) ON DELETE SET NULL,
  charge_date DATE NOT NULL,
  charge_kind TEXT NOT NULL CHECK (charge_kind IN ('sunday_sandwich', 'holiday_sandwich', 'late_penalty')),
  portion NUMERIC(3,2) NOT NULL CHECK (portion IN (0.5, 1.0)),
  paid_portion NUMERIC(3,2) NOT NULL DEFAULT 0 CHECK (paid_portion >= 0),
  lop_portion NUMERIC(3,2) NOT NULL DEFAULT 0 CHECK (lop_portion >= 0),
  is_lop BOOLEAN GENERATED ALWAYS AS (lop_portion > 0) STORED,
  source_request_ids UUID[] NOT NULL DEFAULT '{}',
  source_attendance_ids UUID[] NOT NULL DEFAULT '{}',
  reason_code TEXT NOT NULL,
  reason_text TEXT NOT NULL,
  month_key TEXT NOT NULL CHECK (month_key ~ '^\d{4}-\d{2}$'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  reversed_at TIMESTAMPTZ,
  reversed_reason TEXT,
  migration_tag TEXT NOT NULL,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_derived_leave_days_portion_sum CHECK (paid_portion + lop_portion = portion)
);

-- If derived_leave_days pre-existed, never falsely tag pre-existing rows as Step 2B,
-- and drop any automatic DEFAULT so unrelated future inserts cannot inherit Step 2B provenance.
ALTER TABLE public.derived_leave_days
  ADD COLUMN IF NOT EXISTS migration_tag TEXT;

UPDATE public.derived_leave_days
SET migration_tag = 'pre_step2b'
WHERE migration_tag IS NULL;

ALTER TABLE public.derived_leave_days
  ALTER COLUMN migration_tag SET NOT NULL,
  ALTER COLUMN migration_tag DROP DEFAULT;

CREATE INDEX IF NOT EXISTS idx_derived_leave_days_migration_tag
  ON public.derived_leave_days (migration_tag, status)
  WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_derived_leave_days_active
  ON public.derived_leave_days (employee_id, charge_date, charge_kind)
  WHERE status = 'active';

-- Guarantee a calendar date can never hold BOTH sunday_sandwich AND holiday_sandwich simultaneously.
CREATE UNIQUE INDEX IF NOT EXISTS uq_derived_sandwich_date
  ON public.derived_leave_days (employee_id, charge_date)
  WHERE status = 'active' AND charge_kind IN ('sunday_sandwich', 'holiday_sandwich');

CREATE INDEX IF NOT EXISTS idx_derived_leave_days_emp_date
  ON public.derived_leave_days (employee_id, charge_date DESC);

CREATE INDEX IF NOT EXISTS idx_derived_leave_days_status
  ON public.derived_leave_days (employee_id, status, charge_kind);

DROP TRIGGER IF EXISTS trg_derived_leave_days_updated_at ON public.derived_leave_days;
CREATE TRIGGER trg_derived_leave_days_updated_at
  BEFORE UPDATE ON public.derived_leave_days
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.derived_leave_days ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS derived_leave_days_select ON public.derived_leave_days;
CREATE POLICY derived_leave_days_select ON public.derived_leave_days
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.employees e
      WHERE e.id = employee_id
        AND e.profile_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS derived_leave_days_insert_none ON public.derived_leave_days;
CREATE POLICY derived_leave_days_insert_none ON public.derived_leave_days
  FOR INSERT TO authenticated
  WITH CHECK (false);

DROP POLICY IF EXISTS derived_leave_days_update_none ON public.derived_leave_days;
CREATE POLICY derived_leave_days_update_none ON public.derived_leave_days
  FOR UPDATE TO authenticated
  USING (false);

DROP POLICY IF EXISTS derived_leave_days_delete_none ON public.derived_leave_days;
CREATE POLICY derived_leave_days_delete_none ON public.derived_leave_days
  FOR DELETE TO authenticated
  USING (false);

-- ---------------------------------------------------------------------------
-- 4. Internal policy, holiday-boundary, & concurrency lock helpers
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
  PERFORM pg_advisory_xact_lock(hashtext('teamattend_emp_policy:' || p_employee_id::TEXT));
  PERFORM 1 FROM public.employees WHERE id = p_employee_id FOR UPDATE;
END;
$$;

REVOKE ALL ON FUNCTION public._lock_employee_policy_scope(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._resolve_company_policy_row(
  p_date DATE
)
RETURNS public.company_leave_policy_versions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT v.*
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true
    AND v.effective_from <= p_date
  ORDER BY v.effective_from DESC, v.version_number DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public._resolve_company_policy_row(DATE) FROM PUBLIC, anon, authenticated;

-- Given an approved active holiday date H, returns the previous non-holiday working day (W_prev)
-- and next non-holiday working day (W_next), walking past contiguous holidays and Sunday off-days.
CREATE OR REPLACE FUNCTION public._holiday_adjacent_working_days(
  p_holiday_date DATE
)
RETURNS TABLE (
  prev_working_date DATE,
  next_working_date DATE
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cur DATE;
  v_steps INT := 0;
BEGIN
  v_cur := p_holiday_date - 1;
  WHILE v_steps < 31 LOOP
    IF EXTRACT(DOW FROM v_cur)::INT <> 0 AND NOT public.is_holiday_date(v_cur) THEN
      prev_working_date := v_cur;
      EXIT;
    END IF;
    v_cur := v_cur - 1;
    v_steps := v_steps + 1;
  END LOOP;

  v_cur := p_holiday_date + 1;
  v_steps := 0;
  WHILE v_steps < 31 LOOP
    IF EXTRACT(DOW FROM v_cur)::INT <> 0 AND NOT public.is_holiday_date(v_cur) THEN
      next_working_date := v_cur;
      EXIT;
    END IF;
    v_cur := v_cur + 1;
    v_steps := v_steps + 1;
  END LOOP;

  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public._holiday_adjacent_working_days(DATE) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Updated get_employee_leave_balance(UUID): counts derived days in ONE place
--    - Supports partial paid_portion / lop_portion on leave_request_days & derived_leave_days
--    - Trainee: computed used sums leave_request_days paid + active derived_leave_days.paid_portion
--    - Permanent: available reads employee_leave_balances directly (reflects derived ledger txs)
--    - Both: lopUsed sums LOP leave_request_days + active derived_leave_days.lop_portion
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_employee_leave_balance(
  p_employee_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_is_admin BOOLEAN := public.is_admin();
  v_is_service BOOLEAN := (COALESCE(current_setting('role', true), '') = 'service_role');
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
  IF p_employee_id IS NULL THEN
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'Authentication required to inspect leave balance.'
        USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_emp
    FROM public.employees
    WHERE profile_id = v_actor;
  ELSE
    SELECT * INTO v_emp
    FROM public.employees
    WHERE id = p_employee_id;
    IF v_emp.id IS NOT NULL AND NOT v_is_service AND NOT v_is_admin AND (v_actor IS NULL OR v_emp.profile_id IS DISTINCT FROM v_actor) THEN
      RAISE EXCEPTION 'Employees can only read their own leave balance.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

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

REVOKE ALL ON FUNCTION public.get_employee_leave_balance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_employee_leave_balance(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Shared deterministic planner: Leave + Sunday Sandwich + Holiday Sandwich
--    - Saturday full day ALWAYS counts as 1.0 leave day.
--    - Saturday half day rejects unless saturday.allow_half_day = true.
--    - Monday full & AM trigger Sunday sandwich; Monday PM does NOT under v1.0.
--    - Evaluates Admin Holiday Calendar (is_holiday_date) adjacent days (W_prev / W_next).
--    - Deduplicates consecutive holidays and overlapping Sunday/holiday rules per date.
--    - Allocates balance chronologically across requested + derived days in 0.5 increments.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 7. Public RPC: preview_leave_policy() — dry run using exact planner
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.preview_leave_policy(
  p_leave_type_id UUID,
  p_start_date DATE,
  p_end_date DATE,
  p_duration_mode public.leave_duration_mode,
  p_session public.leave_session DEFAULT NULL,
  p_target_employee_id UUID DEFAULT NULL,
  p_exclude_holidays BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_admin BOOLEAN := public.is_admin();
  v_emp_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_target_employee_id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Employees cannot preview leave for another employee.'
        USING ERRCODE = '42501';
    END IF;
    v_emp_id := p_target_employee_id;
  ELSE
    SELECT id INTO v_emp_id
    FROM public.employees
    WHERE profile_id = auth.uid()
      AND account_status = 'active';
  END IF;

  IF v_emp_id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

  RETURN public._plan_leave_and_sandwich(
    v_emp_id,
    p_leave_type_id,
    p_start_date,
    p_end_date,
    p_duration_mode,
    p_session,
    p_exclude_holidays
  );
END;
$$;

REVOKE ALL ON FUNCTION public.preview_leave_policy(
  UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, UUID, BOOLEAN
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_leave_policy(
  UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, UUID, BOOLEAN
) TO authenticated;

-- ---------------------------------------------------------------------------
-- 8. Unified internal reconciliation engine for open months:
--    - Computes expected late_penalty (>= starts_at, Option A leave suppression)
--    - Computes expected sunday_sandwich (post-cutover leaves + Sat/Mon AM penalty lates)
--    - Computes expected holiday_sandwich (post-cutover adjacent leaves, deduped w/ Sunday)
--    - Reverses orphaned open-month charges FIRST (refunding paid_portion once + audit log)
--    - Recomputes available open-month pool (`avail + surviving_open_paid`) and chronologically
--      reallocates BOTH surviving and newly created open-month derived rows without touching
--      closed months or deleting any historical derived_leave_days / leave_transactions rows.
--    - Ensures idempotency when no paid_portion or metadata changes.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 9. Updated submit_leave_request(): chronological partial allocation across
--    requested days + Sunday sandwich + Holiday sandwich, conflict-safe derived inserts,
--    and Option A late reconciler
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
  v_derived_list JSONB := '[]'::JSONB;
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
  v_derived_id UUID;
  v_existing_derived_id UUID;
  v_der_date DATE;
  v_der_kind TEXT;
  v_der_paid_item NUMERIC(3,2);
  v_der_lop_item NUMERIC(3,2);
  v_der_portion NUMERIC(3,2);
  v_der_month TEXT;
  v_emp_name TEXT;
  v_type_label TEXT;
  v_dates_label TEXT;
BEGIN
  IF p_target_employee_id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Employees cannot submit leave on behalf of another employee.';
    END IF;
    PERFORM public._lock_employee_policy_scope(p_target_employee_id);
    SELECT * INTO v_emp FROM public.employees WHERE id = p_target_employee_id;
  ELSE
    SELECT * INTO v_emp FROM public.employees WHERE profile_id = auth.uid() AND account_status = 'active';
    IF v_emp.id IS NOT NULL THEN
      PERFORM public._lock_employee_policy_scope(v_emp.id);
      SELECT * INTO v_emp FROM public.employees WHERE id = v_emp.id AND account_status = 'active';
    END IF;
  END IF;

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

  v_days := v_plan->'days';
  v_sundays := COALESCE(v_plan->'sundays', '[]'::JSONB);
  v_holidays := COALESCE(v_plan->'holidays', '[]'::JSONB);
  v_derived_list := v_sundays || v_holidays;

  v_req_total := COALESCE((v_plan->>'requestedDays')::NUMERIC, 0);
  v_req_paid := COALESCE((v_plan->>'requestedPaidDays')::NUMERIC, 0);
  v_req_lop := COALESCE((v_plan->>'requestedLopDays')::NUMERIC, 0);
  v_der_paid := COALESCE((v_plan->>'derivedPaidDays')::NUMERIC, 0);
  v_der_lop := COALESCE((v_plan->>'derivedLopDays')::NUMERIC, 0);

  v_first_date := ((v_days->0)->>'date')::DATE;
  v_last_date := ((v_days->(jsonb_array_length(v_days) - 1))->>'date')::DATE;

  PERFORM set_config('teamattend.skip_leave_trigger', 'on', true);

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
      leave_request_id, employee_id, leave_date, portion, paid_portion, lop_portion, is_lop
    ) VALUES (
      v_req.id,
      v_emp.id,
      (v_elem->>'date')::DATE,
      (v_elem->>'portion')::NUMERIC(3,2),
      COALESCE((v_elem->>'paidPortion')::NUMERIC(3,2), 0),
      COALESCE((v_elem->>'lopPortion')::NUMERIC(3,2), 0),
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

  FOR v_elem IN SELECT value FROM jsonb_array_elements(v_derived_list) LOOP
    v_der_date := (v_elem->>'date')::DATE;
    v_der_kind := COALESCE(v_elem->>'kind', 'sunday_sandwich');
    v_der_portion := COALESCE((v_elem->>'portion')::NUMERIC(3,2), 1.0);
    v_der_paid_item := COALESCE((v_elem->>'paidPortion')::NUMERIC(3,2), 0);
    v_der_lop_item := COALESCE((v_elem->>'lopPortion')::NUMERIC(3,2), 0);
    v_der_month := to_char(v_der_date, 'YYYY-MM');

    IF COALESCE((v_elem->>'alreadyCharged')::BOOLEAN, false) AND NULLIF(v_elem->>'existingDerivedId', '') IS NOT NULL THEN
      v_existing_derived_id := (v_elem->>'existingDerivedId')::UUID;
      UPDATE public.derived_leave_days
      SET source_request_ids = CASE
            WHEN NOT (v_req.id = ANY(source_request_ids)) THEN array_append(source_request_ids, v_req.id)
            ELSE source_request_ids
          END
      WHERE id = v_existing_derived_id;
    ELSE
      v_derived_id := NULL;
      BEGIN
        INSERT INTO public.derived_leave_days (
          employee_id, policy_version_id, charge_date, charge_kind,
          portion, paid_portion, lop_portion,
          source_request_ids, reason_code, reason_text, month_key, status, migration_tag, created_by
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
          COALESCE(v_elem->>'reasonText', 'Derived sandwich leave under company policy.'),
          v_der_month,
          'active',
          '202612210002_step2b',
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
            END
        WHERE employee_id = v_emp.id
          AND charge_date = v_der_date
          AND status = 'active'
          AND charge_kind IN ('sunday_sandwich', 'holiday_sandwich');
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

  PERFORM public._recompute_employee_policy_charges(v_emp.id, 'Leave submitted');
  PERFORM set_config('teamattend.skip_leave_trigger', 'off', true);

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

-- ---------------------------------------------------------------------------
-- 10. Updated review_leave_request(): integrates pending -> approved / rejected
--     with deadlock-safe employee lock, partial paid/LOP allocation,
--     Option A late suppression, and Sunday/Holiday sandwich reconciliation.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_leave_request(
  p_request_id UUID,
  p_decision TEXT,
  p_note TEXT DEFAULT ''
)
RETURNS public.leave_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.leave_requests;
  v_emp_id UUID;
  v_emp public.employees%ROWTYPE;
  v_leave_type public.leave_types%ROWTYPE;
  v_counts_toward BOOLEAN := true;
  v_settings public.office_settings%ROWTYPE;
  v_note TEXT := trim(COALESCE(p_note, ''));
  v_month TEXT;
  v_plan JSONB;
  v_days JSONB;
  v_sundays JSONB;
  v_holidays JSONB;
  v_derived_list JSONB := '[]'::JSONB;
  v_elem JSONB;
  v_req_paid NUMERIC(4,2) := 0;
  v_req_lop NUMERIC(4,2) := 0;
  v_der_paid NUMERIC(4,2) := 0;
  v_der_date DATE;
  v_der_kind TEXT;
  v_der_portion NUMERIC(3,2);
  v_der_paid_item NUMERIC(3,2);
  v_der_lop_item NUMERIC(3,2);
  v_der_month TEXT;
  v_derived_id UUID;
  v_existing_derived_id UUID;
  v_updated public.leave_requests;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only administrators can approve or reject leave requests.';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be approved or rejected.';
  END IF;

  IF p_decision = 'rejected' AND char_length(v_note) < 5 THEN
    RAISE EXCEPTION 'Provide a brief note (at least 5 characters) when rejecting a leave request.';
  END IF;

  SELECT employee_id INTO v_emp_id FROM public.leave_requests WHERE id = p_request_id;
  IF v_emp_id IS NULL THEN
    RAISE EXCEPTION 'Leave request not found.';
  END IF;

  -- Acquire employee lock BEFORE leave_requests lock (matches submit/cancel/recompute order)
  PERFORM public._lock_employee_policy_scope(v_emp_id);
  SELECT * INTO v_emp FROM public.employees WHERE id = v_emp_id;
  SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;

  IF p_decision = 'approved' AND v_emp.profile_id = auth.uid() THEN
    RAISE EXCEPTION 'Administrators cannot approve their own leave requests.';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending leave requests can be reviewed (current status: %).', v_req.status;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF COALESCE(v_settings.last_closed_month, '') <> '' AND v_month <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed.', v_month;
  END IF;

  SELECT * INTO v_leave_type FROM public.leave_types WHERE id = v_req.leave_type_id;
  v_counts_toward := COALESCE(v_leave_type.counts_toward_balance, true);

  PERFORM set_config('teamattend.skip_leave_trigger', 'on', true);

  IF p_decision = 'approved' THEN
    v_plan := public._plan_leave_and_sandwich(
      v_emp.id,
      v_req.leave_type_id,
      v_req.start_date,
      v_req.end_date,
      v_req.duration_mode,
      v_req.session,
      true,
      v_req.id
    );

    v_days := COALESCE(v_plan->'days', '[]'::JSONB);
    v_sundays := COALESCE(v_plan->'sundays', '[]'::JSONB);
    v_holidays := COALESCE(v_plan->'holidays', '[]'::JSONB);
    v_derived_list := v_sundays || v_holidays;
    v_req_paid := COALESCE((v_plan->>'requestedPaidDays')::NUMERIC, 0);
    v_req_lop := COALESCE((v_plan->>'requestedLopDays')::NUMERIC, 0);
    v_der_paid := COALESCE((v_plan->>'derivedPaidDays')::NUMERIC, 0);

    FOR v_elem IN SELECT value FROM jsonb_array_elements(v_days) LOOP
      UPDATE public.leave_request_days
      SET portion = (v_elem->>'portion')::NUMERIC(3,2),
          paid_portion = COALESCE((v_elem->>'paidPortion')::NUMERIC(3,2), 0),
          lop_portion = COALESCE((v_elem->>'lopPortion')::NUMERIC(3,2), 0),
          is_lop = COALESCE((v_elem->>'isLop')::BOOLEAN, false)
      WHERE leave_request_id = v_req.id
        AND leave_date = (v_elem->>'date')::DATE;
    END LOOP;

    UPDATE public.leave_requests
    SET status = 'approved',
        paid_days = v_req_paid,
        lop_days = v_req_lop,
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = NULLIF(v_note, '')
    WHERE id = v_req.id
    RETURNING * INTO v_updated;

    IF v_counts_toward AND v_req_paid > 0 THEN
      INSERT INTO public.leave_transactions (
        employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
      ) VALUES (
        v_req.employee_id, v_month, 'leave_used', -v_req_paid, v_req.id,
        NULLIF(v_req.reason, ''), v_req.id::TEXT || '_used', auth.uid()
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    FOR v_elem IN SELECT value FROM jsonb_array_elements(v_derived_list) LOOP
      v_der_date := (v_elem->>'date')::DATE;
      v_der_kind := COALESCE(v_elem->>'kind', 'sunday_sandwich');
      v_der_portion := COALESCE((v_elem->>'portion')::NUMERIC(3,2), 1.0);
      v_der_paid_item := COALESCE((v_elem->>'paidPortion')::NUMERIC(3,2), 0);
      v_der_lop_item := COALESCE((v_elem->>'lopPortion')::NUMERIC(3,2), 0);
      v_der_month := to_char(v_der_date, 'YYYY-MM');

      IF COALESCE((v_elem->>'alreadyCharged')::BOOLEAN, false) AND NULLIF(v_elem->>'existingDerivedId', '') IS NOT NULL THEN
        v_existing_derived_id := (v_elem->>'existingDerivedId')::UUID;
        UPDATE public.derived_leave_days
        SET source_request_ids = CASE
              WHEN NOT (v_req.id = ANY(source_request_ids)) THEN array_append(source_request_ids, v_req.id)
              ELSE source_request_ids
            END
        WHERE id = v_existing_derived_id;
      ELSE
        v_derived_id := NULL;
        BEGIN
          INSERT INTO public.derived_leave_days (
            employee_id, policy_version_id, charge_date, charge_kind,
            portion, paid_portion, lop_portion,
            source_request_ids, reason_code, reason_text, month_key, status, migration_tag, created_by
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
            COALESCE(v_elem->>'reasonText', 'Derived sandwich leave under company policy.'),
            v_der_month,
            'active',
            '202612210002_step2b',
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
              END
          WHERE employee_id = v_emp.id
            AND charge_date = v_der_date
            AND status = 'active'
            AND charge_kind IN ('sunday_sandwich', 'holiday_sandwich');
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
      PERFORM public.recompute_employee_balance(v_req.employee_id);
    END IF;

    PERFORM public._recompute_employee_policy_charges(v_req.employee_id, 'Leave approved');
  ELSE
    UPDATE public.leave_requests
    SET status = 'rejected',
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = NULLIF(v_note, '')
    WHERE id = v_req.id
    RETURNING * INTO v_updated;

    DELETE FROM public.leave_request_days WHERE leave_request_id = v_req.id;
  END IF;

  PERFORM set_config('teamattend.skip_leave_trigger', 'off', true);

  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data, reason)
  VALUES (
    CASE WHEN p_decision = 'approved' THEN 'leave.approve' ELSE 'leave.reject' END,
    auth.uid(),
    v_req.employee_id,
    jsonb_build_object('status', v_req.status),
    jsonb_build_object('status', p_decision, 'totalDays', v_req.total_days, 'paidDays', v_req_paid, 'lopDays', v_req_lop),
    NULLIF(v_note, '')
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.review_leave_request(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_leave_request(UUID, TEXT, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 11. Updated cancel_leave_request(): refunds partial paid_portion once and runs
--     unified policy reconciler (reverses derived charges + reallocates subsequent ones)
-- ---------------------------------------------------------------------------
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

  IF v_emp.id IS NOT NULL THEN
    PERFORM public._lock_employee_policy_scope(v_emp.id);
    SELECT * INTO v_emp FROM public.employees WHERE id = v_emp.id AND account_status = 'active';
  END IF;

  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Active employee profile not found.';
  END IF;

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
    COALESCE(SUM(
      COALESCE(d.paid_portion, CASE WHEN NOT COALESCE(d.is_lop, false) THEN d.portion ELSE 0 END)
    ), 0),
    COALESCE(SUM(
      COALESCE(d.lop_portion, CASE WHEN COALESCE(d.is_lop, false) THEN d.portion ELSE 0 END)
    ), 0),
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

  PERFORM public._recompute_employee_policy_charges(v_req.employee_id, 'Parent leave request cancelled');
  PERFORM set_config('teamattend.skip_leave_trigger', 'off', true);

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
-- 12. Deadlock-safe lock order updates in clock_out(), correct_attendance(), &
--     batch reconciliation in import_historical_attendance() (zero per-row thrash)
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

  -- Lock employee scope first to match _recompute_employee_policy_charges lock order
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

  -- Lock employee scope first to prevent deadlocks with concurrent policy reconciliation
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

CREATE OR REPLACE FUNCTION public.import_historical_attendance(
  p_batch JSONB,
  p_dry_run BOOLEAN DEFAULT true,
  p_batch_id UUID DEFAULT NULL,
  p_file_name TEXT DEFAULT 'attendance-import.xlsx',
  p_allow_holiday_work BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := public.ist_today();
  v_settings public.office_settings%ROWTYPE;
  v_now TIMESTAMPTZ := now();
  v_item JSONB;
  v_row_num INT;
  v_emp_id UUID;
  v_emp public.employees%ROWTYPE;
  v_date DATE;
  v_in_ts TIMESTAMPTZ;
  v_out_ts TIMESTAMPTZ;
  v_raw_status TEXT;
  v_dow INT;
  v_sched JSONB;
  v_is_weekly_off BOOLEAN;
  v_is_holiday BOOLEAN;
  v_existing public.attendance%ROWTYPE;
  v_leave_status TEXT;
  v_metrics RECORD;
  v_final_status TEXT;
  v_seen_keys TEXT[] := ARRAY[]::TEXT[];
  v_dedupe_key TEXT;
  v_batch_uuid UUID := p_batch_id;
  v_results JSONB := '[]'::JSONB;
  v_inserted_count INT := 0;
  v_warn TEXT;
  v_auto_audit BOOLEAN := false;
  v_inserted_id UUID;
  v_min_eff DATE;
  v_last_closed TEXT;
  v_recompute_emp_ids UUID[] := '{}';
  v_eid UUID;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can import historical attendance.';
  END IF;

  IF p_batch IS NULL OR jsonb_typeof(p_batch) <> 'array' THEN
    RAISE EXCEPTION 'Import payload must be a JSON array.';
  END IF;

  IF jsonb_array_length(p_batch) > 5000 THEN
    RAISE EXCEPTION 'A single import batch cannot exceed 5,000 rows.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  SELECT MIN(v.effective_from) INTO v_min_eff
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true;

  IF NOT p_dry_run AND v_batch_uuid IS NULL THEN
    INSERT INTO public.attendance_import_batches (
      file_name, row_counts, created_by, status
    )
    VALUES (
      COALESCE(NULLIF(trim(p_file_name), ''), 'attendance-import.xlsx'),
      jsonb_build_object('total', jsonb_array_length(p_batch)),
      auth.uid(),
      'completed'
    )
    RETURNING id INTO v_batch_uuid;
    v_auto_audit := true;
  END IF;

  IF NOT p_dry_run THEN
    -- Acquire employee locks in ascending employee_id order BEFORE inserting so concurrent
    -- batch imports never deadlock with clock_in / correct_attendance / submit_leave_request.
    FOR v_eid IN
      SELECT DISTINCT e.id
      FROM jsonb_array_elements(p_batch) AS elem
      JOIN public.employees e
        ON e.id::TEXT = NULLIF(trim(COALESCE(elem->>'employeeId', '')), '')
      ORDER BY e.id ASC
    LOOP
      PERFORM public._lock_employee_policy_scope(v_eid);
    END LOOP;

    -- Suppress per-row attendance triggers during loop; reconcile ONCE per affected employee below.
    PERFORM set_config('teamattend.skip_att_trigger', 'on', true);
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_batch)
  LOOP
    v_row_num := COALESCE((v_item->>'rowNum')::INT, 0);
    v_emp_id := NULL;
    v_date := NULL;
    v_in_ts := NULL;
    v_out_ts := NULL;
    v_raw_status := lower(trim(COALESCE(v_item->>'fileStatus', '')));
    v_warn := NULL;

    BEGIN
      v_emp_id := NULLIF(trim(COALESCE(v_item->>'employeeId', '')), '')::UUID;
    EXCEPTION WHEN OTHERS THEN
      v_emp_id := NULL;
    END;

    IF v_emp_id IS NULL THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'unmapped',
        'reason', 'Employee is not mapped to an existing employee profile.'
      );
      CONTINUE;
    END IF;

    SELECT * INTO v_emp FROM public.employees WHERE id = v_emp_id;
    IF v_emp.id IS NULL THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'unmapped',
        'reason', 'Target employee does not exist.'
      );
      CONTINUE;
    END IF;

    BEGIN
      v_date := NULLIF(trim(COALESCE(v_item->>'attendanceDate', '')), '')::DATE;
    EXCEPTION WHEN OTHERS THEN
      v_date := NULL;
    END;

    IF v_date IS NULL THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Invalid or missing attendance date.'
      );
      CONTINUE;
    END IF;

    IF v_date > v_today THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', format('Future dates (%s) cannot be imported.', v_date)
      );
      CONTINUE;
    END IF;

    IF v_emp.joining_date IS NOT NULL AND v_date < v_emp.joining_date THEN
      v_warn := format('Before employee joining date (%s).', v_emp.joining_date);
    END IF;

    v_dedupe_key := v_emp_id::TEXT || '|' || v_date::TEXT;
    IF v_dedupe_key = ANY(v_seen_keys) THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'duplicate',
        'reason', 'Duplicate employee and date within the same import.'
      );
      CONTINUE;
    END IF;
    v_seen_keys := array_append(v_seen_keys, v_dedupe_key);

    SELECT * INTO v_existing
    FROM public.attendance
    WHERE employee_id = v_emp_id AND attendance_date = v_date;

    IF v_existing.id IS NOT NULL THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'duplicate',
        'reason', 'Attendance record already exists in database (existing records are preserved).',
        'existingClockInAt', v_existing.clock_in_at,
        'existingClockOutAt', v_existing.clock_out_at
      );
      CONTINUE;
    END IF;

    SELECT lr.status INTO v_leave_status
    FROM public.leave_request_days lrd
    JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
    WHERE lrd.employee_id = v_emp_id
      AND lrd.leave_date = v_date
      AND lr.status IN ('approved', 'recorded')
    LIMIT 1;

    IF v_leave_status IS NOT NULL THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Conflicts with approved leave on this date.'
      );
      CONTINUE;
    END IF;

    IF v_raw_status IN ('leave', 'on leave') THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Leave days must be submitted or reviewed through Leave Management.'
      );
      CONTINUE;
    END IF;

    v_dow := EXTRACT(DOW FROM v_date)::INT;
    v_sched := COALESCE(v_settings.schedule->(v_dow::TEXT), '{"working":false}'::JSONB);
    v_is_weekly_off := (v_dow = 0 OR COALESCE((v_sched->>'working')::BOOLEAN, false) = false);
    v_is_holiday := public.is_holiday_date(v_date);

    IF v_is_weekly_off OR v_is_holiday OR v_raw_status IN ('holiday', 'week off', 'weekly off') THEN
      IF NOT (p_allow_holiday_work AND v_raw_status IN ('present', 'late', 'half day')) THEN
        v_results := v_results || jsonb_build_object(
          'rowNum', v_row_num,
          'classification', 'holiday_off',
          'reason', CASE
            WHEN v_is_holiday THEN 'Skipped: holiday/off (approved office holiday).'
            ELSE 'Skipped: holiday/off (Sunday or configured weekly off).'
          END
        );
        CONTINUE;
      END IF;
    END IF;

    BEGIN
      v_in_ts := NULLIF(trim(COALESCE(v_item->>'clockInAt', '')), '')::TIMESTAMPTZ;
      v_out_ts := NULLIF(trim(COALESCE(v_item->>'clockOutAt', '')), '')::TIMESTAMPTZ;
    EXCEPTION WHEN OTHERS THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Invalid check-in or check-out timestamp.'
      );
      CONTINUE;
    END;

    IF v_raw_status = 'absent' AND v_in_ts IS NULL AND v_out_ts IS NULL THEN
      IF NOT p_dry_run THEN
        BEGIN
          INSERT INTO public.attendance (
            employee_id, attendance_date, clock_in_at, clock_out_at,
            working_minutes, is_late, late_minutes, status,
            check_in_source, check_out_source, auto_checked_out,
            source, import_batch_id, imported_by, imported_at, import_source_file, import_row,
            updated_by
          )
          VALUES (
            v_emp_id, v_date, NULL, NULL,
            0, false, 0, 'Absent',
            'excel_import', 'admin', false,
            'excel_import', v_batch_uuid, auth.uid(), v_now,
            COALESCE(NULLIF(trim(p_file_name), ''), 'attendance-import.xlsx'),
            v_row_num, auth.uid()
          )
          ON CONFLICT (employee_id, attendance_date) DO NOTHING
          RETURNING id INTO v_inserted_id;

          IF v_inserted_id IS NULL THEN
            v_results := v_results || jsonb_build_object(
              'rowNum', v_row_num,
              'classification', 'duplicate',
              'reason', 'Attendance record already exists in database.'
            );
            CONTINUE;
          END IF;
          v_inserted_count := v_inserted_count + 1;
        EXCEPTION WHEN OTHERS THEN
          v_results := v_results || jsonb_build_object(
            'rowNum', v_row_num,
            'classification', 'invalid',
            'reason', SQLERRM
          );
          CONTINUE;
        END;
      END IF;

      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'valid',
        'derivedStatus', 'Absent',
        'isLate', false,
        'lateMinutes', 0,
        'workingMinutes', 0,
        'warning', v_warn,
        'reason', CASE WHEN v_warn IS NOT NULL THEN v_warn ELSE 'Ready to import' END
      );
      CONTINUE;
    END IF;

    IF v_in_ts IS NULL THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Check-in time is required.'
      );
      CONTINUE;
    END IF;

    IF (v_in_ts AT TIME ZONE 'Asia/Kolkata')::DATE <> v_date THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Check-in timestamp does not match attendance date in IST.'
      );
      CONTINUE;
    END IF;

    IF v_out_ts IS NULL AND v_raw_status NOT IN ('half day', 'in progress', 'incomplete') THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Check-out time is required unless status is Half Day.'
      );
      CONTINUE;
    END IF;

    IF v_out_ts IS NOT NULL THEN
      IF (v_out_ts AT TIME ZONE 'Asia/Kolkata')::DATE <> v_date THEN
        v_results := v_results || jsonb_build_object(
          'rowNum', v_row_num,
          'classification', 'invalid',
          'reason', 'Check-out must be on the same IST date (overnight shifts are not supported).'
        );
        CONTINUE;
      END IF;

      IF v_out_ts <= v_in_ts THEN
        v_results := v_results || jsonb_build_object(
          'rowNum', v_row_num,
          'classification', 'invalid',
          'reason', 'Check-out must be after check-in.'
        );
        CONTINUE;
      END IF;
    END IF;

    SELECT * INTO v_metrics FROM public.compute_attendance_metrics(v_in_ts, v_out_ts, v_date);
    v_final_status := v_metrics.status;
    IF v_out_ts IS NULL AND v_date < v_today THEN
      v_final_status := CASE WHEN v_raw_status = 'half day' THEN 'Half Day' ELSE 'Incomplete' END;
    END IF;

    IF NOT p_dry_run THEN
      BEGIN
        INSERT INTO public.attendance (
          employee_id, attendance_date, clock_in_at, clock_out_at,
          working_minutes, is_late, late_minutes, status,
          check_in_source, check_out_source, auto_checked_out,
          source, import_batch_id, imported_by, imported_at, import_source_file, import_row,
          updated_by
        )
        VALUES (
          v_emp_id, v_date, v_in_ts, v_out_ts,
          v_metrics.working_minutes, v_metrics.is_late, v_metrics.late_minutes, v_final_status,
          'excel_import', 'admin', false,
          'excel_import', v_batch_uuid, auth.uid(), v_now,
          COALESCE(NULLIF(trim(p_file_name), ''), 'attendance-import.xlsx'),
          v_row_num, auth.uid()
        )
        ON CONFLICT (employee_id, attendance_date) DO NOTHING
        RETURNING id INTO v_inserted_id;

        IF v_inserted_id IS NULL THEN
          v_results := v_results || jsonb_build_object(
            'rowNum', v_row_num,
            'classification', 'duplicate',
            'reason', 'Attendance record already exists in database.'
          );
          CONTINUE;
        END IF;

        v_inserted_count := v_inserted_count + 1;
        IF v_metrics.is_late = true
           AND v_min_eff IS NOT NULL
           AND v_date >= v_min_eff
           AND (v_last_closed = '' OR to_char(v_date, 'YYYY-MM') > v_last_closed)
           AND NOT (v_emp_id = ANY(v_recompute_emp_ids)) THEN
          v_recompute_emp_ids := array_append(v_recompute_emp_ids, v_emp_id);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_results := v_results || jsonb_build_object(
          'rowNum', v_row_num,
          'classification', 'invalid',
          'reason', SQLERRM
        );
        CONTINUE;
      END;
    END IF;

    v_results := v_results || jsonb_build_object(
      'rowNum', v_row_num,
      'classification', 'valid',
      'derivedStatus', v_final_status,
      'isLate', v_metrics.is_late,
      'lateMinutes', v_metrics.late_minutes,
      'workingMinutes', v_metrics.working_minutes,
      'warning', v_warn,
      'reason', CASE WHEN v_warn IS NOT NULL THEN v_warn ELSE 'Ready to import' END
    );
  END LOOP;

  IF NOT p_dry_run THEN
    PERFORM set_config('teamattend.skip_att_trigger', 'off', true);

    -- Reconcile once per affected employee in deterministic employee_id order
    FOR v_eid IN
      SELECT DISTINCT id_val
      FROM unnest(v_recompute_emp_ids) AS id_val
      ORDER BY id_val ASC
    LOOP
      PERFORM public._recompute_employee_policy_charges(v_eid, 'Excel attendance import');
    END LOOP;
  END IF;

  IF NOT p_dry_run AND v_auto_audit AND v_batch_uuid IS NOT NULL THEN
    UPDATE public.attendance_import_batches
    SET row_counts = jsonb_build_object(
      'total', jsonb_array_length(p_batch),
      'imported', v_inserted_count
    )
    WHERE id = v_batch_uuid;

    INSERT INTO public.audit_logs (action, actor_user_id, after_data, reason)
    VALUES (
      'attendance.excel_import',
      auth.uid(),
      jsonb_build_object('batchId', v_batch_uuid, 'importedCount', v_inserted_count),
      'Historical attendance Excel/CSV import completed'
    );
  END IF;

  RETURN jsonb_build_object(
    'batchId', v_batch_uuid,
    'dryRun', p_dry_run,
    'importedCount', v_inserted_count,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.import_historical_attendance(JSONB, BOOLEAN, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_historical_attendance(JSONB, BOOLEAN, UUID, TEXT, BOOLEAN) TO authenticated;

-- ---------------------------------------------------------------------------
-- 13. Statement-level triggers for Attendance, Leave status updates, & Holidays
--     - Replaces any per-row trigger with PostgreSQL FOR EACH STATEMENT transition-table triggers
--       (eliminates duplicate recomputation on undo/bulk SQL & keeps direct SQL safe).
--     - Holiday trigger inspects BOTH OLD.holiday_date and NEW.holiday_date.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_attendance_policy_recompute ON public.attendance;
DROP FUNCTION IF EXISTS public._trg_attendance_policy_recompute();

CREATE OR REPLACE FUNCTION public._trg_attendance_policy_recompute_stmt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_min_eff DATE;
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_emp_id UUID;
BEGIN
  IF COALESCE(current_setting('teamattend.skip_att_trigger', true), 'off') = 'on' THEN
    RETURN NULL;
  END IF;

  SELECT MIN(v.effective_from) INTO v_min_eff
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true;

  IF v_min_eff IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  IF TG_OP = 'INSERT' THEN
    FOR v_emp_id IN
      SELECT DISTINCT n.employee_id
      FROM new_rows n
      JOIN public.employees e ON e.id = n.employee_id
      WHERE n.attendance_date >= v_min_eff
        AND (v_last_closed = '' OR to_char(n.attendance_date, 'YYYY-MM') > v_last_closed)
      ORDER BY n.employee_id ASC
    LOOP
      PERFORM public._recompute_employee_policy_charges(v_emp_id, 'Attendance statement (INSERT)');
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
      WHERE r.att_date >= v_min_eff
        AND (v_last_closed = '' OR to_char(r.att_date, 'YYYY-MM') > v_last_closed)
      ORDER BY r.emp_id ASC
    LOOP
      PERFORM public._recompute_employee_policy_charges(v_emp_id, 'Attendance statement (UPDATE)');
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR v_emp_id IN
      SELECT DISTINCT o.employee_id
      FROM old_rows o
      JOIN public.employees e ON e.id = o.employee_id
      WHERE o.attendance_date >= v_min_eff
        AND (v_last_closed = '' OR to_char(o.attendance_date, 'YYYY-MM') > v_last_closed)
      ORDER BY o.employee_id ASC
    LOOP
      PERFORM public._recompute_employee_policy_charges(v_emp_id, 'Attendance statement (DELETE)');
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

-- Safety statement-level trigger on leave_requests for direct SQL or un-skipped approval transitions
CREATE OR REPLACE FUNCTION public._trg_leave_requests_policy_recompute_stmt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_min_eff DATE;
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_emp_id UUID;
BEGIN
  IF COALESCE(current_setting('teamattend.skip_leave_trigger', true), 'off') = 'on' THEN
    RETURN NULL;
  END IF;

  SELECT MIN(v.effective_from) INTO v_min_eff
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true;

  IF v_min_eff IS NULL THEN
    RETURN NULL;
  END IF;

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
        AND COALESCE(n.end_date, n.start_date) >= (v_min_eff - 14)
        AND (v_last_closed = '' OR to_char(COALESCE(n.end_date, n.start_date), 'YYYY-MM') > v_last_closed)
      ORDER BY n.employee_id ASC
    LOOP
      PERFORM public._recompute_employee_policy_charges(v_emp_id, 'Leave status updated');
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR v_emp_id IN
      SELECT DISTINCT o.employee_id
      FROM old_rows o
      JOIN public.employees e ON e.id = o.employee_id
      WHERE o.status = 'approved'
        AND COALESCE(o.end_date, o.start_date) >= (v_min_eff - 14)
        AND (v_last_closed = '' OR to_char(COALESCE(o.end_date, o.start_date), 'YYYY-MM') > v_last_closed)
      ORDER BY o.employee_id ASC
    LOOP
      PERFORM public._recompute_employee_policy_charges(v_emp_id, 'Leave deleted');
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._trg_leave_requests_policy_recompute_stmt() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_upd ON public.leave_requests;
CREATE TRIGGER trg_leave_requests_policy_recompute_upd
  AFTER UPDATE ON public.leave_requests
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._trg_leave_requests_policy_recompute_stmt();

DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_del ON public.leave_requests;
CREATE TRIGGER trg_leave_requests_policy_recompute_del
  AFTER DELETE ON public.leave_requests
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._trg_leave_requests_policy_recompute_stmt();

-- Holiday trigger reconciling BOTH OLD.holiday_date and NEW.holiday_date on date corrections
CREATE OR REPLACE FUNCTION public._trg_holidays_policy_recompute()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_min_eff DATE;
  v_settings public.office_settings%ROWTYPE;
  v_last_closed TEXT;
  v_cutover TIMESTAMPTZ;
  v_dates DATE[] := '{}';
  v_d DATE;
  v_affected UUID[] := '{}';
  v_emp_id UUID;
BEGIN
  SELECT MIN(v.effective_from) INTO v_min_eff
  FROM public.company_leave_policy_versions v
  WHERE v.is_active = true;

  IF v_min_eff IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_last_closed := COALESCE(v_settings.last_closed_month, '');

  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.holiday_date IS NOT NULL THEN
    IF OLD.holiday_date >= (v_min_eff - 14)
       AND (v_last_closed = '' OR to_char(OLD.holiday_date, 'YYYY-MM') > v_last_closed) THEN
      v_dates := array_append(v_dates, OLD.holiday_date);
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.holiday_date IS NOT NULL THEN
    IF NEW.holiday_date >= (v_min_eff - 14)
       AND (v_last_closed = '' OR to_char(NEW.holiday_date, 'YYYY-MM') > v_last_closed)
       AND NOT (NEW.holiday_date = ANY(v_dates)) THEN
      v_dates := array_append(v_dates, NEW.holiday_date);
    END IF;
  END IF;

  IF COALESCE(array_length(v_dates, 1), 0) = 0 THEN
    RETURN NULL;
  END IF;

  SELECT sandwich_cutover_at INTO v_cutover
  FROM public.leave_policy_engine_state
  WHERE id = 'active';
  v_cutover := COALESCE(v_cutover, '-infinity'::TIMESTAMPTZ);

  FOREACH v_d IN ARRAY v_dates LOOP
    FOR v_emp_id IN
      SELECT DISTINCT sub.emp_id
      FROM (
        SELECT lrd.employee_id AS emp_id
        FROM public.leave_request_days lrd
        JOIN public.leave_requests lr ON lr.id = lrd.leave_request_id
        WHERE lr.status = 'approved'
          AND lr.created_at >= v_cutover
          AND lrd.leave_date BETWEEN (v_d - 14) AND (v_d + 14)
        UNION
        SELECT d.employee_id AS emp_id
        FROM public.derived_leave_days d
        WHERE d.status = 'active'
          AND d.charge_date BETWEEN (v_d - 14) AND (v_d + 14)
        UNION
        SELECT a.employee_id AS emp_id
        FROM public.attendance a
        WHERE to_char(a.attendance_date, 'YYYY-MM') = to_char(v_d, 'YYYY-MM')
          AND a.is_late = true
      ) sub
      JOIN public.employees e ON e.id = sub.emp_id
    LOOP
      IF NOT (v_emp_id = ANY(v_affected)) THEN
        v_affected := array_append(v_affected, v_emp_id);
      END IF;
    END LOOP;
  END LOOP;

  FOR v_emp_id IN
    SELECT DISTINCT eid
    FROM unnest(v_affected) AS eid
    ORDER BY eid ASC
  LOOP
    PERFORM public._recompute_employee_policy_charges(v_emp_id, 'Holiday calendar change (' || TG_OP || ')');
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._trg_holidays_policy_recompute() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_holidays_policy_recompute ON public.holidays;
CREATE TRIGGER trg_holidays_policy_recompute
  AFTER INSERT OR UPDATE OF holiday_date, is_active, approval_status, is_optional OR DELETE ON public.holidays
  FOR EACH ROW
  EXECUTE FUNCTION public._trg_holidays_policy_recompute();

-- ---------------------------------------------------------------------------
-- 14. Ensure Realtime broadcasts derived_leave_days changes cleanly
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'derived_leave_days'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.derived_leave_days;
    END IF;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
