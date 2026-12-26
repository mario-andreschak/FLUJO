import type { OldAddressProps } from '@/app/oldAddress';
import executions from '@/app/executions/page';
import oldWaves from '@/app/waves/page';
import waves from '@/app/automation/waves/page';
import automations from '@/app/automation/triggers/page';

const redirect = jest.fn();
// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => ({ redirect: (address: string) => redirect(address) }));

const opened = async (page: (props: OldAddressProps) => Promise<unknown>, query: Record<string, string | string[]> = {}) => {
  redirect.mockClear();
  await page({ searchParams: Promise.resolve(query) });
  return redirect.mock.calls[0][0];
};

it('leads every old address to the page Automations and keeps what stood behind the question mark', async () => {
  expect(await opened(executions)).toBe('/automation/triggers');
  expect(await opened(executions, { automation: 'a b', tag: ['1', '2'] })).toBe('/automation/triggers?automation=a+b&tag=1&tag=2');
  expect(await opened(waves)).toBe('/automation/triggers?view=day');
  expect(await opened(oldWaves)).toBe('/automation/triggers?view=day');
  expect(await opened(waves, { view: 'map' })).toBe('/automation/triggers?view=map');
});

it('leads the former tab with the teams at work to the page Machines', async () => {
  expect(await opened(automations, { view: 'teams' })).toBe('/fleet');
  expect(await opened(automations, { view: 'teams', workspace: 'studio', team: 'relaunch' })).toBe('/fleet?workspace=studio&team=relaunch');
});
