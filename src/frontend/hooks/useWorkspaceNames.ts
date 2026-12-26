import { useI18n } from '@/frontend/contexts/I18nContext';
import { DEFAULT_WORKSPACE, type WorkspaceInfo } from '@/frontend/utils/workspaceSelection';
import { distinctWorkspaceNames } from '@/utils/shared/distinctNames';

/** The name FLUJO tells for a workspace, in the person's language where nobody has named it yet. */
export function useShownWorkspaceName(): (shownName: string) => string {
  const { t } = useI18n();
  return shownName => shownName === DEFAULT_WORKSPACE ? t('workspace.main') : shownName;
}

/** What people call a workspace. Two with the same name are told apart. */
export function useWorkspaceNames(workspaces: readonly WorkspaceInfo[]): (workspace: string) => string {
  const shown = useShownWorkspaceName();
  const names = distinctWorkspaceNames(workspaces);
  return workspace => shown(names.get(workspace) ?? workspace);
}
