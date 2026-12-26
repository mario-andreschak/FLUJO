'use client';

import type {
  CreatePublicRoleInput,
  DuplicatePublicRoleInput,
  PublicRole,
  PublicRoleVersion,
  RoleImpactPreview,
  RollbackPublicRoleInput,
  UpdatePublicRoleInput,
} from '@/shared/types/enduringAgent';
import type { TrashEntry } from '@/shared/types/trash';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { request } from '@/frontend/utils/request';

const BASE = '/v1/roles';
const ask = <T>(path: string, method?: string, body?: unknown) => request<T>(withWorkspaceUrl(path), method, body);

class RolesService {
  list(includeArchived = false): Promise<{ roles: PublicRole[] }> {
    return ask(`${BASE}${includeArchived ? '?includeArchived=true' : ''}`);
  }

  create(input: CreatePublicRoleInput): Promise<PublicRole> {
    return ask(BASE, 'POST', input);
  }

  update(roleId: string, input: UpdatePublicRoleInput): Promise<PublicRole> {
    return ask(`${BASE}/${encodeURIComponent(roleId)}`, 'PATCH', input);
  }

  duplicate(roleId: string, input: DuplicatePublicRoleInput = {}): Promise<PublicRole> {
    return ask(`${BASE}/${encodeURIComponent(roleId)}/duplicate`, 'POST', input);
  }

  restore(roleId: string): Promise<PublicRole> {
    return ask(`${BASE}/${encodeURIComponent(roleId)}/restore`, 'POST', {});
  }

  /** Undo with the trash entry it returns. */
  remove(roleId: string): Promise<TrashEntry> {
    return ask(`${BASE}/${encodeURIComponent(roleId)}`, 'DELETE', { action: 'delete' });
  }

  versions(roleId: string): Promise<{ versions: PublicRoleVersion[] }> {
    return ask(`${BASE}/${encodeURIComponent(roleId)}/versions`);
  }

  rollback(roleId: string, input: RollbackPublicRoleInput): Promise<PublicRole> {
    return ask(`${BASE}/${encodeURIComponent(roleId)}/rollback`, 'POST', input);
  }

  impact(roleId: string): Promise<RoleImpactPreview> {
    return ask(`${BASE}/${encodeURIComponent(roleId)}/impact`);
  }
}

export const rolesService = new RolesService();
