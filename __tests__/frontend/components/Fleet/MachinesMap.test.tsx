/** The map on the page Machines: every machine and team is a link, and a line lights up when something runs along it. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@/frontend/components/Fleet/map/MachinesMap';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { FakeEventSource, details, openedAt, row, showPage, startsWith, t } from '../../../fixtures/fleet/fleetPage';

async function showMap(options: Parameters<typeof showPage>[0] = {}) {
  showPage({ at: '?view=map', ...options });
  const map = await screen.findByRole('region', { name: t('fleet.map.label') });
  return { map, place: (name: string) => within(map).getByRole('link', { name: startsWith(name), hidden: true }) };
}

it('is one tab beside the list and keeps its address', async () => {
  showPage();
  await row('This computer');
  fireEvent.click(screen.getByRole('tab', { name: t('machines.page.tab.map') }));
  expect(await screen.findByRole('region', { name: t('fleet.map.label') })).toBeInTheDocument();
  expect(openedAt()).toBe('?view=map');
  fireEvent.click(screen.getByRole('tab', { name: t('machines.page.tab.list') }));
  expect(await row('Travel laptop')).toBeInTheDocument();
  expect(openedAt()).toBe('');
});

it('shows every machine and team as a link that says how it is', async () => {
  const { map, place } = await showMap();
  expect(within(map).getAllByRole('link', { hidden: true })).toHaveLength(8 + 3);
  expect(place('RunPod GPU')).toHaveAccessibleName(expect.stringContaining('the RunPod balance is too low'));
  expect(place('Docs translation')).toHaveAccessibleName(expect.stringContaining(t('fleet.swarm.state.paused')));
});

it('leaves out a team that is over, unless a link leads to it', async () => {
  const prepare = ({ overview }: { overview: { swarms: { title: string; status: string }[] } }) => {
    overview.swarms.find(({ title }) => title === 'Docs translation')!.status = 'finished';
  };
  const { map } = await showMap({ prepare });
  expect(within(map).queryByRole('link', { name: startsWith('Docs translation'), hidden: true })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: t('machines.page.tab.list') }));
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'Docs translation' } });
  fireEvent.click(await row('Docs translation'));
  await details('Docs translation');
  fireEvent.click(screen.getByRole('tab', { name: t('machines.page.tab.map') }));
  expect(within(await screen.findByRole('region', { name: t('fleet.map.label'), hidden: true })).getByRole('link', { name: startsWith('Docs translation'), hidden: true })).toHaveAttribute('aria-current', 'true');
});

it('opens what is clicked beside the map', async () => {
  const { place } = await showMap();
  fireEvent.click(place('Travel laptop'));
  expect(await details('Travel laptop')).toBeInTheDocument();
  expect(openedAt()).toBe(`?view=map&machine=${IDS.laptop}`);
  expect(place('Travel laptop')).toHaveAttribute('aria-current', 'true');
  fireEvent.click(place('Website relaunch'));
  expect(await details('Website relaunch')).toBeInTheDocument();
});

it('leaves a click with Ctrl to the browser, which opens a new tab', async () => {
  const { place } = await showMap();
  expect(fireEvent.click(place('Travel laptop'), { ctrlKey: true })).toBe(true);
  expect(place('Travel laptop')).toHaveAttribute('href', `/fleet?view=map&machine=${IDS.laptop}`);
  expect(openedAt()).toBe('?view=map');
});

it('writes a long name with its end, where names such as "Worker 07" and "Worker 08" differ', async () => {
  const { place } = await showMap({ prepare: ({ overview }) => { overview.machines[0].name = 'Fleet worker node 07'; } });
  const [start, end] = place('Fleet worker node 07').querySelectorAll('[aria-hidden] span');
  expect(start).toHaveStyle({ textOverflow: 'ellipsis' });
  expect([start.textContent, end.textContent]).toEqual(['Fleet worker no', 'de 07']);
});

it('lights the way of a call for a moment', async () => {
  await showMap();
  const lit = () => screen.queryAllByTestId('lit-links').flatMap((group) => [...group.querySelectorAll('path')]);
  expect(lit()).toHaveLength(0);
  FakeEventSource.push({ id: 'call-1', at: new Date().toISOString(), kind: 'rpc', toMachineId: IDS.laptop, text: 'Asked Travel laptop.' });
  await waitFor(() => expect(lit()).toHaveLength(1));
  await waitFor(() => expect(lit()).toHaveLength(0), { timeout: 3_000 });
});

it('is told apart from the list for a screen reader', async () => {
  const { map } = await showMap();
  expect(map).toHaveAccessibleDescription(t('fleet.map.keyboardHelp'));
  await act(async () => {});
  expect(within(map).getByRole('button', { name: t('fleet.map.fit'), hidden: true })).toBeInTheDocument();
});
