-- Rollback: 0008_profile_photo_rollback.sql
-- Reverts 0008_profile_photo.sql policies and RPC functions.
-- DO NOT RUN AUTOMATICALLY — review before executing.

BEGIN;

-- 1. Drop storage.objects RLS policies
DROP POLICY IF EXISTS profile_photos_select_own ON storage.objects;
DROP POLICY IF EXISTS profile_photos_insert_own ON storage.objects;
DROP POLICY IF EXISTS profile_photos_update_own ON storage.objects;
DROP POLICY IF EXISTS profile_photos_delete_own ON storage.objects;

-- 2. Drop avatar metadata RPC functions
DROP FUNCTION IF EXISTS public.set_my_avatar();
DROP FUNCTION IF EXISTS public.clear_my_avatar();

-- 3. Column rollback (OPTIONAL — kept commented out so historical timestamps are preserved).
--    Uncomment ONLY if you want to permanently remove public.employees.avatar_updated_at:
-- ALTER TABLE public.employees DROP COLUMN IF EXISTS avatar_updated_at;

-- 4. Bucket note:
--    The private bucket 'profile-photos' is intentionally LEFT IN PLACE because
--    PostgreSQL blocks deleting a non-empty storage bucket.
--    If you want to remove it later:
--      a) Empty all objects using the Supabase Dashboard (Storage -> profile-photos -> Empty bucket)
--         or via the Storage API (`supabase.storage.emptyBucket('profile-photos')` with an admin key
--         outside the browser). Do NOT run `DELETE FROM storage.objects` directly.
--      b) Then delete the empty bucket from the Supabase Dashboard or via `deleteBucket('profile-photos')`.

COMMIT;
