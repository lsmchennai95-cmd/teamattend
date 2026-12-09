import { describe, expect, it } from 'vitest';
import { roleHome, safeRedirect } from '@/features/auth/roleHome';

describe('role-based redirects', () => {
  it('sends admins to the admin dashboard', () => expect(roleHome('admin')).toBe('/admin/dashboard'));
  it('sends employees to the employee dashboard', () => expect(roleHome('employee')).toBe('/employee/dashboard'));
  it('honours a redirect within the user’s own area', () =>
    expect(safeRedirect('employee', '/employee/leave')).toBe('/employee/leave'));
  it('ignores a redirect into another role’s area', () =>
    expect(safeRedirect('employee', '/admin/reports')).toBe('/employee/dashboard'));
  it('ignores external-looking redirects', () =>
    expect(safeRedirect('admin', '//evil.example')).toBe('/admin/dashboard'));
});
