-- ===========================================================================
-- TeamAttend: Rollback patch for 202612210006 (Step 3 -> Step 2 / 0005)
-- Drops Step 3 triggers, Step 3-only functions, and Step 3 cutover columns,
-- then restores pre-Step-3 function definitions and ACLs from
-- backups_20261221.pre_step3_function_defs.
-- ===========================================================================

BEGIN;

DO $$
DECLARE
  v_missing TEXT[];
BEGIN
  IF to_regclass('backups_20261221.pre_step3_function_defs') IS NULL THEN
    RAISE EXCEPTION 'Backup table backups_20261221.pre_step3_function_defs does not exist; aborting rollback.';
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
