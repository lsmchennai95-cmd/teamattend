-- TeamAttend: Instant Leave (No Approval), Employee Cancel with Reason,
-- Server-Side LOP Split, and Admin/HR In-App Notifications
-- Idempotent migration (safe to run more than once in Supabase SQL Editor).
--
-- IMPORTANT SAFETY NOTES:
-- 1. Take a backup of `leave_requests`, `leave_request_days`, `leave_transactions`,
--    and `employee_leave_balances` into a private schema BEFORE executing this SQL.
-- 2. Does NOT delete or rewrite any existing `leave_requests`, `leave_request_days`,
--    or `leave_transactions` rows. Existing `leave_request_days` rows keep `is_lop = false`.
-- 3. Does NOT drop `public.review_leave_request` (left in place, unused by the UI).
-- 4. Does NOT include any Sunday sandwich rule (Sundays and active approved holidays
--    between start and end dates are excluded from leave days).

-- ---------------------------------------------------------------------------
-- 1. Schema Extensions (`leave_request_days` + `leave_requests`)
-- ---------------------------------------------------------------------------
ALTER TABLE public.leave_request_days
  ADD COLUMN IF NOT EXISTS is_lop BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_leave_request_days_emp_date
  ON public.leave_request_days(employee_id, leave_date);

ALTER TABLE public.leave_requests
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS paid_days NUMERIC(4,2),
  ADD COLUMN IF NOT EXISTS lop_days NUMERIC(4,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'leave_requests_cancel_reason_len_chk'
  ) THEN
    ALTER TABLE public.leave_requests
      ADD CONSTRAINT leave_requests_cancel_reason_len_chk
      CHECK (
        cancel_reason IS NULL
        OR char_length(trim(cancel_reason)) BETWEEN 3 AND 200
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. In-App Notifications Table + RLS + Guard Trigger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('leave_applied', 'leave_cancelled')),
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  body TEXT NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 600),
  leave_request_id UUID REFERENCES public.leave_requests(id) ON DELETE CASCADE,
  actor_employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
  ON public.notifications(recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications(recipient_user_id)
  WHERE is_read = false;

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

DROP TRIGGER IF EXISTS trg_notifications_guard_update ON public.notifications;
CREATE TRIGGER trg_notifications_guard_update
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.guard_notification_update();

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notifications_select ON public.notifications;
DROP POLICY IF EXISTS notifications_insert ON public.notifications;
DROP POLICY IF EXISTS notifications_update ON public.notifications;
DROP POLICY IF EXISTS notifications_delete ON public.notifications;

CREATE POLICY notifications_select ON public.notifications
  FOR SELECT TO authenticated
  USING (recipient_user_id = auth.uid());

CREATE POLICY notifications_insert ON public.notifications
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY notifications_update ON public.notifications
  FOR UPDATE TO authenticated
  USING (recipient_user_id = auth.uid())
  WITH CHECK (recipient_user_id = auth.uid());

CREATE POLICY notifications_delete ON public.notifications
  FOR DELETE TO authenticated
  USING (false);

GRANT SELECT, UPDATE (is_read, read_at) ON public.notifications TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifications'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.mark_notifications_read(
  p_notification_ids UUID[] DEFAULT NULL
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_updated_count INT := 0;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_notification_ids IS NULL OR COALESCE(array_length(p_notification_ids, 1), 0) = 0 THEN
    UPDATE public.notifications
    SET is_read = true,
        read_at = COALESCE(read_at, now())
    WHERE recipient_user_id = v_actor
      AND is_read = false;
  ELSE
    UPDATE public.notifications
    SET is_read = true,
        read_at = COALESCE(read_at, now())
    WHERE recipient_user_id = v_actor
      AND id = ANY(p_notification_ids)
      AND is_read = false;
  END IF;

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;
  RETURN v_updated_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notifications_read(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notifications_read(UUID[]) TO authenticated;

-- Internal helper to fan out in-app leave notifications to active Super Admin and Admin (HR) users
CREATE OR REPLACE FUNCTION public.notify_leave_admins(
  p_kind TEXT,
  p_title TEXT,
  p_body TEXT,
  p_leave_request_id UUID,
  p_actor_employee_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.notifications (
    recipient_user_id,
    kind,
    title,
    body,
    leave_request_id,
    actor_employee_id
  )
  SELECT DISTINCT
    ur.user_id,
    p_kind,
    left(trim(p_title), 160),
    left(trim(p_body), 600),
    p_leave_request_id,
    p_actor_employee_id
  FROM public.user_roles ur
  LEFT JOIN public.employees e ON e.profile_id = ur.user_id
  WHERE ur.role IN ('super_admin', 'admin')
    AND (e.id IS NULL OR e.account_status = 'active');
END;
$$;

REVOKE ALL ON FUNCTION public.notify_leave_admins(TEXT, TEXT, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Authoritative Balance RPC (respects `leave_request_days.is_lop`)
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
    IF v_emp.id IS NOT NULL AND NOT v_is_service AND NOT v_is_admin AND v_emp.profile_id <> v_actor THEN
      RAISE EXCEPTION 'Employees can only read their own leave balance.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee record not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Resolve active policy as of today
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

  -- Current-year LOP days (both split LOP days and non-balance-counting types like Loss of Pay)
  SELECT COALESCE(SUM(
    CASE
      WHEN COALESCE(lt.counts_toward_balance, true) = false THEN lrd.portion
      WHEN COALESCE(lrd.is_lop, false) = true THEN lrd.portion
      ELSE 0
    END
  ), 0)
  INTO v_lop_used
  FROM public.leave_requests lr
  JOIN public.leave_types lt ON lt.id = lr.leave_type_id
  JOIN public.leave_request_days lrd ON lrd.leave_request_id = lr.id
  WHERE lr.employee_id = v_emp.id
    AND lr.status = 'approved'
    AND EXTRACT(YEAR FROM lrd.leave_date)::INT = v_cur_year;

  IF v_is_trainee_policy THEN
    -- Paid days only (`is_lop = false`) falling in the current IST calendar year.
    -- Existing rows all have `is_lop = false`, preserving prior `used` and `available`.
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
                SELECT SUM(lrd.portion)
                FROM public.leave_request_days lrd
                WHERE lrd.leave_request_id = lr.id
                  AND COALESCE(lrd.is_lop, false) = false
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

  -- Non-trainee policy: ledger + open-month accrual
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
              SELECT SUM(lrd.portion)
              FROM public.leave_request_days lrd
              WHERE lrd.leave_request_id = lr.id
                AND COALESCE(lrd.is_lop, false) = false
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
-- 4. Instant Apply Leave RPC (status='approved', LOP split, debit ledger, notify)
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
  -- Adjust ALLOW_BACKDATE_DAYS later if past-date employee applications are ever enabled.
  ALLOW_BACKDATE_DAYS CONSTANT INT := 0;
  v_today DATE := public.ist_today();
  v_min_employee_date DATE := v_today - ALLOW_BACKDATE_DAYS;
  v_emp public.employees%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_leave_type public.leave_types%ROWTYPE;
  v_settings public.office_settings%ROWTYPE;
  v_is_admin BOOLEAN := public.is_admin();
  v_end DATE;
  v_dates DATE[] := '{}';
  v_cur DATE;
  v_total NUMERIC(4,2) := 0;
  v_conflict DATE;
  v_req public.leave_requests;
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_bal JSONB;
  v_avail NUMERIC(6,2) := 0;
  v_remaining NUMERIC(6,2) := 0;
  v_day_portion NUMERIC(3,2);
  v_day_is_lop BOOLEAN;
  v_paid_days NUMERIC(4,2) := 0;
  v_lop_days NUMERIC(4,2) := 0;
  v_month TEXT;
  v_emp_name TEXT;
  v_type_label TEXT;
  v_dates_label TEXT;
BEGIN
  IF p_target_employee_id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Employees cannot submit leave on behalf of another employee.';
    END IF;
    SELECT * INTO v_emp FROM public.employees WHERE id = p_target_employee_id FOR UPDATE;
  ELSE
    SELECT * INTO v_emp FROM public.employees WHERE profile_id = auth.uid() AND account_status = 'active' FOR UPDATE;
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

  IF p_duration_mode = 'half_day' AND NOT v_leave_type.allow_half_day THEN
    RAISE EXCEPTION 'Half-day leave is not enabled for this leave type.';
  END IF;

  v_end := CASE WHEN p_duration_mode = 'multiple_days' THEN COALESCE(p_end_date, p_start_date) ELSE p_start_date END;
  IF v_end < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after the start date.';
  END IF;

  IF (v_end - p_start_date + 1) > 31 THEN
    RAISE EXCEPTION 'One leave request can cover at most 31 calendar days (27 working days).';
  END IF;

  IF v_settings.last_closed_month <> '' AND to_char(p_start_date, 'YYYY-MM') <= v_settings.last_closed_month THEN
    RAISE EXCEPTION 'Month % is closed.', to_char(p_start_date, 'YYYY-MM');
  END IF;

  -- Exclude Sundays and active approved holidays (no sandwich Sunday rule).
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

  v_day_portion := CASE WHEN p_duration_mode = 'half_day' THEN 0.5 ELSE 1.0 END;
  v_total := CASE
    WHEN p_duration_mode = 'half_day' THEN 0.5
    ELSE array_length(v_dates, 1)::NUMERIC(4,2)
  END;

  -- Reject duplicate or overlapping leave dates.
  SELECT d.leave_date INTO v_conflict
  FROM public.leave_request_days d
  WHERE d.employee_id = v_emp.id
    AND d.leave_date = ANY(v_dates)
  ORDER BY d.leave_date
  LIMIT 1;

  IF v_conflict IS NOT NULL THEN
    RAISE EXCEPTION 'Leave is already recorded on %.', to_char(v_conflict, 'Mon DD, YYYY');
  END IF;

  -- Compute available balance under the FOR UPDATE employee lock so concurrent submits cannot overspend.
  IF COALESCE(v_leave_type.counts_toward_balance, true) THEN
    v_bal := public.get_employee_leave_balance(v_emp.id);
    v_avail := GREATEST(0, COALESCE((v_bal->>'available')::NUMERIC, 0));
  ELSE
    v_avail := 0;
  END IF;
  v_remaining := v_avail;

  -- Insert request directly with status = 'approved' (UI labels it "Applied").
  INSERT INTO public.leave_requests (
    employee_id, leave_type_id, start_date, end_date,
    duration_mode, session, total_days, reason, status,
    reviewed_by, reviewed_at, created_by
  ) VALUES (
    v_emp.id, p_leave_type_id, v_dates[1], v_dates[array_length(v_dates, 1)],
    p_duration_mode, p_session, v_total, v_reason, 'approved',
    auth.uid(), now(), auth.uid()
  )
  RETURNING * INTO v_req;

  -- Allocate days chronologically: paid first (`is_lop = false`), overflow becomes LOP (`is_lop = true`).
  FOREACH v_cur IN ARRAY v_dates LOOP
    IF COALESCE(v_leave_type.counts_toward_balance, true) AND v_remaining >= v_day_portion THEN
      v_day_is_lop := false;
      v_remaining := v_remaining - v_day_portion;
      v_paid_days := v_paid_days + v_day_portion;
    ELSE
      v_day_is_lop := true;
      v_lop_days := v_lop_days + v_day_portion;
    END IF;

    INSERT INTO public.leave_request_days (leave_request_id, employee_id, leave_date, portion, is_lop)
    VALUES (v_req.id, v_emp.id, v_cur, v_day_portion, v_day_is_lop);
  END LOOP;

  UPDATE public.leave_requests
  SET paid_days = v_paid_days,
      lop_days = v_lop_days
  WHERE id = v_req.id
  RETURNING * INTO v_req;

  -- Debit only non-LOP paid days from leave_transactions at submit time.
  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF COALESCE(v_leave_type.counts_toward_balance, true) AND v_paid_days > 0 THEN
    INSERT INTO public.leave_transactions (
      employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
    ) VALUES (
      v_emp.id, v_month, 'leave_used', -v_paid_days, v_req.id,
      'Applied leave', v_req.id::TEXT || '_used', auth.uid()
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    PERFORM public.recompute_employee_balance(v_emp.id);
  END IF;

  -- In-app notification for Super Admin & HR/Admin.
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

  -- Audit log records action and IDs/counts only (no full reason text or personal text).
  INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)
  VALUES (
    'leave.submit',
    auth.uid(),
    v_emp.id,
    jsonb_build_object(
      'leaveRequestId', v_req.id,
      'leaveTypeId', v_req.leave_type_id,
      'totalDays', v_total,
      'paidDays', v_paid_days,
      'lopDays', v_lop_days,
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
-- 5. Employee Self-Cancel Leave RPC (reason required 3..200 chars, own & upcoming)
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

  -- Lock employee row first (matches submit_leave_request lock order to prevent deadlocks).
  SELECT * INTO v_emp
  FROM public.employees
  WHERE profile_id = auth.uid()
    AND account_status = 'active'
  FOR UPDATE;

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
    RAISE EXCEPTION 'Past or already started leave cannot be cancelled.';
  END IF;

  IF char_length(v_reason) < 3 OR char_length(v_reason) > 200 THEN
    RAISE EXCEPTION 'Cancellation reason must be between 3 and 200 characters.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';
  v_month := to_char(v_req.start_date, 'YYYY-MM');
  IF v_settings.last_closed_month <> '' AND v_month <= v_settings.last_closed_month THEN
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

  UPDATE public.leave_requests
  SET status = 'cancelled',
      cancel_reason = v_reason,
      cancelled_at = now(),
      cancelled_by = auth.uid(),
      paid_days = COALESCE(paid_days, v_paid_days),
      lop_days = COALESCE(lop_days, v_lop_days)
  WHERE id = v_req.id
  RETURNING * INTO v_updated;

  -- Remove locked date rows so calendar clears and dates become re-applicable.
  DELETE FROM public.leave_request_days WHERE leave_request_id = v_req.id;

  -- Refund non-LOP paid days only.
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

  -- Audit log records action and IDs/counts only (never store full cancellation reason in audit log).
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

NOTIFY pgrst, 'reload schema';
