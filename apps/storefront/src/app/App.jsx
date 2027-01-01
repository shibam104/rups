import { RouterProvider } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import { createStorefrontRouter } from './router.jsx';

const router = createStorefrontRouter();

export function App() {
  return (
    <ErrorBoundary>
      <FeedbackProvider>
        <CartProvider>
          <AuthProvider>
            <RouterProvider router={router} />
          </AuthProvider>
        </CartProvider>
      </FeedbackProvider>
    </ErrorBoundary>
  );
}
