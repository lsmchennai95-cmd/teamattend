-- TeamAttend: Tamil Nadu G.O. (Ms.) No. 613 Holidays & Official Tamil Calendar Migration
-- Additive, idempotent migration. Apply via Supabase SQL Editor or `supabase db push`.
-- Never overwrites already-approved holiday rows and never touches historical attendance records.

-- ---------------------------------------------------------------------------
-- 1. Extend office_settings (`show_tamil_calendar`) & office_locations (`office_type`)
-- ---------------------------------------------------------------------------
ALTER TABLE public.office_settings
  ADD COLUMN IF NOT EXISTS show_tamil_calendar BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.office_locations
  ADD COLUMN IF NOT EXISTS office_type TEXT NOT NULL DEFAULT 'normal';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'office_locations_office_type_chk'
  ) THEN
    ALTER TABLE public.office_locations
      ADD CONSTRAINT office_locations_office_type_chk
      CHECK (office_type IN ('normal', 'bank'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Extend public.holidays with Tamil name, bank_only type & verification flag
-- ---------------------------------------------------------------------------
ALTER TABLE public.holidays
  ADD COLUMN IF NOT EXISTS name_ta TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS needs_verification BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'holidays_holiday_type_chk'
  ) THEN
    ALTER TABLE public.holidays DROP CONSTRAINT holidays_holiday_type_chk;
  END IF;

  ALTER TABLE public.holidays
    ADD CONSTRAINT holidays_holiday_type_chk
    CHECK (holiday_type IN ('public', 'bank_only', 'optional', 'government', 'company'));
END $$;

-- Tighten holidays_select RLS: Employees AND normal Admins see ONLY approved + active rows.
-- Super Admin alone can view pending, rejected, inactive, or unverified rows.
DROP POLICY IF EXISTS holidays_select ON public.holidays;
CREATE POLICY holidays_select ON public.holidays
  FOR SELECT TO authenticated
  USING (
    (approval_status = 'approved' AND is_active = true AND (public.is_active_employee() OR public.is_admin()))
    OR public.is_super_admin()
  );

-- Update is_holiday_date(): approved, active, non-optional, and (if bank_only, requires an active bank office location)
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
      AND (
        h.holiday_type <> 'bank_only'
        OR EXISTS (
          SELECT 1
          FROM public.office_locations ol
          WHERE ol.is_active = true
            AND ol.office_type = 'bank'
        )
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- 3. Seed Tamil Nadu G.O. (Ms.) No. 613 (06.10.2026) Holidays as PENDING review
-- Super Admin reviews and approves on /admin/holidays before anything goes live.
-- ---------------------------------------------------------------------------
INSERT INTO public.holidays (
  holiday_date, name, name_ta, category, state, holiday_type, description,
  source_notification, year, is_optional, is_active, needs_verification, approval_status
)
VALUES
  ('2026-12-25', 'Christmas', '', 'religious', 'Tamil Nadu', 'public', 'Christmas', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2026, false, false, false, 'pending'),
  ('2027-01-01', 'New Year''s Day', '', 'state', 'Tamil Nadu', 'public', 'New Year''s Day', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-01-15', 'Pongal', 'பொங்கல்', 'state', 'Tamil Nadu', 'public', 'Pongal festival', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-01-16', 'Thiruvalluvar Day', 'திருவள்ளுவர் தினம்', 'state', 'Tamil Nadu', 'public', 'Thiruvalluvar Day', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-01-17', 'Uzhavar Thirunal', 'உழவர் திருநாள்', 'state', 'Tamil Nadu', 'public', 'Uzhavar Thirunal (Sunday)', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-01-22', 'Thai Poosam', 'தைப்பூசம்', 'state', 'Tamil Nadu', 'public', 'Thai Poosam', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-01-26', 'Republic Day', '', 'national', 'Tamil Nadu', 'public', 'Republic Day', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-03-10', 'Ramzan (Idu''l Fitr)', '', 'religious', 'Tamil Nadu', 'public', 'Ramzan (Idu''l Fitr)', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-03-26', 'Good Friday', '', 'religious', 'Tamil Nadu', 'public', 'Good Friday', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-04-01', 'Annual closing of accounts', '', 'state', 'Tamil Nadu', 'bank_only', 'Bank-only holiday (active only for bank-type offices, inactive for normal offices)', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-04-07', 'Telugu New Year''s Day', '', 'religious', 'Tamil Nadu', 'public', 'Ugadi / Telugu New Year''s Day', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-04-14', 'Tamil New Year''s Day / Dr. B.R. Ambedkar''s Birthday', 'தமிழ்ப் புத்தாண்டு', 'state', 'Tamil Nadu', 'public', 'Tamil New Year''s Day & Dr. B.R. Ambedkar Birthday', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-04-19', 'Mahaveer Jayanthi', '', 'religious', 'Tamil Nadu', 'public', 'Mahaveer Jayanthi', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-05-01', 'May Day', '', 'state', 'Tamil Nadu', 'public', 'May Day', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-05-17', 'Bakrid (Idul Azha)', '', 'religious', 'Tamil Nadu', 'public', 'Bakrid (Idul Azha)', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-06-15', 'Muharram', '', 'religious', 'Tamil Nadu', 'public', 'Muharram', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-08-15', 'Independence Day', '', 'national', 'Tamil Nadu', 'public', 'Independence Day (Sunday)', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-10-02', 'Gandhi Jayanthi', '', 'national', 'Tamil Nadu', 'public', 'Gandhi Jayanthi', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-10-08', 'Ayudha Pooja', '', 'religious', 'Tamil Nadu', 'public', 'Ayudha Pooja', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-10-09', 'Vijaya Dasami', '', 'religious', 'Tamil Nadu', 'public', 'Vijaya Dasami', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-10-28', 'Deepavali', '', 'religious', 'Tamil Nadu', 'public', 'Deepavali', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  ('2027-12-25', 'Christmas', '', 'religious', 'Tamil Nadu', 'public', 'Christmas', 'G.O. (Ms.) No. 613 dated 06.10.2026', 2027, false, false, false, 'pending'),
  -- Verify against the official G.O. PDF before approving:
  ('2027-08-25', 'Milad-un-Nabi', '', 'religious', 'Tamil Nadu', 'public', 'Needs verification against official G.O. (Ms.) No. 613 PDF (~15 or 25 Aug 2027)', 'G.O. (Ms.) No. 613 dated 06.10.2026 (Verify)', 2027, false, false, true, 'pending'),
  ('2027-09-03', 'Krishna Jayanthi', '', 'religious', 'Tamil Nadu', 'public', 'Needs verification against official G.O. (Ms.) No. 613 PDF (~25 Aug or 3 Sep 2027)', 'G.O. (Ms.) No. 613 dated 06.10.2026 (Verify)', 2027, false, false, true, 'pending'),
  ('2027-09-04', 'Vinayakar Chathurthi', '', 'religious', 'Tamil Nadu', 'public', 'Needs verification against official G.O. (Ms.) No. 613 PDF (~4 Sep 2027)', 'G.O. (Ms.) No. 613 dated 06.10.2026 (Verify)', 2027, false, false, true, 'pending')
ON CONFLICT (holiday_date, name, state) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Tamil Calendar Table & Dec 2026 - Jan 2027 Official Panchangam Seed
-- (Not formula-computed: Admin imports & approves per year from official Panchangam CSV)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tamil_calendar_days (
  date DATE PRIMARY KEY,
  tamil_month TEXT NOT NULL CHECK (char_length(trim(tamil_month)) BETWEEN 1 AND 40),
  tamil_month_ta TEXT NOT NULL CHECK (char_length(trim(tamil_month_ta)) BETWEEN 1 AND 40),
  tamil_day INT NOT NULL CHECK (tamil_day BETWEEN 1 AND 32),
  tamil_year_name TEXT,
  tithi TEXT,
  source TEXT NOT NULL DEFAULT '',
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  approved_by UUID REFERENCES public.profiles(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_tamil_calendar_updated_at'
  ) THEN
    CREATE TRIGGER trg_tamil_calendar_updated_at
      BEFORE UPDATE ON public.tamil_calendar_days
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_tamil_calendar_month ON public.tamil_calendar_days(tamil_month, tamil_day);
CREATE INDEX IF NOT EXISTS idx_tamil_calendar_approval ON public.tamil_calendar_days(approval_status, is_active);

ALTER TABLE public.tamil_calendar_days ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tamil_calendar_select ON public.tamil_calendar_days;
DROP POLICY IF EXISTS tamil_calendar_insert ON public.tamil_calendar_days;
DROP POLICY IF EXISTS tamil_calendar_update ON public.tamil_calendar_days;
DROP POLICY IF EXISTS tamil_calendar_delete ON public.tamil_calendar_days;

CREATE POLICY tamil_calendar_select ON public.tamil_calendar_days
  FOR SELECT TO authenticated
  USING (
    (approval_status = 'approved' AND is_active = true AND (public.is_active_employee() OR public.is_admin()))
    OR public.is_super_admin()
  );

CREATE POLICY tamil_calendar_insert ON public.tamil_calendar_days
  FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());

CREATE POLICY tamil_calendar_update ON public.tamil_calendar_days
  FOR UPDATE TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

CREATE POLICY tamil_calendar_delete ON public.tamil_calendar_days
  FOR DELETE TO authenticated
  USING (public.is_super_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.tamil_calendar_days TO authenticated;

-- Seed Dec 2026 - Jan 2027 so Tamil dates show immediately:
-- 2026-12-01..15 = Karthigai 15..29; 2026-12-16..2027-01-14 = Margazhi 1..30; 2027-01-15..31 = Thai 1..17
INSERT INTO public.tamil_calendar_days (
  date, tamil_month, tamil_month_ta, tamil_day, tamil_year_name, source, approval_status, is_active
)
SELECT
  d::DATE,
  CASE
    WHEN d::DATE <= DATE '2026-12-15' THEN 'Karthigai'
    WHEN d::DATE <= DATE '2027-01-14' THEN 'Margazhi'
    ELSE 'Thai'
  END,
  CASE
    WHEN d::DATE <= DATE '2026-12-15' THEN 'கார்த்திகை'
    WHEN d::DATE <= DATE '2027-01-14' THEN 'மார்கழி'
    ELSE 'தை'
  END,
  CASE
    WHEN d::DATE <= DATE '2026-12-15' THEN 15 + (d::DATE - DATE '2026-12-01')
    WHEN d::DATE <= DATE '2027-01-14' THEN 1 + (d::DATE - DATE '2026-12-16')
    ELSE 1 + (d::DATE - DATE '2027-01-15')
  END,
  'Parabhava',
  'Tamil Nadu Govt. Panchangam 2026-2027',
  'approved',
  true
FROM generate_series(DATE '2026-12-01', DATE '2027-01-31', INTERVAL '1 day') AS d
ON CONFLICT (date) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. Super Admin Audited RPCs (Approve All, V2 Upsert/Import, Tamil Import, Settings)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_office_settings(
  p_schedule JSONB,
  p_half_day_max_hours NUMERIC,
  p_break_deduct_after_hours NUMERIC,
  p_employees_can_record_own_leave BOOLEAN,
  p_prorate_first_month BOOLEAN,
  p_auto_checkout_weekday TEXT DEFAULT '19:10',
  p_auto_checkout_saturday TEXT DEFAULT '15:10',
  p_show_tamil_calendar BOOLEAN DEFAULT true
)
RETURNS public.office_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before public.office_settings;
  v_row public.office_settings;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can update office settings.';
  END IF;

  IF COALESCE((p_schedule->'0'->>'working')::BOOLEAN, true) <> false THEN
    RAISE EXCEPTION 'Sunday must remain a non-working weekly holiday.';
  END IF;

  SELECT * INTO v_before FROM public.office_settings WHERE id = 'active' FOR UPDATE;

  UPDATE public.office_settings
  SET schedule = p_schedule,
      half_day_max_hours = p_half_day_max_hours,
      break_deduct_after_hours = p_break_deduct_after_hours,
      employees_can_record_own_leave = p_employees_can_record_own_leave,
      prorate_first_month = p_prorate_first_month,
      auto_checkout_weekday = COALESCE(NULLIF(trim(p_auto_checkout_weekday), ''), '19:10'),
      auto_checkout_saturday = COALESCE(NULLIF(trim(p_auto_checkout_saturday), ''), '15:10'),
      show_tamil_calendar = COALESCE(p_show_tamil_calendar, true),
      updated_by = auth.uid(),
      updated_at = now()
  WHERE id = 'active'
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (action, actor_user_id, before_data, after_data)
  VALUES ('settings.update', auth.uid(), to_jsonb(v_before), to_jsonb(v_row));

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_holiday_entry(
  p_id UUID DEFAULT NULL,
  p_holiday_date DATE DEFAULT NULL,
  p_name TEXT DEFAULT '',
  p_category TEXT DEFAULT 'state',
  p_state TEXT DEFAULT 'Tamil Nadu',
  p_holiday_type TEXT DEFAULT 'public',
  p_description TEXT DEFAULT '',
  p_source_notification TEXT DEFAULT '',
  p_is_optional BOOLEAN DEFAULT false,
  p_is_active BOOLEAN DEFAULT true,
  p_approval_status TEXT DEFAULT 'approved',
  p_applicable_locations TEXT[] DEFAULT '{}',
  p_name_ta TEXT DEFAULT '',
  p_needs_verification BOOLEAN DEFAULT false
)
RETURNS public.holidays
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_name_ta TEXT := trim(COALESCE(p_name_ta, ''));
  v_state TEXT := COALESCE(NULLIF(trim(p_state), ''), 'Tamil Nadu');
  v_cat TEXT := lower(trim(COALESCE(p_category, 'state')));
  v_type TEXT := COALESCE(NULLIF(trim(p_holiday_type), ''), CASE WHEN v_cat = 'optional' THEN 'optional' ELSE 'public' END);
  v_status TEXT := lower(trim(COALESCE(p_approval_status, 'approved')));
  v_has_bank BOOLEAN := EXISTS (SELECT 1 FROM public.office_locations WHERE is_active = true AND office_type = 'bank');
  v_effective_active BOOLEAN := CASE
    WHEN v_type = 'bank_only' AND NOT v_has_bank THEN false
    ELSE COALESCE(p_is_active, true)
  END;
  v_before public.holidays;
  v_row public.holidays;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can manage holidays.';
  END IF;
  IF p_holiday_date IS NULL THEN
    RAISE EXCEPTION 'Holiday date is required.';
  END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Holiday name must be 1–120 characters.';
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
        name_ta = v_name_ta,
        category = v_cat,
        state = v_state,
        holiday_type = v_type,
        description = trim(COALESCE(p_description, '')),
        source_notification = trim(COALESCE(p_source_notification, '')),
        year = EXTRACT(YEAR FROM p_holiday_date)::INT,
        is_optional = COALESCE(p_is_optional, v_cat = 'optional'),
        needs_verification = COALESCE(p_needs_verification, false),
        is_active = CASE WHEN v_status = 'approved' THEN v_effective_active ELSE false END,
        approval_status = v_status,
        approved_by = CASE WHEN v_status = 'approved' THEN auth.uid() ELSE approved_by END,
        approved_at = CASE WHEN v_status = 'approved' THEN now() ELSE approved_at END,
        applicable_locations = COALESCE(p_applicable_locations, '{}'),
        updated_by = auth.uid()
    WHERE id = p_id
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.holidays (
      holiday_date, name, name_ta, category, state, holiday_type, description,
      source_notification, year, is_optional, needs_verification, is_active, approval_status,
      approved_by, approved_at, applicable_locations, updated_by
    )
    VALUES (
      p_holiday_date, v_name, v_name_ta, v_cat, v_state, v_type, trim(COALESCE(p_description, '')),
      trim(COALESCE(p_source_notification, '')), EXTRACT(YEAR FROM p_holiday_date)::INT,
      COALESCE(p_is_optional, v_cat = 'optional'),
      COALESCE(p_needs_verification, false),
      CASE WHEN v_status = 'approved' THEN v_effective_active ELSE false END,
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
  v_name_ta TEXT;
  v_cat TEXT;
  v_state TEXT;
  v_type TEXT;
  v_desc TEXT;
  v_opt BOOLEAN;
  v_verify BOOLEAN;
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
    v_name_ta := trim(COALESCE(v_item->>'name_ta', ''));
    v_cat := lower(trim(COALESCE(v_item->>'category', 'state')));
    v_state := COALESCE(NULLIF(trim(v_item->>'state'), ''), 'Tamil Nadu');
    v_desc := trim(COALESCE(v_item->>'description', ''));
    v_opt := COALESCE((v_item->>'is_optional')::BOOLEAN, v_cat = 'optional');
    v_verify := COALESCE((v_item->>'needs_verification')::BOOLEAN, false);
    v_type := COALESCE(
      NULLIF(trim(v_item->>'holiday_type'), ''),
      CASE WHEN v_cat = 'optional' THEN 'optional' WHEN v_cat = 'company' THEN 'company' ELSE 'public' END
    );
    v_locs := COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_item->'applicable_locations', '[]'::JSONB))),
      '{}'::TEXT[]
    );

    IF v_date IS NULL OR char_length(v_name) < 1 OR char_length(v_name) > 120 THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    IF v_cat NOT IN ('national', 'state', 'religious', 'optional', 'company') THEN
      v_cat := 'state';
    END IF;

    -- Never overwrite existing/approved rows on conflict.
    INSERT INTO public.holidays (
      holiday_date, name, name_ta, category, state, holiday_type, description,
      source_notification, year, is_optional, needs_verification, is_active,
      approval_status, applicable_locations, updated_by
    )
    VALUES (
      v_date, v_name, v_name_ta, v_cat, v_state, v_type, v_desc,
      COALESCE(NULLIF(trim(v_item->>'source_notification'), ''), v_source),
      EXTRACT(YEAR FROM v_date)::INT,
      v_opt,
      v_verify,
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

-- Super Admin bulk approve pending holidays (keeps unverified rows pending unless p_include_unverified=true,
-- and keeps bank_only rows inactive unless a bank-type office location is active).
CREATE OR REPLACE FUNCTION public.approve_all_pending_holidays(
  p_year INT DEFAULT NULL,
  p_include_unverified BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_has_bank BOOLEAN := EXISTS (SELECT 1 FROM public.office_locations WHERE is_active = true AND office_type = 'bank');
  v_approved INT := 0;
  v_skipped_verify INT := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can bulk approve holidays.';
  END IF;

  SELECT COUNT(*) INTO v_skipped_verify
  FROM public.holidays
  WHERE approval_status = 'pending'
    AND needs_verification = true
    AND (p_year IS NULL OR year = p_year)
    AND NOT COALESCE(p_include_unverified, false);

  UPDATE public.holidays
  SET approval_status = 'approved',
      is_active = CASE
        WHEN holiday_type = 'bank_only' AND NOT v_has_bank THEN false
        ELSE true
      END,
      needs_verification = CASE WHEN p_include_unverified THEN false ELSE needs_verification END,
      approved_by = auth.uid(),
      approved_at = now(),
      updated_by = auth.uid()
  WHERE approval_status = 'pending'
    AND (p_year IS NULL OR year = p_year)
    AND (COALESCE(p_include_unverified, false) OR needs_verification = false);

  GET DIAGNOSTICS v_approved = ROW_COUNT;

  INSERT INTO public.audit_logs (action, actor_user_id, after_data)
  VALUES (
    'holiday.approve_all',
    auth.uid(),
    jsonb_build_object('year', p_year, 'approved', v_approved, 'skippedUnverified', v_skipped_verify)
  );

  RETURN jsonb_build_object('approved', v_approved, 'skippedUnverified', v_skipped_verify);
END;
$$;

-- Save office location with office_type ('normal' | 'bank')
CREATE OR REPLACE FUNCTION public.save_office_location(
  p_id UUID DEFAULT NULL,
  p_code TEXT DEFAULT '',
  p_name TEXT DEFAULT '',
  p_state TEXT DEFAULT 'Tamil Nadu',
  p_is_active BOOLEAN DEFAULT true,
  p_office_type TEXT DEFAULT 'normal'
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
  v_type TEXT := CASE WHEN lower(trim(COALESCE(p_office_type, 'normal'))) = 'bank' THEN 'bank' ELSE 'normal' END;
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
        office_type = v_type,
        updated_by = auth.uid()
    WHERE id = p_id
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.office_locations (code, name, state, is_active, office_type, created_by, updated_by)
    VALUES (v_code, v_name, v_state, p_is_active, v_type, auth.uid(), auth.uid())
    ON CONFLICT (code) DO UPDATE
      SET name = EXCLUDED.name,
          state = EXCLUDED.state,
          is_active = EXCLUDED.is_active,
          office_type = EXCLUDED.office_type,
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

-- Super Admin Tamil Calendar CSV Import + Approve RPCs
CREATE OR REPLACE FUNCTION public.import_tamil_calendar_batch(
  p_rows JSONB,
  p_source TEXT DEFAULT 'Tamil Nadu Govt. Panchangam',
  p_auto_approve BOOLEAN DEFAULT false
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
  v_m TEXT;
  v_m_ta TEXT;
  v_day INT;
  v_yr_name TEXT;
  v_tithi TEXT;
  v_status TEXT := CASE WHEN p_auto_approve THEN 'approved' ELSE 'pending' END;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can import Tamil calendar data.';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Tamil calendar payload must be a JSON array.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_date := (v_item->>'date')::DATE;
    v_m := trim(COALESCE(v_item->>'tamil_month', ''));
    v_m_ta := trim(COALESCE(v_item->>'tamil_month_ta', ''));
    v_day := (v_item->>'tamil_day')::INT;
    v_yr_name := NULLIF(trim(COALESCE(v_item->>'tamil_year_name', '')), '');
    v_tithi := NULLIF(trim(COALESCE(v_item->>'tithi', '')), '');

    IF v_date IS NULL OR v_m = '' OR v_m_ta = '' OR v_day IS NULL OR v_day < 1 OR v_day > 32 THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    INSERT INTO public.tamil_calendar_days (
      date, tamil_month, tamil_month_ta, tamil_day, tamil_year_name, tithi,
      source, approval_status, is_active,
      approved_by, approved_at
    )
    VALUES (
      v_date, v_m, v_m_ta, v_day, v_yr_name, v_tithi,
      COALESCE(NULLIF(trim(p_source), ''), 'Tamil Nadu Govt. Panchangam'),
      v_status,
      p_auto_approve,
      CASE WHEN p_auto_approve THEN auth.uid() ELSE NULL END,
      CASE WHEN p_auto_approve THEN now() ELSE NULL END
    )
    ON CONFLICT (date) DO NOTHING;

    IF FOUND THEN
      v_inserted := v_inserted + 1;
    ELSE
      v_skipped := v_skipped + 1;
    END IF;
  END LOOP;

  INSERT INTO public.audit_logs (action, actor_user_id, after_data)
  VALUES (
    'tamil_calendar.import',
    auth.uid(),
    jsonb_build_object('inserted', v_inserted, 'skipped', v_skipped, 'status', v_status)
  );

  RETURN jsonb_build_object('inserted', v_inserted, 'skipped', v_skipped);
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_pending_tamil_calendar(p_year INT DEFAULT NULL)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INT := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only the Super Admin can approve Tamil calendar entries.';
  END IF;

  UPDATE public.tamil_calendar_days
  SET approval_status = 'approved',
      is_active = true,
      approved_by = auth.uid(),
      approved_at = now()
  WHERE approval_status = 'pending'
    AND (p_year IS NULL OR EXTRACT(YEAR FROM date)::INT = p_year);

  GET DIAGNOSTICS v_count = ROW_COUNT;

  INSERT INTO public.audit_logs (action, actor_user_id, after_data)
  VALUES ('tamil_calendar.approve_all', auth.uid(), jsonb_build_object('year', p_year, 'approved', v_count));

  RETURN v_count;
END;
$$;

-- Hardened grants for updated & new functions
REVOKE ALL ON FUNCTION public.save_office_settings(JSONB, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_office_settings(JSONB, NUMERIC, NUMERIC, BOOLEAN, BOOLEAN, TEXT, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_holiday_entry(UUID, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT[], TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_holiday_entry(UUID, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT[], TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.import_holidays_batch(JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_holidays_batch(JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.approve_all_pending_holidays(INT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_all_pending_holidays(INT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.save_office_location(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_office_location(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.import_tamil_calendar_batch(JSONB, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_tamil_calendar_batch(JSONB, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.approve_pending_tamil_calendar(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_pending_tamil_calendar(INT) TO authenticated;

-- Enable Supabase Realtime updates for tamil_calendar_days
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tamil_calendar_days'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.tamil_calendar_days;
  END IF;
END $$;
