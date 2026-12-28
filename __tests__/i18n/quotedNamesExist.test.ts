import type { SupportedLocale } from '@/frontend/i18n/locales';
import { catalogs } from '../helpers/catalogs';

const QUOTED: Record<SupportedLocale, RegExp> = {
  en: /“([^”]+)”/g,
  es: /[«“]([^»”]+)[»”]/g,
  de: /„([^“]+)“/g,
  fr: /«([^»]+)»/g,
  it: /[«“]([^»”]+)[»”]/g,
  pt: /[«“]([^»”]+)[»”]/g,
  'zh-CN': /[“「]([^”」]+)[”」]/g,
};

/** Texts that quote something people type, a page of somebody else, or an example. */
const FROM_ELSEWHERE = new Set([
  'agentEdit.fixed.check.saved', 'agentEdit.fixed.person.saved', 'agentEdit.instructions.help', 'agentEdit.saved.variable.help', 'flows.human.outputVariableHelp',
  'aiModels.key.claude', 'models.wizard.claude.key', 'models.antigravitySignIn.problem.agyOutdated', 'models.modal.azureApiVersionHelp', 'chat.connect.chatgpt.codeSetting', 'chat.connect.free.makeKey',
  'chat.connect.openTerminal.win32', 'chat.connect.openTerminal.darwin', 'chat.meeting.nameHelp', 'chat.slash.ultrateam.howTo', 'chat.slash.ultracode.isOff', 'chat.slash.status.ultracodeOff',
  'apps.client.issuerHelp', 'mcp.computer.screenHelp', 'mcp.securityReview.noBuildx', 'packages.wizard.repoSlug', 'settings.version.desktop', 'tour.big.installAppSearch.body',
  'phone.tell.homeFirst', 'phone.steps.iphone.2', 'phone.steps.android.2', 'phone.steps.messages',
]);

const nameOf = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/ ?[(（]\{count\}[)）]$/, '').replace(/ ?[….:：?!？！。]+$/, '').toLowerCase();
const isOnlyPlaces = (name: string) => name.replace(/\{\w+\}/g, '').trim() === '';

const wrongIn = (locale: SupportedLocale, words: Record<string, string>) => {
  const names = new Set(Object.values(words).map(nameOf));
  return Object.entries(words).filter(([key]) => !key.startsWith('docs.') && !FROM_ELSEWHERE.has(key)).flatMap(([key, text]) => [...text.matchAll(QUOTED[locale])]
    .flatMap(([, quoted]) => quoted.split(/ (?:→|>) /))
    .filter((name) => nameOf(name) !== '' && !isOnlyPlaces(name) && !names.has(nameOf(name)))
    .map((name) => `${key} names “${name.trim()}”`));
};

const cases = (Object.keys(QUOTED) as SupportedLocale[]).map((locale) => [locale] as const);

describe('A text that names a button, a field or a page', () => {
  it('is found when nothing has that name', () => {
    const words = { 'page.title': 'Shared values ({count})', 'button': 'Try again', 'right': 'Press “Try again” under “Shared values”.', 'wrong': 'Press “Once more” under “{place}”.' };
    expect(wrongIn('en', words)).toEqual(['wrong names “Once more”']);
  });

  it.each(cases)('%s: names one the app shows. Take its text from the row it is shown with, as a {place}', (locale) => {
    expect(wrongIn(locale, catalogs[locale])).toEqual([]);
  });

  it('is left out only where it quotes something from elsewhere', () => {
    expect([...FROM_ELSEWHERE].filter((key) => !(key in catalogs.en))).toEqual([]);
  });
});
