const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^\+?[0-9]{10,15}$/;

export function validateLoginForm({ email = '', password = '' }) {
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

export function validateRegisterForm({
  name = '',
  email = '',
  phone = '',
  password = '',
  confirmPassword = '',
}) {
  const errors = {};
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cleanPhone = phone.trim();

  if (!cleanName) {
    errors.name = 'Name is required.';
  } else if (cleanName.length < 2) {
    errors.name = 'Name must be at least 2 characters.';
  } else if (cleanName.length > 100) {
    errors.name = 'Name cannot exceed 100 characters.';
  }

  if (!cleanEmail) {
    errors.email = 'Email is required.';
  } else if (!EMAIL_REGEX.test(cleanEmail) || cleanEmail.length > 160) {
    errors.email = 'Enter a valid email address.';
  }

  if (cleanPhone && !PHONE_REGEX.test(cleanPhone)) {
    errors.phone = 'Phone number must be 10 to 15 digits (optional leading +).';
  }

  if (!password) {
    errors.password = 'Password is required.';
  } else if (password.length < 8) {
    errors.password = 'Password must be at least 8 characters.';
  } else if (password.length > 128) {
    errors.password = 'Password cannot exceed 128 characters.';
  }

  if (!confirmPassword) {
    errors.confirmPassword = 'Confirm your password.';
  } else if (confirmPassword !== password) {
    errors.confirmPassword = 'Passwords do not match.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    values: {
      name: cleanName,
      email: cleanEmail,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      password,
    },
  };
}

export function validateProfileForm({ name = '', phone = '' }) {
  const errors = {};
  const cleanName = name.trim();
  const cleanPhone = phone.trim();

  if (!cleanName) {
    errors.name = 'Name is required.';
  } else if (cleanName.length < 2) {
    errors.name = 'Name must be at least 2 characters.';
  } else if (cleanName.length > 100) {
    errors.name = 'Name cannot exceed 100 characters.';
  }

  if (cleanPhone && !PHONE_REGEX.test(cleanPhone)) {
    errors.phone = 'Phone number must be 10 to 15 digits (optional leading +).';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    values: {
      name: cleanName,
      phone: cleanPhone || null,
    },
  };
}

export function validateChangePasswordForm({
  currentPassword = '',
  newPassword = '',
  confirmNewPassword = '',
}) {
  const errors = {};

  if (!currentPassword) {
    errors.currentPassword = 'Current password is required.';
  } else if (currentPassword.length > 128) {
    errors.currentPassword = 'Current password cannot exceed 128 characters.';
  }

  if (!newPassword) {
    errors.newPassword = 'New password is required.';
  } else if (newPassword.length < 8) {
    errors.newPassword = 'New password must be at least 8 characters.';
  } else if (newPassword.length > 128) {
    errors.newPassword = 'New password cannot exceed 128 characters.';
  }

  if (!confirmNewPassword) {
    errors.confirmNewPassword = 'Confirm your new password.';
  } else if (confirmNewPassword !== newPassword) {
    errors.confirmNewPassword = 'Passwords do not match.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    values: {
      currentPassword,
      newPassword,
    },
  };
}

export function mapApiFieldErrors(err) {
  const mapped = {};
  if (!Array.isArray(err?.details)) {
    return mapped;
  }
  for (const item of err.details) {
    if (item && typeof item.field === 'string' && typeof item.message === 'string') {
      const key = item.field.trim();
      if (key && !mapped[key]) {
        mapped[key] = item.message;
      }
    }
  }
  return mapped;
}

/**
 * Accepts only same-origin relative paths and blocks auth-page redirect loops
 * and protocol-relative open redirects (e.g., `//evil.com`).
 */
export function getSafeRedirectPath(raw, fallback = '/account') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return fallback;
  }
  if (trimmed === '/login' || trimmed === '/register') {
    return fallback;
  }
  return trimmed;
}
