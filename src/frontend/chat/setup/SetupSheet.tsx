'use client';

import { useContext, useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { ChatSetup } from '@/shared/types/chatPage';
import { AnswererChooser } from './AnswererChooser';
import { AppsChooser, appsWords, ToolsChooser, useAppsText } from './AppsChooser';
import { useConnectionTitle, type Connection } from './connections';
import { ConnectMenu, ConnectPage } from './ConnectPages';
import { FolderChooser } from './FolderChooser';
import { OptionsOfAi, StartOf } from './HowItAnswers';
import { InOrder } from './InOrder';
import { Instructions } from './Instructions';
import { LevelChooser } from './LevelChooser';
import { SaveAsAgent } from './SaveAsAgent';
import { MeetingPages, type Beginning } from './meeting/MeetingPages';
import { OpenRow, Part } from './sheetParts';
import { SheetAt, SheetPages, useSheetPages } from './sheetPages';
import { canBecomeAgent, isAi, isMeeting, isSomebody, type Answerer } from './answerers';
import { Situation } from './useDoing';
import { useSetupOfChat, type SetupInHand } from './useSetup';
import styles from './Setup.module.css';
import { newestVersion } from './VersionNote';

type Page =
  | { name: 'setup' | 'who' | 'order' | 'apps' | 'folder' | 'agent' | 'connect' }
  | { name: 'tools'; server: string; app: string }
  | { name: 'connection'; connection: Connection };

/** Where the sheet can open at once, and what "Back" finds behind it. */
const ways = {
  setup: ['setup'],
  who: ['setup', 'who'],
  apps: ['setup', 'apps'],
  order: ['setup', 'who', 'order'],
  connect: ['setup', 'who', 'connect'],
  agent: ['setup', 'agent'],
  folder: ['setup', 'folder'],
} as const;

export type SetupPlace = keyof typeof ways;

function SetupPages({ at, ...inHand }: SetupInHand & { at: SetupPlace }) {
  const { setup, change, saveAsAgent, isWorking, problem } = inHand;
  const { t } = useI18n();
  const pages = useSheetPages<Page>(ways[at].map(name => ({ name })));
  const around = useContext(Situation);
  const titleOf = useConnectionTitle();
  const { answerer, apps, folder } = setup;
  const appsText = useAppsText(apps);
  const options = setup.options ?? {};
  const isAgent = !isAi(answerer);
  const wordsOfApps = appsWords(isAgent, answerer.id);
  const answers = (next: Answerer) => {
    void change({ answerer: next });
    pages.back(pages.pages.length - 1);
  };
  const openConnection = (connection: Connection) => pages.open({ name: 'connection', connection });
  const optionsChange = (next: NonNullable<ChatSetup['options']>) => change({ options: next });

  const title = (page: Page) => {
    switch (page.name) {
      case 'setup': return t('chat.setup.title');
      case 'who': return t('chat.setup.who');
      case 'order': return t('chat.setup.inOrder');
      case 'apps': return t('chat.setup.apps');
      case 'folder': return t('chat.setup.folderAndBranch');
      case 'agent': return t('chat.setup.saveAsAgent');
      case 'connect': return t('chat.connect.title');
      case 'tools': return page.app;
      case 'connection': return titleOf(page.connection);
    }
  };

  const content = (page: Page) => {
    switch (page.name) {
      case 'who': return (
        <AnswererChooser
          chosen={new Set([answerer.id])}
          onChoose={answers}
          onConnect={() => pages.open({ name: 'connect' })}
          onInOrder={() => pages.open({ name: 'order' })}
        />
      );
      case 'order': return <InOrder onMade={answers} />;
      case 'connect': return <ConnectMenu onOpen={openConnection} />;
      case 'connection': return <ConnectPage connection={page.connection} onOpen={openConnection} onConnected={answers} />;
      case 'apps': return (
        <AppsChooser
          apps={apps}
          help={t(wordsOfApps.help)}
          onChange={next => void change({ apps: next })}
          onTools={({ server, name }) => pages.open({ name: 'tools', server, app: name })}
        />
      );
      case 'tools': return <ToolsChooser server={page.server} apps={apps} onChange={next => void change({ apps: next })} />;
      case 'folder': return (
        <FolderChooser
          folder={folder}
          inHand={inHand}
          works={{ answerer, apps, onApps: () => pages.open({ name: 'apps' }) }}
          onChange={next => void change({ folder: next })}
        />
      );
      case 'agent': return <SaveAsAgent save={saveAsAgent} />;
      case 'setup': return (
        <div className={styles.sheet}>
          {isWorking && <Typography color="textSecondary">{t('chat.setup.fromNextMessage')}</Typography>}
          <div>
            <OpenRow
              label={t('chat.setup.who')}
              value={isSomebody(answerer) ? answerer.name : t('chat.setup.chooseAi')}
              onOpen={() => pages.open({ name: 'who' })}
            />
            {setup.newerVersion && (
              <div className={styles.newer}>
                <span>{t('chat.setup.newerVersion')}</span>
                <QuietButton
                  size="small"
                  onClick={() => void change(newestVersion(setup))}
                >
                  {t('chat.setup.useNewerVersion')}
                </QuietButton>
              </div>
            )}
            {answerer.kind !== 'memory' && (
              <OpenRow
                label={t('chat.setup.apps')}
                value={appsText ?? t(wordsOfApps.none)}
                onOpen={() => pages.open({ name: 'apps' })}
              />
            )}
            <OpenRow
              label={t('chat.setup.folderAndBranch')}
              value={folder ? [folder.name, folder.branch].filter(Boolean).join(' · ') : t('chat.setup.noFolder')}
              onOpen={() => pages.open({ name: 'folder' })}
            />
          </div>
          <Instructions
            value={setup.instructions ?? ''}
            help={t(isAgent ? 'chat.setup.instructionsOfAgent' : 'chat.setup.instructionsHelp')}
            onSave={text => change({ instructions: text.trim() ? text : undefined })}
          />
          <Part title={t('chat.box.level')}>
            <LevelChooser setup={setup} onChange={next => void change({ level: next })} />
          </Part>
          {canBecomeAgent(answerer) && (
            <>
              <OpenRow
                label={t('chat.setup.saveAsAgent')}
                value={t('chat.setup.saveAsAgentHelp')}
                onOpen={() => pages.open({ name: 'agent' })}
              />
              <div>
                <OptionsOfAi key={answerer.id} aiId={answerer.id} options={options} onChange={optionsChange} />
              </div>
            </>
          )}
          {isAgent && <StartOf answerer={answerer} options={options} onChange={optionsChange} />}
        </div>
      );
    }
  };

  return (
    <Situation value={JSON.stringify([around, answerer.id, folder?.path])}>
      <SheetPages
        of={pages}
        titleOf={title}
        above={problem && <Alert severity="error">{t(problem.key as TranslationKey)}</Alert>}
      >
        {content}
      </SheetPages>
    </Situation>
  );
}

/** Everything one can set for a chat. A change is saved at once and counts from the next message. */
export function SetupSheet({ at, onClose, inHand, beginning }: {
  /** Missing until the chat is loaded. */
  inHand: SetupInHand | undefined;
  /** What a meeting that did not begin yet needs beside its setup. */
  beginning?: Beginning;
  /** Closed when missing. */
  at: SetupPlace | undefined;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const isMeetingNow = inHand !== undefined && isMeeting(inHand.setup.answerer);
  const [isOfMeeting, setIsOfMeeting] = useState(isMeetingNow);
  if (at !== undefined && isOfMeeting !== isMeetingNow) setIsOfMeeting(isMeetingNow);
  return (
    <SheetAt at={at} title={t(isOfMeeting ? 'chat.meeting.title' : 'chat.setup.title')} onClose={onClose}>
      {place => {
        if (!inHand) return <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>;
        return isOfMeeting ? <MeetingPages {...inHand} at={place} beginning={beginning} /> : <SetupPages {...inHand} at={place} />;
      }}
    </SheetAt>
  );
}

/** The same sheet for a chat that is there. */
export function SetupSheetOfChat({ chatId, at, onClose }: {
  chatId: string;
  at: SetupPlace | undefined;
  onClose: () => void;
}) {
  return <SetupSheet inHand={useSetupOfChat(chatId)} at={at} onClose={onClose} />;
}
