import { placeOf } from '@/frontend/components/Settings/places';
import { searchablePlaces } from '@/frontend/components/Settings/searchablePlaces';
import { findPlaces } from '@/frontend/components/Settings/searching';
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/messages';

const find = (query: string, locale: SupportedLocale = 'en') => {
  const { items, isNearest } = findPlaces(query, searchablePlaces((key, values) => translate(locale, key, values), locale));
  return { ids: items.map(({ id }) => id as string), isNearest };
};

it.each([
  ['where is my data', 'dataFolder'], ['storage location', 'dataFolder'], ['change port', 'address'], ['port', 'address'], ['stop asking', 'approvals'],
  ['confirm', 'approvals'], ['approval', 'approvals'], ['add person', 'users'], ['spending', 'monthAmount'], ['budget', 'monthAmount'], ['currency', 'usage'], ['default model', 'models'],
  ['workspace', 'users'], ['font size', 'appearance'], ['reset', 'restore'], ['key expired', 'models'], ['key', 'models'], ['new key', 'models'],
  ['time zone', 'automations'], ['mute', 'chatNotes'], ['too loud', 'chatNotes'], ['battery', 'keepAwake'], ['connect my phone', 'phone'],
  ['aproval', 'approvals'], ['langauge', 'appearance'], ['notificatoins', 'chatNotes'],
])('finds "%s" first in English: %s', (query, id) => {
  expect(find(query).ids[0]).toBe(id);
});

it.each([
  ['de', 'speicherort', 'dataFolder'], ['de', 'port ändern', 'address'], ['de', 'nicht mehr fragen', 'approvals'], ['de', 'nachfragen', 'approvals'],
  ['de', 'genehmigung', 'approvals'], ['de', 'person hinzufügen', 'users'], ['de', 'stumm', 'chatNotes'], ['de', 'neuer schlüssel', 'models'],
  ['de', 'wo sind meine daten', 'dataFolder'], ['de', 'zeitzone', 'automations'], ['de', 'was kostet das', 'usage'], ['de', 'schriftgrösse', 'appearance'],
  ['es', 'cambiar el puerto', 'address'], ['es', 'invitar a una persona', 'users'], ['es', 'dónde están mis datos', 'dataFolder'], ['es', 'modo oscuro', 'appearance'],
  ['es', 'copia de seguridad', 'backup'], ['fr', 'changer le port', 'address'], ['fr', 'ajouter une personne', 'users'], ['fr', 'mode sombre', 'appearance'],
  ['fr', 'où sont mes données', 'dataFolder'], ['fr', 'sauvegarde', 'backup'], ['it', 'cambiare porta', 'address'], ['it', 'aggiungere una persona', 'users'],
  ['it', 'modalità scura', 'appearance'], ['it', 'dove sono i miei dati', 'dataFolder'], ['pt', 'mudar a porta', 'address'], ['pt', 'adicionar pessoa', 'users'],
  ['pt', 'modo escuro', 'appearance'], ['pt', 'onde estão meus dados', 'dataFolder'], ['zh-CN', '更改端口', 'address'], ['zh-CN', '添加人员', 'users'],
  ['zh-CN', '深色模式', 'appearance'], ['zh-CN', '我的数据在哪里', 'dataFolder'], ['zh-CN', '静音', 'chatNotes'],
] as const)('finds in %s "%s" first: %s', (locale, query, id) => {
  expect(find(query, locale).ids[0]).toBe(id);
});

it.each(SUPPORTED_LOCALES.map(({ code }) => code))('leads back to the language from %s, in the words of any language', locale => {
  const names = SUPPORTED_LOCALES.flatMap(({ nativeName, englishName }) => [nativeName, englishName]);
  for (const query of ['language', 'Sprache', 'idioma', 'langue', 'lingua', '语言', 'englisch', ...names]) {
    expect([query, find(query, locale).ids[0]]).toEqual([query, 'appearance']);
  }
});

it('leaves out what only holds a part of the word', () => {
  for (const id of ['appearance', 'backup', 'keepAwake', 'problem']) expect(find('port').ids).not.toContain(id);
  expect(find('currency').ids).toEqual(['usage']);
  expect(find('key').ids).not.toContain('keepAwake');
});

it('shows up to three near ones when nothing fits, and nothing for what looks like nothing', () => {
  const near = find('passwrdorino');
  expect(near.isNearest).toBe(true);
  expect(near.ids).toContain('users');
  expect(near.ids.length).toBeLessThanOrEqual(3);
  expect(find('zzz').ids).toEqual([]);
});

/** The names that stood in the address of the settings in 3.51.4. `onboarding` leads to the tour in Help. */
it.each([
  ['language', 'appearance'], ['theme', 'appearance'], ['speech', 'speech'], ['chatFiles', 'limits'], ['updates', 'updates'], ['backup', 'backup'],
  ['encryption', 'encryption'], ['users', 'users'], ['network', 'network'], ['privacy', 'privacy'], ['modelAccess', 'folderAccess'],
  ['folderAccess', 'folderAccess'], ['runtimeEnv', 'runtimeEnv'], ['globalEnv', 'globalEnv'], ['mcpStartup', 'mcpStartup'],
  ['agentCapacity', 'agentCapacity'], ['ultrateam', 'ultrateam'], ['experimental', 'limits'],
])('leads the address "%s" of 3.51.4 to %s', (old, section) => {
  expect(placeOf(old).section).toBe(section);
});

it('leads an address nobody ever had to what it says', () => {
  expect(placeOf('globalVariables').section).toBe('globalEnv');
  expect(placeOf('no-such-section')).toEqual({ group: 'general' });
  expect(placeOf('people')).toEqual({ group: 'people' });
});
