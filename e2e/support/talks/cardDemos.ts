import { CUSTOM_OPTION_LABEL } from '@/shared/questionTool';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowHelperState, WorkflowRunView } from '@/shared/types/workflow';
import type { DemoChat, DemoMessage } from './demoServer';

const MINUTE = 60_000;

const call = (id: string, name: string, args: object) =>
  ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });

function talkOf(messages: DemoMessage[]): DemoChat {
  return { total: messages.length, messageAt: index => messages[index] };
}

const helpers: Array<[label: string, state: WorkflowHelperState, phase: string]> = [
  ['Read the open orders', 'completed', 'Look'],
  ['Read the price list', 'completed', 'Look'],
  ['Compare both', 'running', 'Check'],
  ['Write the list of differences', 'waiting', 'Check'],
];

const workflow = (createdAt: number): WorkflowRunView => ({
  runId: 'wf-prices', conversationId: 'cards', name: 'Check all prices', phases: [{ title: 'Look' }, { title: 'Check' }],
  enteredPhases: ['Look', 'Check'], status: 'running', helperCount: helpers.length, createdAt, updatedAt: createdAt,
  helpers: helpers.map(([label, state, phase], index) => ({ position: index + 1, kind: 'agent', label, state, phase })),
  usage: { inputTokens: 0, outputTokens: 0 }, logs: [],
});

const team = (createdAt: number): UltrateamView => ({
  teamId: 'team-shop', conversationId: 'cards', goal: 'Move the shop to the new payment page', status: 'finished', createdAt,
  members: (['lead', 'builder', 'reviewer'] as const).map(role => ({
    name: role, role, state: 'done', childConversationId: role, turns: 1, unread: 0,
  })),
  tasks: ['Look', 'Build', 'Check'].map(title => ({
    taskId: title, title, assignee: 'builder', reviewer: 'reviewer', status: 'done', column: 'done',
  })),
});

/** Everything the AI and the person did that is more than text. Nothing waits. */
export function finishedCards(): DemoChat {
  const at = Date.now() - 90 * MINUTE;
  return {
    ...talkOf([
      {
        role: 'assistant', timestamp: at,
        content: `${COMPACTION_SUMMARY_MARKER}\n\nThe shop runs on two servers. The person wants all prices checked before Friday.`,
      },
      { role: 'user', content: 'Check the prices of the shop and tell me what is wrong.', timestamp: at + MINUTE },
      {
        role: 'assistant', content: 'I ask before I begin.', timestamp: at + 2 * MINUTE,
        tool_calls: [call('ask', 'question', {
          questions: [{ prompt: 'Which prices count?', options: ['The list of the shop', 'The list of the wholesaler'] }],
        })],
      },
      {
        role: 'tool', tool_call_id: 'ask', timestamp: at + 4 * MINUTE,
        content: 'User has answered your questions: "Which prices count?" = "The list of the shop". You can now continue with the user\'s answers in mind.',
      },
      {
        role: 'assistant', content: '', timestamp: at + 5 * MINUTE,
        tool_calls: [
          call('list', 'TodoWrite', {
            todos: [
              { content: 'Read both price lists', status: 'completed' },
              { content: 'Compare them', status: 'completed' },
              { content: 'Correct the shop', status: 'in_progress' },
              { content: 'Write to the wholesaler', status: 'cancelled' },
              { content: 'Tell what changed', status: 'pending' },
            ],
          }),
          call('delete', 'bash__run', { command: 'rm -rf old-prices' }),
          call('workflow', 'run_workflow', { name: 'Check all prices' }),
          call('denied', 'run_workflow', { name: 'Order new goods' }),
        ],
      },
      { role: 'tool', tool_call_id: 'list', content: 'ok', timestamp: at + 5 * MINUTE },
      { role: 'tool', tool_call_id: 'delete', content: 'tool denied', timestamp: at + 6 * MINUTE },
      { role: 'tool', tool_call_id: 'workflow', content: '{"runId":"wf-prices"}', timestamp: at + 7 * MINUTE },
      { role: 'tool', tool_call_id: 'denied', content: 'tool denied', timestamp: at + 7 * MINUTE },
      {
        role: 'assistant', content: '', timestamp: at + 8 * MINUTE,
        tool_calls: [
          call('team', 'team_start', { goal: 'Move the shop to the new payment page' }),
          call('report', 'write_resource', { name: 'All prices.csv', text: 'coffee;4.90' }),
        ],
      },
      { role: 'tool', tool_call_id: 'team', content: '{"teamId":"team-shop"}', timestamp: at + 9 * MINUTE },
      {
        role: 'tool', tool_call_id: 'report', timestamp: at + 9 * MINUTE,
        content: '{"written":true,"name":"All prices.csv","uri":"flujo://run/cards/report"}',
      },
      {
        role: 'assistant', timestamp: at + 30 * MINUTE,
        content: 'Three prices were wrong. I corrected them in the shop.\n\nThe page with the overview is new.',
        changedFiles: [
          { path: 'src/shop/prices.json', status: 'M' }, { path: 'src/shop/overview.tsx', status: 'A' },
          { path: 'src/shop/old-prices.json', status: 'D' }, { path: 'src/shop/tax.ts', status: 'M' },
          { path: 'src/shop/a-folder-with-a-long-name/and-another-one/currencies-of-all-countries.ts', status: 'R' },
          { path: 'docs/prices.md', status: 'M' }, { path: 'docs/tax.md', status: 'M' }, { path: 'README.md', status: 'M' },
        ].map((entry, index) => ({ ...entry, file: `/work/${entry.path}`, call: index + 1 })),
      },
      {
        role: 'system', timestamp: at + 40 * MINUTE, content: '',
        setupChange: { answerer: { name: 'Gemini' }, folder: { name: 'shop' }, level: 'matters' },
      },
      { role: 'user', content: 'Show me the old and the new logo.', timestamp: at + 41 * MINUTE },
      {
        role: 'assistant', timestamp: at + 42 * MINUTE,
        content: [{ type: 'text', text: 'This is the new one.' }, { type: 'image_url', image_url: { url: '/icons/app-192.png' } }],
      },
      {
        role: 'user', timestamp: at + 43 * MINUTE, content: 'I would keep the old logo. The new one is hard to read when it is small.',
        agentMessage: { senderName: 'Claude', senderConversationId: 'claude', recipientConversationId: 'cards', kind: 'message' },
      },
    ]),
    workflows: [workflow(at + 6 * MINUTE)],
    teams: [team(at + 8 * MINUTE)],
  };
}

const matter = <Kind extends keyof MatterOptions>(
  kind: Kind, id: string, facts: Partial<Matter> & { options: MatterOptions[Kind] },
): Matter => ({ id, kind, source: 'chat', chat: 'needs-you', title: '', text: '', actions: [], askedAt: 0, ...facts });

const waiting: Matter[] = [
  matter('question', 'question', {
    text: 'Where should the shop run?', actions: ['answer', 'decline'],
    options: [
      { prompt: 'Where should the shop run?', options: ['On the old server', 'On the new server', 'On both', CUSTOM_OPTION_LABEL] },
    ],
  }),
  matter('approval', 'approval', {
    text: 'delete', actions: ['approve', 'always', 'reject'], takesReason: true,
    options: {
      tool: 'delete', app: 'filesystem', arguments: JSON.stringify({ path: '../old-shop' }),
      asks: {
        tool: 'delete', app: 'filesystem', reason: 'delete', about: '/home/anna/old-shop',
        always: { tool: 'delete', app: 'filesystem', reason: 'delete', only: '/home/anna/old-shop', place: { folder: '/home/anna/shop' } },
      },
    },
  }),
  matter('form', 'form', {
    text: 'Where should the parcel go?', actions: ['submit', 'decline', 'cancel'], options: { app: 'Parcels' },
    schema: {
      type: 'object', required: ['street', 'country'],
      properties: {
        street: { type: 'string', title: 'Street and number' },
        country: { type: 'string', title: 'Country', enum: ['DE', 'FR', 'IT'], enumNames: ['Germany', 'France', 'Italy'] },
        date: { type: 'string', format: 'date', title: 'On which day' },
        gift: { type: 'boolean', title: 'Wrap it as a gift' },
      },
    },
  }),
  matter('form', 'link', {
    text: 'Sign in to your account so the parcels can be ordered.', actions: ['done', 'decline', 'cancel'],
    options: { app: 'Parcels', url: 'https://parcels.example.com/sign-in?code=7Q2M' },
  }),
  matter('task', 'task', {
    title: 'Check the letter', text: 'Is this letter ready to go out?', actions: ['approve', 'reject'], helper: 'needs-you-helper',
    options: {
      requestId: 'task', nodeId: 'human', mode: 'approval', title: 'Check the letter', prompt: 'Is this letter ready to go out?',
      candidate: 'Dear customer,\n\nyour order **is on its way**.', digest: 'digest',
    },
  }),
  matter('decision', 'error', {
    text: 'The AI could not answer.', actions: ['retry', 'put-away'],
    options: {
      error: { message: 'Error: 401 invalid x-api-key', code: 'authentication_error', httpStatus: 401, errorClass: 'authentication' },
      ai: { id: 'demo', name: 'Demo' },
    },
  }),
  matter('decision', 'unknown', {
    text: 'FLUJO was closed while this ran. Did it happen?', why: 'Nobody knows whether the mail went out.',
    actions: ['happened', 'again', 'stop'], options: { tool: 'mail__send', arguments: JSON.stringify({ to: 'anna@example.com', subject: 'Your order' }) },
  }),
  matter('question', 'questions', {
    text: 'Which size?\nWhich colours?', actions: ['answer', 'decline'],
    options: [
      { prompt: 'Which size?', options: ['Small', 'Large'], custom: false },
      { prompt: 'Which colours?', options: ['Red', 'Green', 'Blue'], multiple: true },
    ],
  }),
];

/** One of every card that waits for the person, and a plan that is used up. */
export function waitingCards(): DemoChat {
  const at = Date.now() - 5 * MINUTE;
  return {
    ...talkOf([
      { role: 'user', content: 'Move the shop to the new server.', timestamp: at },
      { role: 'assistant', content: 'I need a few things from you first.', timestamp: at + MINUTE },
    ]),
    matters: waiting.map(one => ({ ...one, askedAt: at + MINUTE })),
    resumesAt: Date.now() + 100 * MINUTE,
    askedAis: ['Gemini', 'Qwen'],
  };
}
