-- ===========================================================================
-- TeamAttend: Rollback patch for 202612210006 (Step 3 -> Step 2 / 0005)
-- 1. Verifies backups_20261221.pre_step3_function_defs readiness (columns + all 8 fns).
-- 2. BEFORE dropping anything, reverses every active holiday_sandwich and late_penalty
--    derived row (plus any attendance-only sunday_sandwich with no leave request),
--    refunds paid_portion via key 'derived_' || id || '_reversal', marks reversed,
--    clears source_attendance_ids on surviving rows, and recomputes balances.
-- 3. Drops Step 3 triggers, Step 3-only functions, and Step 3 cutover columns.
-- 4. Restores pre-Step-3 function definitions and ACLs from
--    backups_20261221.pre_step3_function_defs.
-- ===========================================================================

BEGIN;

DO $$
DECLARE
  v_missing_cols TEXT[];
  v_missing TEXT[];
BEGIN
  IF to_regclass('backups_20261221.pre_step3_function_defs') IS NULL THEN
    RAISE EXCEPTION 'Backup table backups_20261221.pre_step3_function_defs does not exist; aborting rollback.';
  END IF;

  SELECT array_agg(req_col)
  INTO v_missing_cols
  FROM unnest(ARRAY['oid', 'proname', 'args', 'definition', 'backed_up_at']) AS req_col
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'backups_20261221'
      AND c.table_name = 'pre_step3_function_defs'
      AND c.column_name = req_col
  );

  IF COALESCE(array_length(v_missing_cols, 1), 0) > 0 THEN
    RAISE EXCEPTION 'backups_20261221.pre_step3_function_defs is missing required column(s): %; aborting rollback.',
      array_to_string(v_missing_cols, ', ');
  END IF;

  SELECT array_agg(req_name)
  INTO v_missing
  FROM unnest(ARRAY[
    '_lock_employee_policy_scope',
    '_plan_leave_and_sandwich',
    '_sync_sunday_sandwiches_for_employee',
    'submit_leave_request',
    'cancel_leave_request',
    'clock_out',
    'correct_attendance',
    'close_month'
  ]) AS req_name
  WHERE NOT EXISTS (
    SELECT 1
    FROM backups_20261221.pre_step3_function_defs b
    WHERE b.proname = req_name
      AND b.definition IS NOT NULL
      AND b.definition <> ''
  );

  IF COALESCE(array_length(v_missing, 1), 0) > 0 THEN
    RAISE EXCEPTION 'backups_20261221.pre_step3_function_defs is missing required backup(s): %; aborting rollback.',
      array_to_string(v_missing, ', ');
  END IF;
END $$;

-- Reverse every active Step 3 derived row (holiday_sandwich, late_penalty, and
-- attendance-only sunday_sandwich with no leave request) BEFORE dropping functions/triggers.
DO $$
DECLARE
  v_emp_id UUID;
  v_row public.derived_leave_days%ROWTYPE;
  v_req_ref UUID;
BEGIN
  FOR v_emp_id IN
    SELECT DISTINCT d.employee_id
    FROM public.derived_leave_days d
    WHERE d.status = 'active'
      AND (
        d.charge_kind IN ('holiday_sandwich', 'late_penalty')
        OR COALESCE(array_length(d.source_attendance_ids, 1), 0) > 0
      )
    ORDER BY d.employee_id ASC
  LOOP
    PERFORM 1 FROM public.employees WHERE id = v_emp_id FOR UPDATE;
    PERFORM pg_advisory_xact_lock(hashtext('teamattend_emp_policy:' || v_emp_id::TEXT));

    FOR v_row IN
      SELECT d.*
      FROM public.derived_leave_days d
      WHERE d.employee_id = v_emp_id
        AND d.status = 'active'
        AND (
          d.charge_kind IN ('holiday_sandwich', 'late_penalty')
          OR (
            d.charge_kind = 'sunday_sandwich'
            AND COALESCE(array_length(d.source_request_ids, 1), 0) = 0
            AND COALESCE(array_length(d.source_attendance_ids, 1), 0) > 0
          )
        )
      ORDER BY d.charge_date ASC, d.id ASC
      FOR UPDATE
    LOOP
      UPDATE public.derived_leave_days
      SET status = 'reversed',
          reversed_at = now(),
          reversed_reason = 'Step 3 (0006) rollback reversal',
          updated_at = now()
      WHERE id = v_row.id;

      IF COALESCE(v_row.paid_portion, 0) > 0 THEN
        v_req_ref := NULL;
        IF COALESCE(array_length(v_row.source_request_ids, 1), 0) >= 1 THEN
          SELECT lr.id INTO v_req_ref
          FROM public.leave_requests lr
          WHERE lr.id = v_row.source_request_ids[1];
        END IF;

        INSERT INTO public.leave_transactions (
          employee_id, month_key, tx_type, amount, leave_request_id, reason, idempotency_key, created_by
        ) VALUES (
          v_emp_id,
          v_row.month_key,
          'reversal',
          v_row.paid_portion,
          v_req_ref,
          CASE v_row.charge_kind
            WHEN 'holiday_sandwich' THEN 'Holiday sandwich rollback reversal'
            WHEN 'late_penalty' THEN 'Late penalty rollback reversal'
            ELSE 'Late-triggered Sunday sandwich rollback reversal'
          END,
          'derived_' || v_row.id::TEXT || '_reversal',
          auth.uid()
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;

      INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)
      VALUES (
        'leave.derived_reverse',
        auth.uid(),
        v_emp_id,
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
          'refundedPaidPortion', v_row.paid_portion,
          'reason', 'Step 3 (0006) rollback reversal'
        )
      );
    END LOOP;

    -- Remove any late attendance links from surviving leave-triggered Sunday rows
    UPDATE public.derived_leave_days
    SET source_attendance_ids = '{}',
        updated_at = now()
    WHERE employee_id = v_emp_id
      AND status = 'active'
      AND COALESCE(array_length(source_attendance_ids, 1), 0) > 0;

    PERFORM public.recompute_employee_balance(v_emp_id);
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_ins ON public.attendance;
DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_upd ON public.attendance;
DROP TRIGGER IF EXISTS trg_attendance_policy_recompute_del ON public.attendance;
DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_upd ON public.leave_requests;
DROP TRIGGER IF EXISTS trg_leave_requests_policy_recompute_del ON public.leave_requests;
DROP TRIGGER IF EXISTS trg_holidays_policy_recompute ON public.holidays;

DROP FUNCTION IF EXISTS public._trg_attendance_policy_recompute_stmt();
DROP FUNCTION IF EXISTS public._trg_leave_requests_policy_recompute_stmt();
DROP FUNCTION IF EXISTS public._trg_holidays_policy_recompute();
DROP FUNCTION IF EXISTS public._sync_late_penalties_for_employee(UUID, TEXT);
DROP FUNCTION IF EXISTS public._sync_derived_sandwiches_for_employee(UUID, TEXT);
DROP FUNCTION IF EXISTS public._compute_non_working_chain(DATE[], public.leave_duration_mode, public.leave_session, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public._is_non_working_policy_day(DATE);

ALTER TABLE public.leave_policy_engine_state DROP COLUMN IF EXISTS holiday_sandwich_cutover_at;
ALTER TABLE public.leave_policy_engine_state DROP COLUMN IF EXISTS late_penalty_cutover_at;

DO $$
DECLARE
  v_rec RECORD;
BEGIN
  -- Execute backed-up CREATE OR REPLACE FUNCTION definitions in dependency order
  -- (skips legacy trigger helpers so a 0004+0005 production state stays trigger-free).
  FOR v_rec IN
    SELECT latest.proname, latest.args, latest.definition
    FROM (
      SELECT DISTINCT ON (b.proname, b.args)
        b.oid,
        b.proname,
        b.args,
        b.definition,
        b.backed_up_at
      FROM backups_20261221.pre_step3_function_defs b
      WHERE b.proname IN (
        '_lock_employee_policy_scope',
        '_sync_sunday_sandwiches_for_employee',
        '_plan_leave_and_sandwich',
        'submit_leave_request',
        'cancel_leave_request',
        'clock_out',
        'correct_attendance',
        'close_month'
      )
      ORDER BY
        b.proname,
        b.args,
        b.backed_up_at DESC NULLS LAST,
        b.oid DESC
    ) latest
    ORDER BY
      CASE latest.proname
        WHEN '_lock_employee_policy_scope' THEN 1
        WHEN '_sync_sunday_sandwiches_for_employee' THEN 2
        WHEN '_plan_leave_and_sandwich' THEN 3
        WHEN 'submit_leave_request' THEN 4
        WHEN 'cancel_leave_request' THEN 5
        WHEN 'clock_out' THEN 6
        WHEN 'correct_attendance' THEN 7
        WHEN 'close_month' THEN 8
        ELSE 9
      END ASC,
      latest.oid ASC
  LOOP
    EXECUTE v_rec.definition;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public._lock_employee_policy_scope(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._sync_sunday_sandwiches_for_employee(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._plan_leave_and_sandwich(
  UUID, UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, BOOLEAN
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.submit_leave_request(
  UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, TEXT, UUID, BOOLEAN
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_leave_request(
  UUID, DATE, DATE, public.leave_duration_mode, public.leave_session, TEXT, UUID, BOOLEAN
) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_leave_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_leave_request(UUID, TEXT) TO authenticated;

DO $$
DECLARE
  v_sig REGPROCEDURE;
BEGIN
  FOR v_sig IN
    SELECT p.oid::REGPROCEDURE
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'clock_out'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_attendance(UUID, DATE, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.close_month(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_month(TEXT) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
