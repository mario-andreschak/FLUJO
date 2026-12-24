import { useEffect, useMemo, useState, type ReactNode } from 'react';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import ChatBubbleOutlineRounded from '@mui/icons-material/ChatBubbleOutlineRounded';
import ExtensionOutlined from '@mui/icons-material/ExtensionOutlined';
import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import { describeSlashCommand, filterSlashCommands, type SlashCommandSpec } from '@/frontend/components/Chat/slashCommands';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { Search } from './writing';
import { isFound, type Option } from './options';
import type { Commands } from './useCommands';
import { useMentions, type Mentionable } from './useMentions';
import type { Skill } from './useSkills';

const kinds: Record<Mentionable['kind'], { group: TranslationKey; icon: ReactNode }> = {
  agent: { group: 'chat.box.agents', icon: <PersonOutlineRounded fontSize="small" /> },
  app: { group: 'chat.box.apps', icon: <ExtensionOutlined fontSize="small" /> },
  file: { group: 'chat.box.files', icon: <InsertDriveFileOutlined fontSize="small" /> },
  chat: { group: 'chat.box.chats', icon: <ChatBubbleOutlineRounded fontSize="small" /> },
};

interface Options {
  search: Search | undefined;
  folder: string | undefined;
  commands: Commands;
  skills: readonly Skill[];
  onCommand: (command: SlashCommandSpec, search: Search) => void;
  onSkill: (skill: Skill, search: Search) => void;
  onMention: (found: Mentionable, search: Search) => void;
  onChooseFolder: () => void;
}

const placeOf = ({ sign, start }: Search) => `${sign}${start}`;

/** The list for the command or the name that is being typed. Closed by hand, it stays closed until the cursor leaves. */
export function useSuggestions(options: Options) {
  const { search, folder, commands, skills, onCommand, onSkill, onMention, onChooseFolder } = options;
  const { t } = useI18n();
  const [closed, setClosed] = useState<string>();
  const place = search && placeOf(search);
  if (closed !== undefined && place !== closed) setClosed(undefined);
  const isWanted = place !== undefined && place !== closed;
  const { loadCommands } = commands;
  const wantsCommand = isWanted && search?.sign === '/';
  useEffect(() => {
    if (wantsCommand) loadCommands();
  }, [wantsCommand, loadCommands]);
  const { items, isSearching } = useMentions(isWanted && search?.sign === '@' ? search.query : undefined, folder);

  const found = useMemo((): Option[] => {
    if (!search || !isWanted) return [];
    if (search.sign === '/') {
      return [
        ...filterSlashCommands(commands.commands, search.query, command => describeSlashCommand(command, t)).map((command): Option => ({
          id: `command:${command.name}`,
          name: `/${command.name}${command.argsHint ? ` ${t(command.argsHint)}` : ''}`,
          note: describeSlashCommand(command, t),
          reason: commands.whyNot(command),
          pick: () => onCommand(command, search),
        })),
        ...skills.filter(skill => isFound(search.query, skill.name)).map((skill): Option => ({
          id: `skill:${skill.key}`,
          name: skill.name,
          note: skill.note,
          icon: <AutoAwesomeOutlined fontSize="small" />,
          group: t('chat.box.skills'),
          pick: () => onSkill(skill, search),
        })),
      ];
    }
    const named = items.map((item): Option => ({
      id: `${item.kind}:${item.id}`,
      name: item.name,
      note: item.note,
      icon: kinds[item.kind].icon,
      group: t(kinds[item.kind].group),
      pick: () => onMention(item, search),
    }));
    if (folder || search.query.includes(' ')) return named;
    return [...named, {
      id: 'folder', name: t('chat.box.folderForFiles'), icon: kinds.file.icon, group: t('chat.box.files'), pick: onChooseFolder,
    }];
  }, [search, isWanted, commands, skills, items, folder, onCommand, onSkill, onMention, onChooseFolder, t]);

  const wasNoSearch = !found.length && !isSearching && /[\s/.,;:!?]/.test(search?.query ?? '');
  return {
    options: found,
    isSearching,
    isOpen: isWanted && !wasNoSearch,
    close: () => setClosed(place),
  };
}
