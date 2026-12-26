import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FindPackages from '@/frontend/components/Agents/create/FindPackages';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { RegistryPackageSearchResult, RegistryPackageSummary } from '@/shared/types/package/registry';
import { showDetails } from '../../helpers/showDetails';

const search = jest.fn<Promise<RegistryPackageSearchResult>, [{ q?: string; page?: number }]>();
const status = jest.fn<Promise<{ signedIn: boolean; publisherHandle?: string }>, []>();
jest.mock('@/frontend/services/packages', () => ({ packageService: { searchRegistry: (asked: { q?: string; page?: number }) => search(asked) } }));
jest.mock('@/frontend/services/registry', () => ({ registryService: { getStatus: () => status() } }));

const item = (id: string, handle = '@anna/' + id): RegistryPackageSummary => ({ id, name: id, handle, latestVersion: '1.0.0', downloads: 3 }) as RegistryPackageSummary;
const page = (items: RegistryPackageSummary[], number = 1, total = items.length): RegistryPackageSearchResult => ({ items, page: number, pageSize: 2, total }) as RegistryPackageSearchResult;

let scrollToTheEnd: () => void;
const previousObserver = global.IntersectionObserver;

beforeEach(() => {
  search.mockReset();
  status.mockReset().mockResolvedValue({ signedIn: false });
  global.IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback) { scrollToTheEnd = () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    observe() {}
    disconnect() { scrollToTheEnd = () => undefined; }
  } as unknown as typeof IntersectionObserver;
});
afterEach(() => { global.IntersectionObserver = previousObserver; });

function Search() {
  const [text, setText] = useState('');
  return <I18nProvider><FindPackages search={text} onSearch={setText} onInstall={() => undefined} /></I18nProvider>;
}
const show = async () => {
  render(<Search />);
  return screen.findByRole('searchbox', { name: 'Search the directory' });
};

it('shows what was searched last, also when an earlier answer comes later', async () => {
  const answers = new Map<string | undefined, (found: RegistryPackageSearchResult) => void>();
  search.mockImplementation(({ q }) => new Promise(resolve => { answers.set(q, resolve); }));
  const field = await show();
  for (const text of ['garden', 'mail']) {
    fireEvent.change(field, { target: { value: text } });
    await waitFor(() => expect(answers.has(text)).toBe(true));
  }
  await act(async () => answers.get('mail')!(page([item('letters')])));
  await act(async () => answers.get('garden')!(page([item('flowers')])));
  expect(screen.getByText('letters')).toBeTruthy();
  expect(screen.queryByText('flowers')).toBeNull();
});

it('goes on while a person scrolls, and waits after an error until they ask again', async () => {
  let isOffline = false;
  const pages = [page([item('one'), item('two')], 1, 5), page([item('three'), item('four')], 2, 5), page([item('five')], 3, 5)];
  search.mockImplementation(async ({ page: number = 1 }) => {
    if (isOffline) throw new Error('The directory does not answer.');
    return pages[number - 1];
  });
  await show();
  expect(await screen.findByText('two')).toBeTruthy();
  await act(async () => scrollToTheEnd());
  expect(await screen.findByText('four')).toBeTruthy();

  isOffline = true;
  await act(async () => scrollToTheEnd());
  await showDetails();
  expect(screen.getByText('The directory does not answer.')).toBeTruthy();
  const asked = search.mock.calls.length;
  await act(async () => scrollToTheEnd());
  expect(search).toHaveBeenCalledTimes(asked);
  expect(screen.getByText('four')).toBeTruthy();

  isOffline = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText('The directory does not answer.')).toBeNull());
});

it('lets only the one who published a package take it out', async () => {
  status.mockResolvedValue({ signedIn: true, publisherHandle: 'Anna' });
  search.mockResolvedValue(page([item('mine'), item('theirs', '@annabel/theirs')]));
  await show();
  expect(await screen.findByRole('button', { name: 'More for mine' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'More for theirs' })).toBeNull();
});
