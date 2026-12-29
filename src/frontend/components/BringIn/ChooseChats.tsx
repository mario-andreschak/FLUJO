import countBy from 'lodash/countBy';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Alert, Checkbox, Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { matcherOf } from '@/frontend/components/Settings/searching';
import { useSize } from '@/frontend/components/Settings/useSize';
import { LongList, MainButton, QuietButton, Reason, SearchField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useReading } from '@/frontend/hooks/useReading';
import { reasonOf } from '@/frontend/utils/request';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { buildNewIssueUrl } from '@/frontend/utils/openGitHubIssue';
import { NAMES_OF_APPS, type OtherChat, type OtherChats, type UnreadableChats } from '@/shared/types/broughtChats';
import { bringInChats } from './useBringingIn';
import styles from './BringIn.module.css';

const LOOK_EVERY_MS = 500;
const LATELY_MS = 30 * 24 * 60 * 60 * 1000;
const CHATS_TOPICS = ['chats'] as const;

export const useOtherChats = () => {
  const reading = useReading<OtherChats>(useMay('host') ? '/api/chat-imports/here' : null, undefined, CHATS_TOPICS);
  useInterval(() => void reading.readAgain(), reading.value?.isReading ? LOOK_EVERY_MS : null);
  return reading;
};

const isNew = ({ here }: OtherChat) => !here || here.grown === true;
const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

interface Group { folder: string; name: string; chats: OtherChat[] }

function byFolder(chats: readonly OtherChat[]): Group[] {
  const groups = new Map<string, OtherChat[]>();
  for (const chat of chats) groups.set(chat.folder ?? '', [...groups.get(chat.folder ?? '') ?? [], chat]);
  const named = countBy([...groups.keys()], folderName);
  return [...groups].map(([folder, inside]) => {
    const name = folderName(folder);
    return { folder, name: named[name] > 1 ? folder : name, chats: inside };
  });
}

/** Says which version FLUJO cannot read, and offers a report that holds nothing of any chat. */
function CannotRead({ unreadable }: { unreadable: UnreadableChats }) {
  const { t, tp } = useI18n();
  const { app, version, count } = unreadable;
  const name = [NAMES_OF_APPS[app], version].filter(Boolean).join(' ');
  const report = buildNewIssueUrl({
    // eslint-disable-next-line flujo/ui-text-from-catalogs -- a report on GitHub is written for the developers of FLUJO
    title: `FLUJO cannot read the chats of ${name}`,
    body: `FLUJO could not read the format of ${count} chat(s) written by ${name}.\n\nThis report holds nothing of the chats.`,
    labels: ['bug'],
  });
  return (
    <Alert severity="info" action={<QuietButton href={report} target="_blank" rel="noopener noreferrer">{t('bringIn.report')}</QuietButton>}>
      {t('bringIn.cannotRead', { app: name })} {tp('bringIn.cannotReadCount', count)}
    </Alert>
  );
}

/** The chats of the other apps on this computer. What is from the last days is ticked already. */
export function ChooseChats({ chats: { chats, unreadable, isReading }, onOpenChat, children }: {
  chats: OtherChats;
  onOpenChat?: () => void;
  /** Stands beside the main button. */
  children: React.ReactNode;
}) {
  const { t, tp, formatDay } = useI18n();
  const size = useSize();
  const [since] = useState(() => Date.now() - LATELY_MS);
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [search, setSearch] = useState('');
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [isStarting, setIsStarting] = useState(false);
  const [failure, setFailure] = useState<unknown>();

  const isChosen = (chat: OtherChat) => isNew(chat) && (ticks.get(chat.id) ?? chat.at >= since);
  const chosen = chats.filter(isChosen);
  const shown = useMemo(() => {
    const matches = matcherOf(search);
    return search.trim() ? chats.filter(({ title, folder = '', app }) => matches(`${title} ${folder} ${NAMES_OF_APPS[app]}`)) : chats;
  }, [chats, search]);
  const groups = useMemo(() => byFolder(shown), [shown]);

  const tick = (some: readonly OtherChat[], on: boolean) => setTicks(now => new Map([...now, ...some.map(({ id }) => [id, on] as const)]));
  const tickFor = (some: readonly OtherChat[], name: string) => {
    const open = some.filter(isNew);
    const count = open.filter(isChosen).length;
    return (
      <Checkbox
        size="small"
        sx={{ p: 0.75 }}
        checked={open.length > 0 && count === open.length}
        indeterminate={count > 0 && count < open.length}
        disabled={open.length === 0}
        onChange={() => tick(open, count < open.length)}
        slotProps={{ input: { 'aria-label': name } }}
      />
    );
  };
  const isOfSeveral = useMemo(() => new Set(chats.map(({ app }) => app)).size > 1, [chats]);
  const date = (at: number) => formatDay(at);

  const row = (chat: OtherChat) => {
    const text = (
      <span className={styles.text}>
        <span className={styles.name} title={chat.title}>{chat.title}</span>
        <span className={styles.side}>
          {[isOfSeveral && NAMES_OF_APPS[chat.app], chat.here && t(chat.here.grown ? 'bringIn.grown' : 'bringIn.alreadyHere'), date(chat.at), size(chat.bytes)].filter(Boolean).join(' · ')}
        </span>
      </span>
    );
    return (
      <div className={styles.row}>
        {isNew(chat)
          ? <label>{tickFor([chat], chat.title)}{text}</label>
          : <Link href={chatAddress(chat.here!.chat)} onClick={onOpenChat} className={styles.here}>{text}</Link>}
      </div>
    );
  };

  const start = async () => {
    setIsStarting(true);
    setFailure(undefined);
    try { await bringInChats(chosen); } catch (error) { setFailure(error); }
    setIsStarting(false);
  };

  return (
    <>
      <div className={styles.look}>
        <SearchField search={search} found={shown.length} onSearch={setSearch} />
        <label>
          {tickFor(shown, t('bringIn.all'))}
          {t('bringIn.all')}
        </label>
      </div>
      <div>
        <LongList main items={groups} itemKey={({ folder }) => folder}>
          {({ folder, name: named, chats: inside }, index) => {
            const isOpen = toggled.get(folder) ?? (index === 0 || search.trim() !== '');
            const name = named || t('chat.list.group.noFolder');
            return (
              <>
                <div className={`${styles.row} ${styles.folder}`} title={folder || undefined}>
                  {tickFor(inside, name)}
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    className={isOpen ? styles.open : undefined}
                    onClick={() => setToggled(now => new Map([...now, [folder, !isOpen]]))}
                  >
                    <span className={styles.name}>{name}</span>
                    <ChevronRightRounded aria-hidden />
                  </button>
                  <span className={styles.side}>{tp('chat.list.found', inside.length)} · {date(inside[0].at)}</span>
                </div>
                {isOpen && (
                  <div className={styles.inside}>
                    <LongList items={inside} itemKey={({ id }) => id} label={name}>{row}</LongList>
                  </div>
                )}
              </>
            );
          }}
        </LongList>
        {shown.length === 0 && !isReading && <Typography color="textSecondary">{t('chat.list.nothingFound')}</Typography>}
        {isReading && <Typography role="status" color="textSecondary">{t('bringIn.looking')}</Typography>}
      </div>
      {unreadable.map(one => <CannotRead key={`${one.app} ${one.version}`} unreadable={one} />)}
      <div className={styles.act}>
        {failure !== undefined && <Typography component="div" role="alert" color="error" sx={{ width: '100%' }}><Reason>{reasonOf(failure)}</Reason></Typography>}
        <MainButton disabled={chosen.length === 0} loading={isStarting} onClick={() => void start()}>
          {chosen.length === 0 ? t('bringIn.title') : tp('bringIn.act', chosen.length)}
        </MainButton>
        {children}
      </div>
    </>
  );
}
