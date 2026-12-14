import type { AccountStatus, EmploymentType } from '@/types';

/** Fields an admin provides when creating or approving an employee. */
export interface EmployeeInput {
  /** Blank = allocate the next generated ID (TA-0001, TA-0002, …) from counters/employeeId. */
  employeeId: string;
  name: string;
  email: string;
  employmentType: EmploymentType;
  joiningDate: string;
  assignedPolicyId: string;
  accountStatus: AccountStatus;
  /** Optional team or department (used by report filters). */
  department?: string;
}

/** Fields an admin may change on an existing employee (ID, email and role never change). */
export interface EmployeeEdit {
  name: string;
  employmentType: EmploymentType;
  joiningDate: string;
  department: string;
}

/** Problems with an edit; empty when valid. Mirrors validEmployeeProfile() in firestore.rules. */
export function validateEmployeeEdit(edit: EmployeeEdit): string[] {
  const errors: string[] = [];
  const name = edit.name.trim();
  if (!name) errors.push('Name is required.');
  else if (name.length > 100) errors.push('Name must be 100 characters or fewer.');
  if (edit.employmentType !== 'Trainee' && edit.employmentType !== 'Permanent') errors.push('Choose an employment type.');
  if (!ISO_DATE.test(edit.joiningDate)) errors.push('Joining date is required.');
  if (edit.department.trim().length > 80) errors.push('Department must be 80 characters or fewer.');
  return errors;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Trims/normalises input. Mirrors the validEmployeeProfile() checks in firestore.rules. */
export function normalizeEmployeeInput(input: EmployeeInput): EmployeeInput {
  return {
    ...input,
    employeeId: input.employeeId.trim().toUpperCase(),
    name: input.name.trim().replace(/\s+/g, ' '),
    email: input.email.trim().toLowerCase(),
    assignedPolicyId: input.assignedPolicyId.trim(),
    department: input.department?.trim() || undefined,
  };
}

/** Returns a list of problems; empty when the input is valid. */
export function validateEmployeeInput(raw: EmployeeInput, existingEmployeeIds: Iterable<string> = []): string[] {
  const input = normalizeEmployeeInput(raw);
  const errors: string[] = [];
  // Blank = generate the next TA-0001-style ID when saving.
  if (input.employeeId && input.employeeId.length > 40) errors.push('Employee ID must be 40 characters or fewer.');
  else if (input.employeeId && [...existingEmployeeIds].some((id) => id.toUpperCase() === input.employeeId))
    errors.push(`Employee ID ${input.employeeId} is already in use.`);
  if (!input.name) errors.push('Name is required.');
  else if (input.name.length > 100) errors.push('Name must be 100 characters or fewer.');
  if (!EMAIL.test(input.email)) errors.push('Enter a valid email address.');
  if (input.employmentType !== 'Trainee' && input.employmentType !== 'Permanent')
    errors.push('Choose an employment type.');
  if (!ISO_DATE.test(input.joiningDate)) errors.push('Joining date is required.');
  if (input.accountStatus !== 'active' && input.accountStatus !== 'inactive') errors.push('Choose a status.');
  if ((input.department ?? '').length > 80) errors.push('Department must be 80 characters or fewer.');
  return errors;
}
