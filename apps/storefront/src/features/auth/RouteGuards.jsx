import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { LoadingState } from '../../components/ui/index.js';
import { getSafeRedirectPath } from './authValidation.js';

export function ProtectedRoute({ children }) {
  const { isAuthenticated, isInitializing } = useAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Checking your session..." />
      </div>
    );
  }

  if (!isAuthenticated) {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" state={{ from }} replace />;
  }

  return children;
}

export function GuestOnlyRoute({ children }) {
  const { isAuthenticated, isInitializing } = useAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Checking your session..." />
      </div>
    );
  }

  if (isAuthenticated) {
    const destination = getSafeRedirectPath(location.state?.from, '/account');
    return <Navigate to={destination} replace />;
  }

  return children;
}
