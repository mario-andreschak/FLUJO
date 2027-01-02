'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps/app-bridge';
import { NEW_CHAT } from '@/frontend/chat/store';
import { useChatActions } from '@/frontend/chat/store/react';
import { McpAppFrame } from '@/frontend/components/Chat/lazyAppFrame';
import type { McpAppFrameHandle } from '@/frontend/components/Chat/McpAppFrame';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { boxes, goesOnWhenMoved, openWaitingRoom } from './boxes';
import { keepOverReload } from './keep';
import { foldOnPhone } from './PhoneViews';
import { isSide, putBeside, putInTalk, settleByItself } from './sides';
import { useAppViews } from './useAppViews';
import { useNewestResult } from './useNewestResult';
import { useViewName } from './useViewName';
import { appViews, changeView, closeView, holdFrame, restView, viewOf, viewsKeptRunning, viewsToRest, type AppView } from './views';
import styles from './views.module.css';
import { Windows } from './Windows';
import { putInWindow } from './windows';

/** What fits the place of a view. The app is told the one it knows that comes closest. */
const modeOf = ({ spot, isLarge }: Pick<AppView, 'spot' | 'isLarge'>, isPhone: boolean): McpUiDisplayMode => {
  if (isLarge || isPhone && (isSide(spot) || spot === 'window')) return 'fullscreen';
  return spot === 'talk' || spot === 'page' ? 'inline' : 'pip';
};

/** The running page of a view, with its ways to the chat it belongs to now. */
function LivingView({ view, isPhone }: { view: AppView; isPhone: boolean }) {
  const { id, serverName, uri, beganIn, shown } = view;
  const { sendBeside, setAppContext } = useChatActions();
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
        if (chatId === undefined) return false;
        sendBeside(chatId, { text, when: 'now' });
        return true;
      }}
      onUpdateModelContext={(app, context) => {
        const chatId = viewOf(id)?.chatId;
        if (chatId === undefined) return false;
        setAppContext(chatId, app, context);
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

/** Nothing is drawn: it brings the view what comes into its chat. */
function Following({ view, chatId }: { view: AppView; chatId: string }) {
  useNewestResult(view, chatId);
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
        const isReady = !view.isResting && (view.shown !== undefined || view.result === undefined);
        return box && isReady && (box.isPlaced || goesOnWhenMoved())
          && createPortal(<LivingView key={box.life} view={view} isPhone={isPhone} />, box.element, view.id);
      })}
      <Windows />
      {following.map(view => <Following key={`${view.id} ${view.chatId}`} view={view} chatId={view.chatId!} />)}
    </>
  );
}
