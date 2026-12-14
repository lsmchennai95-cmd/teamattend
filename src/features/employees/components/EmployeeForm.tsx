import { useState, type FormEvent } from 'react';
import { ArrowRight, ShieldCheck, Users } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { Drawer } from '@/components/ui/Dialog';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/services/supabase/realtime';
import { subscribePolicies } from '@/services/supabase/leave-policy.service';
import { validateEmployeeInput, type EmployeeInput } from '@/services/employees/employeeValidation';
import type { LeavePolicy, RegistrationRequest } from '@/types';
import { officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

interface Props {
  /** When set, the form approves this pending request (name/email come from it). */
  request?: RegistrationRequest;
  existingEmployeeIds: string[];
  onSubmit: (input: EmployeeInput) => Promise<void>;
  onClose: () => void;
}

export function EmployeeForm({ request, existingEmployeeIds, onSubmit, onClose }: Props) {
  const policies = useLiveQuery<WithId<LeavePolicy>[]>(subscribePolicies, []);
  const [input, setInput] = useState<EmployeeInput>({
    employeeId: '',
    name: request?.name ?? '',
    email: request?.email ?? '',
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
    } catch (err) {
      setErrors([toErrorMessage(err, 'Could not save the employee.')]);
      setBusy(false);
    }
  };

  return (
    <Drawer
      open
      wide
      title={request ? 'Approve access request' : 'Add employee'}
      description={
        request
          ? 'Link this signed-up account to a new employee profile.'
          : 'Creates the sign-in account and emails the employee a link to set their password.'
      }
      onClose={onClose}
    >
      <form className="leave-form" onSubmit={submit}>
        <div className="form-two">
          <label>
            Full name
            <input value={input.name} onChange={(e) => set('name', e.target.value)} maxLength={100} required />
          </label>
          <label>
            Work email
            <input
              type="email"
              value={input.email}
              onChange={(e) => set('email', e.target.value)}
              readOnly={Boolean(request)}
              required
            />
          </label>
        </div>
        <div className="form-two">
          <label>
            Employee ID
            <input
              value={input.employeeId}
              onChange={(e) => set('employeeId', e.target.value)}
              maxLength={40}
              placeholder="Leave blank to generate (TA-0001…)"
            />
          </label>
          <label>
            Joining date
            <input
              type="date"
              value={input.joiningDate}
              onChange={(e) => set('joiningDate', e.target.value)}
              required
            />
          </label>
        </div>
        <div className="form-two">
          <label>
            Employment type
            <select
              value={input.employmentType}
              onChange={(e) => {
                set('employmentType', e.target.value as EmployeeInput['employmentType']);
                set('assignedPolicyId', '');
              }}
            >
              <option>Trainee</option>
              <option>Permanent</option>
            </select>
          </label>
          <label>
            Leave policy
            <select value={input.assignedPolicyId} onChange={(e) => set('assignedPolicyId', e.target.value)}>
              <option value="">Not assigned</option>
              {matchingPolicies.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Department (optional)
          <input
            value={input.department ?? ''}
            onChange={(e) => set('department', e.target.value)}
            maxLength={80}
          />
        </label>
        {errors.length > 0 && <Alert tone="error">{errors.join(' ')}</Alert>}
        <div className="action-row">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            <Users size={15} />
            {busy ? 'Saving…' : request ? 'Approve and create profile' : 'Create employee'}
            <ArrowRight size={15} />
          </button>
        </div>
      </form>
      <div className="leave-footnote" style={{ marginTop: 14 }}>
        <ShieldCheck size={14} /> Employees always get the employee role. Administrators are provisioned only with the
        Admin SDK scripts.
      </div>
    </Drawer>
  );
}
