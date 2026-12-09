import { describe, expect, it } from 'vitest';
import { areaForRole, isAdminRole, roleHome, roleLabel, safeRedirect } from '@/features/auth/roleHome';
import {
  normalizeEmployeeInput,
  validateEmployeeInput,
  type EmployeeInput,
} from '@/services/employees/employeeValidation';

const valid: EmployeeInput = {
  employeeId: 'e-001',
  name: ' Asha  Kumar ',
  email: ' Asha@Example.com ',
  employmentType: 'Trainee',
  joiningDate: '2026-12-09',
  assignedPolicyId: '',
  accountStatus: 'active',
};

describe('employee input', () => {
  it('normalises id, name and email', () =>
    expect(normalizeEmployeeInput(valid)).toMatchObject({
      employeeId: 'E-001',
      name: 'Asha Kumar',
      email: 'asha@example.com',
    }));
  it('accepts a valid employee', () => expect(validateEmployeeInput(valid)).toEqual([]));
  it('rejects a duplicate employee id case-insensitively', () =>
    expect(validateEmployeeInput(valid, ['E-001'])).toContain('Employee ID E-001 is already in use.'));
  it('rejects a bad email', () =>
    expect(validateEmployeeInput({ ...valid, email: 'nope' })).toContain('Enter a valid email address.'));
  it('rejects a missing name and joining date', () =>
    expect(validateEmployeeInput({ ...valid, name: '  ', joiningDate: '' })).toEqual([
      'Name is required.',
      'Joining date is required.',
    ]));
});

describe('roles', () => {
  it('treats super_admin and admin as admin roles', () => {
    expect(isAdminRole('super_admin')).toBe(true);
    expect(isAdminRole('admin')).toBe(true);
    expect(isAdminRole('employee')).toBe(false);
  });
  it('sends a super admin to /admin/dashboard', () => expect(roleHome('super_admin')).toBe('/admin/dashboard'));
  it('maps super admins to the admin area', () => expect(areaForRole('super_admin')).toBe('admin'));
  it('honours admin-area redirects for super admins', () =>
    expect(safeRedirect('super_admin', '/admin/employees')).toBe('/admin/employees'));
  it('labels roles for display', () => expect(roleLabel('super_admin')).toBe('Super Administrator'));
});
