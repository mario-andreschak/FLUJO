import { useI18n } from '@/frontend/contexts/I18nContext';
import { DEFAULT_WORKSPACE, type WorkspaceInfo } from '@/frontend/utils/workspaceSelection';
import { distinctWorkspaceNames } from '@/utils/shared/distinctNames';

/** What people call a workspace. Two with the same name are told apart. */
export function useWorkspaceNames(workspaces: readonly WorkspaceInfo[]): (workspace: string) => string {
  const { t } = useI18n();
  const names = distinctWorkspaceNames(workspaces);
  const isTitled = (workspace: string) => workspaces.some(({ name, title }) => name === workspace && title);
  return workspace => workspace === DEFAULT_WORKSPACE && !isTitled(workspace)
    ? t('workspace.main')
    : names.get(workspace) ?? workspace;
}
