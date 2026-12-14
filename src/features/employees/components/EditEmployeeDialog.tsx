import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Drawer } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import type { EmployeeEdit } from '@/services/employees/employeeValidation';
import type { UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { updateEmployee } from '@/services/supabase/employees.service';

/** Edit an employee's name, employment type, joining date and department. ID, email and role never change. */
export function EditEmployeeDialog({
  employee,
  actorUid,
  onClose,
}: {
  employee: UserProfile;
  actorUid: string;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [edit, setEdit] = useState<EmployeeEdit>({
    name: employee.name ?? '',
    employmentType: employee.employmentType,
    joiningDate: employee.joiningDate ?? '',
    department: employee.department ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof EmployeeEdit>(k: K, v: EmployeeEdit[K]) => setEdit((s) => ({ ...s, [k]: v }));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await updateEmployee(employee, edit, actorUid);
      notify(`${edit.name.trim()} updated.`);
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not update the employee.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open
      title={`Edit ${employee.name}`}
      description={`Employee ID ${employee.employeeId} and email ${employee.email} cannot be changed.`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </>
      }
    >
      <div className="leave-form">
        <div className="form-two">
          <label>
            Full name
            <input value={edit.name} maxLength={100} onChange={(e) => set('name', e.target.value)} />
          </label>
          <label>
            Department (optional)
            <input value={edit.department} maxLength={80} onChange={(e) => set('department', e.target.value)} />
          </label>
        </div>
        <div className="form-two">
          <label>
            Employment type
            <select
              value={edit.employmentType}
              onChange={(e) => set('employmentType', e.target.value as EmployeeEdit['employmentType'])}
            >
              <option>Trainee</option>
              <option>Permanent</option>
            </select>
          </label>
          <label>
            Joining date
            <input type="date" value={edit.joiningDate} onChange={(e) => set('joiningDate', e.target.value)} />
          </label>
        </div>
        <p className="leave-footnote">
          An assigned leave policy stays assigned when the employment type changes. To move someone to another
          policy (for example, trainee to permanent), use “Assign policy” with an effective date.
        </p>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Drawer>
  );
}
