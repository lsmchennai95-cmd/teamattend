import { useState, type FormEvent } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet } from '@/components/mobile';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { validateEmployeeInput, type EmployeeInput } from '@/services/employees/employeeValidation';
import { subscribePolicies } from '@/services/supabase/leave-policy.service';
import type { WithId } from '@/services/supabase/realtime';
import type { EmploymentType, LeavePolicy } from '@/types';
import { officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

export function AddEmployeeSheet({
  open,
  onClose,
  existingEmployeeIds,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  existingEmployeeIds: string[];
  onSubmit: (input: EmployeeInput) => Promise<void>;
}) {
  const policies = useLiveQuery<WithId<LeavePolicy>[]>(subscribePolicies, []);
  const [input, setInput] = useState<EmployeeInput>({
    employeeId: '',
    name: '',
    email: '',
    employmentType: 'Trainee',
    joiningDate: officeToday(),
    assignedPolicyId: '',
    accountStatus: 'active',
    department: '',
  });
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof EmployeeInput>(key: K, value: EmployeeInput[K]) =>
    setInput((s) => ({ ...s, [key]: value }));

  const matchingPolicies = policies.data.filter(
    (p) => p.employmentType === input.employmentType && p.status === 'active',
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problems = validateEmployeeInput(input, existingEmployeeIds);
    setErrors(problems);
    if (problems.length) return;
    setBusy(true);
    try {
      await onSubmit(input);
      onClose();
    } catch (err) {
      setErrors([toErrorMessage(err, 'Could not add employee.')]);
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      title="Add employee"
      subtitle="Sends an email invitation so the employee can set their password."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="m-add-employee-form" className="m-pill-btn primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create & invite'}
          </button>
        </>
      }
    >
      <form id="m-add-employee-form" className="m-stack" onSubmit={submit}>
        <div className="m-info-banner">Employee ID is generated automatically (TA-0001, TA-0002…).</div>

        <label className="m-field">
          Full name
          <input value={input.name} onChange={(e) => set('name', e.target.value)} maxLength={100} required />
        </label>

        <label className="m-field">
          Work email
          <input type="email" value={input.email} onChange={(e) => set('email', e.target.value)} required />
        </label>

        <div className="m-grid-2">
          <label className="m-field">
            Employment type
            <select
              value={input.employmentType}
              onChange={(e) => {
                set('employmentType', e.target.value as EmploymentType);
                set('assignedPolicyId', '');
              }}
            >
              <option value="Trainee">Trainee</option>
              <option value="Permanent">Permanent</option>
            </select>
          </label>
          <label className="m-field">
            Joining date
            <input
              type="date"
              value={input.joiningDate}
              onChange={(e) => set('joiningDate', e.target.value)}
              required
            />
          </label>
        </div>

        <label className="m-field">
          Leave policy
          <select value={input.assignedPolicyId} onChange={(e) => set('assignedPolicyId', e.target.value)}>
            <option value="">Default for {input.employmentType}</option>
            {matchingPolicies.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="m-field">
          Department
          <input
            value={input.department}
            onChange={(e) => set('department', e.target.value)}
            maxLength={60}
            placeholder="Engineering, Operations…"
          />
        </label>

        {errors.length > 0 && <Alert tone="error">{errors.join(' ')}</Alert>}
      </form>
    </BottomSheet>
  );
}
