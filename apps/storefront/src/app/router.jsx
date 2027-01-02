import { createBrowserRouter } from 'react-router-dom';
import { StorefrontLayout } from '../components/layout/StorefrontLayout.jsx';
import { HomePage } from '../pages/HomePage.jsx';
import { ProductsPage } from '../pages/ProductsPage.jsx';
import { ProductDetailPage } from '../pages/ProductDetailPage.jsx';
import { CategoriesPage } from '../pages/CategoriesPage.jsx';
import { BrandsPage } from '../pages/BrandsPage.jsx';
import { CartPage } from '../pages/CartPage.jsx';
import { LoginPage } from '../pages/LoginPage.jsx';
import { RegisterPage } from '../pages/RegisterPage.jsx';
import { AccountPage } from '../pages/AccountPage.jsx';
import { OrdersPage } from '../pages/OrdersPage.jsx';
import { OrderDetailPage } from '../pages/OrderDetailPage.jsx';
import { GuestOrderLookupPage } from '../pages/GuestOrderLookupPage.jsx';
import { CheckoutPage } from '../pages/CheckoutPage.jsx';
import { OrderConfirmationPage } from '../pages/OrderConfirmationPage.jsx';
import { GuestOnlyRoute, ProtectedRoute } from '../features/auth/RouteGuards.jsx';
import { NotFoundPage } from '../pages/NotFoundPage.jsx';

export const routeDefinitions = [
  {
    path: '/',
    element: <StorefrontLayout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'products', element: <ProductsPage /> },
      { path: 'products/:slug', element: <ProductDetailPage /> },
      { path: 'categories', element: <CategoriesPage /> },
      { path: 'brands', element: <BrandsPage /> },
      {
        path: 'cart',
        element: (
          <ProtectedRoute>
            <CartPage />
          </ProtectedRoute>
        ),
      },
      {
        path: 'login',
        element: (
          <GuestOnlyRoute>
            <LoginPage />
          </GuestOnlyRoute>
        ),
      },
      {
        path: 'register',
        element: (
          <GuestOnlyRoute>
            <RegisterPage />
          </GuestOnlyRoute>
        ),
      },
      {
        path: 'account',
        element: (
          <ProtectedRoute>
            <AccountPage />
          </ProtectedRoute>
        ),
      },
      {
        path: 'account/orders',
        element: (
          <ProtectedRoute>
            <OrdersPage />
          </ProtectedRoute>
        ),
      },
      {
        path: 'account/orders/:orderId',
        element: (
          <ProtectedRoute>
            <OrderDetailPage />
          </ProtectedRoute>
        ),
      },
      {
        path: 'checkout',
        element: (
          <ProtectedRoute>
            <CheckoutPage />
          </ProtectedRoute>
        ),
      },
      {
        path: 'orders/lookup',
        element: <GuestOrderLookupPage />,
      },
      {
        path: 'orders/:orderRef',
        element: <OrderConfirmationPage />,
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export function createStorefrontRouter() {
  return createBrowserRouter(routeDefinitions);
}
