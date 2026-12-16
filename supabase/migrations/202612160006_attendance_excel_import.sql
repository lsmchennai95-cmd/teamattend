-- TeamAttend: Historical Attendance Excel Import (Super Admin Only)
-- Additive, idempotent migration. Apply via Supabase SQL Editor or `supabase db push`.
-- Reuses `public.attendance`, `public.compute_attendance_metrics()`, `public.is_holiday_date()`,
-- `public.leave_request_days`, and `public.audit_logs`. Never alters live rows silently.

-- ---------------------------------------------------------------------------
-- 1. Import Batches Ledger Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name TEXT NOT NULL CHECK (char_length(trim(file_name)) BETWEEN 1 AND 255),
  row_counts JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'undone')),
  undone_at TIMESTAMPTZ,
  undone_by UUID REFERENCES public.profiles(id)
);

ALTER TABLE public.attendance_import_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS attendance_import_batches_select ON public.attendance_import_batches;
DROP POLICY IF EXISTS attendance_import_batches_insert ON public.attendance_import_batches;
DROP POLICY IF EXISTS attendance_import_batches_update ON public.attendance_import_batches;
DROP POLICY IF EXISTS attendance_import_batches_delete ON public.attendance_import_batches;

CREATE POLICY attendance_import_batches_select ON public.attendance_import_batches
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

CREATE POLICY attendance_import_batches_insert ON public.attendance_import_batches
  FOR INSERT TO authenticated
  WITH CHECK (false);

CREATE POLICY attendance_import_batches_update ON public.attendance_import_batches
  FOR UPDATE TO authenticated
  USING (false);

CREATE POLICY attendance_import_batches_delete ON public.attendance_import_batches
  FOR DELETE TO authenticated
  USING (false);

GRANT SELECT ON public.attendance_import_batches TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Extend `public.attendance` for Import Lineage & Explicit Absent Support
-- ---------------------------------------------------------------------------
ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'live',
  ADD COLUMN IF NOT EXISTS check_in_source TEXT NOT NULL DEFAULT 'live',
  ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES public.attendance_import_batches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS imported_by UUID REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS import_source_file TEXT,
  ADD COLUMN IF NOT EXISTS import_row INT;

-- Allow NULL clock_in_at strictly when status = 'Absent' so imported explicit Absent days remain valid.
ALTER TABLE public.attendance ALTER COLUMN clock_in_at DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'attendance_source_chk'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_source_chk
      CHECK (source IN ('live', 'manual', 'excel_import'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'attendance_check_in_source_chk'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_check_in_source_chk
      CHECK (check_in_source IN ('live', 'manual', 'excel_import', 'admin'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'attendance_clock_in_required_for_worked_chk'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_clock_in_required_for_worked_chk
      CHECK (clock_in_at IS NOT NULL OR status = 'Absent');
  END IF;
END $$;

-- Update existing clock-out constraint so NULL clock_in_at with NULL clock_out_at is permitted for Absent rows.
ALTER TABLE public.attendance DROP CONSTRAINT IF EXISTS attendance_check;
ALTER TABLE public.attendance
  ADD CONSTRAINT attendance_check
  CHECK (clock_out_at IS NULL OR (clock_in_at IS NOT NULL AND clock_out_at >= clock_in_at));

CREATE INDEX IF NOT EXISTS idx_attendance_import_batch
  ON public.attendance (import_batch_id)
  WHERE import_batch_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Batch Lifecycle RPCs (Create / Finalize / Undo) - Super Admin Only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_attendance_import_batch(
  p_file_name TEXT,
  p_row_counts JSONB DEFAULT '{}'::JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := trim(COALESCE(p_file_name, ''));
  v_id UUID;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can import historical attendance.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 255 THEN
    RAISE EXCEPTION 'Import file name must be 1–255 characters.';
  END IF;

  INSERT INTO public.attendance_import_batches (file_name, row_counts, created_by, status)
  VALUES (v_name, COALESCE(p_row_counts, '{}'::JSONB), auth.uid(), 'completed')
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_attendance_import_batch(
  p_batch_id UUID,
  p_row_counts JSONB
)
RETURNS public.attendance_import_batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_batch public.attendance_import_batches;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can import historical attendance.';
  END IF;

  UPDATE public.attendance_import_batches
  SET row_counts = COALESCE(p_row_counts, '{}'::JSONB)
  WHERE id = p_batch_id
  RETURNING * INTO v_batch;

  IF v_batch.id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found.';
  END IF;

  INSERT INTO public.audit_logs (action, actor_user_id, after_data, reason)
  VALUES (
    'attendance.excel_import',
    auth.uid(),
    jsonb_build_object(
      'batchId', v_batch.id,
      'rowCounts', v_batch.row_counts
    ),
    'Historical attendance Excel/CSV import completed'
  );

  RETURN v_batch;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Authoritative Server-Side Validation & Batch Import RPC
-- Handles p_dry_run = true (no DB writes) and p_dry_run = false (transactional inserts).
-- ---------------------------------------------------------------------------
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

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_batch)
  LOOP
    v_row_num := COALESCE((v_item->>'rowNum')::INT, 0);
    v_emp_id := NULL;
    v_date := NULL;
    v_in_ts := NULL;
    v_out_ts := NULL;
    v_raw_status := lower(trim(COALESCE(v_item->>'fileStatus', '')));
    v_warn := NULL;

    -- 1. Resolve employee ID cleanly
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

    -- 2. Validate date (past or today in IST)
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

    -- 3. Dedupe within this batch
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

    -- 4. Duplicate check against existing attendance table (never overwrite)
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

    -- 5. Check approved leave conflict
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

    -- 6. Explicit file Leave rows belong in Leave workflow, not attendance
    IF v_raw_status IN ('leave', 'on leave') THEN
      v_results := v_results || jsonb_build_object(
        'rowNum', v_row_num,
        'classification', 'invalid',
        'reason', 'Leave days must be submitted or reviewed through Leave Management.'
      );
      CONTINUE;
    END IF;

    -- 7. Holiday / Sunday / configured weekly off check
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

    -- 8. Parse and validate clock-in & clock-out timestamps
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

    -- Reuse existing attendance metrics computation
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

-- ---------------------------------------------------------------------------
-- 5. Undo Batch RPC - Removes Unedited Imported Rows Safely
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.undo_attendance_import_batch(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_batch public.attendance_import_batches;
  v_settings public.office_settings%ROWTYPE;
  v_deleted INT := 0;
  v_kept INT := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can undo an attendance import batch.';
  END IF;

  SELECT * INTO v_batch
  FROM public.attendance_import_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF v_batch.id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found.';
  END IF;

  IF v_batch.status = 'undone' THEN
    RAISE EXCEPTION 'This import batch has already been undone.';
  END IF;

  SELECT * INTO v_settings FROM public.office_settings WHERE id = 'active';

  -- Delete ONLY rows belonging to this batch that were not subsequently edited/corrected or closed.
  WITH candidates AS (
    SELECT a.id,
      (
        (a.imported_at IS NOT NULL AND a.updated_at > (a.imported_at + INTERVAL '2 seconds'))
        OR EXISTS (SELECT 1 FROM public.attendance_corrections ac WHERE ac.attendance_id = a.id)
        OR (
          COALESCE(v_settings.last_closed_month, '') <> ''
          AND to_char(a.attendance_date, 'YYYY-MM') <= v_settings.last_closed_month
        )
      ) AS is_protected
    FROM public.attendance a
    WHERE a.import_batch_id = p_batch_id
  ),
  deleted AS (
    DELETE FROM public.attendance a
    USING candidates c
    WHERE a.id = c.id
      AND NOT c.is_protected
    RETURNING a.id
  )
  SELECT
    (SELECT COUNT(*)::INT FROM deleted),
    (SELECT COUNT(*)::INT FROM candidates WHERE is_protected)
  INTO v_deleted, v_kept;

  UPDATE public.attendance_import_batches
  SET status = 'undone',
      undone_at = now(),
      undone_by = auth.uid()
  WHERE id = p_batch_id;

  INSERT INTO public.audit_logs (action, actor_user_id, after_data, reason)
  VALUES (
    'attendance.excel_import_undo',
    auth.uid(),
    jsonb_build_object('batchId', p_batch_id, 'deletedCount', v_deleted, 'keptCount', v_kept),
    'Super Admin undid Excel attendance import batch'
  );

  RETURN jsonb_build_object(
    'batchId', p_batch_id,
    'deletedCount', v_deleted,
    'keptCount', v_kept
  );
END;
$$;

-- Hardened EXECUTE grants and schema reload
REVOKE ALL ON FUNCTION public.start_attendance_import_batch(TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_attendance_import_batch(TEXT, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.finish_attendance_import_batch(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finish_attendance_import_batch(UUID, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.import_historical_attendance(JSONB, BOOLEAN, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_historical_attendance(JSONB, BOOLEAN, UUID, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.undo_attendance_import_batch(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.undo_attendance_import_batch(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
