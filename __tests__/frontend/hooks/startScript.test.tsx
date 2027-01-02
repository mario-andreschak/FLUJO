import type { ReactNode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createChatPageApi } from '@/frontend/chat/api';
import { ChatPage } from '@/frontend/chat/ChatPage';
import AppWrapper from '@/frontend/components/AppWrapper';
import { detectBrowserLocale, getLocaleInfo, LOCALE_STORAGE_KEY, resolveLocale } from '@/frontend/i18n/locales';
import { WORD_FILES } from '@/frontend/i18n/wordFiles';
import { modelService } from '@/frontend/services/model';
import { isMultiUserMode } from '@/frontend/services/sharedItems';
import { startScript } from '@/frontend/utils/startScript';
import { discoverWorkspaces } from '@/frontend/utils/workspaceDiscovery';
import {
  __resetWorkspaceSelectionForTests, initializeWorkspaceSelection, TAB_WORKSPACE_STORAGE_KEY, WORKSPACE_STORAGE_KEY,
} from '@/frontend/utils/workspaceSelection';
import { answerOf, letTheBrowserMeasure } from '../../helpers/browserParts';
import { installChangeStream } from '../../helpers/changeStream';
import { StandInServer } from '../chat/standInServer';
import { completeWindow } from '../components/chatBox/boxWindow';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => jest.requireActual('../components/chatList/navigation'));

const asked: string[] = [];
let answer: (address: string) => Promise<Response>;
let models: object[];
const server = new StandInServer();
server.addChat({ id: 'c 1', title: 'One' });
const SAVED: Record<string, unknown> = { theme: 'light', living_world_enabled: 'off' };
const ANSWERS: Record<string, (query: URLSearchParams) => unknown> = {
  '/api/workspaces': () => ({ workspaces: [{ name: 'default-workspace' }] }),
  '/v1/chat/conversations/list': () => server.list({}),
  '/v1/chat/conversations/c%201/open': () => server.openChat('c 1', {}),
  '/api/model': () => models,
  '/api/phones': () => ({ phones: [] }),
  '/api/storage': query => ({ value: SAVED[query.get('key') ?? ''] ?? {} }),
};
const everything = (address: string) => {
  const [path, query] = address.split('?');
  return answerOf(ANSWERS[path]?.(new URLSearchParams(query)) ?? []);
};
const withoutOrigin = (address: string) => address.replace(window.location.origin, '');

const open = (address = '/', mayAsk = true) => {
  window.history.replaceState(null, '', address);
  window.eval(startScript(mayAsk));
  return asked.filter(question => !question.startsWith('/_next/'));
};

const speaks = (languages: string[]) => jest.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);

beforeAll(completeWindow);
beforeAll(letTheBrowserMeasure);
beforeEach(() => {
  installChangeStream();
  asked.length = 0;
  models = [];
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
  const showPage = async (page: ReactNode) => {
    render(<AppWrapper>{page}</AppWrapper>);
    await screen.findByRole('main');
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
  };

  const grouped = { 'flujo-ui:chat-list:group': 'folder', 'flujo-ui:chat-list:closed-groups': ['folder', 'folder 1ab2'] };
  it.each([['/', 5, {}], ['/chat?conversation=c%201', 3, {}], ['/', 5, grouped]])('is asked for once on %s, before the page asks itself', async (address, questions, choices) => {
    for (const [name, choice] of Object.entries(choices)) localStorage.setItem(`${name}:default-workspace`, JSON.stringify(choice));
    const early = [...open(address)];
    expect(early).toHaveLength(questions);
    await showPage(<ChatPage />);
    await waitFor(() => expect(screen.getByLabelText('Message')).toBeTruthy());
    expect(asked.filter(question => early.includes(question))).toEqual(early);
    expect(window.flujoEarlyAnswers).toBeUndefined();
  });

  it('and whether FLUJO is locked and who is signed in are asked for once, whoever needs to know', async () => {
    ANSWERS['/api/encryption/secure'] = () => ({ initialized: true, locked: false, protection: 'legacy-default', holdsKeys: true });
    ANSWERS['/api/accounts/session'] = () => ({ mode: 'off', user: null });
    open();
    await showPage(<ChatPage />);
    await screen.findByText(/have no password yet/);
    await isMultiUserMode();
    const askedFor = (address: string) => asked.filter(question => question.startsWith(address));
    expect(askedFor('/api/encryption/secure')).toHaveLength(1);
    expect(askedFor('/api/accounts/session')).toHaveLength(1);
  });

  it('is not what a page opened later shows, when the first one had no use for it', async () => {
    open('/');
    await showPage(<p>Another page</p>);
    models = [{ id: 'new', name: 'new', displayName: 'New', ApiKey: '' }];
    await expect(modelService.tryLoadModels()).resolves.toEqual(models);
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
