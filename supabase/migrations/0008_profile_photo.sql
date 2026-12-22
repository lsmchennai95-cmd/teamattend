-- Migration: 0008_profile_photo.sql
-- Purpose: Private employee profile photo bucket, avatar_updated_at column,
--          per-user storage.objects RLS policies, and avatar metadata RPCs.
-- DO NOT RUN AUTOMATICALLY — review and back up before applying.
-- Verified employee table: public.employees (auth link column: profile_id -> public.profiles.id = auth.uid()).
-- Verified audit table:    public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data).

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Private storage bucket: profile-photos (1 MB max; WebP & JPEG only)
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'profile-photos',
  'profile-photos',
  false,
  1048576,
  ARRAY['image/webp', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 2. Nullable avatar timestamp on public.employees
-- ---------------------------------------------------------------------------
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- 3. storage.objects RLS policies (authenticated role, own folder only)
--    Expected object path: <auth.uid()>/avatar.webp
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS profile_photos_select_own ON storage.objects;
CREATE POLICY profile_photos_select_own
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'profile-photos'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS profile_photos_insert_own ON storage.objects;
CREATE POLICY profile_photos_insert_own
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'profile-photos'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS profile_photos_update_own ON storage.objects;
CREATE POLICY profile_photos_update_own
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'profile-photos'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  )
  WITH CHECK (
    bucket_id = 'profile-photos'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS profile_photos_delete_own ON storage.objects;
CREATE POLICY profile_photos_delete_own
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'profile-photos'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

-- ---------------------------------------------------------------------------
-- 4. RPC: set_my_avatar()
--    Updates ONLY the caller's own public.employees row and logs to audit_logs
--    without recording any file name, path, or signed URL.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_my_avatar()
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_emp public.employees%ROWTYPE;
  v_before_ts TIMESTAMPTZ;
  v_now TIMESTAMPTZ := now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_emp
    FROM public.employees
   WHERE profile_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found for caller.' USING ERRCODE = 'P0002';
  END IF;

  v_before_ts := v_emp.avatar_updated_at;

  UPDATE public.employees
     SET avatar_updated_at = v_now,
         updated_by = v_uid
   WHERE id = v_emp.id;

  INSERT INTO public.audit_logs (
    action,
    actor_user_id,
    target_employee_id,
    before_data,
    after_data
  )
  VALUES (
    'employee.avatar_updated',
    v_uid,
    v_emp.id,
    jsonb_build_object('has_avatar', v_before_ts IS NOT NULL, 'avatar_updated_at', v_before_ts),
    jsonb_build_object('has_avatar', true, 'avatar_updated_at', v_now)
  );

  RETURN v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.set_my_avatar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_my_avatar() TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. RPC: clear_my_avatar()
--    Clears ONLY the caller's own public.employees.avatar_updated_at and logs
--    to audit_logs without recording any file name, path, or signed URL.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clear_my_avatar()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_emp public.employees%ROWTYPE;
  v_before_ts TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_emp
    FROM public.employees
   WHERE profile_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found for caller.' USING ERRCODE = 'P0002';
  END IF;

  v_before_ts := v_emp.avatar_updated_at;

  UPDATE public.employees
     SET avatar_updated_at = NULL,
         updated_by = v_uid
   WHERE id = v_emp.id;

  INSERT INTO public.audit_logs (
    action,
    actor_user_id,
    target_employee_id,
    before_data,
    after_data
  )
  VALUES (
    'employee.avatar_removed',
    v_uid,
    v_emp.id,
    jsonb_build_object('has_avatar', v_before_ts IS NOT NULL, 'avatar_updated_at', v_before_ts),
    jsonb_build_object('has_avatar', false, 'avatar_updated_at', NULL)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.clear_my_avatar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_my_avatar() TO authenticated;

COMMIT;
