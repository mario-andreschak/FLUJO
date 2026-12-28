import { dateLanguageTag, formatDate, formatDay, formatDayAndTime, formatNearTime, formatNumber } from '@/frontend/i18n/core';
import { translate, translatePlural } from '@/frontend/i18n/messages';
import { catalogs } from './helpers/catalogs';
import { localizeFlowIssue } from '@/frontend/i18n/flowValidation';
import { workspaceMessageRows } from '@/frontend/i18n/catalogs/workspace';
import { chatMessageRows } from '@/frontend/i18n/catalogs/chat';
import { fleetMessageRows } from '@/frontend/i18n/catalogs/fleet';
import { fleetProblemMessageRows } from '@/frontend/i18n/catalogs/fleetProblems';
import { fleetReachMessageRows } from '@/frontend/i18n/catalogs/fleetReach';
import { chatMeetingMessageRows } from '@/frontend/i18n/catalogs/chatMeeting';
import { tourMessageRows } from '@/frontend/i18n/catalogs/tour';
import { userAccountsMessageRows } from '@/frontend/i18n/catalogs/userAccounts';
import { worldMessageRows } from '@/frontend/i18n/catalogs/world';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  detectBrowserLocale,
  resolveLocale,
} from '@/frontend/i18n/locales';

describe('i18n core', () => {
  it.each([
    ['en-US', 'en'],
    ['es-CO', 'es'],
    ['de-DE', 'de'],
    ['fr-CA', 'fr'],
    ['it-IT', 'it'],
    ['pt-BR', 'pt'],
    ['zh-Hans-CN', 'zh-CN'],
    ['zh_TW', 'zh-CN'],
  ] as const)('resolves %s to %s', (input, expected) => {
    expect(resolveLocale(input)).toBe(expected);
  });

  it('falls back to English when browser preferences are unsupported', () => {
    expect(detectBrowserLocale(['ja-JP', 'ko-KR'])).toBe(DEFAULT_LOCALE);
    expect(detectBrowserLocale(['ja-JP', 'de-AT'])).toBe('de');
    expect(resolveLocale('ja-JP')).toBeNull();
  });

  it('ships a complete non-empty catalog for every supported locale', () => {
    const englishKeys = Object.keys(catalogs.en);

    expect(SUPPORTED_LOCALES).toHaveLength(7);
    for (const locale of SUPPORTED_LOCALES) {
      expect(Object.keys(catalogs[locale.code])).toEqual(englishKeys);
      expect(Object.values(catalogs[locale.code]).every((message) => message.trim().length > 0)).toBe(true);
    }
  });

  it('writes amounts the way the language does, and numbers that are names as they are', () => {
    expect(translate('en', 'fleet.reach.listener', { port: 4200 })).toBe('Port 4200');
    expect(translate('de', 'chat.find.count.other', { count: 4200 })).toBe('4.200 Nachrichten');
  });

  it('interpolates values and formats values using the active locale', () => {
    expect(translate('es', 'chat.slash.status.agent', { name: 'Luna' })).toBe('Agente: Luna');
    expect(translate('de', 'ui.showMore', { count: 1234 })).toBe('Mehr zeigen (1.234)');
    expect(translatePlural('en', 'chat.list.emptyTrashTitle', 1357)).toBe('Delete 1,357 chats for good?');
    expect(translatePlural('zh-CN', 'newVersion.changes', 3)).toContain('3');
    expect(translatePlural('de', 'newVersion.changes', 1)).toContain('1 neue Änderung');
    expect(translatePlural('de', 'chat.find.count', 1234, { count: formatNumber('de', 1234) })).toBe('1.234 Nachrichten');
    expect(formatNumber('en', 1234.5)).not.toBe(formatNumber('de', 1234.5));
    expect(formatDate('en', '2026-07-31T00:00:00Z', { timeZone: 'UTC', dateStyle: 'medium' }))
      .not.toBe(formatDate('zh-CN', '2026-07-31T00:00:00Z', { timeZone: 'UTC', dateStyle: 'medium' }));
  });

  it('uses the regional order and clock of the computer when it speaks the chosen language', () => {
    expect(dateLanguageTag('en', ['de-DE', 'en-GB'])).toBe('en-GB');
    expect(dateLanguageTag('en', ['de-DE'])).toBe('en');
    expect(dateLanguageTag('de', ['de-CH'])).toBe('de-CH');
  });

  it('uses one short day, day-and-time, and near-time form, with the year only when it differs', () => {
    const now = new Date('2026-07-31T12:00:00Z');
    const options = { now, timeZone: 'UTC' };
    const system = ['en-GB'];
    expect(formatDay('en', '2026-07-30T09:44:00Z', options, system)).toBe('30 Jul');
    expect(formatDay('en', '2025-07-30T09:44:00Z', options, system)).toBe('30 Jul 2025');
    expect(formatDayAndTime('en', '2026-07-30T09:44:00Z', options, system)).toBe('30 Jul, 9:44');
    expect(formatNearTime('en', '2026-07-30T09:44:00Z', options, system)).toBe('yesterday, 9:44');
    const near = { ...options, isNarrow: true };
    const nearly = (day: string) => formatNearTime('en', `${day}T09:44:00Z`, near, system);
    expect([nearly('2026-07-30'), nearly('2026-07-28'), nearly('2026-07-02'), nearly('2025-07-30')]).toEqual(['9:44', 'Tue', '2 Jul', '30 Jul 2025']);
  });

  it('uses grammatical plural forms instead of translating isolated words', () => {
    expect(translatePlural('de', 'usage.runs', 1)).toBe('1 Lauf');
    expect(translatePlural('de', 'usage.runs', 2)).toBe('2 Läufe');
    expect(translatePlural('es', 'usage.runs', 1)).toBe('1 ejecución');
  });

  it('makes one formatter for a language and a format, and a new one when the time zone changed', () => {
    const made = jest.spyOn(Intl, 'DateTimeFormat');
    const zone = jest.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(0);
    const day = (locale: 'de' | 'fr') => formatDate(locale, 0, { weekday: 'long', timeZone: 'UTC' });
    expect([day('de'), day('de'), day('de')]).toEqual(['Donnerstag', 'Donnerstag', 'Donnerstag']);
    expect(made).toHaveBeenCalledTimes(1);
    expect(day('fr')).toBe('jeudi');
    expect(formatDate('de', 0, { month: 'long', timeZone: 'UTC' })).toBe('Januar');
    expect(made).toHaveBeenCalledTimes(3);
    zone.mockReturnValue(-60);
    day('de');
    expect(made).toHaveBeenCalledTimes(4);
    jest.restoreAllMocks();
  });

  it('localizes stable validation codes while preserving node context', () => {
    const issue = {
      code: 'process-missing-model',
      message: 'Process node "Writer" has no model bound.',
      nodeLabel: 'Writer',
    };
    expect(localizeFlowIssue(issue, (key, values) => translate('de', key, values)))
      .toBe('„Writer“ hat noch keine KI. Wähle eine.');
  });
});

describe('screens that used to be English-only (#1563)', () => {
  const withoutNames = (text: string) => text.replace(/\{\w+\}|\bPersonas?\b/g, '');
  const catalogsToCheck = {
    workspace: workspaceMessageRows,
    fleet: fleetMessageRows,
    fleetProblems: fleetProblemMessageRows,
    fleetReach: fleetReachMessageRows,
    meetings: chatMeetingMessageRows,
    tour: tourMessageRows,
    userAccounts: userAccountsMessageRows,
    world: worldMessageRows,
  };

  it.each(Object.entries(catalogsToCheck))('%s has no row that copies English into every language', (_name, rows) => {
    const copied = Object.entries(rows)
      .filter(([, [english, ...others]]) => /[a-z]{3}/i.test(withoutNames(english)) && others.every(text => text === english))
      .map(([key]) => key);
    expect(copied).toEqual([]);
  });

  const remoteRows = Object.entries(chatMessageRows).filter(([key]) => /^chat\.(remote|a2a|consult)\.|^chat\.target\.(remote|mode|second)/.test(key));

  it('second opinions, remote machines and A2A agents copy no English text', () => {
    expect(remoteRows.length).toBeGreaterThan(10);
    const sameWord = new Set(['chat.consult.addTeam', 'chat.a2a.nameLabel']);
    const copied = remoteRows
      .filter(([key, [english, ...others]]) => !sameWord.has(key) && others.some((text) => text === english) && /[a-z]{3}/i.test(withoutNames(english)))
      .map(([key]) => key);
    expect(copied).toEqual([]);
  });

  it('second opinions and outside agents speak of machines and agents, and of A2A only to developers', () => {
    const outside = Object.entries(fleetMessageRows).filter(([key]) => key.startsWith('fleet.outside.') && key !== 'fleet.outside.forDevelopers');
    expect(outside.length).toBeGreaterThan(10);
    const technical = [...remoteRows, ...outside].filter(([, texts]) => texts.some((text) => /A2A|fleet|flotte|flota|peer|endpoint|ultrateam/i.test(text)));
    expect(technical).toEqual([]);
  });
});
