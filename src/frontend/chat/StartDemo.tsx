'use client';

import { useEffect, useState } from 'react';
import { isSomebody } from './setup/answerers';
import { DemoBox } from './setup/demo/DemoBox';
import { createDemoServer, type DemoStart } from './setup/demo/demoServer';
import { createDemoServices } from './setup/demo/demoServices';
import { startDemos, type StartDemoName } from './setup/demo/demos';
import { SetupServicesContext } from './setup/services';
import { SetupSheetOfChat, type SetupPlace } from './setup/SetupSheet';
import { StartPage, type BoxOfNewChat } from './StartPage';
import { createChatStore, NEW_CHAT } from './store';
import { createDeviceStorage } from './store/deviceStorage';
import { ChatStoreProvider, useChatActions, useChatStore } from './store/react';
import { TalkOfChat } from './talk/TalkOfChat';
import styles from './setup/demo/Demo.module.css';

const nothing = () => undefined;

function OpenedChat({ chatId }: { chatId: string }) {
  const { openChat, send } = useChatActions();
  const setup = useChatStore(({ chats }) => chats.get(chatId)?.setup);
  const [setupAt, setSetupAt] = useState<SetupPlace>();
  useEffect(() => openChat(chatId), [openChat, chatId]);
  return (
    <>
      <TalkOfChat chatId={chatId} onAction={nothing} />
      <div className={styles.dock}>
        <DemoBox
          draft={chatId}
          setup={setup}
          onSend={text => send(chatId, { text, when: 'now' })}
          onOpenSetup={() => setSetupAt('setup')}
        />
      </div>
      <SetupSheetOfChat chatId={chatId} at={setupAt} onClose={() => setSetupAt(undefined)} />
    </>
  );
}

/** Sends as the message box of the page does: the first message makes the chat. */
export function DemoBoxOfNewChat({ setup, isLooking, onStarted, onNoAnswerer, ref, onOpenSetup }: BoxOfNewChat) {
  const { startChat } = useChatActions();
  return (
    <DemoBox
      ref={ref}
      draft={NEW_CHAT}
      setup={setup}
      isLooking={isLooking}
      onOpenSetup={onOpenSetup}
      onSend={text => isSomebody(setup.answerer) ? onStarted(startChat({ text, setup })) : onNoAnswerer()}
    />
  );
}

/** Start and the setup of a chat with a made-up installation. Goes away when the new chat page takes over. */
export function StartDemo({ name }: { name: StartDemoName }) {
  const demo: DemoStart & { chat?: string } = startDemos[name];
  const [services] = useState(() => createDemoServices({ isNew: name === 'first' }));
  const [createStore] = useState(() => () => createChatStore(createDemoServer(demo), createDeviceStorage('flujo-start-demo')));
  const [chat, setChat] = useState(demo.chat);
  return (
    <div className={styles.page}>
      <SetupServicesContext value={services}>
        <ChatStoreProvider create={createStore}>
          {chat === undefined ? (
            <StartPage
              onOpenChat={setChat}
              renderBox={box => <DemoBoxOfNewChat {...box} />}
            />
          ) : <OpenedChat chatId={chat} />}
        </ChatStoreProvider>
      </SetupServicesContext>
    </div>
  );
}
