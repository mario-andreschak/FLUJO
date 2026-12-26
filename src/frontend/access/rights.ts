"use client";

import { useSyncExternalStore } from 'react';
import type { WorkspaceRight } from '@/shared/types/accounts';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { getSelectedWorkspace, type WorkspaceInfo } from '@/frontend/utils/workspaceSelection';

const rightsHere = (workspaces: readonly WorkspaceInfo[]) => workspaces.find(({ name }) => name === getSelectedWorkspace())?.may;

/** What the person may do in the workspace this page shows; undefined where nobody signs in with an own account. */
export function useMyRights(): readonly WorkspaceRight[] | undefined {
  return rightsHere(useSyncExternalStore(knownWorkspaces.watch, knownWorkspaces.get, knownWorkspaces.get));
}

/** Asked while something runs, outside of what is drawn. */
export const mayNow = (right: WorkspaceRight): boolean => rightsHere(knownWorkspaces.get())?.includes(right) ?? true;

/** Everybody may do everything where nobody signs in with an own account. */
export function useMay(right: WorkspaceRight): boolean {
  return useMyRights()?.includes(right) ?? true;
}
