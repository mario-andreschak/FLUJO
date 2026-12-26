import type { Translator } from '@/frontend/i18n';
import { holdsWords, searchWords } from '@/shared/utils/searchWords';
import type { AppOffer } from './offers';

/** The ones whose maker named them for programmers. */
const WITH_A_NAME = {
  'com.zapier/mcp': 'mail',
  'ai.keenable/web-search': 'web',
  'ai.parallel/search-mcp': 'moreWeb',
  'io.github.mario-andreschak/mcp-cad-studio': 'cad',
  'io.github.mario-andreschak/mcp-audio-studio': 'audio',
  'io.github.mario-andreschak/mcp-abap-adt': 'abap',
} as const;

const PRODUCTS = {
  'com.notion/mcp': ['Notion', 'notion'],
  'com.evernote/mcp': ['Evernote', 'evernote'],
  'net.todoist/mcp': ['Todoist', 'todoist'],
  'com.canva.mcp/mcp': ['Canva', 'canva'],
  'io.github.dosev-ai/mcp-office-word': ['Word', 'word'],
  'io.github.dosev-ai/mcp-office-excel': ['Excel', 'excel'],
  'io.github.dosev-ai/mcp-office-powerpoint': ['PowerPoint', 'powerpoint'],
  'io.github.microsoft/playwright-mcp': ['Playwright', 'playwright'],
  'io.github.mario-andreschak/mcp-vscode': ['Visual Studio Code', 'vscode'],
} as const;

const isIn = <Known extends object>(known: Known, id: PropertyKey): id is keyof Known => id in known;

/** What FLUJO recommends, in the words of the person instead of the ones its maker wrote for programmers. */
export function inWords(offer: AppOffer, t: Translator): AppOffer {
  const { id } = offer;
  if (isIn(WITH_A_NAME, id)) {
    const app = WITH_A_NAME[id];
    return { ...offer, title: t(`apps.recommended.${app}`), about: t(`apps.recommended.${app}.about`) };
  }
  if (isIn(PRODUCTS, id)) {
    const [title, app] = PRODUCTS[id];
    return { ...offer, title, about: t(`apps.recommended.${app}.about`) };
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
