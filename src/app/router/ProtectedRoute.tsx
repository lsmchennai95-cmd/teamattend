import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { LoadingScreen } from '@/components/feedback/LoadingScreen';
import { StatusScreen } from '@/components/feedback/StatusScreen';
import { useSession } from '@/features/auth/hooks/useSession';
import { signOut } from '@/features/auth/services/authService';
import { areaForRole, roleHome, safeRedirect, type Area } from '@/features/auth/roleHome';
import { can, type Capability } from '@/lib/permissions';

const SignOutButton = () => (
  <button className="btn ghost" onClick={() => void signOut()}>
    Sign out
  </button>
);

/**
 * Authentication + role guard for a route subtree. This only controls navigation;
 * Firestore Security Rules are the actual access control.
 */
export function RequireRole({ area }: { area: Area }) {
  const { user, profile, isAdminClaim, loading, error } = useSession();
  const location = useLocation();

  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  if (error)
    return (
      <StatusScreen title="Could not load your profile" action={<SignOutButton />}>
        {error}
      </StatusScreen>
    );
  if (!profile)
    return (
      <StatusScreen title="Profile setup required" action={<SignOutButton />}>
        Your account is signed in, but it is not linked to an employee profile. Ask your TeamAttend administrator to
        complete setup.
      </StatusScreen>
    );
  if (profile.accountStatus !== 'active')
    return (
      <StatusScreen title="Account inactive" action={<SignOutButton />}>
        Your TeamAttend account is inactive. Contact your administrator if you believe this is a mistake.
      </StatusScreen>
    );
  if (areaForRole(profile.role) !== area) return <Navigate to={roleHome(profile.role)} replace />;
  if (area === 'admin' && !isAdminClaim)
    return (
      <StatusScreen title="Admin access not yet active" action={<SignOutButton />}>
        Your profile has the admin role, but your sign-in token lacks the <code>admin</code> custom claim that Firestore
        rules require. Run the provisioning script (docs/FIREBASE_SETUP.md), then sign out and back in.
      </StatusScreen>
    );
  return <Outlet />;
}

/** Capability guard inside an area (e.g. Audit Logs needs the Super Admin claim). */
export function RequireCapability({ cap }: { cap: Capability }) {
  const { claims, profile } = useSession();
  if (!can(claims, cap)) return <Navigate to={profile ? roleHome(profile.role) : '/'} replace />;
  return <Outlet />;
}

/** Login page wrapper: a resolved session is sent to its role home (or the page it came from). */
export function PublicOnlyRoute() {
  const { user, profile, loading } = useSession();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;

  if (user && loading) return <LoadingScreen label="Signing you in" />;
  if (user) return <Navigate to={profile ? safeRedirect(profile.role, from) : '/employee/dashboard'} replace />;
  return <Outlet />;
}

/** `/` — send each visitor to the right place. */
export function RoleHomeRedirect() {
  const { user, profile, loading } = useSession();
  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={profile ? roleHome(profile.role) : '/employee/dashboard'} replace />;
}
