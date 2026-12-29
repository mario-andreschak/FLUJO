import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { openOAuthPopup, reserveOAuthPopup } from '@/frontend/utils/oauth';
import type { MCPStdioOAuthStatus } from '@/shared/types/mcp';
import { reasonOf, RequestError, ToldError } from '@/frontend/utils/request';

const LOOK_AGAIN_MS = 2_000;

/** The page an app wants to open for its sign-in. A person sees its exact address first. */
export interface SignInPage {
  sessionId: string;
  url: string;
  origin: string;
  hasPunycode?: boolean;
  message?: string;
}

interface Answer extends Partial<SignInPage> {
  /** Why it did not work. */
  refused?: RequestError;
  alreadyReady?: boolean;
  alreadyAuthorized?: boolean;
  authorizationUrl?: string;
  needsClientCredentials?: boolean;
}

async function send(address: string, method: 'POST' | 'DELETE', body: unknown): Promise<Answer> {
  const response = await fetch(address, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await response.json().catch(() => ({})) as Answer & { error?: string };
  return response.ok && !answer.error ? answer : { ...answer, refused: new RequestError(answer, response.status) };
}

/** Signs a person in to one app: in the window of its provider, or on the page the app itself names. */
export function useAppSignIn({ name, authorization, onLook, onRestart, onNeedsClient }: {
  name: string;
  /** What an app that runs here says about its own sign-in. */
  authorization?: MCPStdioOAuthStatus;
  /** Asks how the app is doing. */
  onLook: () => void;
  onRestart: () => void;
  /** The provider knows no FLUJO; the person has to enter a client of their own. */
  onNeedsClient: () => void;
}) {
  const { t } = useI18n();
  const [isBusy, setIsBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [page, setPage] = useState<SignInPage>();
  const [isWaiting, setIsWaiting] = useState(false);
  const openPage = useRef<string>(undefined);
  const wanted = authorization?.blockingAuthorization ?? authorization?.authorizations.find(({ state }) => state !== 'ready');
  const ownPages = `/api/mcp/servers/${encodeURIComponent(name)}/stdio-oauth`;
  const latestOwnPages = useRef(ownPages);

  useInterval(onLook, isWaiting && wanted ? LOOK_AGAIN_MS : null);
  useEffect(() => { latestOwnPages.current = ownPages; }, [ownPages]);
  useEffect(() => () => {
    if (openPage.current) void send(`${latestOwnPages.current}/start`, 'DELETE', { sessionId: openPage.current, action: 'cancel' }).catch(() => undefined);
  }, []);

  const show = (next: SignInPage | undefined) => { openPage.current = next?.sessionId; setPage(next); };
  const doing = async (work: () => Promise<void>) => {
    setIsBusy(true);
    setFailed(undefined);
    try {
      await work();
    } catch (error) {
      setFailed(reasonOf(error));
    } finally {
      setIsBusy(false);
    }
  };

  const askTheApp = (authorizationId: string) => doing(async () => {
    const answer = await send(`${ownPages}/start`, 'POST', { authorizationId });
    if (answer.refused) throw answer.refused;
    if (answer.alreadyReady) return onLook();
    const { sessionId, url, origin } = answer;
    if (!sessionId || !url || !origin) throw new ToldError(t('apps.signIn.noPage'));
    show({ ...answer, sessionId, url, origin });
  });

  const askTheProvider = () => doing(async () => {
    const popup = reserveOAuthPopup(`oauth_${name}`);
    try {
      const answer = await send('/api/oauth/initiate', 'POST', { serverName: name });
      if (answer.needsClientCredentials) onNeedsClient();
      if (answer.refused) throw answer.refused;
      if (!answer.alreadyAuthorized && answer.authorizationUrl) {
        await openOAuthPopup({ popup, url: answer.authorizationUrl, windowName: `oauth_${name}` });
      }
      onRestart();
    } finally {
      popup.close();
    }
  });

  /** The window opens with the click itself; browsers block one that opens later. */
  const confirmPage = () => {
    if (!page) return;
    const popup = window.open('about:blank', `external_auth_${name}`, 'popup,width=720,height=820,resizable=yes,scrollbars=yes');
    void doing(async () => {
      const answer = await send(`${ownPages}/confirm`, 'POST', { sessionId: page.sessionId });
      if (answer.refused || !answer.url) {
        popup?.close();
        throw answer.refused ?? new ToldError(t('apps.signIn.noPage'));
      }
      if (popup) {
        popup.opener = null;
        popup.location.href = answer.url;
      } else window.open(answer.url, '_blank', 'noopener,noreferrer');
      show(undefined);
      setIsWaiting(true);
    });
  };

  const declinePage = () => {
    if (page) void send(`${ownPages}/start`, 'DELETE', { sessionId: page.sessionId, action: 'decline' }).catch(() => undefined);
    show(undefined);
  };

  const signOut = () => doing(async () => {
    const answer = await send('/api/oauth/reset', 'POST', { serverName: name });
    if (answer.refused) throw answer.refused;
    onRestart();
  });

  return {
    /** An app that runs here wants a sign-in, though it may work without. */
    wanted,
    isBusy,
    failed,
    page,
    signIn: () => void (wanted ? askTheApp(wanted.id) : askTheProvider()),
    confirmPage,
    declinePage,
    signOut: () => void signOut(),
  };
}
