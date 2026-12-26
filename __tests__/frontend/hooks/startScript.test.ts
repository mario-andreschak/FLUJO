import { createChatPageApi } from '@/frontend/chat/api';
import { detectBrowserLocale, getLocaleInfo, LOCALE_STORAGE_KEY, resolveLocale } from '@/frontend/i18n/locales';
import { WORD_FILES } from '@/frontend/i18n/wordFiles';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { startScript } from '@/frontend/utils/startScript';
import { discoverWorkspaces } from '@/frontend/utils/workspaceDiscovery';
import {
  __resetWorkspaceSelectionForTests, initializeWorkspaceSelection, TAB_WORKSPACE_STORAGE_KEY, WORKSPACE_STORAGE_KEY,
} from '@/frontend/utils/workspaceSelection';
import { answerOf } from '../../helpers/browserParts';

const asked: string[] = [];
let answer: (address: string) => Promise<Response>;
const everything = (address: string) => answerOf(
  address.startsWith('/api/workspaces') ? { workspaces: [{ name: 'default-workspace' }] } : [],
);
const withoutOrigin = (address: string) => address.replace(window.location.origin, '');

const open = (address = '/', mayAsk = true) => {
  window.history.replaceState(null, '', address);
  window.eval(startScript(mayAsk));
  return asked.filter(question => !question.startsWith('/_next/'));
};

const speaks = (languages: string[]) => jest.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);

beforeEach(() => {
  asked.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  __resetWorkspaceSelectionForTests();
  answer = async address => everything(address);
  window.fetch = jest.fn(async (address: string) => {
    asked.push(withoutOrigin(address));
    return answer(withoutOrigin(address));
  }) as unknown as typeof fetch;
});
afterEach(() => {
  jest.restoreAllMocks();
  delete window.flujoEarlyAnswers;
});

describe('the language of the person', () => {
  it.each([
    [null, ['de-AT', 'en']], [null, ['zh-TW']], [null, ['xx', 'pt_BR']], [null, ['ja', 'ko']], [null, []], ['fr', ['de']],
    ['zh-CN', ['de']], ['broken', ['it-CH']], ['', ['es-419']], ['constructor', ['toString', 'nl']],
  ])('is the one the page uses: saved %s, browser %j', (saved, languages) => {
    speaks(languages);
    if (saved !== null) localStorage.setItem(LOCALE_STORAGE_KEY, saved);
    const locale = resolveLocale(saved) ?? detectBrowserLocale(languages);
    open();
    expect(document.documentElement.lang).toBe(getLocaleInfo(locale).languageTag);
    expect(asked[0]).toBe(WORD_FILES[locale]);
  });
});

describe('what the first picture shows', () => {
  it('is asked for once, before the page asks itself', async () => {
    const early = open('/chat?conversation=c%201');
    expect(early).toHaveLength(6);
    initializeWorkspaceSelection();
    const chats = createChatPageApi();
    await Promise.all([
      discoverWorkspaces(), chats.list({ limit: 60 }), chats.needsYou(), chats.openChat('c 1', { limit: 60 }),
      modelService.tryLoadModels(), flowService.loadFlows({ refresh: true }),
    ]);
    expect(open('/world').slice(0, 6)).toEqual(early);
  });

  it('is asked anew the second time', async () => {
    open();
    initializeWorkspaceSelection();
    const before = asked.length;
    await createChatPageApi().needsYou();
    expect(asked).toHaveLength(before);
    await createChatPageApi().needsYou();
    expect(asked).toHaveLength(before + 1);
  });

  it.each([
    ['/?workspace=linked', 'linked'], ['/?workspace=not%20a%20name', 'of-tab'], ['/', 'of-tab'],
  ])('comes from the workspace the page %s opens', (address, workspace) => {
    sessionStorage.setItem(TAB_WORKSPACE_STORAGE_KEY, 'of-tab');
    localStorage.setItem(WORKSPACE_STORAGE_KEY, 'of-all');
    expect(open(address).every(question => question.endsWith(`workspace=${workspace}`))).toBe(true);
  });

  it('is less on other pages, and nothing on the sign-in page and where the phone has to sign in first', () => {
    expect(open('/settings')).toHaveLength(3);
    asked.length = 0;
    expect(open('/owner/login')).toEqual([]);
    expect(open('/', false)).toEqual([]);
  });
});

describe('an early answer that is no good', () => {
  const isLocked = (address: string) => address.startsWith('/api/needs-you');

  it('of a locked FLUJO does not stay after unlocking', async () => {
    answer = async address => (isLocked(address) ? answerOf({ error: 'encryption_locked' }, 423) : everything(address));
    open();
    initializeWorkspaceSelection();
    await expect(createChatPageApi().needsYou()).rejects.toMatchObject({ status: 423 });
    open();
    answer = async address => everything(address);
    await expect(createChatPageApi().needsYou()).resolves.toEqual([]);
  });

  it('of somebody who is not signed in leads to the sign-in', async () => {
    answer = async () => answerOf({ code: 'ACCOUNT_SIGN_IN_REQUIRED' }, 401);
    open();
    initializeWorkspaceSelection();
    await expect(discoverWorkspaces()).resolves.toEqual({ kind: 'account-sign-in' });
  });

  it('while the data are being moved is asked for again until they are there', async () => {
    answer = async () => answerOf({ code: 'WORKSPACE_LAYOUT_PREPARING' }, 503);
    open();
    initializeWorkspaceSelection();
    const onMigrating = jest.fn(() => { answer = async address => everything(address); });
    await expect(discoverWorkspaces({ onMigrating, wait: async () => {} })).resolves.toMatchObject({ kind: 'ready' });
    expect(onMigrating).toHaveBeenCalledTimes(1);
  });

  it('because the line was cut is asked for again', async () => {
    answer = async () => { throw new TypeError('Failed to fetch'); };
    open();
    initializeWorkspaceSelection();
    answer = async address => everything(address);
    await expect(createChatPageApi().needsYou()).resolves.toEqual([]);
  });

  it('comes late: the page waits for it and does not ask a second time', async () => {
    let arrive = (_answer: Response) => {};
    answer = () => new Promise(resolve => { arrive = resolve; });
    window.history.replaceState(null, '', '/settings');
    open('/settings');
    initializeWorkspaceSelection();
    const before = asked.length;
    const matters = createChatPageApi().needsYou();
    expect(asked).toHaveLength(before);
    arrive(answerOf([]));
    await expect(matters).resolves.toEqual([]);
  });
});
