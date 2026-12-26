"use client";

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  getSelectedWorkspace,
  getStoredWorkspacePreference,
  initializeWorkspaceSelection,
  readWorkspacePageRequest,
  rememberLinkWorkspace,
  setSelectedWorkspace,
  workspaceLinkRecoveryUrl,
  workspacePageUrl,
  type WorkspacePageRequest,
} from '@/frontend/utils/workspaceSelection';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { migrateLegacyBrowserWorkspaceContent } from '@/frontend/utils/workspaceContentKeys';
import type { FolderProblem } from '@/shared/folderProblemTexts';
import { discoverWorkspaces, fallbackWorkspace } from '@/frontend/utils/workspaceDiscovery';
import type { TranslationKey } from '@/frontend/i18n/messages';
import AppLoading from './AppLoading';
import { startAccessWatch } from '@/frontend/access/accessWatch';

interface BootstrapError {
  key: TranslationKey;
  /** What helps, typed on the computer FLUJO runs on. */
  command?: string;
}

const SET_UP_SIGN_IN = 'node bin/flujo.mjs users init <name>';

/** A link named a workspace this person cannot open; `open` is where to go instead. */
interface LinkNotFound {
  name: string | null;
  open: string;
}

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
  const { t } = useI18n();
  const pageRequestOnMount = useRef(readWorkspacePageRequest());
  const [status, setStatus] = useState<
    'loading' | 'slow' | 'migrating' | 'folders' | 'ready' | 'error' | 'owner-auth' | 'account-sign-in' | 'no-workspace' | 'link-not-found'
  >('loading');
  const [linkNotFound, setLinkNotFound] = useState<LinkNotFound | null>(null);
  const [folderProblem, setFolderProblem] = useState<FolderProblem>();
  const [error, setError] = useState<BootstrapError>({ key: 'shell.bootstrap.noAnswer' });

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const outcome = await discoverWorkspaces({
        isCancelled: () => cancelled,
        onMigrating: () => { if (!cancelled) setStatus('migrating'); },
        onFolderProblem: (problem) => {
          if (cancelled) return;
          setFolderProblem(problem);
          setStatus('folders');
        },
        onSlow: () => { if (!cancelled) setStatus('slow'); },
      });
      if (cancelled || outcome.kind === 'cancelled') return;
      if (outcome.kind === 'owner-auth' || outcome.kind === 'account-sign-in') {
        setStatus(outcome.kind);
        return;
      }
      if (outcome.kind === 'accounts-damaged') {
        setError({ key: 'signIn.owner.account.damaged' });
        setStatus('error');
        return;
      }
      if (outcome.kind === 'no-sign-in' || outcome.kind === 'owner-file-unusable') {
        setError({ key: outcome.kind === 'no-sign-in' ? 'people.start.noSignIn' : 'people.start.ownerFile', command: SET_UP_SIGN_IN });
        setStatus('error');
        return;
      }
      if (outcome.kind === 'not-open-here') {
        setError({ key: outcome.itsComputer ? 'shell.bootstrap.onlyItsComputer' : 'shell.bootstrap.notAtThisAddress' });
        setStatus('error');
        return;
      }
      // Data providers stay unmounted until discovery succeeds, so they never
      // fall back to a guessed workspace or fire a storm of 404s.
      if (outcome.kind === 'unavailable') {
        setStatus('error');
        return;
      }

      const pageRequest = pageRequestOnMount.current;
      const requested = pageRequest.kind === 'valid' ? pageRequest.workspace : getSelectedWorkspace();
      if (pageRequest.kind === 'invalid' || !outcome.names.has(requested)) {
        const lastUsed = getStoredWorkspacePreference();
        // In multi-user mode a person may lack the default workspace, or have none.
        const nextWorkspace = lastUsed && outcome.names.has(lastUsed) ? lastUsed : fallbackWorkspace(outcome.names);
        if (!nextWorkspace) {
          setStatus('no-workspace');
          return;
        }
        if (pageRequest.kind !== 'none') {
          setLinkNotFound({ name: linkWorkspaceName(pageRequest), open: nextWorkspace });
          setStatus('link-not-found');
          return;
        }
        setSelectedWorkspace(nextWorkspace);
        window.location.assign(workspacePageUrl(nextWorkspace));
        return;
      }

      // initializeWorkspaceSelection froze a valid top-level deep link as
      // this tab's request workspace before providers mounted. Discovery
      // has now confirmed it exists, so persist it as the next-load/default
      // preference. No reload is needed (or safe when storage is blocked).
      if (pageRequest.kind === 'valid') {
        rememberLinkWorkspace(requested);
      }
      startAccessWatch(outcome.person);
      setStatus('ready');
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  if (status === 'ready') return <>{children}</>;
  if (status === 'slow') {
    return <AppLoading message="shell.bootstrap.slow" urgent />;
  }
  if (status === 'migrating') {
    return <AppLoading message="shell.bootstrap.migrating" urgent />;
  }
  if (status === 'folders') {
    return <div className="app-loading" role="alert">
      <div className="app-loading__content">
        <span>{folderProblem ? t(`folders.${folderProblem.kind}`, { folder: folderProblem.folder }) : t('folders.unknown')}</span>
        {folderProblem?.command && <code>{folderProblem.command}</code>}
        <span>{t('folders.goesOn')}</span>
        {folderProblem && <details><summary>{t('ui.details')}</summary>{folderProblem.reason}</details>}
      </div>
    </div>;
  }
  if (status === 'owner-auth' || status === 'account-sign-in') {
    const returnTo = window.location.pathname + window.location.search + window.location.hash;
    const owner = status === 'owner-auth';
    return <div className="app-loading" role="alert">
      <div className="app-loading__content">
        <span>{t(owner ? 'shell.bootstrap.ownerSignIn' : 'shell.bootstrap.accountSignIn')}</span>
        <Link href={`/owner/login?returnTo=${encodeURIComponent(returnTo)}`}>{t(owner ? 'shell.bootstrap.ownerSignInLink' : 'shell.bootstrap.signInLink')}</Link>
      </div>
    </div>;
  }
  if (status === 'no-workspace') {
    return <div className="app-loading" role="alert">
      <div className="app-loading__content">
        <span>{t('shell.bootstrap.noWorkspace')}</span>
        <Link href="/owner/login">{t('shell.bootstrap.otherPerson')}</Link>
      </div>
    </div>;
  }
  if (status === 'link-not-found' && linkNotFound) {
    const { name, open } = linkNotFound;
    return (
      <div className="app-loading" role="alert">
        <div className="app-loading__content">
          <span>{name ? t('shell.workspaceNotFound.named', { name }) : t('shell.workspaceNotFound.unnamed')}</span>
          <button
            type="button"
            onClick={() => {
              setSelectedWorkspace(open);
              window.location.assign(workspaceLinkRecoveryUrl(open));
            }}
          >
            {t('shell.workspaceNotFound.open', { name: open })}
          </button>
        </div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="app-loading" role="alert">
        <div className="app-loading__content">
          <span>{t(error.key)}</span>
          {error.command && <code>{error.command}</code>}
          {isHeldBack && error.key !== 'shell.bootstrap.onlyItsComputer' && <span>{t('people.start.onlyHere')}</span>}
          <button type="button" onClick={() => window.location.reload()}>{t('shell.bootstrap.retry')}</button>
        </div>
      </div>
    );
  }
  return <>{fallback}</>;
}
