import type { Translator, TranslationKey } from '@/frontend/i18n';
import { holdsWords, searchWords } from '@/shared/utils/searchWords';
import type { AppOffer } from './offers';

const TITLES = {
  'com.zapier/mcp': 'apps.recommended.mail',
  'ai.keenable/web-search': 'apps.recommended.web',
  'ai.parallel/search-mcp': 'apps.recommended.moreWeb',
  'io.github.mario-andreschak/mcp-cad-studio': 'apps.recommended.cad',
  'io.github.mario-andreschak/mcp-audio-studio': 'apps.recommended.audio',
  'io.github.mario-andreschak/mcp-abap-adt': 'apps.recommended.abap',
} satisfies Record<string, TranslationKey>;

const PRODUCTS = {
  'com.notion/mcp': ['Notion', 'apps.recommended.notion.about'],
  'com.evernote/mcp': ['Evernote', 'apps.recommended.evernote.about'],
  'net.todoist/mcp': ['Todoist', 'apps.recommended.todoist.about'],
  'com.canva.mcp/mcp': ['Canva', 'apps.recommended.canva.about'],
  'io.github.dosev-ai/mcp-office-word': ['Word', 'apps.recommended.word.about'],
  'io.github.dosev-ai/mcp-office-excel': ['Excel', 'apps.recommended.excel.about'],
  'io.github.dosev-ai/mcp-office-powerpoint': ['PowerPoint', 'apps.recommended.powerpoint.about'],
  'io.github.microsoft/playwright-mcp': ['Playwright', 'apps.recommended.playwright.about'],
  'io.github.mario-andreschak/mcp-vscode': ['Visual Studio Code', 'apps.recommended.vscode.about'],
} satisfies Record<string, [string, TranslationKey]>;

/** What FLUJO recommends, in the words of the person instead of the ones the maker wrote for programmers. */
export function inWords(offer: AppOffer, t: Translator): AppOffer {
  if (offer.id in TITLES) {
    const title = TITLES[offer.id as keyof typeof TITLES];
    return { ...offer, title: t(title), about: t(`${title}.about`) };
  }
  if (offer.id in PRODUCTS) {
    const [title, about] = PRODUCTS[offer.id as keyof typeof PRODUCTS];
    return { ...offer, title, about: t(about) };
  }
  return offer;
}

/** The ones that hold the most of the words somebody looks for: "read my inbox" finds the one for mail. */
export function bestFor(query: string, offers: readonly AppOffer[]): readonly AppOffer[] {
  const words = searchWords(query);
  if (!words.length) return offers;
  const found = offers.map(({ title, about, origin }) => words.filter(word => holdsWords([title, about, origin].join(' '), [word])).length);
  const most = Math.max(...found);
  return most > 0 ? offers.filter((_, index) => found[index] === most) : [];
}
