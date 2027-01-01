'use client';

import { useContext, useRef, type ReactNode } from 'react';
import { Alert, Button, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import { v4 as uuid } from 'uuid';
import RemoteAndA2APicker from '@/frontend/components/Chat/RemoteAndA2APicker';
import { pickKeyOf, pickRequest, type RemotePick } from '@/frontend/components/Chat/remotePick';
import { Fold, MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { MeetingPlan } from '@/shared/types/meeting';
import { withMembers, type Member } from '@/shared/utils/meetingPlan';
import { AnswererChooser } from '../AnswererChooser';
import { useConnectionTitle, type Connection } from '../connections';
import { ConnectMenu, ConnectPage } from '../ConnectPages';
import { FolderChooser } from '../FolderChooser';
import { InOrder } from '../InOrder';
import { LevelChooser } from '../LevelChooser';
import type { SetupPlace } from '../SetupSheet';
import { SheetPages, useSheetPages } from '../sheetPages';
import { OpenRow, Part } from '../sheetParts';
import { Situation } from '../useDoing';
import type { SetupInHand } from '../useSetup';
import type { Answerer } from '../answerers';
import { HowItGoes, Rounds } from './HowItGoes';
import { MemberPage, MemberRow, useMemberFacts } from './Member';
import { EMPTY_PLAN, isEnough, memberOf, whoIs } from './plan';
import styles from '../Setup.module.css';

/** What a meeting that did not begin yet has beside its setup. */
export interface Beginning {
  /** Where the person writes what it is about, and adds files. */
  about: ReactNode;
  /** Whether the person said what it is about. */
  isWritten: boolean;
  /** Whether what a new chat begins with is known. */
  isReady: boolean;
  /** Whether FLUJO still looks who takes part. */
  isGathering: boolean;
  onStart: () => void;
}

type Page =
  | { name: 'setup' | 'add' | 'machines' | 'order' | 'connect' | 'folder' }
  | { name: 'member'; id: string }
  | { name: 'connection'; connection: Connection };

const ways: Partial<Record<SetupPlace, readonly Page['name'][]>> = {
  connect: ['setup', 'add', 'connect'],
  order: ['setup', 'add', 'order'],
  folder: ['setup', 'folder'],
};

/** Everything about a meeting: who takes part, where they work and how it goes. What changes counts from the next round. */
export function MeetingPages({ at, beginning, ...inHand }: SetupInHand & {
  at: SetupPlace;
  /** Missing once the meeting began. */
  beginning?: Beginning;
}) {
  const { setup, change, isWorking, problem } = inHand;
  const { t } = useI18n();
  const around = useContext(Situation);
  const titleOf = useConnectionTitle();
  const pages = useSheetPages<Page>((ways[at] ?? ['setup']).map(name => ({ name }) as Page));
  const { aboutOf, awayOf, pictureOf } = useMemberFacts(setup.meeting?.participants ?? []);
  const { folder, meeting: plan = EMPTY_PLAN } = setup;
  const members = plan.participants;
  const addButton = useRef<HTMLButtonElement>(null);

  const save = (meeting: MeetingPlan) => change({ meeting });
  const saveMembers = (next: readonly Member[]) => save(withMembers(plan, next));
  const add = (answerer: Answerer) => void saveMembers([...members, memberOf(answerer)]);
  const takeOut = (isIt: (member: Member) => boolean) => void saveMembers(members.filter(member => !isIt(member)));
  const choose = (answerer: Answerer) => {
    const isIt = (member: Member) => whoIs(member) === answerer.id;
    if (members.some(isIt)) takeOut(isIt);
    else add(answerer);
  };
  const pick = ({ key, name, input }: RemotePick) => {
    const isIt = (member: Member) => pickKeyOf(member) === key;
    if (members.some(isIt)) takeOut(isIt);
    else void saveMembers([...members, { id: uuid(), name, ...pickRequest(input) }]);
  };

  const openConnection = (connection: Connection) => pages.open({ name: 'connection', connection });

  const title = (page: Page) => {
    switch (page.name) {
      case 'setup': return t('chat.meeting.title');
      case 'add': return t('chat.meeting.add');
      case 'machines': return t('chat.meeting.elsewhere');
      case 'order': return t('chat.setup.inOrder');
      case 'connect': return t('chat.connect.title');
      case 'folder': return t('chat.setup.folderAndBranch');
      case 'member': return members.find(({ id }) => id === page.id)?.name ?? t('chat.meeting.who');
      case 'connection': return titleOf(page.connection);
    }
  };

  const content = (page: Page) => {
    switch (page.name) {
      case 'add': return (
        <>
          <AnswererChooser
            several
            chosen={new Set(members.map(whoIs).filter(id => id !== undefined))}
            onChoose={choose}
            onConnect={() => pages.open({ name: 'connect' })}
            onInOrder={() => pages.open({ name: 'order' })}
          />
          <OpenRow
            label={t('chat.meeting.elsewhere')}
            value={t('chat.meeting.elsewhereHelp')}
            onOpen={() => pages.open({ name: 'machines' })}
          />
        </>
      );
      case 'machines': return (
        <RemoteAndA2APicker
          purpose="guests"
          pickedKeys={new Set(members.map(pickKeyOf).filter(key => key !== null))}
          onPickFleet={pick}
          onPickA2A={pick}
        />
      );
      case 'order': return <InOrder onMade={answerer => { add(answerer); pages.back(); }} />;
      case 'connect': return <ConnectMenu onOpen={openConnection} />;
      case 'connection': return (
        <ConnectPage
          connection={page.connection}
          onOpen={openConnection}
          onConnected={answerer => { add(answerer); pages.back(pages.pages.length - 1 - pages.pages.findIndex(({ name }) => name === 'add')); }}
        />
      );
      case 'folder': return <FolderChooser folder={folder} inHand={inHand} onChange={next => void change({ folder: next })} />;
      case 'member': {
        const member = members.find(({ id }) => id === page.id);
        return member && (
          <MemberPage
            member={member}
            isWorking={isWorking}
            onChange={next => saveMembers(members.map(one => one === member ? next : one))}
            onAgain={() => {
              void saveMembers([...members, { ...member, id: uuid() }]);
              pages.back();
            }}
            onTakeOut={() => {
              takeOut(one => one === member);
              pages.back();
            }}
          />
        );
      }
      case 'setup': return (
        <div className={styles.sheet}>
          {beginning && <Typography color="textSecondary">{t('chat.meeting.help')}</Typography>}
          {isWorking && <Typography color="textSecondary">{t('chat.meeting.fromNextRound')}</Typography>}
          <Part title={t('chat.meeting.who')}>
            <div className={styles.members}>
              {members.map(member => (
                <MemberRow
                  key={member.id}
                  member={member}
                  picture={pictureOf(member)}
                  about={[aboutOf(member), ...(member.id === plan.moderatorParticipantId ? [t('chat.meeting.isLeader')] : [])].join(' · ')}
                  away={awayOf(member)}
                  onOpen={() => pages.open({ name: 'member', id: member.id })}
                  onTakeOut={() => {
                    takeOut(one => one === member);
                    addButton.current?.focus();
                  }}
                />
              ))}
            </div>
            {!isEnough(plan) && !beginning?.isGathering && <Typography role="status" color="textSecondary">{t('chat.meeting.needsTwo')}</Typography>}
            <Button ref={addButton} startIcon={<AddRounded />} onClick={() => pages.open({ name: 'add' })}>{t('chat.meeting.add')}</Button>
          </Part>
          {beginning?.about}
          <div>
            <OpenRow
              label={t('chat.setup.folderAndBranch')}
              value={folder ? [folder.name, folder.branch].filter(Boolean).join(' · ') : t('chat.setup.noFolder')}
              onOpen={() => pages.open({ name: 'folder' })}
            />
            <Rounds plan={plan} onChange={save} />
          </div>
          <Fold title={t('chat.meeting.more')}><HowItGoes plan={plan} onChange={save} /></Fold>
          <Part title={t('chat.box.level')}>
            <LevelChooser setup={setup} onChange={next => void change({ level: next })} />
          </Part>
          {beginning && (
            <>
              {!beginning.isWritten && <Typography role="status" color="textSecondary">{t('chat.meeting.needsAbout')}</Typography>}
              <MainButton size="large" disabled={!isEnough(plan) || !beginning.isWritten || !beginning.isReady} onClick={beginning.onStart}>
                {t('chat.meeting.start')}
              </MainButton>
            </>
          )}
        </div>
      );
    }
  };

  return (
    <Situation value={JSON.stringify([around, folder?.path])}>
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
