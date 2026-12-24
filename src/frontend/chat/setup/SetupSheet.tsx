'use client';

import { useContext, type ReactNode } from 'react';
import omit from 'lodash/omit';
import { Alert, Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { ChatSetup } from '@/shared/types/chatPage';
import { AnswererChooser } from './AnswererChooser';
import { AppsChooser, ToolsChooser, useAppsText } from './AppsChooser';
import { ConnectMenu, ConnectPage, useConnectionTitle, type Connection } from './ConnectPages';
import { FolderChooser } from './FolderChooser';
import { OptionsOfAi, StartOf } from './HowItAnswers';
import { InOrder } from './InOrder';
import { Instructions } from './Instructions';
import { LevelChooser } from './LevelChooser';
import { SaveAsAgent } from './SaveAsAgent';
import { SheetAt, SheetPages, useSheetPages } from './sheetPages';
import { isSomebody, type Answerer } from './answerers';
import { Situation } from './useDoing';
import { useSetupOfChat, type SetupInHand } from './useSetup';
import styles from './Setup.module.css';

type Page =
  | { name: 'setup' | 'who' | 'order' | 'apps' | 'folder' | 'agent' | 'connect' }
  | { name: 'tools'; server: string; app: string }
  | { name: 'connection'; connection: Connection };

function OpenRow({ label, value, onOpen }: { label: string; value: string; onOpen: () => void }) {
  return (
    <button type="button" className={styles.openRow} onClick={onOpen}>
      <span>
        <span className={styles.label}>{label}</span>
        <span className={styles.value}>{value}</span>
      </span>
      <ChevronRightRounded fontSize="small" />
    </button>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={styles.part}>
      <Typography component="h3" className={styles.label}>{title}</Typography>
      {children}
    </section>
  );
}

/** Where the sheet can open at once, and what "Back" finds behind it. */
const ways = {
  setup: ['setup'],
  order: ['setup', 'who', 'order'],
  connect: ['setup', 'who', 'connect'],
  agent: ['setup', 'agent'],
  folder: ['setup', 'folder'],
} as const;

export type SetupPlace = keyof typeof ways;

const isAi = ({ kind }: Answerer) => kind === 'ai' || kind === 'choice';

function SetupPages({ setup, change, isWorking, problem, at }: SetupInHand & { at: SetupPlace }) {
  const { t } = useI18n();
  const pages = useSheetPages<Page>(ways[at].map(name => ({ name })));
  const around = useContext(Situation);
  const titleOf = useConnectionTitle();
  const { answerer, apps, folder, level } = setup;
  const appsText = useAppsText(apps);
  const options = setup.options ?? {};
  const isAgent = !isAi(answerer);
  const answers = (next: Answerer, steps: number) => {
    void change({ answerer: next });
    pages.back(steps);
  };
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
          chosen={answerer}
          onChoose={next => answers(next, 1)}
          onConnect={() => pages.open({ name: 'connect' })}
          onInOrder={() => pages.open({ name: 'order' })}
        />
      );
      case 'order': return <InOrder onMade={next => answers(next, 2)} />;
      case 'connect': return <ConnectMenu onOpen={connection => pages.open({ name: 'connection', connection })} />;
      case 'connection': return <ConnectPage connection={page.connection} onConnected={next => answers(next, 3)} />;
      case 'apps': return (
        <AppsChooser
          apps={apps}
          help={t(isAgent ? 'chat.setup.appsHelpOfAgent' : 'chat.setup.appsHelp')}
          onChange={next => void change({ apps: next })}
          onTools={({ server, name }) => pages.open({ name: 'tools', server, app: name })}
        />
      );
      case 'tools': return <ToolsChooser server={page.server} apps={apps} onChange={next => void change({ apps: next })} />;
      case 'folder': return <FolderChooser folder={folder} onChange={next => void change({ folder: next })} />;
      case 'agent': return <SaveAsAgent setup={setup} />;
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
                  onClick={() => void change({ answerer: omit(answerer, 'version'), newerVersion: undefined })}
                >
                  {t('chat.setup.useNewerVersion')}
                </QuietButton>
              </div>
            )}
            {answerer.kind !== 'memory' && (
              <OpenRow
                label={t('chat.setup.apps')}
                value={appsText ?? t(isAgent ? 'chat.setup.appsOfAgent' : 'chat.setup.appsWhenNeeded')}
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
          <Part title={t('chat.setup.level')}>
            <LevelChooser level={level} onChange={next => void change({ level: next })} />
          </Part>
          {isAi(answerer) && isSomebody(answerer) && (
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
export function SetupSheet({ at, onClose, inHand }: {
  /** Missing until the chat is loaded. */
  inHand: SetupInHand | undefined;
  /** Closed when missing. */
  at: SetupPlace | undefined;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <SheetAt at={at} title={t('chat.setup.title')} onClose={onClose}>
      {place => inHand
        ? <SetupPages {...inHand} at={place} />
        : <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>}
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
