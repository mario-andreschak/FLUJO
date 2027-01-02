import { CLOSED_GROUPS, GROUPED_BY, NAMED_AT_MOST } from '@/frontend/chat/store/firstList';
import { PAGE_SIZE } from '@/frontend/chat/store/pageSize';
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import { WORD_FILES } from '@/frontend/i18n/wordFiles';
import { CHAT_PAGES } from './chatAddresses';
import { DEFAULT_WORKSPACE, TAB_WORKSPACE_STORAGE_KEY, WORKSPACE_QUERY_PARAM, WORKSPACE_STORAGE_KEY } from './workspaceSelection';

const languageOf = (tag: string) => tag.split('-')[0];

/** By the first part of the language tag: what the page is marked with, and where its words are. */
const LANGUAGES = Object.fromEntries(
  SUPPORTED_LOCALES.map(({ code, languageTag }) => [languageOf(code), [languageTag, WORD_FILES[code]]]),
);

/** What Start asks besides the frame. A chat depends on the place where the person stopped reading it. */
const START_ASKS = ['/api/model', '/api/flow'];

const PAUSE_BEFORE_NEXT_START_MS = 3_000;

/**
 * Runs before the scripts of the page are here. It finds the language of the person and asks for everything the first
 * picture shows, so the answers come together with the scripts. `earlyAnswerOr` hands them out. When one of the scripts
 * does not arrive, it opens the page again as soon as FLUJO answers.
 *
 * It asks nothing while somebody develops FLUJO: the server would compile the answers first and the page after them.
 */
export const startScript = (mayAsk: boolean) => `
(() => {
  const read = (storage, key) => { try { return window[storage].getItem(key); } catch { return null; } };
  const answers = window.flujoEarlyAnswers = {};
  const ask = (address, options) => {
    answers[address] = fetch(address, options);
    answers[address].catch(() => {});
  };

  const languages = ${JSON.stringify(LANGUAGES)};
  const spoken = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
  const language = [read('localStorage', '${LOCALE_STORAGE_KEY}'), ...spoken]
    .map(tag => (tag || '').trim().toLowerCase().split(/[-_]/)[0])
    .find(known => Object.hasOwn(languages, known)) || '${languageOf(DEFAULT_LOCALE)}';
  const [tag, words] = languages[language];
  document.documentElement.lang = tag;
  ask(words);

  let nextStart;
  const startAgain = () => {
    clearTimeout(nextStart);
    nextStart = setTimeout(async () => {
      if (!document.querySelector('[data-opening]')) return;
      const isBack = await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' }).then(({ ok }) => ok, () => false);
      if (isBack) window.location.reload();
      else startAgain();
    }, ${PAUSE_BEFORE_NEXT_START_MS});
  };
  window.addEventListener('error', ({ target }) => { if (target.tagName === 'SCRIPT') startAgain(); }, true);

  if (!${mayAsk} || window.frameElement || window.location.pathname === '/owner/login') return;
  const address = new URLSearchParams(window.location.search);
  const workspace = [
    address.get('${WORKSPACE_QUERY_PARAM}'),
    read('sessionStorage', '${TAB_WORKSPACE_STORAGE_KEY}'),
    read('localStorage', '${WORKSPACE_STORAGE_KEY}'),
    '${DEFAULT_WORKSPACE}',
  ].find(name => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name || ''));
  const chosen = (key, otherwise) => { try { return JSON.parse(read('localStorage', key + ':' + workspace)) ?? otherwise; } catch { return otherwise; } };
  const closed = chosen('${CLOSED_GROUPS}', []).slice(-${NAMED_AT_MOST}).join(',');
  const now = new Date();
  const list = new URLSearchParams({
    by: chosen('${GROUPED_BY}', 'day'),
    today: [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-'),
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    limit: ${PAGE_SIZE},
    ...(closed ? { closed } : {}),
  });
  const asks = ['/api/workspaces', '/v1/chat/conversations/list?' + list, '/api/needs-you'];
  if (${JSON.stringify(CHAT_PAGES)}.includes(window.location.pathname) && !address.get('conversation')) asks.push(...${JSON.stringify(START_ASKS)});
  for (const path of asks) {
    ask(path + (path.includes('?') ? '&' : '?') + '${WORKSPACE_QUERY_PARAM}=' + workspace, { cache: 'no-store' });
  }
})();
`;
