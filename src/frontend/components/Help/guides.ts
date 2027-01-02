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
  { title: 'help.guide.chat', text: 'help.guide.chatText', action: 'help.guide.chatAction', href: '/chat', more: `${MORE}getting-started/README.md` },
  { title: 'help.guide.agent', text: 'help.guide.agentText', action: 'help.guide.agentAction', href: '/flows', more: `${MORE}journeys/first-agent.md` },
  { title: 'help.guide.memory', text: 'help.guide.memoryText', action: 'help.guide.memoryAction', href: '/personas', more: `${MORE}features/agents-with-memory.md` },
  { title: 'help.guide.app', text: 'help.guide.appText', action: 'help.guide.appAction', href: '/mcp', more: `${MORE}features/mcp/overview.md` },
  {
    title: 'help.guide.automation',
    text: 'help.guide.automationText',
    action: 'help.guide.automationAction',
    href: '/automation/triggers',
    more: `${MORE}start-here/using-flujo.md`,
  },
  { title: 'help.guide.machine', text: 'help.guide.machineText', action: 'help.guide.machineAction', href: '/fleet', more: `${MORE}features/fleet.md` },
  { title: 'help.guide.days', text: 'help.guide.daysText', action: 'help.guide.daysAction', href: '/chat', more: `${MORE}start-here/using-flujo.md` },
];
