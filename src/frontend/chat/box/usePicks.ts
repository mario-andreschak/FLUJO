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
  setup: ChatSetup | undefined;
  onRun: (command: SlashCommandSpec) => void;
  onChooseSetup: (next: Partial<ChatSetup>) => void;
}

/** What a choice in "+" or in the list above the box writes into the text. */
export function usePicks({ boxText: { text, draft, insert, write }, setup, onRun, onChooseSetup }: Options) {
  const withoutSearch = ({ query }: Search) => ({ text: text.slice(1 + query.length).trimStart(), cursor: 0 });

  const giveApp = (apps: ChatSetup['apps'], { server, tool }: NonNullable<Mentionable['app']>) => {
    const given = apps.find(app => app.server === server);
    if (!given) onChooseSetup({ apps: [...apps, { server }] });
    else if (tool && given.tools && !given.tools.includes(tool)) {
      onChooseSetup({ apps: apps.map(app => app === given ? { ...given, tools: [...given.tools ?? [], tool] } : app) });
    }
  };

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
      if (command.acceptsArgs && search.query !== command.name) {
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
    pickMention({ name, words, app }: Mentionable, search: Search) {
      const mentions = draft?.mentions ?? {};
      const free = freeName(name, words, mentions);
      write(writeFound(text, search, `@${free}`), { mentions: { ...mentions, [free]: words } });
      if (app && setup?.answerer.kind === 'ai') giveApp(setup.apps, app);
    },
  };
}
