import { RouterProvider } from 'react-router-dom';
import { AdminAuthProvider } from '../context/AdminAuthContext.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import { createAdminRouter } from './router.jsx';

const router = createAdminRouter();

export function App() {
  return (
    <ErrorBoundary>
      <AdminAuthProvider>
        <RouterProvider router={router} />
      </AdminAuthProvider>
    </ErrorBoundary>
  );
}
