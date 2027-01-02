import { useEffect, useState, type ReactNode } from 'react';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import ChatBubbleOutlineRounded from '@mui/icons-material/ChatBubbleOutlineRounded';
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import BuildOutlined from '@mui/icons-material/BuildOutlined';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import ExtensionOutlined from '@mui/icons-material/ExtensionOutlined';
import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import { describeSlashCommand, filterSlashCommands, type SlashCommandSpec } from '@/frontend/components/Chat/slashCommands';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { Search } from './writing';
import { isFound, type Option } from '@/frontend/components/ui/options';
import type { Commands } from './useCommands';
import { useMentions, type Mentionable } from './useMentions';
import type { Skill } from './useSkills';

const kinds: Record<Mentionable['kind'], { group?: TranslationKey; icon: ReactNode }> = {
  agent: { group: 'chat.box.agents', icon: <PersonOutlineRounded fontSize="small" /> },
  step: { group: 'chat.box.steps', icon: <AccountTreeOutlined fontSize="small" /> },
  app: { group: 'chat.box.apps', icon: <ExtensionOutlined fontSize="small" /> },
  tool: { icon: <BuildOutlined fontSize="small" /> },
  resource: { icon: <DescriptionOutlined fontSize="small" /> },
  variable: { icon: <DataObjectRounded fontSize="small" /> },
  file: { icon: <InsertDriveFileOutlined fontSize="small" /> },
  chat: { group: 'chat.box.chats', icon: <ChatBubbleOutlineRounded fontSize="small" /> },
};

interface Options {
  search: Search | undefined;
  chatId: string | undefined;
  folder: string | undefined;
  /** The agent that answers, when it is one. */
  agent: string | undefined;
  commands: Commands;
  skills: readonly Skill[];
  onCommand: (command: SlashCommandSpec, search: Search) => void;
  onSkill: (skill: Skill, search: Search) => void;
  onMention: (found: Mentionable, search: Search) => void;
  onChooseFolder: () => void;
}

const placeOf = ({ sign, start }: Search) => `${sign}${start}`;

/**
 * The list for the command or the name that is being typed. It is open while it has something to offer, or looks for a
 * single word. Closed by hand, it stays closed until the cursor leaves.
 */
export function useSuggestions({ search, chatId, folder, agent, commands, skills, onCommand, onSkill, onMention, onChooseFolder }: Options) {
  const { t } = useI18n();
  const [closed, setClosed] = useState<string>();
  const place = search && placeOf(search);
  if (closed !== undefined && place !== closed) setClosed(undefined);
  const wanted = place === closed ? undefined : search;
  const { loadCommands } = commands;
  const wantsCommand = wanted?.sign === '/';
  useEffect(() => {
    if (wantsCommand) loadCommands();
  }, [wantsCommand, loadCommands]);
  const { items, isSearching } = useMentions(wanted?.sign === '@' ? wanted : undefined, { chatId, folder, agent });

  const commandsFor = (given: Search): Option[] => [
    ...filterSlashCommands(commands.commands, given.query, command => describeSlashCommand(command, t)).map((command): Option => ({
      id: `command:${command.name}`,
      name: `/${command.name}${command.argsHint ? ` ${t(command.argsHint)}` : ''}`,
      note: describeSlashCommand(command, t),
      reason: commands.whyNot(command),
      pick: () => onCommand(command, given),
    })),
    ...skills.filter(skill => isFound(given.query, skill.name)).map((skill): Option => ({
      id: `skill:${skill.key}`,
      name: skill.name,
      note: skill.note,
      icon: <AutoAwesomeOutlined fontSize="small" />,
      group: t('chat.box.skills'),
      pick: () => onSkill(skill, given),
    })),
  ];
  /** The best stands first, whatever it is, so each one says what it is. */
  const noteOf = ({ kind, note }: Mentionable) => {
    const says = kind === 'variable' ? t('chat.box.variableHelp') : note;
    return kind === 'file' ? says : [t(`chat.box.kind.${kind}`), says].filter(Boolean).join(' · ');
  };
  const namesFor = (given: Search): Option[] => {
    const typed = given.query.trim().toLocaleLowerCase();
    const groupOf = (kind: Mentionable['kind']) => {
      const { group } = kinds[kind];
      return typed || !group ? undefined : t(group);
    };
    const isSentence = /\s/.test(given.query);
    const named = items.map((item): Option => ({
      id: `${item.kind}:${item.id}`,
      name: item.name,
      note: noteOf(item),
      icon: kinds[item.kind].icon,
      group: groupOf(item.kind),
      isGuess: isSentence && !item.name.toLocaleLowerCase().startsWith(typed),
      pick: () => onMention(item, given),
    }));
    if (folder || (given.query && !named.length)) return named;
    return [...named, {
      id: 'folder',
      name: t('chat.box.folderForFiles'),
      icon: kinds.file.icon,
      ...(typed ? {} : { group: t('chat.box.files') }),
      isGuess: isSentence,
      pick: onChooseFolder,
    }];
  };
  const options = !wanted ? [] : wanted.sign === '/' ? commandsFor(wanted) : namesFor(wanted);

  return {
    options,
    typed: search && `${place}${search.query}`,
    isOpen: options.length > 0 || (isSearching && !/\s/.test(wanted?.query ?? '')),
    close: () => setClosed(place),
  };
}
