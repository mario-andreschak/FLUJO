/** Several machines chosen in the list of the page Machines, and one thing done with all of them. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FLEET_API } from '@/frontend/components/Fleet/api';
import { fleetActionLimitMs } from '@/shared/types/fleet';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { answerOnce, closeToast, openRow, openedAt, row, showPage, startsWith, t, writes } from '../../../fixtures/fleet/fleetPage';

const bodies = () => writes(FLEET_API.machinesAction).map(({ body }) => body);
const box = (name: string) => screen.findByRole('checkbox', { name: startsWith(name) });
const bar = () => within(screen.getByRole('toolbar', { name: t('ui.list.chosenBar') }));
const withCount = (label: string, count: number) => t('machines.has.count', { kind: label, count });

async function startChoosing() {
  fireEvent.click(await screen.findByRole('button', { name: t('ui.list.more') }));
  fireEvent.click(await screen.findByRole('menuitem', { name: t('ui.list.chooseSeveral') }));
}

it('are other machines, found with the search, and opening one is a click again when the person is done', async () => {
  showPage();
  await row('Home server');
  await startChoosing();
  expect((await screen.findAllByRole('checkbox')).map((entry) => entry.querySelector('span:not([aria-hidden])')?.textContent)).not.toContain('This computer');
  expect(screen.getAllByRole('checkbox')).toHaveLength(7);
  fireEvent.click(await box('Home server'));
  expect(await box('Home server')).toBeChecked();
  expect(openedAt()).toBe('');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'fly' } });
  fireEvent.click(bar().getByRole('button', { name: t('ui.list.chooseAll') }));
  expect(bar().getByRole('status')).toHaveTextContent('2 chosen');
  fireEvent.click(bar().getByRole('button', { name: t('ui.list.chosenDone') }));
  await openRow('Fly edge');
  expect(openedAt()).toBe(`?machine=${IDS.flyEdge}`);
});

it('are put to sleep or woken with one call for all that can, and it says with how many', async () => {
  showPage();
  await row('Home server');
  await startChoosing();
  for (const name of ['Fly edge', 'Docker sandbox', 'Modal worker']) fireEvent.click(await box(name));
  expect(bar().getByRole('button', { name: withCount(t('fleet.control.wake'), 1) })).toBeInTheDocument();
  const limits = jest.spyOn(AbortSignal, 'timeout');
  fireEvent.click(bar().getByRole('button', { name: withCount(t('fleet.control.sleep'), 2) }));
  expect(bodies()).toEqual([{ action: 'sleep', machineIds: [IDS.docker, IDS.flyEdge] }]);
  expect(limits.mock.calls.map(([ms]) => ms).some((ms) => ms > fleetActionLimitMs('sleep'))).toBe(true);
  limits.mockRestore();
  expect(bar().queryByRole('button', { name: startsWith(t('fleet.control.sleep')) })).toBeNull();
  expect(await screen.findByText('Put to sleep: done on 2 machines.')).toBeInTheDocument();
});

it('that could not do it are named with the reason, each reason once', async () => {
  showPage();
  await row('Home server');
  await startChoosing();
  const problem = { code: 'INTERNAL', message: 'The provider does not answer.', at: new Date().toISOString() };
  answerOnce(`POST ${FLEET_API.machinesAction}`, { status: 200, body: { results: [{ machineId: IDS.docker, problem }, { machineId: IDS.flyEdge, problem }] } });
  for (const name of ['Fly edge', 'Docker sandbox']) fireEvent.click(await box(name));
  fireEvent.click(bar().getByRole('button', { name: withCount(t('fleet.control.sleep'), 2) }));
  const alert = (await screen.findByText('Put to sleep: did not work on 2 machines.')).closest('[role="alert"]')!;
  expect(alert).toHaveTextContent('Docker sandbox and Fly edge: The provider does not answer.');
});

it('are disconnected with one Undo for all, and for good only when it is gone', async () => {
  showPage({ at: `?machine=${IDS.laptop}` });
  await row('Home server');
  const disconnect = async () => {
    await startChoosing();
    for (const name of ['Travel laptop', 'Home server']) fireEvent.click(await screen.findByRole('checkbox', { name: startsWith(name), hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: withCount(t('fleet.control.unlink'), 2), hidden: true }));
    expect(await screen.findByText('2 machines are no longer connected.')).toBeInTheDocument();
  };
  fireEvent.click(screen.getByRole('button', { name: t('ui.back') }));
  await disconnect();
  expect(screen.queryByRole('link', { name: startsWith('Home server') })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: t('ui.undo') }));
  expect(await row('Home server')).toBeInTheDocument();
  await disconnect();
  await closeToast();
  await waitFor(() => expect(bodies()).toEqual([{ action: 'disconnect', machineIds: [IDS.home, IDS.laptop] }]));
  await act(async () => {});
  expect(screen.queryByRole('link', { name: startsWith('Home server') })).toBeNull();
  expect(await row('Fly edge')).toBeInTheDocument();
});
