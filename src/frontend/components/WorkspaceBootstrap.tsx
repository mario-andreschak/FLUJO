"use client";

import React, { useRef, useState } from 'react';
import {
  getSelectedWorkspace,
  getStoredWorkspacePreference,
  initializeWorkspaceSelection,
  readWorkspacePageRequest,
  rememberLinkWorkspace,
  setSelectedWorkspace,
  workspacePageUrl,
  type WorkspacePageRequest,
} from '@/frontend/utils/workspaceSelection';
import { migrateLegacyBrowserWorkspaceContent } from '@/frontend/utils/workspaceContentKeys';
import { fallbackWorkspace } from '@/frontend/utils/workspaceDiscovery';
import { deletedWorkspace } from '@/frontend/access/goneWorkspace';
import { startAccessWatch } from '@/frontend/access/accessWatch';
import { useWayIn } from '@/frontend/access/useWayIn';
import { lazyEssential } from '@/frontend/lazy';
import AppLoading from './AppLoading';

const WaitingRoom = lazyEssential(() => import('@/frontend/access/WaitingRoom'), { name: 'WaitingRoom', loading: () => <AppLoading /> });

/** Workspace names are at most 64 characters; a longer value from a link is cut there. */
const SHOWN_NAME_LENGTH = 64;

function linkWorkspaceName(request: WorkspacePageRequest): string | null {
  if (request.kind === 'valid') return request.workspace;
  if (request.kind === 'invalid' && request.raw && !request.raw.includes(',')) {
    return request.raw.length > SHOWN_NAME_LENGTH ? `${request.raw.slice(0, SHOWN_NAME_LENGTH)}…` : request.raw;
  }
  return null;
}

interface WorkspaceBootstrapProps {
  children: React.ReactNode;
  fallback?: React.ReactNode;
  /** FLUJO opens on this computer only, because nobody could sign in when it started. */
  isHeldBack?: boolean;
}

/**
 * Gate every data-bearing provider/page behind workspace selection bootstrap.
 * The interceptor and storage listener install during render; children mount
 * only after the active name is confirmed against the installation-wide
 * workspace list. A top-level workspace deep link is frozen for request routing,
 * validated and persisted before providers mount, so linked content cannot open
 * in a stale tab selection even when browser storage is unavailable.
 */
export default function WorkspaceBootstrap({ children, fallback = null, isHeldBack = false }: WorkspaceBootstrapProps) {
  initializeWorkspaceSelection();
  migrateLegacyBrowserWorkspaceContent();
  const pageRequestOnMount = useRef(readWorkspacePageRequest());
  const [isOpen, setIsOpen] = useState(false);
  const { notInYet, lookAgain } = useWayIn(async ({ names, person }) => {
    const pageRequest = pageRequestOnMount.current;
    const requested = pageRequest.kind === 'valid' ? pageRequest.workspace : getSelectedWorkspace();
    if (pageRequest.kind === 'invalid' || !names.has(requested)) {
      const lastUsed = getStoredWorkspacePreference();
      // In multi-user mode a person may lack the default workspace, or have none.
      const nextWorkspace = lastUsed && names.has(lastUsed) ? lastUsed : fallbackWorkspace(names);
      const gone = pageRequest.kind === 'invalid' ? undefined : await deletedWorkspace(requested);
      if (gone) return { kind: 'workspace-deleted', gone, open: nextWorkspace };
      if (!nextWorkspace) return { kind: 'no-workspace' };
      if (pageRequest.kind !== 'none') return { kind: 'link-not-found', name: linkWorkspaceName(pageRequest), open: nextWorkspace };
      setSelectedWorkspace(nextWorkspace);
      window.location.assign(workspacePageUrl(nextWorkspace));
      return;
    }

    // initializeWorkspaceSelection froze a valid top-level deep link as
    // this tab's request workspace before providers mounted. Discovery
    // has now confirmed it exists, so persist it as the next-load/default
    // preference. No reload is needed (or safe when storage is blocked).
    if (pageRequest.kind === 'valid') rememberLinkWorkspace(requested);
    startAccessWatch(person);
    setIsOpen(true);
  });

  if (isOpen) return <>{children}</>;
  if (notInYet.kind === 'loading') return <>{fallback}</>;
  return <WaitingRoom notInYet={notInYet} isHeldBack={isHeldBack} lookAgain={lookAgain} />;
}
