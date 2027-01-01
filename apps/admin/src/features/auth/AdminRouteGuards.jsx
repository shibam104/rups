import { Navigate, useLocation } from 'react-router-dom';
import { useAdminAuth } from '../../context/AdminAuthContext.jsx';
import { isAdminUser } from './roles.js';
import { LoadingState } from '../../components/ui/index.js';
import { getSafeRedirectPath } from './authValidation.js';

export function AdminProtectedRoute({ children }) {
  const { user, isAuthenticated, isInitializing } = useAdminAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <LoadingState message="Verifying admin session..." />
      </div>
    );
  }

  if (!isAuthenticated || !isAdminUser(user)) {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" state={{ from }} replace />;
  }

  return children;
}

export function AdminGuestOnlyRoute({ children }) {
  const { user, isAuthenticated, isInitializing } = useAdminAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <LoadingState message="Verifying admin session..." />
      </div>
    );
  }

  if (isAuthenticated && isAdminUser(user)) {
    const destination = getSafeRedirectPath(location.state?.from, '/');
    return <Navigate to={destination} replace />;
  }

  return children;
}
