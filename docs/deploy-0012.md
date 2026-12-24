# Deploying Migration `0012` (Shift-Clamped Hours, Auto Half-Day & Absent-as-Leave)

Follow this exact order. Do **not** skip step (a) or step (d).

## Exact Deploy Order

### (a) Back up into a private schema (never `public`)
Run in Supabase SQL Editor before applying `0012`:
- `public.leave_policy_engine_state`
- `public.office_settings`
- `public.attendance`
- `public.derived_leave_days`
- `public.leave_transactions`
- `public.employee_leave_balances`
- `public.monthly_summaries`
- `public.notifications`

Save the schema with `REVOKE ALL ON SCHEMA <backup_schema> FROM PUBLIC, anon, authenticated;`.

### (b) Apply `0012_auto_half_day_and_absent_leave.sql` (safety switch stays `FALSE`)
- `auto_charges_enabled` defaults to **`false`**.
- `auto_half_day_cutover_date` and `auto_absent_cutover_date` default to **`NULL`**.
- Zero historical rows are modified. All attendance hours, statuses, calendar tiles, and `Present` counts continue using exact pre-`0012` behavior while cutovers are `NULL`.

### (c) Push & deploy the client
- The client calls `public.get_auto_charge_config()` safely on settings load.
- While cutovers are `NULL`, the client stays on exact pre-`0012` behavior (`Total` shows raw hours, `Absent` stays in summary, no `Counted time` bar, no half-day deduction note).

### (d) Run `preview_auto_charges(from_date, to_date)` and review every row
As an Admin or Super Admin:
```sql
SELECT * FROM public.preview_auto_charges('2026-12-14', '2026-12-23');
```
This RPC is `STABLE` (read-only) and writes nothing. It returns only `employee_code`, `charge_date`, `charge_kind`, `portion`, `paid_portion`, `lop_portion`, and `reason_code` (never salary amounts, emails, or leave reasons).

### (e) Set the cutover date to tomorrow or later (Super Admin only)
```sql
SELECT public.set_auto_charge_cutover((public.ist_today() + 1)::DATE);
```
The RPC rejects today, past dates, closed months, and moving an existing cutover later. Past days (including 14 Dec and 17 Dec) remain untouched.

### (f) Enable the safety switch & scheduler (Super Admin only)
```sql
SELECT public.set_auto_charges_enabled(true);
```
- If `pg_cron` is installed, `0012` already schedules `teamattend_daily_absent_check` at `45 18 * * *` (00:15 IST daily).
- If `pg_cron` is **not** installed, deploy `supabase/functions/auto-absent-leave`, set `AUTO_ABSENT_CRON_SECRET` only in Edge Function secrets, and invoke it daily at 00:15 IST.

---

## What happens if the client is deployed BEFORE the SQL?

Safe — nothing crashes:
1. `fetchActiveSettings()` calls `get_auto_charge_config()` inside a `try/catch`; when the RPC does not exist yet, it silently defaults to `autoChargesEnabled = false` and `autoHalfDayCutoverDate = null`.
2. Because `autoHalfDayCutoverDate` is `null`, `isShiftRuleActive()` returns `false` for every date, so `workedTime`, `evaluateDay`, `mobileCalendarMap`, `MobileAttendanceCalendar`, and `DayDetailSheet` keep **exact pre-`0012` behavior**.
3. `notifications.service.ts` intentionally omits `derived_leave_day_id` from its `SELECT` list, so even notification loading stays compatible before `0012` is applied. Still, always follow step (b) → step (c) so the new RPCs and notification kinds are live when the client ships.

## Known Limits

- **Approved half-day leave with no check-in** does not automatically charge the other half of the day. If an employee has an approved half-day leave and never punches in, the unworked other half must be handled manually by an admin.

## Rollback

[0012_auto_half_day_and_absent_leave_rollback.sql](file:///d:/Per/teamattend/supabase/rollbacks/0012_auto_half_day_and_absent_leave_rollback.sql) is self-contained (contains the exact pre-`0012` function bodies) and requires no backup table. It disables `auto_charges_enabled`, drops all new functions, restores all 8 replaced functions and their ACLs, and narrows constraints/columns only when zero `0012`-only rows exist.
