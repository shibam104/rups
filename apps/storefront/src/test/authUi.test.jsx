import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { FeedbackProvider } from '../context/FeedbackContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { routeDefinitions } from '../app/router.jsx';
import * as authService from '../features/auth/authService.js';
import * as cartService from '../features/cart/cartService.js';
import { setAccessToken } from '../lib/tokenStore.js';
import { ApiError } from '../lib/errors.js';

const CUSTOMER = {
  id: 'cust-42',
  name: 'Meera Nair',
  email: 'meera@example.com',
  phone: '+919876543210',
  role: 'customer',
};

function renderAt(path, { autoRestore = false } = {}) {
  const router = createMemoryRouter(routeDefinitions, { initialEntries: [path] });
  return {
    router,
    ...render(
      <FeedbackProvider>
        <CartProvider>
          <AuthProvider autoRestore={autoRestore}>
            <RouterProvider router={router} />
          </AuthProvider>
        </CartProvider>
      </FeedbackProvider>
    ),
  };
}

describe('Auth UI, route protection & profile management (Milestone 4D)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates registration, toggles password visibility, submits, and redirects to intended destination', async () => {
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({
      data: { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 },
    });
    const regSpy = vi.spyOn(authService, 'registerCustomer').mockResolvedValueOnce({
      data: { user: CUSTOMER, accessToken: 'reg-jwt' },
    });
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue({ data: CUSTOMER });

    const { router } = renderAt('/account', { autoRestore: false });
    // Unauthenticated /account redirects to /login preserving destination
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));

    fireEvent.click(screen.getByRole('link', { name: /create an account/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/register'));

    // Submit empty -> field-level validation errors
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));
    expect(screen.getByText(/name is required/i)).toBeInTheDocument();
    expect(screen.getByText(/email is required/i)).toBeInTheDocument();
    expect(screen.getByText(/password is required/i)).toBeInTheDocument();

    // Password visibility toggle
    const pwdInput = screen.getByLabelText(/^Password/);
    expect(pwdInput).toHaveAttribute('type', 'password');
    const showButtons = screen.getAllByRole('button', { name: /show password/i });
    fireEvent.click(showButtons[0]);
    expect(pwdInput).toHaveAttribute('type', 'text');

    // Fill valid data with mismatched confirm password first
    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Meera Nair' } });
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'meera@example.com' } });
    fireEvent.change(screen.getByLabelText(/phone/i), { target: { value: '+919876543210' } });
    fireEvent.change(pwdInput, { target: { value: 'StrongPass123' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'Mismatch123' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));
    expect(screen.getByText(/passwords do not match/i)).toBeInTheDocument();
    expect(regSpy).not.toHaveBeenCalled();

    // Fix confirm password and submit -> redirects back to /account
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'StrongPass123' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
    expect(regSpy).toHaveBeenCalledWith({
      name: 'Meera Nair',
      email: 'meera@example.com',
      phone: '+919876543210',
      password: 'StrongPass123',
    });
    expect(await screen.findByRole('heading', { level: 1, name: /my account/i })).toBeInTheDocument();
  });

  it('validates login, prevents duplicate submissions, surfaces API errors, and keeps authenticated users out of /login', async () => {
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({
      data: { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 },
    });
    let resolveLogin;
    const loginSpy = vi.spyOn(authService, 'loginCustomer').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLogin = resolve;
        })
    );
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue({ data: CUSTOMER });

    const first = renderAt('/login', { autoRestore: false });
    const { router } = first;
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'bad-email' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(screen.getByText(/valid email/i)).toBeInTheDocument();
    expect(loginSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'meera@example.com' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'Password123' } });

    const submitBtn = screen.getByRole('button', { name: /sign in/i });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn); // duplicate click blocked synchronously
    expect(loginSpy).toHaveBeenCalledTimes(1);

    resolveLogin({ data: { user: CUSTOMER, accessToken: 'login-jwt' } });
    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));

    // Navigating back to /login while authenticated redirects to /account
    await act(async () => {
      await router.navigate('/login');
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
    first.unmount();

    // Wrong credentials error test on fresh guest render
    vi.spyOn(authService, 'loginCustomer').mockRejectedValueOnce(
      new ApiError('Invalid email or password', { status: 401, code: 'INVALID_CREDENTIALS' })
    );
    renderAt('/login', { autoRestore: false });
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'meera@example.com' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText(/invalid email or password/i)).toBeInTheDocument();
  });

  it('loads profile, keeps email read-only, updates name/phone, handles change-password revocation, and supports loading/error states', async () => {
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({
      data: { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 },
    });
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('restored-jwt');
      return { status: 'authenticated', accessToken: 'restored-jwt', user: CUSTOMER, error: null };
    });
    const fetchSpy = vi
      .spyOn(authService, 'fetchCurrentUser')
      .mockRejectedValueOnce(new ApiError('Temporary failure', { status: 503, code: 'UNAVAILABLE' }))
      .mockResolvedValueOnce({ data: CUSTOMER });
    const updateSpy = vi.spyOn(authService, 'updateCustomerProfile').mockResolvedValueOnce({
      data: { ...CUSTOMER, name: 'Meera K. Nair', phone: null },
    });
    const changePwdSpy = vi.spyOn(authService, 'changeCustomerPassword').mockResolvedValueOnce({
      data: { message: 'Password updated successfully.' },
    });

    const { router } = renderAt('/account', { autoRestore: true });

    // Error state with retry when GET /auth/me fails initially
    expect(await screen.findByText(/could not load latest profile/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));

    // Email is read-only/disabled
    expect(screen.getByLabelText(/^Email/)).toBeDisabled();

    // Update name & clear phone -> sends phone: null
    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Meera K. Nair' } });
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith({ name: 'Meera K. Nair', phone: null })
    );

    // Change password -> clears session and redirects to /login
    fireEvent.change(screen.getByLabelText(/current password/i), { target: { value: 'OldPass123' } });
    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: 'NewPass123' } });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), {
      target: { value: 'NewPass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    await waitFor(() => expect(changePwdSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.getByText(/password updated\. please sign in again/i)).toBeInTheDocument();
  });

  it('waits for session initialization on protected routes before deciding to redirect', async () => {
    let resolveRefresh;
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        })
    );

    const { router } = renderAt('/account', { autoRestore: true });
    expect(screen.getAllByText(/checking your session/i).length).toBeGreaterThanOrEqual(1);
    expect(router.state.location.pathname).toBe('/account');

    await act(async () => {
      resolveRefresh({
        status: 'unauthenticated',
        accessToken: null,
        user: null,
        error: new ApiError('No cookie', { status: 401, code: 'REFRESH_TOKEN_REQUIRED' }),
      });
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('keeps user on AccountPage when logout fails, blocks duplicate logout clicks, and redirects on confirmed logout', async () => {
    vi.spyOn(cartService, 'fetchServerCart').mockResolvedValue({
      data: { items: [], subtotalPaise: 0, itemCount: 0, cartVersion: 0 },
    });
    vi.spyOn(authService, 'refreshCustomerSession').mockImplementationOnce(async () => {
      setAccessToken('restored-jwt');
      return { status: 'authenticated', accessToken: 'restored-jwt', user: CUSTOMER, error: null };
    });
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue({ data: CUSTOMER });

    let rejectFirstLogout;
    const logoutSpy = vi
      .spyOn(authService, 'logoutCustomer')
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirstLogout = reject;
          })
      )
      .mockResolvedValueOnce({ data: null });

    const { router } = renderAt('/account', { autoRestore: true });
    expect(await screen.findByRole('heading', { level: 1, name: /my account/i })).toBeInTheDocument();

    const signOutBtn = screen.getByRole('button', { name: /sign out/i });
    fireEvent.click(signOutBtn);
    fireEvent.click(signOutBtn); // duplicate click blocked synchronously
    expect(logoutSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectFirstLogout(new ApiError('Server error', { status: 500, code: 'INTERNAL_ERROR' }));
    });
    const alerts = await screen.findAllByRole('alert');
    expect(alerts[0]).toHaveTextContent(/temporary issue/i);
    expect(screen.queryByText(/you have been signed out/i)).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/account');

    // Retry succeeds -> shows confirmation notification and redirects home
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
    await waitFor(() => expect(logoutSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(screen.getByText(/you have been signed out/i)).toBeInTheDocument();
  });
});
