-- TeamAttend PostgreSQL Schema (Phase 2)
-- Timezone: Asia/Kolkata
-- Schedule: Monday–Friday 10:00–19:00, Saturday 10:00–15:00, Sunday Weekly Off

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------
CREATE TYPE public.app_role AS ENUM ('super_admin', 'admin', 'employee');
CREATE TYPE public.employment_type AS ENUM ('Trainee', 'Permanent');
CREATE TYPE public.account_status AS ENUM ('active', 'inactive');
CREATE TYPE public.registration_status AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE public.policy_status AS ENUM ('active', 'inactive');
CREATE TYPE public.leave_duration_mode AS ENUM ('full_day', 'half_day', 'multiple_days');
CREATE TYPE public.leave_session AS ENUM ('am', 'pm');
CREATE TYPE public.leave_request_status AS ENUM ('pending', 'approved', 'rejected', 'cancelled');
CREATE TYPE public.ledger_tx_type AS ENUM (
  'accrual',
  'leave_used',
  'late_deduction',
  'adjustment',
  'reversal'
);

-- ---------------------------------------------------------------------------
-- Updated-at trigger & sequential employee code generator
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE SEQUENCE IF NOT EXISTS public.employee_code_seq START WITH 1 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION public.next_employee_code()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  seq_val BIGINT;
BEGIN
  seq_val := nextval('public.employee_code_seq');
  RETURN 'TA-' || lpad(seq_val::TEXT, 4, '0');
END;
$$;

-- ---------------------------------------------------------------------------
-- Identity & RBAC
-- ---------------------------------------------------------------------------
CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(trim(email))),
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 1 AND 100),
  legacy_firebase_uid TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  role public.app_role NOT NULL DEFAULT 'employee',
  permissions TEXT[] NOT NULL DEFAULT '{}',
  granted_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_user_roles_updated_at
  BEFORE UPDATE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.registration_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 1 AND 100),
  email TEXT NOT NULL CHECK (email = lower(trim(email))),
  status public.registration_status NOT NULL DEFAULT 'pending',
  reviewed_by UUID REFERENCES public.profiles(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Leave Types & Policies (created before employees for FK references)
-- ---------------------------------------------------------------------------
CREATE TABLE public.leave_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_-]{2,40}$'),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '',
  counts_toward_balance BOOLEAN NOT NULL DEFAULT true,
  allow_half_day BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_leave_types_updated_at
  BEFORE UPDATE ON public.leave_types
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.leave_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
  employment_type public.employment_type NOT NULL,
  status public.policy_status NOT NULL DEFAULT 'active',
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_leave_policies_updated_at
  BEFORE UPDATE ON public.leave_policies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.leave_policy_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_id UUID NOT NULL REFERENCES public.leave_policies(id) ON DELETE CASCADE,
  version_number INT NOT NULL CHECK (version_number >= 1),
  monthly_leave_credit NUMERIC(4,2) NOT NULL CHECK (monthly_leave_credit >= 0 AND monthly_leave_credit <= 31),
  allowed_late_count INT NOT NULL CHECK (allowed_late_count >= 0 AND allowed_late_count <= 31),
  late_deduction NUMERIC(4,2) NOT NULL CHECK (late_deduction >= 0 AND late_deduction <= 10),
  carry_forward_enabled BOOLEAN NOT NULL DEFAULT true,
  maximum_carry_forward NUMERIC(5,2) CHECK (maximum_carry_forward IS NULL OR maximum_carry_forward >= 0),
  exclude_holidays_from_leave BOOLEAN NOT NULL DEFAULT true,
  effective_from DATE NOT NULL,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (policy_id, version_number)
);

-- ---------------------------------------------------------------------------
-- Employees & Policy Assignment History
-- ---------------------------------------------------------------------------
CREATE TABLE public.employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  employee_code TEXT NOT NULL UNIQUE CHECK (char_length(trim(employee_code)) BETWEEN 1 AND 40),
  employment_type public.employment_type NOT NULL DEFAULT 'Trainee',
  department TEXT NOT NULL DEFAULT '',
  joining_date DATE NOT NULL,
  account_status public.account_status NOT NULL DEFAULT 'active',
  assigned_policy_id UUID REFERENCES public.leave_policies(id),
  created_by UUID REFERENCES public.profiles(id),
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_employees_updated_at
  BEFORE UPDATE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.employee_policy_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  policy_id UUID NOT NULL REFERENCES public.leave_policies(id),
  effective_from DATE NOT NULL,
  assigned_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, effective_from)
);

-- ---------------------------------------------------------------------------
-- Office Settings & Holidays
-- ---------------------------------------------------------------------------
CREATE TABLE public.office_settings (
  id TEXT PRIMARY KEY DEFAULT 'active' CHECK (id = 'active'),
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata' CHECK (timezone = 'Asia/Kolkata'),
  schedule JSONB NOT NULL,
  half_day_max_hours NUMERIC(4,2) NOT NULL DEFAULT 4.00 CHECK (half_day_max_hours > 0 AND half_day_max_hours <= 12),
  break_deduct_after_hours NUMERIC(4,2) NOT NULL DEFAULT 5.00 CHECK (break_deduct_after_hours > 0 AND break_deduct_after_hours <= 16),
  employees_can_record_own_leave BOOLEAN NOT NULL DEFAULT true,
  prorate_first_month BOOLEAN NOT NULL DEFAULT false,
  last_closed_month TEXT NOT NULL DEFAULT '' CHECK (last_closed_month = '' OR last_closed_month ~ '^\d{4}-\d{2}$'),
  updated_by UUID REFERENCES public.profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_sunday_always_off CHECK ((schedule->'0'->>'working')::BOOLEAN = false)
);

CREATE TABLE public.holidays (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  holiday_date DATE NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  holiday_type TEXT NOT NULL DEFAULT 'public',
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_holidays_updated_at
  BEFORE UPDATE ON public.holidays
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Attendance & Corrections
-- ---------------------------------------------------------------------------
CREATE TABLE public.attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  attendance_date DATE NOT NULL,
  clock_in_at TIMESTAMPTZ NOT NULL,
  clock_out_at TIMESTAMPTZ,
  working_minutes INT NOT NULL DEFAULT 0 CHECK (working_minutes >= 0 AND working_minutes <= 1440),
  is_late BOOLEAN NOT NULL DEFAULT false,
  late_minutes INT NOT NULL DEFAULT 0 CHECK (late_minutes >= 0 AND late_minutes <= 1440),
  status TEXT NOT NULL DEFAULT 'In Progress' CHECK (
    status IN ('Present', 'Late', 'Half Day', 'Absent', 'On Leave', 'Holiday', 'Incomplete', 'In Progress')
  ),
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, attendance_date),
  CHECK (clock_out_at IS NULL OR clock_out_at >= clock_in_at)
);

CREATE TRIGGER trg_attendance_updated_at
  BEFORE UPDATE ON public.attendance
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.attendance_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attendance_id UUID NOT NULL REFERENCES public.attendance(id) ON DELETE CASCADE,
  corrected_by UUID NOT NULL REFERENCES public.profiles(id),
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 10),
  before_clock_in TIMESTAMPTZ,
  before_clock_out TIMESTAMPTZ,
  after_clock_in TIMESTAMPTZ NOT NULL,
  after_clock_out TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Leave Requests, Locked Dates, Balances, Ledger & Monthly Summaries
-- ---------------------------------------------------------------------------
CREATE TABLE public.leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  leave_type_id UUID NOT NULL REFERENCES public.leave_types(id),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  duration_mode public.leave_duration_mode NOT NULL,
  session public.leave_session,
  total_days NUMERIC(4,2) NOT NULL CHECK (total_days > 0 AND total_days <= 27),
  reason TEXT NOT NULL DEFAULT '' CHECK (char_length(reason) <= 300),
  status public.leave_request_status NOT NULL DEFAULT 'pending',
  reviewed_by UUID REFERENCES public.profiles(id),
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CHECK (end_date - start_date <= 30),
  CHECK (duration_mode <> 'half_day' OR (start_date = end_date AND total_days = 0.5))
);

CREATE TRIGGER trg_leave_requests_updated_at
  BEFORE UPDATE ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Enforces duplicate & overlapping leave protection at the PostgreSQL constraint level
CREATE TABLE public.leave_request_days (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  leave_request_id UUID NOT NULL REFERENCES public.leave_requests(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  leave_date DATE NOT NULL,
  portion NUMERIC(3,2) NOT NULL CHECK (portion IN (0.5, 1.0)),
  UNIQUE (employee_id, leave_date)
);

CREATE TABLE public.employee_leave_balances (
  employee_id UUID PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  available_days NUMERIC(6,2) NOT NULL DEFAULT 0,
  used_days NUMERIC(6,2) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.leave_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  month_key TEXT NOT NULL CHECK (month_key ~ '^\d{4}-\d{2}$'),
  tx_type public.ledger_tx_type NOT NULL,
  amount NUMERIC(5,2) NOT NULL,
  leave_request_id UUID REFERENCES public.leave_requests(id),
  policy_version_id UUID REFERENCES public.leave_policy_versions(id),
  reason TEXT,
  idempotency_key TEXT UNIQUE,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.monthly_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  month_key TEXT NOT NULL CHECK (month_key ~ '^\d{4}-\d{2}$'),
  present_days INT NOT NULL DEFAULT 0 CHECK (present_days >= 0),
  late_days INT NOT NULL DEFAULT 0 CHECK (late_days >= 0),
  absent_days INT NOT NULL DEFAULT 0 CHECK (absent_days >= 0),
  half_days INT NOT NULL DEFAULT 0 CHECK (half_days >= 0),
  leave_used NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (leave_used >= 0),
  late_deduction NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (late_deduction >= 0),
  accrual NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (accrual >= 0),
  opening_balance NUMERIC(6,2) NOT NULL DEFAULT 0,
  closing_balance NUMERIC(6,2) NOT NULL DEFAULT 0,
  policy_version_id UUID REFERENCES public.leave_policy_versions(id),
  closed_by UUID NOT NULL REFERENCES public.profiles(id),
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, month_key)
);

CREATE TABLE public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL CHECK (char_length(trim(action)) > 0),
  actor_user_id UUID REFERENCES public.profiles(id),
  target_employee_id UUID REFERENCES public.employees(id),
  before_data JSONB,
  after_data JSONB,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Performance Indexes
-- ---------------------------------------------------------------------------
CREATE INDEX idx_employees_status ON public.employees(account_status);
CREATE INDEX idx_employees_type ON public.employees(employment_type);
CREATE INDEX idx_policy_assignments_emp_eff ON public.employee_policy_assignments(employee_id, effective_from DESC);
CREATE INDEX idx_policy_versions_policy_eff ON public.leave_policy_versions(policy_id, effective_from DESC);
CREATE INDEX idx_attendance_emp_date ON public.attendance(employee_id, attendance_date DESC);
CREATE INDEX idx_attendance_date_status ON public.attendance(attendance_date, status);
CREATE INDEX idx_leave_requests_emp_start ON public.leave_requests(employee_id, start_date DESC);
CREATE INDEX idx_leave_requests_status ON public.leave_requests(status);
CREATE INDEX idx_leave_request_days_req ON public.leave_request_days(leave_request_id);
CREATE INDEX idx_leave_tx_emp_month ON public.leave_transactions(employee_id, month_key);
CREATE INDEX idx_monthly_summaries_month ON public.monthly_summaries(month_key);
CREATE INDEX idx_audit_logs_created ON public.audit_logs(created_at DESC);
CREATE INDEX idx_audit_logs_action_created ON public.audit_logs(action, created_at DESC);
CREATE INDEX idx_audit_logs_actor_created ON public.audit_logs(actor_user_id, created_at DESC);
CREATE INDEX idx_audit_logs_target_created ON public.audit_logs(target_employee_id, created_at DESC);
