import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import { agoText, causeText, dayAndTime, reasonOf, unknownProblemOf, waitsForText, whenText } from '@/frontend/utils/automationText';
import type { AutomationReason, TriggerConfig } from '@/shared/types/plannedExecution';
import { minutesAgo, names, NOW, wordsIn } from './automations';

const english = wordsIn('en');
const german = wordsIn('de');
const when = (trigger: TriggerConfig, words = english) => whenText(trigger, words, names);

describe('what starts an automation', () => {
  it.each<[TriggerConfig, string, string]>([
    [{ type: 'schedule', cron: '0 8 * * 1' }, 'Every Monday at 8:00 AM', 'Jeden Montag um 08:00'],
    [{ type: 'schedule', cron: '0 8 * * 1,4' }, 'Every Monday and Thursday at 8:00 AM', 'Jeden Montag und Donnerstag um 08:00'],
    [{ type: 'schedule', cron: '0 8 * * 1', everyWeeks: { count: 2, from: '2027-01-04' } }, 'Every 2 weeks on Monday at 8:00 AM', 'Alle 2 Wochen am Montag um 08:00'],
    [{ type: 'schedule', cron: '0 8 5 * *' }, 'On day 5 of every month at 8:00 AM', 'Am 5. jedes Monats um 08:00'],
    [{ type: 'schedule', cron: '0 8 L * *' }, 'On the last day of every month at 8:00 AM', 'Am letzten Tag jedes Monats um 08:00'],
    [{ type: 'schedule', cron: '0 8 * * 1#1' }, 'On the first Monday of every month at 8:00 AM', 'Am ersten Montag jedes Monats um 08:00'],
    [{ type: 'schedule', cron: '0 8 24 12 *' }, 'Every year on December 24 at 8:00 AM', 'Jedes Jahr am 24. Dezember um 08:00'],
    [{ type: 'schedule', cron: '2027-01-04T08:00:00' }, 'Once, on Jan 4, 2027 at 8:00 AM', 'Einmal, am 04.01.2027 um 08:00'],
    [{ type: 'schedule', cron: '*/15 * * * *' }, 'Every 15 minutes', 'Alle 15 Minuten'],
    [{ type: 'schedule', cron: '5 4 1-7 * 2' }, 'By its own schedule: 5 4 1-7 * 2', 'Nach eigenem Zeitplan: 5 4 1-7 * 2'],
    [{ type: 'file-watch', path: 'C:\\Mail\\Invoices', events: ['add'] }, 'When a file appears in Invoices', 'Wenn eine Datei in Invoices erscheint'],
    [{ type: 'url-watch', url: 'https://example.com/news?x=1', cron: '* * * * *' }, 'When example.com changes', 'Wenn sich example.com ändert'],
    [{ type: 'flow-event', source: { flowId: 'write' }, on: ['error'] }, 'When Writer fails', 'Wenn Writer scheitert'],
    [{ type: 'flow-event', source: { executionId: 'morning' }, on: ['completed'] }, 'When Morning mail is done', 'Wenn Morning mail fertig ist'],
  ])('%j is said in one sentence', (trigger, inEnglish, inGerman) => {
    expect(when(trigger)).toBe(inEnglish);
    expect(when(trigger, german)).toBe(inGerman);
  });

  it('names an app as the page Apps does, never by its saved key', () => {
    const trigger: TriggerConfig = { type: 'mcp-event', serverName: 'gmail-on-m-1', eventName: 'mail.received', arguments: {}, secret: '' };
    expect(when(trigger)).toContain('Gmail · Studio');
    expect(waitsForText(trigger, english, names)).toContain('Gmail · Studio');
  });

  it('says another time zone, and only another one', () => {
    const elsewhere = Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Tokyo' ? 'America/Bogota' : 'Asia/Tokyo';
    expect(when({ type: 'schedule', cron: '0 8 * * *', timezone: elsewhere })).toContain(elsewhere);
    expect(whenText({ type: 'schedule', cron: '0 8 * * *' }, english, { ...names, timezone: elsewhere })).toContain(elsewhere);
    expect(when({ type: 'schedule', cron: '0 8 * * *', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })).toBe('Every day at 8:00 AM');
  });
});

describe('times', () => {
  it('counts back in the unit a person would use', () => {
    expect(agoText(minutesAgo(0), NOW, english)).toBe('now');
    expect(agoText(minutesAgo(20), NOW, english)).toBe('20 minutes ago');
    expect(agoText(minutesAgo(180), NOW, english)).toBe('3 hours ago');
    expect(agoText(minutesAgo(3 * 24 * 60), NOW, german)).toBe('vor 3 Tagen');
  });

  it('says tomorrow for tomorrow and the date for a day further away', () => {
    const noon = new Date(2026, 11, 24, 12).getTime();
    expect(dayAndTime(new Date(2026, 11, 25, 8).toISOString(), noon, german)).toBe('morgen 08:00');
    expect(dayAndTime(new Date(2026, 11, 29, 8).toISOString(), noon, english)).toMatch(/Tue, Dec 29/);
    expect(dayAndTime(new Date(2027, 1, 1, 8).toISOString(), noon, english)).toContain('2027');
  });
});

describe('why something did not happen', () => {
  const reasons: AutomationReason[] = [
    { kind: 'changed' }, { kind: 'deleted' }, { kind: 'locked' }, { kind: 'still-running' }, { kind: 'exclusive-run' }, { kind: 'condition-not-met' },
    { kind: 'condition-unanswered' }, { kind: 'condition-limit', limit: 1 }, { kind: 'chain-limit', limit: 5 }, { kind: 'person-may-not' }, { kind: 'agent-gone' },
    { kind: 'ai-signed-out' }, { kind: 'ai-limit' }, { kind: 'app-off', app: 'gmail' }, { kind: 'app-signed-out', app: 'gmail' }, { kind: 'app-refused', app: 'gmail' }, { kind: 'goes-on' }, { kind: 'tries-again' }, { kind: 'events-lost' }, { kind: 'reconnecting' },
    { kind: 'keeps-failing', tries: 3 }, { kind: 'not-saved' }, { kind: 'website-status', status: 503 }, { kind: 'website-silent' },
  ];

  it.each(SUPPORTED_LOCALES.map(({ code }) => code))('every reason is a sentence of its own in %s', locale => {
    const texts = reasons.map(reason => reasonOf(reason, wordsIn(locale), names).text);
    expect(new Set(texts).size).toBe(reasons.length);
    expect(texts.join()).not.toMatch(/[{}]|automations\./);
  });

  it('leads to the place where it is solved', () => {
    const place = (reason: AutomationReason) => reasonOf(reason, english, names).fix?.href;
    expect(place({ kind: 'ai-signed-out', modelId: 'm1' })).toBe('/models?edit=m1');
    expect(place({ kind: 'ai-limit' })).toBe('/statistics');
    expect(place({ kind: 'app-signed-out', app: 'gmail' })).toMatch(/^\/mcp\?.*gmail/);
    expect(place({ kind: 'agent-gone' })).toBeUndefined();
  });

  it('says why its chat ended in the words of the chat, or with the last line the program said', () => {
    const say = (error: Extract<AutomationReason, { kind: 'ended' }>['error']) => reasonOf({ kind: 'ended', error }, english, names).text;
    expect(say({ message: 'x', errorClass: 'network' })).toBe('The AI could not be reached');
    expect(say({ message: 'x', httpStatus: 402, provider: 'openrouter' })).toBe('No credit left at OpenRouter');
    expect(say({ message: 'Traceback\nThe page has no table' })).toBe('The page has no table');
  });

  it('keeps the words of whoever checked the condition', () => {
    expect(reasonOf({ kind: 'condition-not-met', because: 'It is about lunch.' }, english, names).text).toBe('The condition was not met: It is about lunch.');
  });

  it('sends a problem without a reason to the app it is about', () => {
    expect(unknownProblemOf({ type: 'mcp-poll', serverName: 'gmail', toolName: 'list', args: {}, evaluate: { mode: 'on-change' } }, english, names)).toMatchObject({ text: 'App Gmail does not answer', fix: { label: 'Open Gmail' } });
  });
});

it('says what started a run, and keeps the saved text of runs from before', () => {
  const cause = (kept: Parameters<typeof causeText>[0]) => causeText(kept, english, names);
  expect(cause({ triggerSummary: 'cron fired' })).toBe('cron fired');
  expect(cause({ triggerSummary: '', cause: { kind: 'mcp-poll', from: 'gmail', found: 'new-entries', count: 3 } })).toMatch(/3 .*Gmail/);
  expect(cause({ triggerSummary: '', cause: { kind: 'flow-event', from: 'Writer', ended: 'error' } })).toMatch(/Writer/);
  expect(cause({ triggerSummary: '', cause: { kind: 'schedule-catchup', due: '2026-12-21T12:00:00.000Z' } })).toMatch(/^Late: it was due on Monday, (?:21 December|December 21)/);
});
