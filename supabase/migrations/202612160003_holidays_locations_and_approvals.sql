-- TeamAttend: Holidays Governance, Categories, Approval Workflow & Office Locations
-- Additive, idempotent migration. Apply via Supabase SQL Editor or `supabase db push`.
-- Reuses existing `public.holidays` table and extends it for national/state/religious/optional/company
-- holidays, Tamil Nadu govt CSV import review (`pending -> approved/rejected`), and office locations.

-- ---------------------------------------------------------------------------
-- 1. Office Locations (configured by Super Admin)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.office_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE CHECK (char_length(trim(code)) BETWEEN 1 AND 40),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
  state TEXT NOT NULL DEFAULT 'Tamil Nadu' CHECK (char_length(trim(state)) BETWEEN 1 AND 80),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.profiles(id),
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_office_locations_updated_at'
  ) THEN
    CREATE TRIGGER trg_office_locations_updated_at
      BEFORE UPDATE ON public.office_locations
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

INSERT INTO public.office_locations (code, name, state, is_active)
VALUES ('CHN-HQ', 'Chennai HQ', 'Tamil Nadu', true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS location_id UUID REFERENCES public.office_locations(id);

-- ---------------------------------------------------------------------------
-- 2. Extend existing `public.holidays` table
-- ---------------------------------------------------------------------------
ALTER TABLE public.holidays
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'company',
  ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT 'Tamil Nadu',
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS source_notification TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS year INT,
  ADD COLUMN IF NOT EXISTS is_optional BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS applicable_locations TEXT[] NOT NULL DEFAULT '{}';

UPDATE public.holidays
SET
  year = COALESCE(year, EXTRACT(YEAR FROM holiday_date)::INT),
  category = CASE
    WHEN lower(COALESCE(holiday_type, '')) = 'company' THEN 'company'
    WHEN lower(COALESCE(holiday_type, '')) = 'optional' THEN 'optional'
    WHEN category IN ('national', 'state', 'religious', 'optional', 'company') THEN category
    ELSE 'state'
  END,
  approval_status = COALESCE(NULLIF(approval_status, ''), 'approved')
WHERE year IS NULL
   OR category NOT IN ('national', 'state', 'religious', 'optional', 'company')
   OR approval_status IS NULL;

ALTER TABLE public.holidays
  ALTER COLUMN year SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'holidays_category_chk'
  ) THEN
    ALTER TABLE public.holidays
      ADD CONSTRAINT holidays_category_chk
      CHECK (category IN ('national', 'state', 'religious', 'optional', 'company'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'holidays_approval_status_chk'
  ) THEN
    ALTER TABLE public.holidays
      ADD CONSTRAINT holidays_approval_status_chk
      CHECK (approval_status IN ('pending', 'approved', 'rejected'));
  END IF;
END $$;

-- Replace single-date unique constraint with composite uniqueness (holiday_date, name, state)
ALTER TABLE public.holidays DROP CONSTRAINT IF EXISTS holidays_holiday_date_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'holidays_date_name_state_key'
  ) THEN
    ALTER TABLE public.holidays
      ADD CONSTRAINT holidays_date_name_state_key UNIQUE (holiday_date, name, state);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sync_holiday_year()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.year := EXTRACT(YEAR FROM NEW.holiday_date)::INT;
  NEW.state := COALESCE(NULLIF(trim(NEW.state), ''), 'Tamil Nadu');
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_holidays_sync_year'
  ) THEN
    CREATE TRIGGER trg_holidays_sync_year
      BEFORE INSERT OR UPDATE OF holiday_date, state ON public.holidays
      FOR EACH ROW EXECUTE FUNCTION public.sync_holiday_year();
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_holidays_date ON public.holidays(holiday_date);
CREATE INDEX IF NOT EXISTS idx_holidays_year ON public.holidays(year);
CREATE INDEX IF NOT EXISTS idx_holidays_state ON public.holidays(state);
CREATE INDEX IF NOT EXISTS idx_holidays_approval_status ON public.holidays(approval_status);
CREATE INDEX IF NOT EXISTS idx_holidays_active_approved ON public.holidays(holiday_date, approval_status, is_active);

-- ---------------------------------------------------------------------------
-- 3. Update `is_holiday_date()` to require approved + active + non-optional
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_holiday_date(p_date DATE)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.holidays h
    WHERE h.holiday_date = p_date
      AND h.is_active = true
      AND h.approval_status = 'approved'
      AND h.is_optional = false
  );
$$;

-- ---------------------------------------------------------------------------
-- 4. RLS Policies & GRANTs
-- ---------------------------------------------------------------------------
ALTER TABLE public.office_locations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS office_locations_select ON public.office_locations;
DROP POLICY IF EXISTS office_locations_insert ON public.office_locations;
DROP POLICY IF EXISTS office_locations_update ON public.office_locations;
DROP POLICY IF EXISTS office_locations_delete ON public.office_locations;

CREATE POLICY office_locations_select ON public.office_locations
  FOR SELECT TO authenticated
  USING ((public.is_active_employee() AND is_active = true) OR public.is_admin());

CREATE POLICY office_locations_insert ON public.office_locations
  FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());

CREATE POLICY office_locations_update ON public.office_locations
  FOR UPDATE TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

CREATE POLICY office_locations_delete ON public.office_locations
  FOR DELETE TO authenticated
  USING (public.is_super_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.office_locations TO authenticated;

-- Tighten holidays RLS: employees SELECT only approved & active; Super Admin manages all.
DROP POLICY IF EXISTS holidays_select ON public.holidays;
DROP POLICY IF EXISTS holidays_insert ON public.holidays;
DROP POLICY IF EXISTS holidays_update ON public.holidays;
DROP POLICY IF EXISTS holidays_delete ON public.holidays;

CREATE POLICY holidays_select ON public.holidays
  FOR SELECT TO authenticated
  USING (
    (public.is_active_employee() AND is_active = true AND approval_status = 'approved')
    OR public.is_admin()
  );

CREATE POLICY holidays_insert ON public.holidays
  FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());

CREATE POLICY holidays_update ON public.holidays
  FOR UPDATE TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

CREATE POLICY holidays_delete ON public.holidays
  FOR DELETE TO authenticated
  USING (public.is_super_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.holidays TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Super Admin Audited RPCs (Holidays & Locations)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_holiday(
  p_date DATE,
  p_name TEXT,
  p_active BOOLEAN DEFAULT true,
  p_holiday_type TEXT DEFAULT 'public'
)
RETURNS public.holidays
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_type TEXT := COALESCE(NULLIF(trim(p_holiday_type), ''), 'government');
  v_cat TEXT := CASE
    WHEN lower(v_type) = 'company' THEN 'company'
    WHEN lower(v_type) = 'optional' THEN 'optional'
    ELSE 'state'
  END;
  v_before public.holidays;
  v_row public.holidays;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can manage holidays.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'Holiday name must be 1–80 characters.';
  END IF;

  SELECT * INTO v_before
  FROM public.holidays
  WHERE holiday_date = p_date AND state = 'Tamil Nadu'
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF v_before.id IS NOT NULL THEN
    UPDATE public.holidays
    SET name = v_name,
        holiday_type = v_type,
        category = v_cat,
        is_active = p_active,
        approval_status = CASE WHEN p_active THEN 'approved' ELSE approval_status END,
        approved_by = CASE WHEN p_active THEN COALESCE(approved_by, auth.uid()) ELSE approved_by END,
        approved_at = CASE WHEN p_active THEN COALESCE(approved_at, now()) ELSE approved_at END,
        updated_by = auth.uid()
    WHERE id = v_before.id
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.holidays (
      holiday_date, name, category, state, holiday_type, year,
      is_optional, is_active, approval_status, approved_by, approved_at, updated_by
    )
    VALUES (
      p_date, v_name, v_cat, 'Tamil Nadu', v_type, EXTRACT(YEAR FROM p_date)::INT,
      (v_cat = 'optional'), p_active, 'approved', auth.uid(), now(), auth.uid()
    )
    RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    'holiday.save',
    auth.uid(),
    CASE WHEN v_before.id IS NULL THEN NULL ELSE to_jsonb(v_before) END,
    to_jsonb(v_row)
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_holiday_entry(
  p_id UUID DEFAULT NULL,
  p_holiday_date DATE DEFAULT NULL,
  p_name TEXT DEFAULT '',
  p_category TEXT DEFAULT 'state',
  p_state TEXT DEFAULT 'Tamil Nadu',
  p_holiday_type TEXT DEFAULT 'government',
  p_description TEXT DEFAULT '',
  p_source_notification TEXT DEFAULT '',
  p_is_optional BOOLEAN DEFAULT false,
  p_is_active BOOLEAN DEFAULT true,
  p_approval_status TEXT DEFAULT 'approved',
  p_applicable_locations TEXT[] DEFAULT '{}'
)
RETURNS public.holidays
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_state TEXT := COALESCE(NULLIF(trim(p_state), ''), 'Tamil Nadu');
  v_cat TEXT := lower(trim(COALESCE(p_category, 'state')));
  v_type TEXT := COALESCE(NULLIF(trim(p_holiday_type), ''), CASE WHEN v_cat = 'company' THEN 'company' ELSE 'government' END);
  v_status TEXT := lower(trim(COALESCE(p_approval_status, 'approved')));
  v_before public.holidays;
  v_row public.holidays;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can manage holidays.';
  END IF;

  IF p_holiday_date IS NULL THEN
    RAISE EXCEPTION 'Holiday date is required.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'Holiday name must be 1–80 characters.';
  END IF;

  IF v_cat NOT IN ('national', 'state', 'religious', 'optional', 'company') THEN
    RAISE EXCEPTION 'Invalid holiday category: %.', v_cat;
  END IF;

  IF v_status NOT IN ('pending', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid approval status: %.', v_status;
  END IF;

  IF p_id IS NOT NULL THEN
    SELECT * INTO v_before FROM public.holidays WHERE id = p_id FOR UPDATE;
    IF v_before.id IS NULL THEN
      RAISE EXCEPTION 'Holiday record not found.';
    END IF;

    UPDATE public.holidays
    SET holiday_date = p_holiday_date,
        name = v_name,
        category = v_cat,
        state = v_state,
        holiday_type = v_type,
        description = trim(COALESCE(p_description, '')),
        source_notification = trim(COALESCE(p_source_notification, '')),
        year = EXTRACT(YEAR FROM p_holiday_date)::INT,
        is_optional = COALESCE(p_is_optional, v_cat = 'optional'),
        is_active = CASE WHEN v_status = 'approved' THEN COALESCE(p_is_active, true) ELSE false END,
        approval_status = v_status,
        approved_by = CASE WHEN v_status = 'approved' THEN auth.uid() ELSE approved_by END,
        approved_at = CASE WHEN v_status = 'approved' THEN now() ELSE approved_at END,
        applicable_locations = COALESCE(p_applicable_locations, '{}'),
        updated_by = auth.uid()
    WHERE id = p_id
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.holidays (
      holiday_date, name, category, state, holiday_type, description,
      source_notification, year, is_optional, is_active, approval_status,
      approved_by, approved_at, applicable_locations, updated_by
    )
    VALUES (
      p_holiday_date, v_name, v_cat, v_state, v_type, trim(COALESCE(p_description, '')),
      trim(COALESCE(p_source_notification, '')), EXTRACT(YEAR FROM p_holiday_date)::INT,
      COALESCE(p_is_optional, v_cat = 'optional'),
      CASE WHEN v_status = 'approved' THEN COALESCE(p_is_active, true) ELSE false END,
      v_status,
      CASE WHEN v_status = 'approved' THEN auth.uid() ELSE NULL END,
      CASE WHEN v_status = 'approved' THEN now() ELSE NULL END,
      COALESCE(p_applicable_locations, '{}'),
      auth.uid()
    )
    RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    'holiday.upsert',
    auth.uid(),
    CASE WHEN v_before.id IS NULL THEN NULL ELSE to_jsonb(v_before) END,
    to_jsonb(v_row)
  );

  RETURN v_row;
END;
$$;

-- Imports parsed holiday rows into `pending` (inactive until Super Admin reviews & approves).
CREATE OR REPLACE FUNCTION public.import_holidays_batch(
  p_rows JSONB,
  p_source_notification TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item JSONB;
  v_inserted INT := 0;
  v_skipped INT := 0;
  v_date DATE;
  v_name TEXT;
  v_cat TEXT;
  v_state TEXT;
  v_type TEXT;
  v_desc TEXT;
  v_opt BOOLEAN;
  v_locs TEXT[];
  v_source TEXT := trim(COALESCE(p_source_notification, ''));
  v_row_id UUID;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can import holidays.';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Imported holiday payload must be a JSON array.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_date := (v_item->>'holiday_date')::DATE;
    v_name := trim(COALESCE(v_item->>'name', ''));
    v_cat := lower(trim(COALESCE(v_item->>'category', 'state')));
    v_state := COALESCE(NULLIF(trim(v_item->>'state'), ''), 'Tamil Nadu');
    v_desc := trim(COALESCE(v_item->>'description', ''));
    v_opt := COALESCE((v_item->>'is_optional')::BOOLEAN, v_cat = 'optional');
    v_type := COALESCE(NULLIF(trim(v_item->>'holiday_type'), ''), CASE WHEN v_cat = 'company' THEN 'company' ELSE 'government' END);
    v_locs := COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_item->'applicable_locations', '[]'::JSONB))),
      '{}'::TEXT[]
    );

    IF v_date IS NULL OR char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    IF v_cat NOT IN ('national', 'state', 'religious', 'optional', 'company') THEN
      v_cat := 'state';
    END IF;

    INSERT INTO public.holidays (
      holiday_date, name, category, state, holiday_type, description,
      source_notification, year, is_optional, is_active, approval_status,
      applicable_locations, updated_by
    )
    VALUES (
      v_date, v_name, v_cat, v_state, v_type, v_desc,
      COALESCE(NULLIF(trim(v_item->>'source_notification'), ''), v_source),
      EXTRACT(YEAR FROM v_date)::INT,
      v_opt,
      false,
      'pending',
      v_locs,
      auth.uid()
    )
    ON CONFLICT (holiday_date, name, state) DO NOTHING
    RETURNING id INTO v_row_id;

    IF v_row_id IS NOT NULL THEN
      v_inserted := v_inserted + 1;
    ELSE
      v_skipped := v_skipped + 1;
    END IF;
    v_row_id := NULL;
  END LOOP;

  INSERT INTO public.audit_logs (action, actor_user_id, after_data)
  VALUES (
    'holiday.import',
    auth.uid(),
    jsonb_build_object('inserted', v_inserted, 'skipped', v_skipped, 'sourceNotification', v_source)
  );

  RETURN jsonb_build_object('inserted', v_inserted, 'skipped', v_skipped);
END;
$$;

CREATE OR REPLACE FUNCTION public.review_holiday_approval(
  p_id UUID,
  p_decision TEXT,
  p_activate BOOLEAN DEFAULT true
)
RETURNS public.holidays
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_decision TEXT := lower(trim(COALESCE(p_decision, '')));
  v_before public.holidays;
  v_row public.holidays;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can approve or reject holidays.';
  END IF;

  IF v_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be approved or rejected.';
  END IF;

  SELECT * INTO v_before FROM public.holidays WHERE id = p_id FOR UPDATE;
  IF v_before.id IS NULL THEN
    RAISE EXCEPTION 'Holiday not found.';
  END IF;

  UPDATE public.holidays
  SET approval_status = v_decision,
      is_active = CASE WHEN v_decision = 'approved' THEN COALESCE(p_activate, true) ELSE false END,
      approved_by = auth.uid(),
      approved_at = now(),
      updated_by = auth.uid()
  WHERE id = p_id
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    CASE WHEN v_decision = 'approved' THEN 'holiday.approve' ELSE 'holiday.reject' END,
    auth.uid(),
    to_jsonb(v_before),
    to_jsonb(v_row)
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_holiday_active(
  p_id UUID,
  p_active BOOLEAN
)
RETURNS public.holidays
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.holidays;
  v_row public.holidays;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can activate or retire holidays.';
  END IF;

  SELECT * INTO v_before FROM public.holidays WHERE id = p_id FOR UPDATE;
  IF v_before.id IS NULL THEN
    RAISE EXCEPTION 'Holiday not found.';
  END IF;

  IF p_active AND v_before.approval_status <> 'approved' THEN
    RAISE EXCEPTION 'Pending or rejected holidays must be approved before activation.';
  END IF;

  UPDATE public.holidays
  SET is_active = p_active,
      updated_by = auth.uid()
  WHERE id = p_id
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES ('holiday.toggle', auth.uid(), to_jsonb(v_before), to_jsonb(v_row));

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_holiday_entry(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.holidays;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can delete holidays.';
  END IF;

  SELECT * INTO v_before FROM public.holidays WHERE id = p_id FOR UPDATE;
  IF v_before.id IS NULL THEN
    RAISE EXCEPTION 'Holiday not found.';
  END IF;

  DELETE FROM public.holidays WHERE id = p_id;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data)
  VALUES ('holiday.delete', auth.uid(), to_jsonb(v_before));
END;
$$;

CREATE OR REPLACE FUNCTION public.save_office_location(
  p_id UUID DEFAULT NULL,
  p_code TEXT DEFAULT '',
  p_name TEXT DEFAULT '',
  p_state TEXT DEFAULT 'Tamil Nadu',
  p_is_active BOOLEAN DEFAULT true
)
RETURNS public.office_locations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code TEXT := upper(trim(COALESCE(p_code, '')));
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_state TEXT := COALESCE(NULLIF(trim(p_state), ''), 'Tamil Nadu');
  v_before public.office_locations;
  v_row public.office_locations;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can configure office locations.';
  END IF;

  IF char_length(v_code) < 1 OR char_length(v_code) > 40 THEN
    RAISE EXCEPTION 'Location code must be 1–40 characters.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'Location name must be 1–100 characters.';
  END IF;

  IF p_id IS NOT NULL THEN
    SELECT * INTO v_before FROM public.office_locations WHERE id = p_id FOR UPDATE;
    IF v_before.id IS NULL THEN
      RAISE EXCEPTION 'Office location not found.';
    END IF;
    UPDATE public.office_locations
    SET code = v_code,
        name = v_name,
        state = v_state,
        is_active = p_is_active,
        updated_by = auth.uid()
    WHERE id = p_id
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.office_locations (code, name, state, is_active, created_by, updated_by)
    VALUES (v_code, v_name, v_state, p_is_active, auth.uid(), auth.uid())
    ON CONFLICT (code) DO UPDATE
      SET name = EXCLUDED.name,
          state = EXCLUDED.state,
          is_active = EXCLUDED.is_active,
          updated_by = auth.uid()
    RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES (
    'location.save',
    auth.uid(),
    CASE WHEN v_before.id IS NULL THEN NULL ELSE to_jsonb(v_before) END,
    to_jsonb(v_row)
  );

  RETURN v_row;
END;
$$;

-- Hardened function execute grants
REVOKE ALL ON FUNCTION public.sync_holiday_year() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.save_holiday(DATE, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_holiday(DATE, TEXT, BOOLEAN, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_holiday_entry(UUID, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_holiday_entry(UUID, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT[]) TO authenticated;

REVOKE ALL ON FUNCTION public.import_holidays_batch(JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_holidays_batch(JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.review_holiday_approval(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_holiday_approval(UUID, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.set_holiday_active(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_holiday_active(UUID, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.delete_holiday_entry(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_holiday_entry(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.save_office_location(UUID, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_office_location(UUID, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated;

-- Enable Supabase Realtime updates for office_locations (holidays is already published)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'office_locations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.office_locations;
  END IF;
END $$;
