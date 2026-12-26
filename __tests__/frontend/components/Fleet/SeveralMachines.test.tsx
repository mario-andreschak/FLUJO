/** Several machines chosen in the list of the page Machines, and one thing done with all of them. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FLEET_API } from '@/frontend/components/Fleet/api';
import type { FleetToldAction } from '@/shared/types/fleet';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { FakeEventSource, answerOnce, closeToast, hold, mock, openRow, openedAt, row, saysInLines, sentTo, showPage, startsWith, t, writes } from '../../../fixtures/fleet/fleetPage';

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

/** What FLUJO says about a machine after it was told something. */
function says(machineId: string, told: FleetToldAction | undefined, state?: 'sleeping') {
  const now = mock.overview();
  now.machines = now.machines.map((machine) => (machine.machineId === machineId ? { ...machine, told, ...(state ? { state } : {}) } : machine));
  FakeEventSource.fleetChanged();
}

it('are put to sleep or woken with one call for all that can', async () => {
  showPage();
  await row('Home server');
  await startChoosing();
  for (const name of ['Fly edge', 'Docker sandbox', 'Modal worker']) fireEvent.click(await box(name));
  expect(bar().getByRole('button', { name: withCount(t('fleet.control.wake'), 1) })).toBeInTheDocument();
  fireEvent.click(bar().getByRole('button', { name: withCount(t('fleet.control.sleep'), 2) }));
  expect(bodies()).toEqual([{ action: 'sleep', machineIds: [IDS.docker, IDS.flyEdge] }]);
  expect(bar().queryByRole('button', { name: startsWith(t('fleet.control.sleep')) })).toBeNull();
});

it('get a copy of the same things at the same time, with one question about keys, and each says what came of it as soon as it is known', async () => {
  showPage();
  await row('Home server');
  await startChoosing();
  for (const name of ['Travel laptop', 'Home server', 'Fly edge']) fireEvent.click(await box(name));
  fireEvent.click(bar().getByRole('button', { name: startsWith(t('machines.several.copy')) }));
  const sheet = within(await screen.findByRole('dialog', { name: 'Copy to 3 machines' }));
  fireEvent.click(await sheet.findByRole('button', { name: `${t('machines.has.models')} (4)` }));
  fireEvent.click(await sheet.findByRole('checkbox', { name: /GPT 6\.1/ }));
  fireEvent.click(sheet.getByRole('switch', { name: t('fleet.copy.withSecrets') }));
  fireEvent.click(sheet.getByRole('button', { name: 'Copy 1 item' }));
  expect(await sheet.findByText(/^Send keys and passwords to (?=.*Travel laptop)(?=.*Home server)(?=.*Fly edge)/)).toBeInTheDocument();
  const { answer, say, end } = saysInLines();
  answerOnce(`POST ${FLEET_API.machinesCopy}`, answer);
  fireEvent.click(sheet.getByRole('button', { name: t('fleet.copy.secretsSend') }));
  expect(await sheet.findAllByText(t('fleet.copy.sending'))).toHaveLength(3);
  const item = { kind: 'model', id: 'mdl-gpt' };
  const [body] = sentTo(`POST ${FLEET_API.machinesCopy}`);
  expect(body).toEqual({ machineIds: expect.any(Array), items: [item], withSecrets: true });
  expect(new Set(body.machineIds)).toEqual(new Set([IDS.laptop, IDS.home, IDS.flyEdge]));

  await say({ machineId: IDS.home, problem: { code: 'SCOPE_DENIED', message: 'Home server does not allow this.', at: '' } });
  expect(sheet.getByText(t('machines.copy.notCopied')).closest('button')).toHaveTextContent('Home server');
  expect(sheet.getByRole('button', { name: t('ui.tryAgain') })).toBeInTheDocument();
  expect(sheet.getAllByText(t('fleet.copy.sending'))).toHaveLength(2);

  await say({ machineId: IDS.laptop, result: { results: [{ item, ok: true }] } });
  expect(sheet.getByText(t('fleet.copy.itemDone')).closest('button')).toHaveTextContent('Travel laptop');
  await end();
  expect(sheet.queryByText(t('fleet.copy.sending'))).toBeNull();
  expect(sheet.getByText(t('fleet.problem.unreadable'))).toBeInTheDocument();
});

it('say what they do until each of them is done or has failed, in the list and in their details, also after a reload', async () => {
  showPage({ at: `?machine=${IDS.docker}&beside=1` });
  const docker = await screen.findByRole('region', { name: 'Docker sandbox', hidden: true });
  await startChoosing();
  for (const name of ['Fly edge', 'Docker sandbox']) fireEvent.click(await box(name));
  const answer = hold(`POST ${FLEET_API.machinesAction}`);
  fireEvent.click(bar().getByRole('button', { name: withCount(t('fleet.control.sleep'), 2) }));
  const doing = t('machines.doing.sleep');
  expect(await box('Docker sandbox')).toHaveTextContent(doing);
  expect(await box('Fly edge')).toHaveTextContent(doing);
  expect(within(docker).getByText(doing)).toBeInTheDocument();
  fireEvent.click(within(docker).getByRole('button', { name: t('machines.more', { name: 'Docker sandbox' }), hidden: true }));
  expect(await screen.findByRole('menuitem', { name: startsWith(t('fleet.control.sleep')) })).toHaveAttribute('aria-disabled', 'true');
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

  await act(async () => answer());
  expect(await box('Docker sandbox')).toHaveTextContent(doing);
  says(IDS.docker, { action: 'sleep', problem: { code: 'PROVIDER_UNAVAILABLE', message: 'Docker did not answer.', at: new Date().toISOString() } });
  const failed = 'Put to sleep: did not work';
  await waitFor(() => expect(screen.getByRole('checkbox', { name: startsWith('Docker sandbox') })).toHaveTextContent(`${failed}Docker did not answer.`), { timeout: 10_000 });
  expect(within(docker).queryByText(doing)).toBeNull();
  expect(await box('Fly edge')).toHaveTextContent(doing);
  says(IDS.flyEdge, undefined, 'sleeping');
  await waitFor(() => expect(screen.getByRole('checkbox', { name: startsWith('Fly edge') })).toHaveTextContent('Asleep'), { timeout: 10_000 });

  const alert = within(within(docker).getByText(failed).closest<HTMLElement>('[role="alert"]')!);
  expect(alert.getByText('Docker did not answer.')).toBeInTheDocument();
  fireEvent.click(alert.getByRole('button', { name: t('ui.close'), hidden: true }));
  await waitFor(() => expect(writes(FLEET_API.machineAction(IDS.docker))).toEqual([expect.objectContaining({ method: 'DELETE' })]));
});

it.each([
  ['stop', '3.51.4', undefined, 'An update stops 2 chats that are working there.'],
  ['go on', '3.52.0', true, '2 chats are working there. They go on after the update.'],
  ['stop', '3.52.0', false, 'An update stops 2 chats that are working there.'],
  ['work', '3.52.0', undefined, '2 chats are working there.'],
])('say before an update that chats %s, when chats work on one of them that has FLUJO %s and says %s', async (_, flujoVersion, goesOnAfterRestart, atWork) => {
  showPage({
    prepare: ({ overview }) => {
      for (const machine of [overview.thisMachine, ...overview.machines]) machine.flujoVersion = '3.53.0';
      const backup = overview.machines.find(({ machineId }) => machineId === IDS.flyBackup)!;
      Object.assign(backup, { state: 'online', flujoVersion, goesOnAfterRestart, resources: { ...overview.thisMachine.resources, runningChats: 2 } });
    },
  });
  await row('Home server');
  await startChoosing();
  fireEvent.click(await box('Docker sandbox'));
  expect(screen.queryByText(atWork)).toBeNull();
  fireEvent.click(await box('Fly backup'));
  expect(bar().getByText(atWork)).toBeInTheDocument();
});

it('stay chosen when more are added with another search', async () => {
  showPage();
  await row('Home server');
  await startChoosing();
  fireEvent.click(await box('Home server'));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'fly' } });
  fireEvent.click(bar().getByRole('button', { name: t('ui.list.chooseAll') }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  expect(bar().getByRole('status')).toHaveTextContent('3 chosen');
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
