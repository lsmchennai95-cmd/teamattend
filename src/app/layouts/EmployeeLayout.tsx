import { EMPLOYEE_NAV } from '../router/navigation';
import { WorkspaceLayout } from './WorkspaceLayout';

export default function EmployeeLayout() {
  return <WorkspaceLayout sections={EMPLOYEE_NAV} />;
}
