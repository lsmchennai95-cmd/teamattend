-- ===========================================================================
-- TeamAttend: 0012a_restore_check_out_source_chk.sql
-- Standalone repair to restore public.attendance_check_out_source_chk
-- (originally defined in 202612160001_auto_checkout_and_themes.sql:58).
--
-- NOT part of 0012. Safe to re-run (idempotent).
-- Adds the constraint with NOT VALID first to avoid holding a long table lock,
-- then validates existing rows separately. Does not touch any other object.
-- ===========================================================================

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.attendance'::regclass
      AND conname = 'attendance_check_out_source_chk'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_check_out_source_chk
      CHECK (check_out_source IN ('manual', 'auto', 'admin'))
      NOT VALID;

    ALTER TABLE public.attendance
      VALIDATE CONSTRAINT attendance_check_out_source_chk;
  END IF;
END $$;

COMMIT;
