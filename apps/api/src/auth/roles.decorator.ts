import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'energyhub:roles';

/** Restricts a route to the given account profiles (admin, editor, viewer). */
export const Roles = (...roles: Array<'admin' | 'editor' | 'viewer'>) =>
  SetMetadata(ROLES_KEY, roles);
