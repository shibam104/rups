import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogOut, MapPin, ShoppingBag } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useFeedback } from '../context/FeedbackContext.jsx';
import { PasswordInput } from '../features/auth/PasswordInput.jsx';
import {
  mapApiFieldErrors,
  validateChangePasswordForm,
  validateProfileForm,
} from '../features/auth/authValidation.js';
import { Button, Card, ErrorState, Input, LoadingState } from '../components/ui/index.js';

export function AccountPage() {
  const { user, fetchProfile, updateProfile, changePassword, logout } = useAuth();
  const { notify } = useFeedback();
  const navigate = useNavigate();

  const [loadingProfile, setLoadingProfile] = useState(true);
  const [profileLoadError, setProfileLoadError] = useState('');

  const [name, setName] = useState(user?.name || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [profileErrors, setProfileErrors] = useState({});
  const [profileFormError, setProfileFormError] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const savingProfileRef = useRef(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordErrors, setPasswordErrors] = useState({});
  const [passwordFormError, setPasswordFormError] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const changingPasswordRef = useRef(false);

  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const signingOutRef = useRef(false);

  const loadProfile = async (signal = undefined) => {
    setLoadingProfile(true);
    setProfileLoadError('');
    try {
      const profile = await fetchProfile(signal);
      if (profile) {
        setName(profile.name || '');
        setPhone(profile.phone || '');
      }
    } catch (err) {
      if (err?.isAborted) return;
      setProfileLoadError(
        getUserFriendlyErrorMessage(err, 'Unable to load your profile right now.')
      );
    } finally {
      setLoadingProfile(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void loadProfile(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    if (savingProfileRef.current) return;

    setProfileFormError('');
    const result = validateProfileForm({ name, phone });
    setProfileErrors(result.errors);
    if (!result.valid) return;

    savingProfileRef.current = true;
    setSavingProfile(true);
    try {
      const updated = await updateProfile(result.values);
      setName(updated?.name || result.values.name);
      setPhone(updated?.phone || '');
      notify('Profile updated.', { tone: 'success' });
    } catch (err) {
      const mapped = mapApiFieldErrors(err);
      if (Object.keys(mapped).length > 0) {
        setProfileErrors(mapped);
      }
      setProfileFormError(
        getUserFriendlyErrorMessage(err, 'Could not update your profile. Please try again.')
      );
    } finally {
      savingProfileRef.current = false;
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (changingPasswordRef.current) return;

    setPasswordFormError('');
    const result = validateChangePasswordForm({
      currentPassword,
      newPassword,
      confirmNewPassword,
    });
    setPasswordErrors(result.errors);
    if (!result.valid) return;

    changingPasswordRef.current = true;
    setChangingPassword(true);
    try {
      await changePassword(result.values);
      navigate('/login', { replace: true });
    } catch (err) {
      const mapped = mapApiFieldErrors(err);
      if (Object.keys(mapped).length > 0) {
        setPasswordErrors(mapped);
      }
      setPasswordFormError(
        getUserFriendlyErrorMessage(err, 'Could not update your password. Please try again.')
      );
    } finally {
      changingPasswordRef.current = false;
      setChangingPassword(false);
    }
  };

  const handleLogout = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setLogoutError('');
    setSigningOut(true);
    try {
      await logout();
      notify('You have been signed out.', { tone: 'info' });
      navigate('/', { replace: true });
    } catch (err) {
      const msg = getUserFriendlyErrorMessage(
        err,
        'Could not complete sign-out right now. Please try again.'
      );
      setLogoutError(msg);
      notify(msg, { tone: 'error' });
    } finally {
      signingOutRef.current = false;
      setSigningOut(false);
    }
  };

  if (loadingProfile) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Loading your account..." />
      </div>
    );
  }

  return (
    <div className="store-container py-10 sm:py-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <h1 className="font-display text-4xl font-semibold text-ink sm:text-5xl">My Account</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Manage your contact information and password for in-store pickup orders.
          </p>
        </div>

        <Button variant="secondary" size="sm" loading={signingOut} onClick={handleLogout}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          Sign Out
        </Button>
      </div>

      {logoutError ? (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-danger/25 bg-danger-soft/70 px-4 py-3 text-sm text-danger"
        >
          {logoutError}
        </div>
      ) : null}

      {profileLoadError ? (
        <div className="mb-6">
          <ErrorState
            title="Could not load latest profile"
            message={profileLoadError}
            onRetry={() => loadProfile()}
          />
        </div>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[1fr_340px]">
        <div className="space-y-6">
          <Card>
            <h2 className="font-display text-2xl font-semibold text-ink">Profile Details</h2>
            <form onSubmit={handleSaveProfile} noValidate className="mt-4 space-y-4">
              {profileFormError ? (
                <div
                  role="alert"
                  className="rounded-md border border-danger/25 bg-danger-soft/70 px-3.5 py-2.5 text-sm text-danger"
                >
                  {profileFormError}
                </div>
              ) : null}

              <Input
                label="Email"
                name="email"
                type="email"
                value={user?.email || ''}
                disabled
                hint="Email addresses cannot be changed from your profile."
              />

              <Input
                label="Full name"
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (profileErrors.name) setProfileErrors((prev) => ({ ...prev, name: '' }));
                }}
                error={profileErrors.name}
                disabled={savingProfile}
              />

              <Input
                label="Phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (profileErrors.phone) setProfileErrors((prev) => ({ ...prev, phone: '' }));
                }}
                error={profileErrors.phone}
                hint="Leave blank to remove your saved phone number."
                disabled={savingProfile}
              />

              <Button type="submit" loading={savingProfile}>
                Save Changes
              </Button>
            </form>
          </Card>

          <Card>
            <h2 className="font-display text-2xl font-semibold text-ink">Change Password</h2>
            <p className="mt-1 text-xs text-ink-muted">
              Changing your password signs you out of all active sessions. You will need to sign in
              again.
            </p>

            <form onSubmit={handleChangePassword} noValidate className="mt-4 space-y-4">
              {passwordFormError ? (
                <div
                  role="alert"
                  className="rounded-md border border-danger/25 bg-danger-soft/70 px-3.5 py-2.5 text-sm text-danger"
                >
                  {passwordFormError}
                </div>
              ) : null}

              <PasswordInput
                label="Current password"
                name="currentPassword"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (passwordErrors.currentPassword) {
                    setPasswordErrors((prev) => ({ ...prev, currentPassword: '' }));
                  }
                }}
                error={passwordErrors.currentPassword}
                disabled={changingPassword}
              />

              <PasswordInput
                label="New password"
                name="newPassword"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (passwordErrors.newPassword) {
                    setPasswordErrors((prev) => ({ ...prev, newPassword: '' }));
                  }
                }}
                error={passwordErrors.newPassword}
                hint="At least 8 characters."
                disabled={changingPassword}
              />

              <PasswordInput
                label="Confirm new password"
                name="confirmNewPassword"
                autoComplete="new-password"
                required
                value={confirmNewPassword}
                onChange={(e) => {
                  setConfirmNewPassword(e.target.value);
                  if (passwordErrors.confirmNewPassword) {
                    setPasswordErrors((prev) => ({ ...prev, confirmNewPassword: '' }));
                  }
                }}
                error={passwordErrors.confirmNewPassword}
                disabled={changingPassword}
              />

              <Button type="submit" variant="secondary" loading={changingPassword}>
                Update Password
              </Button>
            </form>
          </Card>
        </div>

        <div className="space-y-4">
          <Card className="h-fit">
            <h2 className="font-display text-2xl font-semibold text-ink">Pickup Bag</h2>
            <p className="mt-2 text-sm text-ink-muted">
              Your bag stays synced with your customer account across visits.
            </p>
            <div className="mt-4">
              <Link
                to="/cart"
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-border bg-surface px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:bg-subtle"
              >
                <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                View Shopping Bag
              </Link>
            </div>
          </Card>

          <Card className="h-fit">
            <h2 className="font-display text-2xl font-semibold text-ink">My Orders</h2>
            <p className="mt-2 text-sm text-ink-muted">
              Review your past and active in-store pickup orders and payment statuses.
            </p>
            <div className="mt-4">
              <Link
                to="/account/orders"
                className="inline-flex w-full items-center justify-center rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
              >
                View My Orders
              </Link>
            </div>
            <div className="mt-4 flex items-start gap-2 rounded-md border border-border bg-subtle/60 p-3 text-xs text-ink-muted">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{appConfig.pickupLabel}</span>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
