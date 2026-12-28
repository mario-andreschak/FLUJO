import type { Model } from '@/shared/types/model';
import type { TriggerConfig } from '@/shared/types/plannedExecution';
import type { FlowSpec, FlowSpecNode } from '@/utils/shared/flowSpecCompiler';

/** What a small café has in its FLUJO on the pictures of the guides. Nothing in here is a real person or company. */

export const COMPUTER = 'Café computer';

export const AIS: Array<Omit<Model, 'ApiKey'>> = [
  { id: 'writing-ai', name: 'stand-in-fast', displayName: 'Writing AI', favorite: true },
  { id: 'careful-ai', name: 'careful', displayName: 'Careful AI', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'quick-ai', name: 'stand-in-400-words-a-second', displayName: 'Quick AI' },
];

export const LEARN = 'microsoft-learn';
const FILES = 'filesystem';

interface Agent extends FlowSpec {
  id: string;
  name: string;
  description: string;
  favorite?: boolean;
  /** When an AI goes on with which step, in the words of the café. */
  ways?: Array<{ from: string; to: string; when: string }>;
}

const start: FlowSpecNode = { key: 'start', type: 'start' };
const finish: FlowSpecNode = { key: 'finish', type: 'finish' };

export const AGENTS: Agent[] = [
  {
    id: 'website-helper',
    name: 'Website helper',
    description: 'Reads a public guide and turns it into a checked launch list.',
    favorite: true,
    nodes: [
      start,
      {
        key: 'research', type: 'process', label: 'Research the guide', model: 'writing-ai', servers: [{ name: LEARN }, { name: FILES }],
        prompt: 'Read the public guide and prepare a short checklist with source links.',
      },
      finish,
    ],
    edges: [{ from: 'start', to: 'research' }, { from: 'research', to: 'finish' }],
  },
  {
    id: 'invoice-checker',
    name: 'Invoice checker',
    description: 'Compares a new invoice with the order and asks before it writes to a supplier.',
    nodes: [
      start,
      {
        key: 'read', type: 'process', label: 'Read the invoice', model: 'quick-ai', servers: [{ name: FILES }],
        prompt: 'Read the new invoice. Note its number, its date and every amount.',
      },
      {
        key: 'compare', type: 'process', label: 'Compare with the order', model: 'careful-ai', servers: [{ name: FILES }],
        prompt: 'Compare every amount with the order. If they match, finish. If they do not, prepare a short letter to the supplier.',
      },
      {
        key: 'ask', type: 'human', label: 'Ask me first', title: 'May I send this letter?', mode: 'approval',
        prompt: 'The invoice does not match the order.',
      },
      { key: 'write', type: 'process', label: 'Send the letter', model: 'writing-ai', prompt: 'Send the letter as it was approved.' },
      finish,
    ],
    edges: [
      { from: 'start', to: 'read' }, { from: 'read', to: 'compare' }, { from: 'compare', to: 'finish' }, { from: 'compare', to: 'ask' },
      { from: 'ask', to: 'write' }, { from: 'write', to: 'finish' },
    ],
    ways: [
      { from: 'compare', to: 'finish', when: 'If every amount matches the order' },
      { from: 'compare', to: 'ask', when: 'If something does not match' },
    ],
  },
  {
    id: 'letter-writer',
    name: 'Letter writer',
    description: 'Drafts answers to customers in our tone. A person sends them.',
    nodes: [
      start,
      { key: 'draft', type: 'process', label: 'Draft the answer', model: 'writing-ai', prompt: 'Write a short, friendly answer. Never promise a refund.' },
      finish,
    ],
    edges: [{ from: 'start', to: 'draft' }, { from: 'draft', to: 'finish' }],
  },
  {
    id: 'weekly-report',
    name: 'Weekly report',
    description: 'Collects the numbers of the week on one page.',
    nodes: [
      start,
      { key: 'collect', type: 'process', label: 'Collect the numbers', model: 'quick-ai', servers: [{ name: FILES }], prompt: 'Collect the sales of each day.' },
      { key: 'write', type: 'process', label: 'Write the page', model: 'writing-ai', prompt: 'Write one page: what went well, what did not, what to do next.' },
      finish,
    ],
    edges: [{ from: 'start', to: 'collect' }, { from: 'collect', to: 'write' }, { from: 'write', to: 'finish' }],
  },
];

export interface Line {
  from: 'person' | 'agent';
  text: string;
  /** What the agent used on the way to these words. */
  used?: Array<{ app: string; tool: string; with: Record<string, string>; got: string }>;
}

interface Chat {
  key: string;
  title: string;
  agent: string;
  hoursAgo: number;
  lines: Line[];
  /** The question the chat waits with. */
  asks?: { title: string; prompt: string; candidate: string };
}

const MDN = 'https://developer.mozilla.org/en-US/docs/Web';

export const CHATS: Chat[] = [
  {
    key: 'finishedChat', title: 'Website launch checklist', agent: 'website-helper', hoursAgo: 0.5,
    lines: [
      { from: 'person', text: 'We open the new website on Friday. Prepare a short launch checklist, and link the source of each step.' },
      {
        from: 'agent',
        used: [{ app: LEARN, tool: 'microsoft_docs_search', with: { query: 'website launch checklist' }, got: 'Five guides about launching a website.' }],
        text: [
          'Done. I prepared a five-step launch checklist and checked every source link.',
          '',
          `1. **Try every link and form**, on a phone and on a computer. [Forms](${MDN}/HTML/Element/form)`,
          `2. **Use the page without a mouse.** Everything has to work with the keyboard. [Accessibility](${MDN}/Accessibility)`,
          `3. **Make the pictures small.** The first page should open within three seconds. [Speed](${MDN}/Performance)`,
          `4. **Read the title and the short description.** People see them first in a search. [Titles](${MDN}/HTML/Element/title)`,
          `5. **Bring one backup back** as a test, before Friday. [Safety](${MDN}/Security)`,
          '',
          'Two things only you can decide: the opening hours in January, and who answers the contact form.',
        ].join('\n'),
      },
      { from: 'person', text: 'Sam answers the form. Put the form first and save the list as a file.' },
      {
        from: 'agent',
        used: [{ app: FILES, tool: 'write_file', with: { path: 'website/launch-checklist.md' }, got: 'Saved.' }],
        text: 'Saved as `launch-checklist.md`. The form is the first step now, with Sam as the person who answers it. The opening hours in January are still open.',
      },
    ],
  },
  {
    key: 'waitingChat', title: 'Invoice from Brightwater Paper', agent: 'invoice-checker', hoursAgo: 3,
    lines: [
      { from: 'person', text: 'Check the new invoice from Brightwater Paper against our order.' },
      { from: 'agent', text: 'The invoice is $40 higher than the order: it lists 12 boxes of cups, and we ordered 10.' },
    ],
    asks: {
      title: 'May I send this letter?',
      prompt: 'The invoice lists 12 boxes of cups. We ordered 10.',
      candidate: 'Hello, your invoice 2214 lists 12 boxes of cups. We ordered and received 10. Could you send us a corrected invoice?',
    },
  },
  {
    key: 'letter', title: 'Answer to Ms. Keller', agent: 'letter-writer', hoursAgo: 6,
    lines: [
      { from: 'person', text: 'Ms. Keller asks whether the workshop is good for beginners.' },
      { from: 'agent', text: 'Here is a draft: "Dear Ms. Keller, yes, it is made for beginners. You need nothing but curiosity."' },
    ],
  },
  {
    key: 'report', title: 'Weekly report', agent: 'weekly-report', hoursAgo: 32,
    lines: [
      { from: 'person', text: 'Write the report for this week.' },
      { from: 'agent', text: 'Saturday was the best day. Filter coffee grew by a tenth, and cake sold out twice before noon.' },
    ],
  },
  {
    key: 'photos', title: 'Names for the workshop photos', agent: 'letter-writer', hoursAgo: 55,
    lines: [
      { from: 'person', text: 'Give the 48 workshop photos useful names.' },
      { from: 'agent', text: 'All 48 have a name now that says what is on them.' },
    ],
  },
  {
    key: 'menu', title: 'Winter menu in two languages', agent: 'letter-writer', hoursAgo: 9 * 24,
    lines: [
      { from: 'person', text: 'Translate the winter menu into Spanish.' },
      { from: 'agent', text: 'The menu is ready in Spanish. I left the names of the cakes as they are.' },
    ],
  },
  {
    key: 'till', title: 'Which till should we buy?', agent: 'letter-writer', hoursAgo: 16 * 24,
    lines: [
      { from: 'person', text: 'Compare three tills for a small café.' },
      { from: 'agent', text: 'The second one fits best: no monthly fee, and it works without the internet.' },
    ],
  },
];

export interface Automation {
  name: string;
  agent: string;
  prompt: string;
  trigger: TriggerConfig;
  /** What it wrote each time, the newest first. */
  runs: string[];
  /** For what has no timetable. */
  hoursBetween?: number;
}

export const AUTOMATIONS: Automation[] = [
  {
    name: 'Monday website check', agent: 'website-helper', prompt: 'Check the launch guide and note anything that changed.',
    trigger: { type: 'schedule', cron: '0 9 * * 1' },
    runs: ['Nothing changed since last week.', 'One link moved. I corrected it in the checklist.', 'Nothing changed since last week.'],
  },
  {
    name: 'Mail of the morning', agent: 'letter-writer', prompt: 'Draft an answer to each new mail of a customer.',
    trigger: { type: 'schedule', cron: '30 7 * * 1-5' },
    runs: ['Three drafts are ready.', 'One draft is ready.', 'No new mail.', 'Five drafts are ready.'],
  },
  {
    name: 'Weekly report', agent: 'weekly-report', prompt: 'Write the report for this week.',
    trigger: { type: 'schedule', cron: '0 16 * * 5' },
    runs: ['Saturday was the best day.', 'A quiet week, but more guests came back.'],
  },
  {
    name: 'New order in the shop', agent: 'invoice-checker', prompt: 'Compare the order with what we have in stock.',
    trigger: { type: 'webhook', token: '' }, hoursBetween: 40,
    runs: ['Everything is in stock.', 'Two bags of beans are missing. I put them on the list.'],
  },
];

export const PLANNER = {
  id: 'workshop-planner',
  name: 'Workshop planner',
  prompt: 'Plan our coffee workshops for beginners. Keep what we decided, prepare what is next, and ask before anything goes out.',
  notes: [
    { text: 'The workshop has eight places. One guest needs decaf.', isSure: true },
    { text: 'The room is free on Saturdays from ten o’clock.', isSure: true },
    { text: 'The roastery on Harbor Street needs two days’ notice.', isSure: true },
    { text: 'An invitation is a draft until somebody here says it may go out.', isSure: true },
    { text: 'Guests asked for a card with the recipe to take home.', isSure: false },
  ],
  works: [
    { asked: 'Write the shopping list for Saturday.', answer: 'The list is ready: beans, filters, eight cups, and decaf for one.', hoursAgo: 30 },
    { asked: 'Plan the ninety minutes of the workshop.', answer: 'Ten minutes to arrive, three tastings of twenty, and twenty minutes for questions.', hoursAgo: 74 },
  ],
};
