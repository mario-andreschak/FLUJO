'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps/app-bridge';
import { NEW_CHAT } from '@/frontend/chat/store';
import { useChatActions, useChatStore } from '@/frontend/chat/store/react';
import { McpAppFrame } from '@/frontend/components/Chat/lazyAppFrame';
import type { McpAppFrameHandle } from '@/frontend/components/Chat/McpAppFrame';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { useOpenChat } from '@/frontend/hooks/useOpenChat';
import { lazyOptional } from '@/frontend/lazy';
import { boxes, goesOnWhenMoved, openWaitingRoom } from './boxes';
import { askWhoHears, say } from './giving';
import { keepOverReload } from './keep';
import { KeptDashboard } from './KeptDashboard';
import { KnownApps } from './KnownApps';
import { isToBeShownAgain, ShownAgain } from './ShownAgain';
import { foldOnPhone, isSide, putBeside, putInTalk, settleByItself } from './sides';
import { useAppViews } from './useAppViews';
import { useNewestResult } from './useNewestResult';
import { useViewName } from './useViewName';
import { appViews, changeView, closeView, holdFrame, isWaiting, restView, viewOf, viewsKeptRunning, viewsToRest, type AppView } from './views';
import styles from './views.module.css';
import { Windows } from './Windows';
import { putInWindow } from './windowPlace';

const ChooseView = lazyOptional(() => import(/* webpackChunkName: "beside" */ './ChooseView'), { name: 'ChooseView' });
const FillFields = lazyOptional(() => import(/* webpackChunkName: "beside" */ './FillFields'), { name: 'FillFields' });
const GiveView = lazyOptional(() => import(/* webpackChunkName: "beside" */ './GiveView'), { name: 'GiveView' });

/** What fits the place of a view. The app is told the one it knows that comes closest. */
const modeOf = ({ spot, isLarge }: Pick<AppView, 'spot' | 'isLarge'>, isPhone: boolean): McpUiDisplayMode => {
  if (isLarge || isPhone && (isSide(spot) || spot === 'window')) return 'fullscreen';
  return spot === 'talk' || spot === 'page' ? 'inline' : 'pip';
};

/** The running page of a view, with its ways to the chat it belongs to now. */
function LivingView({ view, isPhone }: { view: AppView; isPhone: boolean }) {
  const { id, serverName, uri, beganIn, shown } = view;
  const chats = useChatActions();
  const openChat = useOpenChat();
  const isDeleted = (chatId: string) => chats.getState().rows.get(chatId)?.deletedAt !== undefined;
  const nameOf = useViewName();
  const frame = useRef<McpAppFrameHandle>(null);
  useEffect(() => holdFrame(id, {
    stop: () => frame.current?.stop() ?? Promise.resolve(),
    reload: () => frame.current?.reload(),
  }), [id]);
  return (
    <McpAppFrame
      ref={frame}
      conversationId={beganIn}
      ownerScopeId={id}
      serverName={serverName}
      name={nameOf(view)}
      uri={uri}
      toolName={shown?.toolName}
      toolArgs={shown?.args}
      toolResultContent={shown?.content}
      toolOwnerScope={shown?.ownerScope}
      toolCancelledReason={shown?.cancelledReason}
      toolIsError={shown?.isError}
      toolUpdateId={shown?.callId}
      displayMode={modeOf(view, isPhone)}
      onAppMessage={text => {
        const chatId = viewOf(id)?.chatId;
        if (chatId === undefined || isDeleted(chatId)) return askWhoHears(id, text);
        say(chats, chatId, text);
        if (chatId === NEW_CHAT) openChat();
        return true;
      }}
      onUpdateModelContext={(app, told) => {
        const chatId = viewOf(id)?.chatId;
        changeView(id, { told });
        if (chatId !== undefined) chats.setAppContext(chatId, app, told);
        return true;
      }}
      onRequestDisplayMode={async mode => {
        const { spot, chatId } = viewOf(id) ?? view;
        const isInFlow = spot === 'talk' || spot === 'page';
        if (mode === 'fullscreen') changeView(id, { isLarge: true });
        else if (mode === 'inline') await putInTalk(id);
        else if (!isInFlow) changeView(id, { isLarge: false });
        else if (chatId === undefined) await putInWindow(id);
        else await putBeside(id);
        return modeOf(viewOf(id) ?? view, isPhone);
      }}
      onRequestClose={() => void closeView(id)}
      onKnown={({ title, displayModes }) => {
        changeView(id, { title, modes: displayModes });
        if (!isPhone) settleByItself(id);
      }}
    />
  );
}

/** Nothing is drawn: it brings the view what comes into its chat. While that chat is deleted, the view rests. */
function Following({ view, chatId }: { view: AppView; chatId: string }) {
  const { id } = view;
  useNewestResult(view, chatId);
  const isDeleted = useChatStore(({ rows }) => rows.get(chatId)?.deletedAt !== undefined);
  const isSeen = useAppViews(({ seen }) => seen.has(id));
  const mayRest = isDeleted && !isSeen && !view.isResting;
  useEffect(() => { if (mayRest) void restView(id); }, [id, mayRest]);
  return null;
}

/**
 * The home of all living views. Each is drawn here once, into the box that is made for it, and whoever shows it only takes
 * the box in. So no other page, chat, side or tab ends a view. See docs/architecture/app-views.md.
 */
export default function LivingViews() {
  const room = useRef<HTMLDivElement>(null);
  const isPhone = useIsSmallWindow();
  const living = useAppViews(({ views, leaving }) => [...views, ...leaving]);
  const following = useAppViews(({ views }) => views.filter(({ spot, chatId }) => isSide(spot) && chatId !== NEW_CHAT));
  const giving = useAppViews(state => state.giving);
  const given = living.find(({ id }) => id === giving?.id);
  const choosing = useAppViews(state => state.choosing);
  const filling = useAppViews(state => state.filling);
  const wantsDashboard = useAppViews(({ dashboard }) => dashboard.isWanted);
  const all = useStore(boxes);
  useLayoutEffect(() => openWaitingRoom(room.current!), []);
  useEffect(keepOverReload, []);
  useEffect(() => foldOnPhone, [isPhone]);
  useEffect(() => appViews.subscribe(state => viewsToRest(state, viewsKeptRunning()).forEach(id => void restView(id))), []);
  return (
    <>
      <div ref={room} className={styles.waitingRoom} aria-hidden inert />
      {living.map(view => {
        const box = all.get(view.id);
        const isReady = !view.isResting && !isWaiting(view);
        return box && isReady && (box.isPlaced || goesOnWhenMoved())
          && createPortal(<LivingView key={box.life} view={view} isPhone={isPhone} />, box.element, view.id);
      })}
      <Windows />
      {wantsDashboard && <KeptDashboard />}
      {(wantsDashboard || living.length > 0) && <KnownApps />}
      {giving && given && <GiveView key={giving.id} view={given} giving={giving} />}
      {choosing && <ChooseView goal={choosing} />}
      {filling && <FillFields filling={filling} />}
      {living.filter(isToBeShownAgain).map(view => <ShownAgain key={view.id} view={view} />)}
      {following.map(view => <Following key={`${view.id} ${view.chatId}`} view={view} chatId={view.chatId!} />)}
    </>
  );
}
