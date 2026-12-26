import { bestFor, inWords } from '@/frontend/components/mcp/page/add/recommended';
import type { AppOffer } from '@/frontend/components/mcp/page/add/offers';
import type { SupportedLocale, Translator } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/messages';
import { SPOTLIGHT_SERVERS, normalizeSpotlightSource } from '@/shared/config/spotlightServers';

const speak = (locale: SupportedLocale): Translator => (key, values) => translate(locale, key, values);
const registryName = (url: string) => /(?:servers\/|\?q=)([^/]+)/.exec(url)![1];
const offers: AppOffer[] = SPOTLIGHT_SERVERS.map(normalizeSpotlightSource).map(({ url }) => {
  const id = decodeURIComponent(registryName(url));
  return { id, title: id, about: 'A 50-tool MCP server.', origin: id, notes: [], choices: [] };
});

it('says in every language what each recommended app is for', () => {
  for (const locale of ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh-CN'] as const) {
    for (const offer of offers) expect(inWords(offer, speak(locale)).about).not.toBe(offer.about);
  }
});

it.each([
  ['de', 'Postfach', 'com.zapier/mcp'], ['de', 'E-Mails lesen', 'com.zapier/mcp'], ['de', 'mein Kalender', 'com.zapier/mcp'],
  ['en', 'gmail', 'com.zapier/mcp'], ['fr', 'boite mail', 'com.zapier/mcp'], ['zh-CN', '邮箱', 'com.zapier/mcp'],
  ['de', 'Internet', 'ai.keenable/web-search'], ['es', 'tablas de excel', 'io.github.dosev-ai/mcp-office-excel'],
] as const)('recommends one app first for %s "%s"', (locale, query, id) => {
  expect(bestFor(query, offers.map(offer => inWords(offer, speak(locale))))[0].id).toBe(id);
});

it('begins with what most people look for, and recommends nothing for words no app has', () => {
  expect(bestFor('', offers).slice(0, 2).map(({ id }) => id)).toEqual(['com.zapier/mcp', 'ai.keenable/web-search']);
  expect(bestFor('xylophon', offers)).toEqual([]);
});
