import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { MapPin } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useFeedback } from '../context/FeedbackContext.jsx';
import { PasswordInput } from '../features/auth/PasswordInput.jsx';
import {
  getSafeRedirectPath,
  mapApiFieldErrors,
  validateRegisterForm,
} from '../features/auth/authValidation.js';
import { Button, Card, Input } from '../components/ui/index.js';

export function RegisterPage() {
  const { register } = useAuth();
  const { notify } = useFeedback();
  const location = useLocation();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const destination = getSafeRedirectPath(location.state?.from, '/account');

  const clearFieldError = (key) => {
    if (fieldErrors[key]) {
      setFieldErrors((prev) => ({ ...prev, [key]: '' }));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    setFormError('');
    const result = validateRegisterForm({ name, email, phone, password, confirmPassword });
    setFieldErrors(result.errors);
    if (!result.valid) return;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const createdUser = await register(result.values);
      notify(`Account created. Welcome, ${createdUser.name.split(' ')[0]}.`, { tone: 'success' });
      navigate(destination, { replace: true });
    } catch (err) {
      const mapped = mapApiFieldErrors(err);
      if (Object.keys(mapped).length > 0) {
        setFieldErrors(mapped);
      }
      setFormError(
        getUserFriendlyErrorMessage(err, 'Unable to create your account. Please try again.')
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="store-container flex justify-center py-12 sm:py-16">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <h1 className="font-display text-4xl font-semibold text-ink">Create Account</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Save your contact details and keep your pickup shopping bag synced.
          </p>
        </div>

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
              label="Full name"
              name="name"
              type="text"
              autoComplete="name"
              required
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearFieldError('name');
              }}
              error={fieldErrors.name}
              disabled={submitting}
              placeholder="Asha Verma"
            />

            <Input
              label="Email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clearFieldError('email');
              }}
              error={fieldErrors.email}
              disabled={submitting}
              placeholder="you@example.com"
            />

            <Input
              label="Phone (optional)"
              name="phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                clearFieldError('phone');
              }}
              error={fieldErrors.phone}
              hint="10 to 15 digits, optional leading +."
              disabled={submitting}
              placeholder="+919876543210"
            />

            <PasswordInput
              label="Password"
              name="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                clearFieldError('password');
              }}
              error={fieldErrors.password}
              hint="At least 8 characters."
              disabled={submitting}
            />

            <PasswordInput
              label="Confirm password"
              name="confirmPassword"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                clearFieldError('confirmPassword');
              }}
              error={fieldErrors.confirmPassword}
              disabled={submitting}
            />

            <Button type="submit" size="lg" className="w-full" loading={submitting}>
              Create Account
            </Button>
          </form>

          <p className="mt-5 text-center text-sm text-ink-muted">
            Already have an account?{' '}
            <Link
              to="/login"
              state={location.state?.from ? { from: destination } : undefined}
              className="font-medium text-accent hover:underline"
            >
              Sign in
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
