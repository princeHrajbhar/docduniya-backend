import slugify from 'slugify';
import { AppError, ErrorCode } from '../../errors/AppError.js';
import { USER_ROLES, User } from '../auth/auth.model.js';
import { ALL_PERMISSIONS, type Permission } from './permission.constants.js';
import { AccessRole } from './role.model.js';

export const SYSTEM_ROLE_DEFINITIONS = [
  {
    name: 'Patient',
    slug: USER_ROLES.PATIENT,
    description: 'Default account for patients. Manages their own profile without dashboard administration access.',
    permissions: [] as Permission[],
    isAssignable: true,
  },
  {
    name: 'Doctor',
    slug: USER_ROLES.DOCTOR,
    description: 'Medical practitioner account with access to the dashboard.',
    permissions: ['dashboard.view'] as Permission[],
    isAssignable: true,
  },
  {
    name: 'Admin',
    slug: USER_ROLES.ADMIN,
    description: 'Platform administrator for users, files, media and security. Cannot change roles and permissions.',
    permissions: ['dashboard.view', 'users.manage', 'files.manage', 'assets.manage', 'security.manage'] as Permission[],
    isAssignable: true,
  },
  {
    name: 'Super Admin',
    slug: USER_ROLES.SUPER_ADMIN,
    description: 'Unrestricted platform owner with role, permission and security administration.',
    permissions: ALL_PERMISSIONS,
    isAssignable: true,
  },
] as const;

/** Role slugs that earlier versions created and that now map to a new role. */
const RENAMED_SYSTEM_ROLES: Record<string, string> = {
  user: USER_ROLES.PATIENT,
};

let systemRolesReady: Promise<void> | undefined;

/** Moves accounts off retired system roles (e.g. `user` -> `patient`) and removes those roles. */
async function migrateRenamedSystemRoles(): Promise<void> {
  await Promise.all(
    Object.entries(RENAMED_SYSTEM_ROLES).map(async ([from, to]) => {
      await User.updateMany({ role: from }, { $set: { role: to } });
      await AccessRole.deleteOne({ slug: from, isSystem: true });
    }),
  );
}

export function ensureSystemRoles(): Promise<void> {
  if (!systemRolesReady) {
    systemRolesReady = (async () => {
      await Promise.all(
        SYSTEM_ROLE_DEFINITIONS.map((role) =>
          AccessRole.updateOne(
            { slug: role.slug },
            {
              $set: {
                name: role.name,
                description: role.description,
                permissions: role.permissions,
                isSystem: true,
                isAssignable: role.isAssignable,
              },
              $setOnInsert: { slug: role.slug },
            },
            { upsert: true },
          ),
        ),
      );
      await migrateRenamedSystemRoles();
    })().catch((error) => {
      systemRolesReady = undefined;
      throw error;
    });
  }
  return systemRolesReady;
}

export async function getRolePermissions(roleSlug: string): Promise<Permission[]> {
  await ensureSystemRoles();
  const role = await AccessRole.findOne({ slug: roleSlug }).select('permissions').lean();
  return (role?.permissions ?? []) as Permission[];
}

export async function roleExists(roleSlug: string): Promise<boolean> {
  await ensureSystemRoles();
  return Boolean(await AccessRole.exists({ slug: roleSlug, isAssignable: true }));
}

export class RoleService {
  async list() {
    await ensureSystemRoles();
    const roles = await AccessRole.find().sort({ isSystem: -1, name: 1 }).lean();
    const userCounts = await User.aggregate<{ _id: string; count: number }>([
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]);
    const counts = new Map(userCounts.map((item) => [item._id, item.count]));
    return roles.map((role) => ({
      ...role,
      id: String(role._id),
      userCount: counts.get(role.slug) ?? 0,
    }));
  }

  async create(input: {
    name: string;
    slug?: string;
    description?: string;
    permissions: Permission[];
  }) {
    await ensureSystemRoles();
    const slug = slugify(input.slug || input.name, { lower: true, strict: true, trim: true });
    if (!slug) {
      throw new AppError('Role slug is required', 400, ErrorCode.VALIDATION_ERROR);
    }
    if (SYSTEM_ROLE_DEFINITIONS.some((role) => role.slug === slug)) {
      throw new AppError('System role names are reserved', 409, ErrorCode.DUPLICATE_ENTRY);
    }
    try {
      const role = await AccessRole.create({
        ...input,
        slug,
        isSystem: false,
        isAssignable: true,
      });
      return { ...role.toObject(), id: String(role._id), userCount: 0 };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError('Role slug already exists', 409, ErrorCode.DUPLICATE_ENTRY);
      }
      throw error;
    }
  }

  async update(
    id: string,
    input: {
      name?: string;
      slug?: string;
      description?: string;
      permissions?: Permission[];
      isAssignable?: boolean;
    },
  ) {
    await ensureSystemRoles();
    const role = await AccessRole.findById(id);
    if (!role) throw new AppError('Role not found', 404, ErrorCode.BAD_REQUEST);

    if (role.isSystem) {
      const allowed = new Set(['description', 'isAssignable']);
      const illegal = Object.keys(input).find((key) => !allowed.has(key));
      if (illegal) {
        throw new AppError(
          'System role names and permissions cannot be changed',
          400,
          ErrorCode.BAD_REQUEST,
        );
      }
      if (role.slug === 'super-admin' && input.isAssignable === false) {
        throw new AppError('Super Admin must remain assignable', 400, ErrorCode.BAD_REQUEST);
      }
    }

    if (input.name !== undefined) role.name = input.name;
    if (input.description !== undefined) role.description = input.description;
    if (input.permissions !== undefined) role.permissions = input.permissions;
    if (input.isAssignable !== undefined) role.isAssignable = input.isAssignable;
    if (input.slug !== undefined) {
      const slug = slugify(input.slug, { lower: true, strict: true, trim: true });
      if (!slug) throw new AppError('Role slug is required', 400, ErrorCode.VALIDATION_ERROR);
      if (slug !== role.slug) {
        const assigned = await User.countDocuments({ role: role.slug });
        if (assigned > 0) {
          throw new AppError(
            'A role slug cannot be changed while users are assigned to it',
            409,
            ErrorCode.BAD_REQUEST,
          );
        }
      }
      role.slug = slug;
    }

    try {
      await role.save();
      return {
        ...role.toObject(),
        id: String(role._id),
        userCount: await User.countDocuments({ role: role.slug }),
      };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError('Role slug already exists', 409, ErrorCode.DUPLICATE_ENTRY);
      }
      throw error;
    }
  }

  async remove(id: string) {
    await ensureSystemRoles();
    const role = await AccessRole.findById(id);
    if (!role) throw new AppError('Role not found', 404, ErrorCode.BAD_REQUEST);
    if (role.isSystem) {
      throw new AppError('System roles cannot be deleted', 400, ErrorCode.BAD_REQUEST);
    }
    const assigned = await User.countDocuments({ role: role.slug });
    if (assigned > 0) {
      throw new AppError(
        'Reassign users before deleting this role',
        409,
        ErrorCode.BAD_REQUEST,
      );
    }
    await role.deleteOne();
  }
}

function isDuplicateKeyError(error: unknown): error is { code: number } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}
