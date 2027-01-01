import { createBrowserRouter } from 'react-router-dom';
import {
  AdminGuestOnlyRoute,
  AdminProtectedRoute,
} from '../features/auth/AdminRouteGuards.jsx';
import { AdminLayout } from '../components/layout/AdminLayout.jsx';
import { AdminLoginPage } from '../pages/AdminLoginPage.jsx';
import { OverviewPage } from '../pages/OverviewPage.jsx';
import { CategoriesPage } from '../pages/CategoriesPage.jsx';
import { BrandsPage } from '../pages/BrandsPage.jsx';
import { ProductsPage } from '../pages/ProductsPage.jsx';
import { ProductDetailPage } from '../pages/ProductDetailPage.jsx';
import { InventoryPage } from '../pages/InventoryPage.jsx';
import { OrdersPage } from '../pages/OrdersPage.jsx';
import { OrderDetailPage } from '../pages/OrderDetailPage.jsx';
import { MediaPage } from '../pages/MediaPage.jsx';
import { SettingsPage } from '../pages/SettingsPage.jsx';
import { NotFoundPage } from '../pages/NotFoundPage.jsx';

export const adminRouteDefinitions = [
  {
    path: '/login',
    element: (
      <AdminGuestOnlyRoute>
        <AdminLoginPage />
      </AdminGuestOnlyRoute>
    ),
  },
  {
    path: '/',
    element: (
      <AdminProtectedRoute>
        <AdminLayout />
      </AdminProtectedRoute>
    ),
    children: [
      { index: true, element: <OverviewPage /> },
      { path: 'products', element: <ProductsPage /> },
      { path: 'products/:identifier', element: <ProductDetailPage /> },
      { path: 'categories', element: <CategoriesPage /> },
      { path: 'brands', element: <BrandsPage /> },
      { path: 'inventory', element: <InventoryPage /> },
      { path: 'orders', element: <OrdersPage /> },
      { path: 'orders/:orderId', element: <OrderDetailPage /> },
      { path: 'media', element: <MediaPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export function createAdminRouter() {
  return createBrowserRouter(adminRouteDefinitions);
}
