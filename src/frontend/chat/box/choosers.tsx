'use client';

import { useMemo, useState } from 'react';
import FolderOpenRounded from '@mui/icons-material/FolderOpenRounded';
import ShieldOutlined from '@mui/icons-material/ShieldOutlined';
import FolderPickerDialog from '@/frontend/components/shared/FolderPickerDialog';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { folderName, useProjects } from '@/frontend/hooks/useProjects';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useChatStore } from '../store/react';
import { Chooser, Choices, type ChooserProps } from './Chooser';
import type { Option } from './options';
import { useAnswerers, type Answerer } from './useAnswerers';

type PlaceProps = Pick<ChooserProps, 'open' | 'onOpen' | 'onClose' | 'className'>;

interface AnswererChooserProps extends PlaceProps {
  answerer?: ChatSetup['answerer'];
  onChoose: (answerer: ChatSetup['answerer']) => void;
}

function Answerers({ answerer, onChoose }: Pick<AnswererChooserProps, 'answerer' | 'onChoose'>) {
  const { t } = useI18n();
  const { isLoading, failed, retry, ais, agents, withMemory } = useAnswerers();
  const optionsOf = (group: TranslationKey, answerers: readonly Answerer[]) => answerers.map(({ note, ...known }): Option => ({
    id: `${known.kind}:${known.id}`,
    name: known.name,
    note,
    group: t(group),
    isChosen: known.kind === answerer?.kind && known.id === answerer.id,
    pick: () => onChoose(known),
  }));
  const options = [
    ...optionsOf('chat.box.ais', ais),
    ...optionsOf('chat.box.agents', agents),
    ...optionsOf('chat.box.agentsWithMemory', withMemory),
  ];
  return (
    <Choices
      label={t('chat.box.whoAnswers')}
      options={options}
      remark={failed
        ? <>{t('chat.box.aisNotLoaded')} <QuietButton size="small" onClick={retry}>{t('chat.talk.tryAgain')}</QuietButton></>
        : isLoading ? t('chat.box.loading') : !ais.length && t('chat.box.noAi')}
      footer={<QuietButton href="/models">{t('chat.box.connectAi')}</QuietButton>}
    />
  );
}

/** Who answers in this chat. */
export function AnswererChooser({ answerer, onChoose, ...place }: AnswererChooserProps) {
  const { t } = useI18n();
  return (
    <Chooser
      {...place}
      label={t('chat.box.whoAnswers')}
      value={answerer?.name ?? t('chat.box.chooseAi')}
      isMissing={!answerer}
    >
      <Answerers answerer={answerer} onChoose={onChoose} />
    </Chooser>
  );
}

type Folder = NonNullable<ChatSetup['folder']>;

interface FolderChooserProps extends PlaceProps {
  folder?: Folder;
  onChoose: (folder: Folder | undefined) => void;
}

function Folders({ folder, onChoose, onSearchElsewhere }: Pick<FolderChooserProps, 'folder' | 'onChoose'> & {
  onSearchElsewhere: () => void;
}) {
  const { t } = useI18n();
  const { state, loading } = useProjects();
  const ofChats = useChatStore(({ rows }) => [...rows.values()].flatMap(row => row.folder ? [row.folder] : []));
  const options = useMemo(() => {
    const known = new Map<string, Folder>();
    for (const project of state?.projects ?? []) {
      known.set(project.path, { path: project.path, name: project.name, branch: project.git?.branch ?? undefined });
    }
    for (const used of [...ofChats, ...(folder ? [folder] : [])]) if (!known.has(used.path)) known.set(used.path, used);
    return [
      { id: '', name: t('chat.box.noFolder'), isChosen: !folder, pick: () => onChoose(undefined) },
      ...[...known.values()].map((one): Option => ({
        id: one.path,
        name: one.name,
        note: one.path,
        icon: <FolderOpenRounded fontSize="small" />,
        isChosen: one.path === folder?.path,
        pick: () => onChoose({ path: one.path, name: one.name }),
      })),
    ];
  }, [state, ofChats, folder, onChoose, t]);
  return (
    <Choices
      label={t('chat.box.folder')}
      options={options}
      remark={loading && t('chat.box.loading')}
      footer={<QuietButton onClick={onSearchElsewhere}>{t('chat.box.anotherFolder')}</QuietButton>}
    />
  );
}

/** The folder the chat works in. */
export function FolderChooser({ folder, onChoose, ...place }: FolderChooserProps) {
  const { t } = useI18n();
  const [isBrowsing, setBrowsing] = useState(false);
  return (
    <>
      <Chooser
        {...place}
        label={t('chat.box.folder')}
        value={folder?.name ?? t('chat.box.noFolder')}
        icon={<FolderOpenRounded />}
      >
        <Folders
          folder={folder}
          onChoose={onChoose}
          onSearchElsewhere={() => {
            place.onClose();
            setBrowsing(true);
          }}
        />
      </Chooser>
      <FolderPickerDialog
        open={isBrowsing}
        initialPath={folder?.path}
        onClose={() => setBrowsing(false)}
        onSelect={path => {
          setBrowsing(false);
          onChoose({ path, name: folderName(path) });
        }}
      />
    </>
  );
}

const levels = ['ask', 'matters', 'never'] as const satisfies ReadonlyArray<ChatSetup['level']>;

interface LevelChooserProps extends PlaceProps {
  level: ChatSetup['level'];
  onChoose: (level: ChatSetup['level']) => void;
}

/** How much the chat may do on its own. */
export function LevelChooser({ level, onChoose, ...place }: LevelChooserProps) {
  const { t } = useI18n();
  return (
    <Chooser {...place} label={t('chat.box.level')} value={t(`chat.box.level.${level}`)} icon={<ShieldOutlined />}>
      <Choices
        label={t('chat.box.level')}
        options={levels.map(one => ({
          id: one,
          name: t(`chat.box.level.${one}`),
          note: t(`chat.box.level.${one}.means`),
          isChosen: one === level,
          pick: () => onChoose(one),
        }))}
      />
    </Chooser>
  );
}
