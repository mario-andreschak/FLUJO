import type { SlashCommandSpec } from '@/frontend/components/Chat/slashCommands';
import type { ChatSetup } from '@/shared/types/chatPage';
import { freeName, type DraftSkill } from '../store';
import type { Beginning } from './PlusMenu';
import type { BoxTextState } from './useBoxText';
import type { Mentionable } from './useMentions';
import { writeFound, type Search } from './writing';

const beginningBefore = /^(?:\/(?:goal|ultrateam|ultracode)|ultracode)\s+/;

interface Options {
  boxText: BoxTextState;
  setup: Partial<ChatSetup> | undefined;
  onRun: (command: SlashCommandSpec) => void;
  onChooseSetup: (next: Partial<ChatSetup>) => void;
}

/** What a choice in "+" or in the list above the box writes into the text. */
export function usePicks({ boxText: { text, draft, insert, write }, setup, onRun, onChooseSetup }: Options) {
  const withoutSearch = ({ query }: Search) => ({ text: text.slice(1 + query.length).trimStart(), cursor: 0 });

  return {
    begin(beginning: Beginning) {
      if (beginning === '@') insert('@');
      else if (beginning === '/') write({ text: `/${text}`, cursor: 1 });
      else {
        const whole = `${beginning}${text.replace(beginningBefore, '')}`;
        write({ text: whole, cursor: whole.length });
      }
    },
    /** A "/" that nothing was typed behind is not what the person wants to send. */
    leave(search: Search) {
      if (search.sign === '/' && !search.query) write(withoutSearch(search));
    },
    pickCommand(command: SlashCommandSpec, search: Search) {
      if (command.acceptsArgs) {
        write(writeFound(text, search, `/${command.name}`));
        return;
      }
      write(withoutSearch(search));
      onRun(command);
    },
    pickSkill({ key, name }: DraftSkill, search: Search) {
      const others = (draft?.skills ?? []).filter(skill => skill.key !== key);
      write(withoutSearch(search), { skills: [...others, { key, name }] });
    },
    pickMention({ kind, id, name, words }: Mentionable, search: Search) {
      const mentions = draft?.mentions ?? {};
      const free = freeName(name, words, mentions);
      write(writeFound(text, search, `@${free}`), { mentions: { ...mentions, [free]: words } });
      if (kind !== 'app' || setup?.answerer?.kind !== 'ai') return;
      const { apps = [] } = setup;
      if (!apps.some(app => app.server === id)) onChooseSetup({ apps: [...apps, { server: id }] });
    },
  };
}
