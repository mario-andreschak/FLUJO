/** The accounts FLUJO rents machines with, on the page Machines. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { FakeEventSource, answerOnce, choose, fixture, mock, row, showPage, t, writes } from '../../../fixtures/fleet/fleetPage';

type Options = NonNullable<Parameters<typeof showPage>[0]>;

async function openAccounts(options: Options = {}) {
  showPage(options);
  await row('This computer');
  fireEvent.click(screen.getByRole('button', { name: t('ui.list.more') }));
  fireEvent.click(await screen.findByRole('menuitem', { name: t('fleet.accounts.title') }));
  return screen.findByRole('dialog', { name: t('fleet.accounts.title') });
}
const account = (sheet: HTMLElement, label: string) => within(within(sheet).getByRole('list', { name: t('fleet.accounts.listLabel') })).getByText(label).closest('li') as HTMLElement;

it('says for each account whether it works, for whom and for which machines', async () => {
  const sheet = await openAccounts();
  expect(account(sheet, 'Modal')).toHaveTextContent('workspace studio-lab');
  expect(account(sheet, 'Modal')).toHaveTextContent('$23.40');
  expect(account(sheet, 'Modal')).toHaveTextContent(t('machines.accounts.inUse', { machines: 'Modal worker' }));
  expect(account(sheet, 'RunPod')).toHaveTextContent(t('fleet.account.status.invalid'));
  expect(account(sheet, 'RunPod')).toHaveTextContent(fixture.runpodRefusal.message);
});

it('shows the words of the provider when it refuses a key', async () => {
  const sheet = await openAccounts();
  fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.accounts.add') }));
  fireEvent.mouseDown(within(sheet).getByRole('combobox', { name: t('fleet.account.pickProvider') }));
  fireEvent.click(await screen.findByRole('option', { name: 'RunPod' }));
  const form = within(sheet).getByRole('form', { name: t('fleet.account.formLabel', { provider: 'RunPod' }) });
  fireEvent.change(within(form).getByLabelText(t('fleet.account.apiKey'), { exact: false }), { target: { value: 'rpa_bad' } });
  fireEvent.click(within(form).getByRole('button', { name: t('fleet.account.checkAndSave') }));
  expect(await within(form).findByText(fixture.runpodRefusal.message)).toBeInTheDocument();
  fireEvent.click(within(form).getByRole('button', { name: t('ui.details') }));
  expect(await within(form).findByText(fixture.runpodRefusal.detail!)).toBeInTheDocument();
  expect(writes('/api/fleet/accounts')[0]).toMatchObject({ body: { provider: 'runpod', secret: { apiKey: 'rpa_bad' } }, ownerHeader: true });
});

it('removes an account also while machines run with it, says what that means, and Undo keeps it', async () => {
  const sheet = await openAccounts();
  const said = t('machines.accounts.removed', { machines: 'Fly edge and Fly backup' });
  await choose(sheet, 'Fly.io personal', t('fleet.account.remove'));
  expect(await screen.findByText(said)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: t('ui.undo') }));
  await choose(sheet, 'Fly.io personal', t('fleet.account.remove'));
  expect(writes('/api/fleet/accounts/acc-fly')).toHaveLength(0);
  const toast = (await screen.findByText(said)).parentElement!.parentElement!;
  fireEvent.click(within(toast).getByRole('button', { name: t('ui.close') }));
  await waitFor(() => expect(writes('/api/fleet/accounts/acc-fly')).toEqual([expect.objectContaining({ method: 'DELETE', ownerHeader: true })]));
  await waitFor(() => expect(within(sheet).queryByText('Fly.io personal')).toBeNull());
  expect(await row('Fly edge')).toBeInTheDocument();
});

it('forgets a refusal of "Check again" once a later read finds the account working', async () => {
  const sheet = await openAccounts();
  answerOnce('POST /api/fleet/accounts/acc-modal/check', { status: 401, body: { error: { code: 'PROVIDER_AUTH_REJECTED', message: 'Modal refused this key.', at: new Date().toISOString() } } });
  await choose(sheet, 'Modal', t('fleet.account.check'));
  expect(await within(sheet).findByText('Modal refused this key.')).toBeInTheDocument();
  mock.overview().accounts.find(({ accountId }) => accountId === 'acc-modal')!.checkedAt = new Date(Date.now() + 1_000).toISOString();
  FakeEventSource.push({ id: 'again', at: new Date().toISOString(), kind: 'machine.state', machineId: IDS.modal, text: 'Modal worker woke up.' });
  await waitFor(() => expect(within(sheet).queryByText('Modal refused this key.')).toBeNull(), { timeout: 4_000 });
});

it('says from when a balance is that was read earlier', async () => {
  const sheet = await openAccounts({
    prepare: ({ overview }) => { Object.assign(overview.accounts[1], { balanceReadAt: new Date(Date.now() - 3 * 3_600_000).toISOString() }); },
  });
  expect(account(sheet, 'Modal')).toHaveTextContent(t('fleet.account.balanceFrom', { amount: '$23.40', when: '3 hours ago' }));
});

it('connects the first account', async () => {
  const sheet = await openAccounts({ empty: true });
  fireEvent.click(await within(sheet).findByRole('button', { name: t('fleet.account.useModalLogin') }));
  expect(await screen.findByText(t('fleet.account.linked', { provider: 'Modal' }))).toBeInTheDocument();
  expect(account(sheet, 'Modal (studio-lab)')).toHaveTextContent(t('fleet.account.status.linked'));
});
