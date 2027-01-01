/**
 * Centralized role definitions aligned with backend `server/src/modules/users/user.model.js`
 * (`USER_ROLES = ['customer', 'staff', 'admin']`).
 * Frontend role checks are UX guards only; backend middleware remains authoritative.
 */
export const ADMIN_ROLES = Object.freeze({
  ADMIN: 'admin',
  STAFF: 'staff',
});

const ALLOWED_PANEL_ROLES = new Set([ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF]);

export function isAdminPanelRole(role) {
  return typeof role === 'string' && ALLOWED_PANEL_ROLES.has(role);
}

export function isAdminUser(user) {
  return Boolean(
    user &&
      typeof user === 'object' &&
      typeof user.id === 'string' &&
      user.id.length > 0 &&
      user.isActive !== false &&
      isAdminPanelRole(user.role)
  );
}

export function isAdminRole(role) {
  return role === ADMIN_ROLES.ADMIN;
}

export function getRoleLabel(role) {
  if (role === ADMIN_ROLES.ADMIN) return 'Admin';
  if (role === ADMIN_ROLES.STAFF) return 'Staff';
  return 'Unknown';
}
