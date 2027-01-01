import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import {
  getSafeRedirectPath,
  validateAdminLoginForm,
} from '../features/auth/authValidation.js';
import { Button, Card, Input, PasswordInput } from '../components/ui/index.js';

export function AdminLoginPage() {
  const {
    login,
    sessionError,
    accessDeniedMessage,
    sessionExpiredNotice,
    refreshSession,
  } = useAdminAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const submittingRef = useRef(false);

  const destination = getSafeRedirectPath(location.state?.from, '/');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    setFormError('');
    const result = validateAdminLoginForm({ email, password });
    setFieldErrors(result.errors);
    if (!result.valid) return;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      await login(result.values);
      navigate(destination, { replace: true });
    } catch (err) {
      setFormError(
        getUserFriendlyErrorMessage(err, 'Unable to sign in. Please verify your credentials.')
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRetrySession = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      const res = await refreshSession();
      if (res.status === 'authenticated') {
        navigate(destination, { replace: true });
      }
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-sidebar text-white">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="font-display text-4xl font-semibold text-ink">
            {appConfig.storeName}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Store Administration &amp; Staff Sign In
          </p>
        </div>

        {sessionExpiredNotice ? (
          <div
            role="status"
            className="rounded-md border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning"
          >
            {sessionExpiredNotice}
          </div>
        ) : null}

        {accessDeniedMessage && !formError ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            {accessDeniedMessage}
          </div>
        ) : null}

        {sessionError ? (
          <div
            role="alert"
            className="space-y-2 rounded-md border border-warning/30 bg-warning-soft p-4 text-sm text-warning"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{sessionError}</span>
            </div>
            <Button variant="secondary" size="sm" loading={retrying} onClick={handleRetrySession}>
              Retry Session Check
            </Button>
          </div>
        ) : null}

        <Card>
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {formError ? (
              <div
                role="alert"
                className="rounded-md border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
              >
                {formError}
              </div>
            ) : null}

            <Input
              label="Work email"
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
              placeholder="staff@example.com"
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

          <p className="mt-4 text-center text-xs text-ink-muted">
            Restricted to authorized store administrator and staff accounts. Customer accounts
            cannot access this console.
          </p>
        </Card>
      </div>
    </div>
  );
}
