import { ADMIN_NAV } from '../router/navigation';
import { WorkspaceLayout } from './WorkspaceLayout';

export default function AdminLayout() {
  return <WorkspaceLayout sections={ADMIN_NAV} />;
}
