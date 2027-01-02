"use client";

import { useSyncExternalStore } from 'react';
import type { WorkspaceRight } from '@/shared/types/accounts';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { getSelectedWorkspace, type WorkspaceInfo } from '@/frontend/utils/workspaceSelection';

const thisOne = (workspaces: readonly WorkspaceInfo[]) => workspaces.find(({ name }) => name === getSelectedWorkspace());
const useThisOne = () => thisOne(useSyncExternalStore(knownWorkspaces.watch, knownWorkspaces.get, knownWorkspaces.get));

/** What the person may do in the workspace this page shows; undefined where nobody signs in with an own account. */
export const useMyRights = (): readonly WorkspaceRight[] | undefined => useThisOne()?.may;

/** Whether another program has to show the API token of a person when it asks this FLUJO. */
export const useNeedsToken = (): boolean => useMyRights() !== undefined;

/** The names of those who can give a right, as in "Ravi or Sara". */
export function useWhoGivesRights(): string {
  const { formatList } = useI18n();
  return formatList(useThisOne()?.admins ?? [], { type: 'disjunction' });
}

/** Asked while something runs, outside of what is drawn. */
export const mayNow = (right: WorkspaceRight): boolean => thisOne(knownWorkspaces.get())?.may?.includes(right) ?? true;

/** Everybody may do everything where nobody signs in with an own account. */
export function useMay(right: WorkspaceRight): boolean {
  return useMyRights()?.includes(right) ?? true;
}

/** Whether there is a folder a chat of this person can work in: any of this computer, or one on the list of the workspace. */
export function useCanUseFolders(): boolean {
  const here = useThisOne();
  return !here?.may || here.may.includes('host') || here.roots.length > 0;
}
