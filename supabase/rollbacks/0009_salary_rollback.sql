-- Rollback: 0009_salary_rollback.sql
-- WARNING: Take a full database backup before running this rollback!
--          Dropping public.employee_salaries permanently deletes all stored employee salary history.
-- DO NOT RUN AUTOMATICALLY — review and approve before executing.

BEGIN;

DROP FUNCTION IF EXISTS public.set_salary_rates(NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public.admin_list_salaries();
DROP FUNCTION IF EXISTS public.get_my_salary_report(DATE);
DROP FUNCTION IF EXISTS public.set_my_salary(NUMERIC, DATE);

DROP TABLE IF EXISTS public.employee_salaries;
DROP TABLE IF EXISTS public.salary_settings;

COMMIT;
