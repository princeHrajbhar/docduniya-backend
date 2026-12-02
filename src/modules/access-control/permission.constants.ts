export const PERMISSIONS = {
  DASHBOARD_VIEW: 'dashboard.view',
  USERS_MANAGE: 'users.manage',
  FILES_MANAGE: 'files.manage',
  ASSETS_MANAGE: 'assets.manage',
  ROLES_MANAGE: 'roles.manage',
  SECURITY_MANAGE: 'security.manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);

export const PERMISSION_GROUPS = [
  { key: PERMISSIONS.DASHBOARD_VIEW, label: 'Dashboard overview', module: 'Dashboard' },
  { key: PERMISSIONS.USERS_MANAGE, label: 'Users', module: 'Accounts' },
  { key: PERMISSIONS.FILES_MANAGE, label: 'File manager', module: 'Operations' },
  { key: PERMISSIONS.ASSETS_MANAGE, label: 'Media library', module: 'Content' },
  { key: PERMISSIONS.ROLES_MANAGE, label: 'Roles and permissions', module: 'Security' },
  { key: PERMISSIONS.SECURITY_MANAGE, label: 'IP blocking and security controls', module: 'Security' },
] as const;
