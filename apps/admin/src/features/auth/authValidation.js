const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateAdminLoginForm({ email = '', password = '' }) {
  const errors = {};
  const cleanEmail = email.trim().toLowerCase();

  if (!cleanEmail) {
    errors.email = 'Email is required.';
  } else if (!EMAIL_REGEX.test(cleanEmail) || cleanEmail.length > 160) {
    errors.email = 'Enter a valid email address.';
  }

  if (!password) {
    errors.password = 'Password is required.';
  } else if (password.length > 128) {
    errors.password = 'Password cannot exceed 128 characters.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    values: { email: cleanEmail, password },
  };
}

export function getSafeRedirectPath(raw, fallback = '/') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return fallback;
  }
  if (trimmed === '/login') {
    return fallback;
  }
  return trimmed;
}
