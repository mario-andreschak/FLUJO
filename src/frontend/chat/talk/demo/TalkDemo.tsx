'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { createChatStore, NEW_CHAT } from '../../store';
import { createDeviceStorage } from '../../store/deviceStorage';
import { ChatStoreProvider, useChatActions } from '../../store/react';
import { ChatTalk } from '../ChatTalk';
import type { TalkTarget } from '../types';
import { demoChats, type DemoName } from './demoChats';
import { createDemoServer } from './demoServer';
import styles from './TalkDemo.module.css';

function OpenedDemo({ name }: { name: DemoName }) {
  const { openChat } = useChatActions();
  const [helpers, setHelpers] = useState<ReadonlyMap<string, readonly FlujoChatMessage[]>>(new Map());
  const [done, setDone] = useState('');
  useEffect(() => openChat(name), [openChat, name]);
  const readHelper = useCallback((chat: string) => {
    const messages = demoChats[name]().helpers?.[chat] ?? [];
    setHelpers(known => new Map(known).set(chat, messages));
  }, [name]);
  const open = useCallback((chatId = NEW_CHAT) => setDone(`open ${chatId}`), []);
  const show = useCallback((target: TalkTarget) => setDone(`show ${Object.values(target).join(' ')}`), []);
  return (
    <>
      <output data-testid="demo-action" className={styles.done}>{done}</output>
      <ChatTalk chatId={name} helpers={helpers} onReadHelper={readHelper} onOpenChat={open} onShow={show} />
    </>
  );
}

/** Made-up chats for looking at the reading column and measuring it. Goes away when the new chat page takes over. */
export function TalkDemo({ name }: { name: DemoName }) {
  const [server] = useState(() => createDemoServer(name, demoChats[name]()));
  const [createStore] = useState(() => () => createChatStore(server.api, createDeviceStorage('flujo-talk-demo')));
  return (
    <div className={styles.page}>
      {/* eslint-disable-next-line flujo/ui-text-from-catalogs -- this page is for tests and goes away with them */}
      <button type="button" className={styles.goOn} aria-label="Go on" onClick={() => void server.goOn()} />
      <ChatStoreProvider create={createStore}>
        <OpenedDemo name={name} />
      </ChatStoreProvider>
    </div>
  );
}
