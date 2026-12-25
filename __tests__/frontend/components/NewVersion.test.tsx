import { act, fireEvent, render, screen } from '@testing-library/react';
import NewVersionNotice from '@/frontend/components/NewVersion/NewVersionNotice';
import UpdateSettings from '@/frontend/components/Settings/UpdateSettings';
import type { VersionNews } from '@/shared/types/newVersions';

const mockAnsweredBy = jest.fn();
jest.mock('@/frontend/services/pageBuild', () => ({ answeredBy: (build: string) => mockAnsweredBy(build) }));

const originalFetch = global.fetch;
const nothingNew: VersionNews = {
  currentVersion: '3.51.4', kind: 'npx', looks: true, saysNew: true, isFirst: false, isLater: false, canRenew: false,
  command: 'npx flujo-ai@latest', working: 0, build: '3.51.4 one', lookedAt: '2026-12-24T10:00:00.000Z',
};
const somethingNew: VersionNews = {
  ...nothingNew, canRenew: true,
  newest: { version: '3.52.0', notes: [{ version: '3.52.0', changes: ['Chats answer faster'] }, { version: '3.51.5', changes: ['Machines sleep'] }] },
};
let news: VersionNews;
let isAway: boolean;
let asked: Array<{ action: string; on?: boolean }>;
/** What each action leads to. */
let after: Partial<Record<string, Partial<VersionNews>>>;

beforeEach(() => {
  [news, isAway, asked, after] = [somethingNew, false, [], {}];
  mockAnsweredBy.mockClear();
  global.fetch = jest.fn(async (address: string, init?: RequestInit) => {
    if (isAway) throw new TypeError('Failed to fetch');
    if (address !== '/api/update') return new Response(new ReadableStream());
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { action: string; on?: boolean };
      asked.push(body);
      news = { ...news, ...after[body.action] };
    }
    return { ok: true, json: async () => news } as Response;
  }) as typeof fetch;
});
afterEach(() => jest.useRealTimers());
afterAll(() => { global.fetch = originalFetch; });

const show = async (page: React.ReactElement) => {
  const shown = render(page);
  await act(async () => undefined);
  return shown;
};
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const line = () => screen.queryByRole('region', { name: 'Newer version' });

describe('on the start page', () => {
  it('is one line that says what is there and opens what is new in place', async () => {
    await show(<NewVersionNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('FLUJO 3.52.0 is there.');
    expect(line()).not.toHaveTextContent('once a day');
    expect(screen.queryByText('Chats answer faster')).toBeNull();
    await press('What is new');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Chats answer faster', 'Machines sleep']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each<[string, Partial<VersionNews>]>([
    ['nothing is newer', { newest: undefined }],
    ['the person chose Later', { isLater: true }],
    ['the notices are off', { saysNew: false }],
  ])('says nothing while %s', async (_, change) => {
    news = { ...somethingNew, ...change };
    await show(<NewVersionNotice />);
    expect(line()).toBeNull();
  });

  it('says the first time that FLUJO looks once a day, and takes no for an answer', async () => {
    news = { ...somethingNew, isFirst: true };
    after.say = { saysNew: false, isFirst: false };
    await show(<NewVersionNotice />);
    expect(line()).toHaveTextContent('FLUJO looks once a day whether there is a newer version.');
    await press('Turn off');
    expect(asked).toEqual([{ action: 'say', on: false }]);
    expect(line()).toBeNull();
  });

  it('goes away with Later', async () => {
    after.later = { isLater: true };
    await show(<NewVersionNotice />);
    await press('Later');
    expect(asked).toEqual([{ action: 'later' }]);
    expect(line()).toBeNull();
  });

  it('counts the changes of a Git copy whose version has the same number', async () => {
    news = { ...somethingNew, kind: 'git', newest: { version: '3.51.4', revision: 'abc', changes: 12, notes: [] } };
    await show(<NewVersionNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('FLUJO has 12 newer changes.');
  });

  it('gives the command where FLUJO cannot renew itself', async () => {
    news = { ...somethingNew, canRenew: false };
    await show(<NewVersionNotice />);
    expect(screen.queryByRole('button', { name: 'Renew now' })).toBeNull();
    expect(screen.getByText('npx flujo-ai@latest')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeEnabled();
  });

  it('follows a renewal until another FLUJO answers, also while none does', async () => {
    jest.useFakeTimers();
    after.renew = { renewal: { version: '3.52.0', step: 'fetching' }, working: 2 };
    await show(<NewVersionNotice />);
    await press('Renew now');
    expect(asked).toEqual([{ action: 'renew' }]);
    expect(screen.getByRole('status')).toHaveTextContent('FLUJO 3.52.0 is being fetched. You can go on working');
    expect(screen.getByRole('status')).toHaveTextContent('The 2 chats that are working go on afterwards.');
    expect(screen.queryByRole('button')).toBeNull();
    isAway = true;
    await act(async () => { await jest.advanceTimersByTimeAsync(2_500); });
    expect(screen.getByRole('status')).toHaveTextContent('FLUJO starts again, as 3.52.0. This page comes back by itself.');
    isAway = false;
    news = { ...nothingNew, currentVersion: '3.52.0', build: '3.52.0 3.52.0-ab12' };
    await act(async () => { await jest.advanceTimersByTimeAsync(4_000); });
    expect(mockAnsweredBy).toHaveBeenLastCalledWith('3.52.0 3.52.0-ab12');
    expect(line()).toBeNull();
  });

  it('says in one sentence why it did not work, with what went wrong behind Details, and can try again', async () => {
    news = { ...somethingNew, isLater: true, problem: { version: '3.52.0', reason: 'notStarted', detail: 'Error: the disk is broken' } };
    after.renew = { problem: undefined, renewal: { version: '3.52.0', step: 'fetching' } };
    await show(<NewVersionNotice />);
    expect(screen.getByRole('alert')).toHaveTextContent('FLUJO 3.52.0 did not start, so 3.51.4 runs again.');
    expect(screen.queryByText(/the disk is broken/)).toBeNull();
    await press('Details');
    expect(screen.getByText(/the disk is broken/)).toBeVisible();
    await press('Try again');
    expect(asked).toEqual([{ action: 'renew' }]);
  });
});

describe('in Settings', () => {
  it('says that this is the newest version, and looks when asked', async () => {
    news = nothingNew;
    after.look = somethingNew;
    await show(<UpdateSettings />);
    expect(screen.getByText('This is FLUJO 3.51.4')).toBeVisible();
    expect(screen.getByText('It is the newest version.')).toBeVisible();
    await press('Look now');
    expect(asked).toEqual([{ action: 'look' }]);
    expect(screen.getByRole('button', { name: 'Renew now' })).toBeEnabled();
    expect(screen.queryByText('It is the newest version.')).toBeNull();
  });

  it('shows a newer version also after Later, and turns the notices off', async () => {
    news = { ...somethingNew, isLater: true };
    after.say = { saysNew: false };
    await show(<UpdateSettings />);
    expect(line()).toHaveTextContent('FLUJO 3.52.0 is there.');
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Say when there is a new version' })); });
    expect(asked).toEqual([{ action: 'say', on: false }]);
  });

  it('starts the version before again', async () => {
    news = { ...nothingNew, before: '3.51.3' };
    after.back = { renewal: { version: '3.51.3', step: 'restarting' } };
    await show(<UpdateSettings />);
    await press('Start 3.51.3 again');
    expect(asked).toEqual([{ action: 'back' }]);
    expect(line()).toHaveTextContent('FLUJO starts again, as 3.51.3.');
  });

  it.each<[Partial<VersionNews>, RegExp]>([
    [{ kind: 'desktop', looks: false }, /The FLUJO desktop app renews itself/],
    [{ looks: false }, /Whoever runs FLUJO here takes care of new versions/],
  ])('offers no switch and no look where FLUJO does not look: %j', async (change, words) => {
    news = { ...nothingNew, ...change };
    await show(<UpdateSettings />);
    expect(screen.getByText(words)).toBeVisible();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Look now' })).toBeNull();
  });

  it('says so when it could not look', async () => {
    news = nothingNew;
    await show(<UpdateSettings />);
    isAway = true;
    await press('Look now');
    expect(screen.getByText(/FLUJO could not look for a newer version/)).toBeVisible();
  });
});
