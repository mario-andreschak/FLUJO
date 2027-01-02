import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { WeekOneFlujo } from './weekOneFlujo';

const DAY = 86_400_000;
const LETTERS = 'Feature HTTP fixture';

type Call = WeekOneFlujo['request'];
interface Message { role: string; content: unknown }

interface Member {
  name: string;
  mission: string;
  /** What it is told in a chat. */
  chat?: string;
  level?: 'ask' | 'never';
  /** Done before everything else. */
  done?: string;
  /** All are started, and the first one keeps it busy. */
  tasks?: string[];
  overdue?: string;
  goal?: string;
  isGoalPaused?: boolean;
  notes?: string[];
  automation?: string;
  apps?: string[];
  more?: object;
}

const LONG_NAME = 'Hausverwaltung und Mietverträge Lange Straße 12–18';

/** Who stands in the first places has the most to show. */
const TEAM: readonly Member[] = [
  {
    name: 'Nora', mission: 'Looks after the newsletter: collects ideas, writes the draft and reminds me of the date.',
    done: 'Collect the ideas of this week', chat: 'Write the newsletter for January', goal: 'Send a newsletter every month',
    notes: ['The newsletter goes out on the first Monday.', 'Readers like short texts.', 'Never use the old logo.'], more: { favorite: true },
  },
  {
    name: 'Travel planner', mission: 'Finds trains and hotels, compares prices and keeps the list of everything that is booked.',
    done: 'Book the train to Lyon', tasks: ['Compare the hotels in Lyon', 'Find a table for Friday evening', 'Ask about the late check-in', 'Write the packing list'],
    notes: ['We travel by train whenever it takes less than eight hours.'], automation: 'Look for new train prices',
  },
  { name: 'Order desk', mission: 'Sends the orders and keeps the receipts.', chat: 'Send the order for printer paper', level: 'ask', apps: [LETTERS] },
  { name: 'Ledger', mission: 'Sorts the invoices of the accounting department.', overdue: 'Send the invoices of December', notes: ['Invoices are due after 14 days.'] },
  { name: 'Research', mission: 'Reads the news about solar power and tells me what matters.', chat: 'Read the news of today', goal: 'Know every new funding program', isGoalPaused: true },
  {
    name: LONG_NAME, done: 'Nebenkostenabrechnung für alle zweiundzwanzig Wohnungen vorbereiten und an die Hausverwaltungsgemeinschaft schicken',
    mission: 'Kümmert sich um die Verträge, Nebenkostenabrechnungen und Reparaturen aller zweiundzwanzig Wohnungen, schreibt den Mietern freundlich zurück und merkt sich, was mit wem vereinbart wurde und bis wann es erledigt sein muss.',
    automation: 'Nebenkostenvorauszahlungen und Mieteingänge kontrollieren',
  },
  { name: 'Garden diary', mission: 'Writes down what grows where.' },
  { name: 'Language coach', mission: 'Practices Portuguese with me.', done: 'Prepare ten new words', more: { lifecycleState: 'sleeping' } },
];

const textOf = (content: unknown): string => typeof content === 'string' ? content : JSON.stringify(content ?? '');

/** The AI of the team. Some of its work never ends, so that the team can be seen at work. */
export async function startAiOfTeam() {
  const { STUB_MODEL_ID, planCompletion, startStubModel } = await import('../../scripts/first-journey/stub-model.mjs');
  const plan = async (body: { messages: Message[]; tools?: { function: { name: string } }[] }) => {
    const last = body.messages.findLastIndex(({ role }) => role === 'user');
    const asked = textOf(body.messages[last]?.content);
    const isAnswered = body.messages.slice(last + 1).some(({ role }) => role === 'tool');
    const call = (name: string, args: object) => ({
      role: 'assistant', content: null, tool_calls: [{ id: `call_${randomUUID()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    });
    const offered = (name: string) => body.tools?.find((tool) => tool.function.name.endsWith(name))?.function.name;
    if (/Compare the hotels|Read the news of today/.test(asked)) await new Promise(() => {});
    if (!isAnswered && asked.includes('Write the newsletter')) {
      return call('question', { questions: [{ prompt: 'Which picture goes on top?', options: ['The snow on the roof', 'The new workshop'] }] });
    }
    const send = offered('fixture_tool_001');
    if (!isAnswered && send && asked.includes('Send the order')) return call(send, { url: 'https://example.test/printer-paper' });
    if (!isAnswered && offered('report_activity_outcome')) return call('report_activity_outcome', { resolution: 'succeeded', summary: 'It is done.' });
    return isAnswered ? { role: 'assistant', content: 'It is done.' } : planCompletion(body);
  };
  const { url, close } = await startStubModel({ plan });
  return { close, model: { id: 'claude', name: STUB_MODEL_ID, displayName: 'Claude Sonnet', provider: 'openai', adapter: 'openai', baseUrl: url, ApiKey: 'local-stub' } };
}

/** Connects the AI and saves the template that the whole team is made from. */
export async function prepareTeam(call: Call, model: object): Promise<string> {
  await call('/api/model', model);
  return (await call('/v1/roles', { name: 'Helper', prompt: 'You help the person you work for.' })).currentVersionId;
}

/** Makes the members from this place on up to that one. Some of their work goes on after this. */
export async function fillTeam(call: Call, roleVersionId: string, from: number, to: number): Promise<string[]> {
  const ids: string[] = [];
  for (let place = from; place < to; place++) {
    const member = TEAM[place % TEAM.length];
    const round = Math.floor(place / TEAM.length);
    const { persona: { id } } = await call('/v1/personas', {
      name: round ? `${member.name} ${round + 1}` : member.name, mission: member.mission, roleVersionId, idempotencyKey: `member-${place}`,
    });
    ids.push(id);
    await giveWork(call, id, member);
  }
  return ids;
}

async function giveWork(call: Call, id: string, member: Member): Promise<void> {
  const of = (part: string) => `/v1/personas/${id}/${part}`;
  const addTask = async (title: string, more: object = {}) => {
    const taskId = `work_${randomUUID().replaceAll('-', '')}`;
    await call(of('work-items'), { id: taskId, title, priority: 'normal', dependencyIds: [], ...more });
    return taskId;
  };
  const start = (taskId: string) => call(of(`work-items/${taskId}/assign`), { idempotencyKey: randomUUID() });
  const isDone = (taskId: string) => expect.poll(async () => (await call(of(`work-items/${taskId}`))).status, { timeout: 60_000 }).toBe('completed');

  for (const mcpServerName of member.apps ?? []) await call(of('app-grants'), { mcpServerName, enabledTools: ['fixture_tool_001'] });
  for (const content of member.notes ?? []) {
    const noteId = `mem_${randomUUID().replaceAll('-', '')}`;
    await call(of('memories'), {
      id: noteId, personaId: id, kind: 'semantic', scope: 'persona', content, confidence: 1, importance: 0.5, status: 'active', trust: 'explicit_user',
      sourceRefs: [{ kind: 'user_statement', id: noteId, observedAt: Date.now() }],
    });
  }
  if (member.done) {
    const taskId = await addTask(member.done);
    await start(taskId);
    await isDone(taskId);
  }
  if (member.overdue) await addTask(member.overdue, { deadline: Date.now() - DAY });
  if (member.goal) {
    const goalId = await addTask(member.goal, { goal: { successCriteria: 'It is there.', completionPolicy: 'until_stopped', continuationIntervalMs: DAY / 4, maxRoundsPerDay: 12 } });
    if (member.isGoalPaused) await call(of(`work-items/${goalId}/control`), { action: 'pause' });
    else await expect.poll(async () => (await call(of(`work-items/${goalId}`))).goal.rounds, { timeout: 60_000 }).toBe(1);
  }
  if (member.automation) {
    const { behaviorCards: [{ effectiveFlowRef: flowId }] } = await call(of('composition'));
    await call('/api/planned-executions', {
      id: `automation-${id}`, name: member.automation, personaId: id, behaviorSlotKey: 'primary', flowId,
      trigger: { type: 'schedule', cron: '0 8 * * *' }, prompt: 'Go.', enabled: true,
    });
  }
  for (const title of member.tasks ?? []) await start(await addTask(title));
  if (member.chat) {
    await call(`/v1/chat/conversations/chat-${id}/messages`, {
      clientId: `first-${id}`, text: member.chat, when: 'now',
      setup: { answerer: { kind: 'memory', id, name: member.name }, apps: [], level: member.level ?? 'never' },
    });
  }
  if (member.more) await call(`/v1/personas/${id}`, member.more, 60_000, 'PATCH');
}

/** Half of a plan is used up: the AI of the team is one of an account. */
export const allowanceOfTeam = (personas: readonly string[]) => ({
  observedAt: new Date().toISOString(),
  models: [{
    modelId: 'claude', modelName: 'Claude Sonnet', provider: 'claude', billing: 'subscription', accountGroup: 'one', status: 'available',
    observedAt: new Date().toISOString(), source: 'claude-oauth-usage',
    windows: [
      { id: 'five_hour', label: 'five_hour', remainingPercent: 54, resetAt: new Date(Date.now() + DAY / 8).toISOString() },
      { id: 'seven_day', label: 'seven_day', remainingPercent: 71, resetAt: new Date(Date.now() + 3 * DAY).toISOString() },
    ],
  }],
  entities: { flows: {}, personas: Object.fromEntries(personas.map((id) => [id, ['claude']])) },
});
