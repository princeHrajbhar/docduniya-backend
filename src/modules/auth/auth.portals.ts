import { USER_ROLES } from './auth.model.js';

/**
 * Separate sign-in / sign-up entry points per kind of user.
 *
 *  patient: self sign-up; signs in patient accounts only
 *  doctor:  self sign-up; signs in doctor accounts only
 *  admin:   no public sign-up (a super-admin creates admin accounts); signs in admin,
 *           super-admin and any custom staff role created through /api/roles
 *
 * A login point refuses accounts of another kind, so e.g. a doctor cannot use the patient
 * app, and patient / doctor accounts can never reach the admin login.
 */

export type AuthPortal = 'patient' | 'doctor' | 'admin';

interface PortalRules {
  /** Human label used in messages. */
  label: string;
  /** Role given to accounts created through this portal (null: no self sign-up). */
  registerRole: string | null;
  /** Whether a new Google account may be created through this portal. */
  allowGoogleSignUp: boolean;
}

export const PORTALS: Record<AuthPortal, PortalRules> = {
  patient: { label: 'patient', registerRole: USER_ROLES.PATIENT, allowGoogleSignUp: true },
  doctor: { label: 'doctor', registerRole: USER_ROLES.DOCTOR, allowGoogleSignUp: true },
  admin: { label: 'admin', registerRole: null, allowGoogleSignUp: false },
};

/** Which portal an account of this role signs in through. */
export function portalOfRole(role: string): AuthPortal {
  if (role === USER_ROLES.PATIENT) return 'patient';
  if (role === USER_ROLES.DOCTOR) return 'doctor';
  return 'admin'; // admin, super-admin and custom staff roles
}

export function roleBelongsToPortal(role: string, portal: AuthPortal): boolean {
  return portalOfRole(role) === portal;
}
