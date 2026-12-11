-- TeamAttend Default Configuration & Policy Seeds (idempotent)

INSERT INTO public.office_settings (
  id, timezone, schedule, half_day_max_hours, break_deduct_after_hours,
  employees_can_record_own_leave, prorate_first_month, last_closed_month
) VALUES (
  'active',
  'Asia/Kolkata',
  '{
    "0": {"working": false, "start": "10:00", "end": "10:00", "breakMinutes": 0, "graceMinutes": 0},
    "1": {"working": true,  "start": "10:00", "end": "19:00", "breakMinutes": 60, "graceMinutes": 15},
    "2": {"working": true,  "start": "10:00", "end": "19:00", "breakMinutes": 60, "graceMinutes": 15},
    "3": {"working": true,  "start": "10:00", "end": "19:00", "breakMinutes": 60, "graceMinutes": 15},
    "4": {"working": true,  "start": "10:00", "end": "19:00", "breakMinutes": 60, "graceMinutes": 15},
    "5": {"working": true,  "start": "10:00", "end": "19:00", "breakMinutes": 60, "graceMinutes": 15},
    "6": {"working": true,  "start": "10:00", "end": "15:00", "breakMinutes": 0,  "graceMinutes": 15}
  }'::JSONB,
  4.00,
  5.00,
  true,
  false,
  ''
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.leave_types (code, name, description, counts_toward_balance, allow_half_day, is_active)
VALUES
  ('annual', 'Annual Leave', 'Standard paid annual leave', true, true, true),
  ('sick', 'Sick Leave', 'Medical or health recovery leave', true, true, true),
  ('casual', 'Casual Leave', 'Short-notice personal time off', true, true, true),
  ('unpaid', 'Loss of Pay', 'Unpaid leave that does not consume paid leave balance', false, true, true)
ON CONFLICT (code) DO NOTHING;

WITH trainee AS (
  INSERT INTO public.leave_policies (slug, name, employment_type, status)
  VALUES ('trainee-default', 'Trainee Default Policy', 'Trainee', 'active')
  ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
  RETURNING id
),
permanent AS (
  INSERT INTO public.leave_policies (slug, name, employment_type, status)
  VALUES ('permanent-default', 'Permanent Default Policy', 'Permanent', 'active')
  ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
  RETURNING id
)
INSERT INTO public.leave_policy_versions (
  policy_id, version_number, monthly_leave_credit, allowed_late_count,
  late_deduction, carry_forward_enabled, maximum_carry_forward,
  exclude_holidays_from_leave, effective_from
)
SELECT id, 1, 1.00, 2, 0.50, true, NULL, true, DATE '2026-12-01' FROM trainee
UNION ALL
SELECT id, 1, 2.00, 4, 0.50, true, NULL, true, DATE '2026-12-01' FROM permanent
ON CONFLICT (policy_id, version_number) DO NOTHING;
