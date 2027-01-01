import { hasTwoLines, sayAsked, secondLineOf, signOf, timeOf } from '@/frontend/chat/list/rowFacts';
import { startOfDay } from '@/frontend/chat/store/timeWords';
import { groupNameOf } from '@/frontend/chat/list/groupName';
import { formatDate, formatDay, formatNearTime, formatNumber } from '@/frontend/i18n';
import { translate, translatePlural } from '@/frontend/i18n/messages';
import type { ConversationListItem } from '@/shared/types/chatPage';

const today = new Date(2026, 11, 23).getTime();
const now = today + 15 * 60 * 60 * 1000;
const chat = (more: Partial<ConversationListItem> = {}): ConversationListItem => ({
  id: 'a', title: 'A', flowId: null, status: 'completed', createdAt: now, updatedAt: now, ...more,
});
const i18n = (locale: 'en' | 'de') => ({
  t: (key: never, values: never) => translate(locale, key, values),
  tp: (key: never, count: number) => translatePlural(locale, key, count),
  formatDate: (date: number, options: Intl.DateTimeFormatOptions) => formatDate(locale, date, options),
  formatDay: (date: number) => formatDay(locale, date, { now: today }),
  formatNearTime: (date: number, options: Parameters<typeof formatNearTime>[2]) => formatNearTime(locale, date, options),
  formatNumber: (value: number) => formatNumber(locale, value),
}) as unknown as Parameters<typeof timeOf>[2];
const nothing = { folder: false, archived: false };
const sayWhole = (more: Partial<ConversationListItem>) => secondLineOf(chat(more), nothing, today, i18n('en'), true);
const say = (more: Partial<ConversationListItem>, worth = nothing, locale: 'en' | 'de' = 'en') =>
  secondLineOf(chat(more), worth, today, i18n(locale));

const clock = { code: 'fleet-problem', problem: 'CLOCK_SKEW', said: 'The caller\'s time was 12:00.' } as const;

describe('what a row says', () => {
  it('is only its name when there is nothing else to say', () => {
    expect(hasTwoLines(chat({ folder: { name: 'work', path: '/work' } }), nothing)).toBe(false);
    expect(hasTwoLines(chat({ status: 'running' }), nothing)).toBe(false);
    expect(say({ status: 'running' })).toBe('');
  });

  it('says of a deleted chat only when it goes for good, and who deleted it', () => {
    const deleted = { deletedAt: now, keptUntil: new Date(2027, 0, 22, 15).getTime(), status: 'awaiting_tool_approval', waitingFor: 'approval' } as const;
    expect(say(deleted)).toBe('Kept until Jan 22, 2027');
    expect(sayWhole(deleted)).toBe('Deleted: 3:00 PM · Kept until Jan 22, 2027');
    expect(say({ ...deleted, deletedBy: 'Tom' }, nothing, 'de')).toBe('Gelöscht von Tom · Wird bis 22. Jan. 2027 aufbewahrt');
    expect(signOf(chat(deleted))).toBeUndefined();
  });

  it('counts the tasks of its AI team, at work and paused', () => {
    const team = { isPaused: false, done: 2, total: 4 };
    expect(say({ team })).toBe('AI team: 2 of 4 tasks done');
    expect(signOf(chat({ team }))).toBe('working');
    expect(say({ team: { ...team, isPaused: true } })).toBe('Paused · AI team: 2 of 4 tasks done');
    expect(say({ team, activity: 'Writer' }, nothing, 'de')).toBe('Writer · KI-Team: 2 von 4 Aufgaben erledigt');
  });

  it.each([
    [{ waitingFor: 'question', waitingText: 'Which one?' }, 'Asks: Which one?', 'question'],
    [{ waitingFor: 'question', waitingText: 'English', waitingAbout: { permission: 'screen' } }, 'Asks: This agent wants to see your screen.', 'question'],
    [{ waitingFor: 'question', waitingText: 'English', waitingAbout: { skill: { name: 'Invoices', description: '' } } }, 'Asks: The agent wants to use the skill “Invoices”.', 'question'],
    [{ waitingFor: 'approval', waitingText: 'run_command' }, 'Wants to use run command', 'approval'],
    [{ waitingFor: 'approval', waitingText: 'call_subflow_k_che', waitingAbout: { helper: 'Köche' } }, 'Wants to ask helper Köche', 'approval'],
    [{ waitingFor: 'approval', waitingText: 'create_planned_execution', waitingAbout: { own: 'create_planned_execution' } }, 'Wants to set up an automation', 'approval'],
    [{ waitingFor: 'decision', waitingText: 'send_it' }, 'Asks: This was cut off while it ran. Did it happen?', 'approval'],
    [{ waitingFor: 'decision', lastError: { message: '401', errorClass: 'authentication' } }, 'The AI did not accept your sign-in', 'approval'],
    [{ waitingFor: 'question' }, 'Asks you something', 'question'],
    [{ status: 'error', waitingFor: 'decision', waitingText: '401', lastError: { message: '401', errorClass: 'network' } }, 'The AI could not be reached', 'failed'],
    [{ status: 'error', lastError: { message: 'Traceback of the program\n\nE_RAW: no such thing\n' } }, 'E_RAW: no such thing', 'failed'],
    [{ status: 'error', lastError: { message: 'The app answered:\n{\n  "ok": false,\n  "why": "no tea"\n}' } }, '"why": "no tea"', 'failed'],
    [{ status: 'error', lastError: { message: 'Lost the kettle\n    at boil (/app/x.js:1:2)\n    at next (/app/y.js:3:4) {\n  code: 7\n}' } }, 'Lost the kettle', 'failed'],
    [{ status: 'error', lastError: { message: '{ }' } }, '{ }', 'failed'],
    [{ status: 'error', recovery: { classification: 'interrupted' } }, 'Stopped with FLUJO', 'failed'],
    [{ status: 'error', waitingFor: 'program', recovery: { classification: 'interrupted' } }, 'Waits for the program that asked', 'paused'],
    [{ status: 'error', lastError: { message: 'offline', code: 'static_mcp_timeout', app: { kind: 'app-silent', app: 'broken-3' }, errorClass: 'timeout' } }, 'App broken-3 does not answer', 'failed'],
    [{ status: 'error', lastError: { message: 'E_RAW', app: { kind: 'app-missing', app: 'files' } } }, 'The app files is missing', 'failed'],
    [{ status: 'error', lastError: { message: 'Insufficient credits', httpStatus: 402, provider: 'openrouter' } }, 'No credit left at OpenRouter', 'failed'],
    [{ status: 'error', lastError: { message: 'Quota.', code: 'insufficient_quota', httpStatus: 429, provider: 'openai', errorClass: 'rate_limit' } }, 'No credit left at OpenAI', 'failed'],
    [{ status: 'error', lastError: { message: 'Your credit balance is too low to access the API.', httpStatus: 400 } }, 'No credit left for this AI', 'failed'],
    [{ status: 'error', lastError: { message: '404 page not found', httpStatus: 404 } }, 'AI not found', 'failed'],
    [{ status: 'error', lastError: { message: 'No such model.', code: 'model_not_found', httpStatus: 400, errorClass: 'configuration' } }, 'AI not found', 'failed'],
    [{ status: 'error', lastError: { message: 'No endpoints found that support tool use', httpStatus: 404, errorClass: 'provider' } }, 'The AI had a problem', 'failed'],
    [{ status: 'error', lastError: { message: 'No endpoints found matching your data policy (Paid model training)', httpStatus: 404, errorClass: 'provider' } }, 'The AI had a problem', 'failed'],
    [{ status: 'error', lastError: { message: 'No allowed providers are available for the selected model.', httpStatus: 404, errorClass: 'provider' } }, 'The AI had a problem', 'failed'],
    [{ status: 'error', lastError: { message: '400', code: 'asks_itself', httpStatus: 400 } }, 'This AI asks itself', 'failed'],
    [
      { status: 'error', lastError: { message: 'The clocks differ.', errorClass: 'authentication', fleet: clock }, recovery: { classification: 'retryable_failure' } },
      'The clocks of the two machines are too far apart.', 'failed',
    ],
    [{ status: 'error', lastError: { message: '429', errorClass: 'rate_limit' }, recovery: { classification: 'retryable_failure' } }, 'The AI takes no more messages for now', 'failed'],
    [{ status: 'error' }, 'Not finished', 'failed'],
    [{ status: 'running', activity: 'Half done' }, 'Half done', 'working'],
    [{ status: 'running', activity: { key: 'chat.step.read', values: { target: 'page.tsx' } } }, 'Reading page.tsx', 'working'],
  ] as Array<[Partial<ConversationListItem>, string, string]>)('%j', (more, line, sign) => {
    expect(hasTwoLines(chat(more), nothing)).toBe(true);
    expect(say(more)).toBe(line);
    expect(signOf(chat(more))).toBe(sign);
  });

  it('asks about the action in plain words instead of naming the tool', () => {
    expect(say({
      waitingFor: 'approval',
      waitingText: 'delete',
      waitingAbout: { action: { key: 'chat.step.deletedFiles' } },
    }, nothing, 'de')).toBe('Das löschen?');
  });

  it.each([
    ['at work', { status: 'running', activity: { key: 'chat.step.usedInApp', values: { tool: 'note', app: 'filesystem · Laptop' }, startedAt: 1 } }],
    ['waiting', { waitingFor: 'approval', waitingText: 'note', waitingAbout: { action: { key: 'chat.step.usedInApp', values: { tool: 'note', app: 'filesystem · Laptop' } } } }],
  ] as Array<[string, Partial<ConversationListItem>]>)('names an app of another machine as the page Apps does, %s', (_when, row) => {
    expect(say(row, nothing, 'de')).toContain('Dateien · Laptop');
  });

  it('calls only a question a question where it stands without its row', () => {
    const words = i18n('en');
    const lastError = { message: 'Subflow node has no flow selected.', code: 'step-without-agent' };
    expect(sayAsked({ status: 'error', source: 'chat', waitingFor: 'decision', waitingText: 'x', lastError }, words)).toMatch(/^A step of this agent should call a helper/);
    expect(sayAsked({ status: 'running', source: 'chat', waitingFor: 'decision', waitingText: 'x' }, words)).toBe('Asks: This was cut off while it ran. Did it happen?');
  });

  it('says why a chat could not finish in a few words, and as a whole sentence to whoever wants it', () => {
    expect(sayWhole({ status: 'error', recovery: { classification: 'interrupted' } as never })).toBe('Could not finish: FLUJO was closed while this chat worked');
    expect(sayWhole({ status: 'error', recovery: { classification: 'interrupted', failure: { category: 'interrupted_again_and_again' } } as never }))
      .toBe('Could not finish: FLUJO ended three times while this chat worked on the same step, so it does not go on by itself');
    expect(sayWhole({ status: 'error', source: 'meeting', recovery: { classification: 'interrupted' } as never, lastError: { message: 'x', code: 'rests' } })).toBe('Could not finish: The meeting rests until you let it go on');
    expect(sayWhole({ status: 'error', source: 'meeting', recovery: { classification: 'interrupted' } as never, lastError: { message: 'The plan has no goal.' } })).toBe('Could not finish: The meeting could not go on');
    expect(sayWhole({ status: 'error', lastError: { message: 'E_RAW' } })).toBe('Could not finish: E_RAW');
    expect(sayWhole({ status: 'error' })).toBe('Could not finish');
    expect(say({ status: 'error', lastError: { message: 'x', httpStatus: 402, provider: 'openrouter' } }, nothing, 'de')).toBe('Kein Guthaben mehr bei OpenRouter');
  });

  it('names the time at which a paused chat goes on only as long as it lies ahead', () => {
    const inAnHour = Date.now() + 60 * 60 * 1000;
    expect(say({ status: 'running', resumesAt: inAnHour })).toMatch(/^Goes on: /);
    expect(say({ status: 'running', resumesAt: inAnHour - 2 * 60 * 60 * 1000 })).toBe('Paused');
  });

  it('says that the AI does not answer and when it is asked again, instead of the step before', () => {
    const activity = { key: 'chat.step.read', values: { target: 'page.tsx' } } as const;
    expect(say({ status: 'running', activity, waitsForMachine: 'Laptop' })).toBe('Waits for Laptop');
    expect(say({ status: 'running', activity, retryAt: now })).toMatch(/^AI does not answer · next: 3:00\sPM$/);
  });

  it('is said in the language of the person, also for a chat that works', () => {
    const activity = { key: 'chat.step.read', values: { target: 'page.tsx' } } as const;
    expect(say({ status: 'running', activity }, nothing, 'de')).toContain('page.tsx');
    expect(say({ status: 'running', activity }, nothing, 'de')).toBe('Liest page.tsx');
    expect(say({ waitingFor: 'decision', waitingText: 'FLUJO was closed while this ran.' }, nothing, 'de')).toBe('Fragt: Das wurde unterbrochen, während es lief. Ist es passiert?');
  });

  it('has the folder and the archive only where they tell chats apart', () => {
    const more = { archivedAt: 5, folder: { name: 'work', path: '/work' }, status: 'error' } as const;
    expect(say(more, { folder: true, archived: true })).toBe('Not finished · Archived · work');
    expect(say(more, nothing)).toBe('Not finished');
  });

  it('says on which machine, then what is asked, and since when nothing was heard of it', () => {
    const more = { waitingFor: 'question', waitingText: 'Which day?' } as const;
    const elsewhere = { id: 'm', name: 'Studio' };
    expect(say({ ...more, elsewhere })).toBe('Studio · Asks: Which day?');
    expect(say({ ...more, elsewhere: { ...elsewhere, knownAt: now } })).toMatch(/^Studio, as of 3:00\sPM · Asks: Which day\?$/);
    expect(say({ ...more, elsewhere: { ...elsewhere, knownAt: now - 24 * 60 * 60 * 1000 } }, nothing, 'de')).toMatch(/^Studio, Stand gestern, 15:00 · /);
    expect(say({ elsewhere: { ...elsewhere, knownAt: now, isAnswered: true } })).toBe('Your answer goes to Studio as soon as it is back.');
    expect(say({ elsewhere: { ...elsewhere, knownAt: now, isAsleep: true, isAnswered: true } })).toBe('Your answer is on its way to Studio.');
  });

  it('has a sign for a new answer, and otherwise the time in a short form', () => {
    expect(signOf(chat({ finishedAt: 9, seenAt: 5 }))).toBe('unread');
    expect(signOf(chat({ finishedAt: 5, seenAt: 9 }))).toBeUndefined();
    const at = (year: number, month: number, day: number) =>
      timeOf(chat({ lastUserMessageAt: new Date(year, month, day, 9, 5).getTime() }), today, i18n('en'));
    expect(at(2026, 11, 22)).toMatch(/^0?9:05/);
    expect(at(2026, 11, 18)).toBe('Fri');
    expect(at(2026, 10, 3)).toBe('Nov 3');
  });
});

describe('the beginning of a day', () => {
  it('is right over the end of a month, and in a year of two digits', () => {
    expect(startOfDay(new Date(2026, 2, 1, 9).getTime(), 1)).toBe(new Date(2026, 1, 28).getTime());
    const longAgo = new Date('0020-12-20T09:00');
    expect(new Date(startOfDay(longAgo.getTime())).getFullYear()).toBe(20);
  });
});

describe('the name of a group', () => {
  it('fits what is under it', () => {
    const name = (kind: 'working' | 'paused' | 'working-and-paused') => groupNameOf({ key: 'working', kind }, today, i18n('en'));
    expect([name('working'), name('paused'), name('working-and-paused')]).toEqual(['Working', 'Paused', 'Working and paused']);
  });

  it('says the year only of another year', () => {
    const month = (year: number) => groupNameOf(
      { key: 'm', kind: 'month', month: new Date(year, 10, 5).getTime() }, today, i18n('en'),
    );
    expect(month(2026)).toBe('November');
    expect(month(2025)).toBe('November 2025');
  });

  it('is the name of the folder, or that there is none', () => {
    expect(groupNameOf({ key: 'f', kind: 'folder', name: 'work' }, today, i18n('en'))).toBe('work');
    expect(groupNameOf({ key: 'f', kind: 'folder' }, today, i18n('en'))).toBe('Without a folder');
    expect(groupNameOf({ key: 's', kind: 'source', name: 'schedule' }, today, i18n('en'))).toBe('Automations');
  });
});
