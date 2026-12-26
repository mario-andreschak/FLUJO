import type { TranslationKey } from '@/frontend/i18n';

interface Guide {
  title: TranslationKey;
  text: TranslationKey;
  action: TranslationKey;
  href: string;
  more: string;
}

export const MORE = 'https://github.com/mario-andreschak/FLUJO/blob/main/docs/';

/** What a person does in the first week, in this order. */
export const GUIDES: readonly Guide[] = [
  { title: 'help.guide.ai', text: 'help.guide.aiText', action: 'help.guide.aiAction', href: '/models?add=1', more: `${MORE}features/models` },
  { title: 'help.guide.chat', text: 'help.guide.chatText', action: 'help.guide.chatAction', href: '/chat', more: `${MORE}getting-started/README.md` },
  { title: 'help.guide.app', text: 'help.guide.appText', action: 'help.guide.appAction', href: '/mcp', more: `${MORE}features/mcp` },
  { title: 'help.guide.agent', text: 'help.guide.agentText', action: 'help.guide.agentAction', href: '/flows', more: `${MORE}features/flows` },
  {
    title: 'help.guide.automation',
    text: 'help.guide.automationText',
    action: 'help.guide.automationAction',
    href: '/automation/triggers',
    more: `${MORE}features/scheduled-occurrences.md`,
  },
];
