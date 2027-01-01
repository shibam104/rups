import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, MapPin } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useFeedback } from '../context/FeedbackContext.jsx';
import { PasswordInput } from '../features/auth/PasswordInput.jsx';
import {
  getSafeRedirectPath,
  mapApiFieldErrors,
  validateLoginForm,
} from '../features/auth/authValidation.js';
import { Button, Card, Input } from '../components/ui/index.js';

export function LoginPage() {
  const { login, sessionError, refreshSession } = useAuth();
  const { notify } = useFeedback();
  const location = useLocation();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [retryingSession, setRetryingSession] = useState(false);
  const submittingRef = useRef(false);

  const destination = getSafeRedirectPath(location.state?.from, '/account');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    setFormError('');
    const result = validateLoginForm({ email, password });
    setFieldErrors(result.errors);
    if (!result.valid) return;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const signedInUser = await login(result.values);
      notify(`Welcome back, ${signedInUser.name.split(' ')[0]}.`, { tone: 'success' });
      navigate(destination, { replace: true });
    } catch (err) {
      const mapped = mapApiFieldErrors(err);
      if (Object.keys(mapped).length > 0) {
        setFieldErrors(mapped);
      }
      setFormError(getUserFriendlyErrorMessage(err, 'Unable to sign in. Please try again.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRetrySession = async () => {
    if (retryingSession) return;
    setRetryingSession(true);
    try {
      const res = await refreshSession();
      if (res.status === 'authenticated' && res.user?.role === 'customer') {
        navigate(destination, { replace: true });
      }
    } finally {
      setRetryingSession(false);
    }
  };

  return (
    <div className="store-container flex justify-center py-12 sm:py-16">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <h1 className="font-display text-4xl font-semibold text-ink">Sign In</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Access your customer profile and sync your pickup shopping bag.
          </p>
        </div>

        {sessionError ? (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning-soft p-4 text-sm text-warning"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{sessionError}</span>
            </div>
            <div>
              <Button
                variant="secondary"
                size="sm"
                loading={retryingSession}
                onClick={handleRetrySession}
              >
                Retry session check
              </Button>
            </div>
          </div>
        ) : null}

        <Card>
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {formError ? (
              <div
                role="alert"
                className="rounded-md border border-danger/25 bg-danger-soft/70 px-3.5 py-2.5 text-sm text-danger"
              >
                {formError}
              </div>
            ) : null}

            <Input
              label="Email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: '' }));
              }}
              error={fieldErrors.email}
              disabled={submitting}
              placeholder="you@example.com"
            />

            <PasswordInput
              label="Password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: '' }));
              }}
              error={fieldErrors.password}
              disabled={submitting}
            />

            <Button type="submit" size="lg" className="w-full" loading={submitting}>
              Sign In
            </Button>
          </form>

          <p className="mt-5 text-center text-sm text-ink-muted">
            New to {appConfig.storeName}?{' '}
            <Link
              to="/register"
              state={location.state?.from ? { from: destination } : undefined}
              className="font-medium text-accent hover:underline"
            >
              Create an account
            </Link>
          </p>
        </Card>

        <div className="flex items-start gap-2 rounded-md border border-border bg-subtle/60 p-3 text-xs text-ink-muted">
          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>{appConfig.pickupLabel}</span>
        </div>
      </div>
    </div>
  );
}
