/** The Fleet page (#1888): the three ways to add a machine, the cloud form and provider accounts. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }) }));

import { CONTROL_KEYS } from '@/frontend/components/Fleet/fleetText';
import { FIXTURE_INVITE_LINK, FIXTURE_INVITE_LINK_NETWORK, FIXTURE_INVITE_LINK_NO_ADDRESS, FIXTURE_NETWORK_ADDRESS } from '../../../fixtures/fleet/fleetFixture';
import { translate, type Translator } from '@/frontend/i18n/core';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import { FakeEventSource, WORDS, fixture, mock, showPage, t, tree, writes } from '../../../fixtures/fleet/fleetPage';
import type { FleetMockOptions } from '../../../fixtures/fleet/fleetRoutes';

describe('adding a machine', () => {
  it('starts empty with three ways, and an invite shows its link, words and countdown', async () => {
    showPage({ empty: true });
    expect(await screen.findByText(t('fleet.empty.title'))).toBeInTheDocument();
    for (const key of ['fleet.empty.inviteTitle', 'fleet.empty.linkTitle', 'fleet.empty.cloudTitle'] as const) {
      expect(screen.getByRole('button', { name: t(key) })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK));
    expect(within(dialog).getByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern.*quartz.*river/);
    expect(within(dialog).getByText(/\d+:\d\d/)).toBeInTheDocument();
    expect(writes('/api/fleet/invites')[0].ownerHeader).toBe(true);
  });

  it('says when an invite has no address, and gives it one by letting FLUJOs on the network reach this one', async () => {
    showPage({ empty: true, noAddress: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK_NO_ADDRESS));
    expect(within(dialog).getByText(t('fleet.invite.noAddressTitle'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.invite.waiting'))).toBeNull();
    expect(within(dialog).getByText(t('fleet.reach.network.help'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.reach.network.label') }));
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK_NETWORK));
    expect(writes('/api/fleet/reach')).toEqual([expect.objectContaining({ method: 'PATCH', body: { network: true }, ownerHeader: true })]);
    expect(within(dialog).queryByText(t('fleet.invite.noAddressTitle'))).toBeNull();
    expect(within(dialog).getByText(t('fleet.invite.waiting'))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.invite.address', { address: FIXTURE_NETWORK_ADDRESS }))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.invite.firewallHint'))).toBeInTheDocument();
  });

  it('says so when the home network is on but this computer has no address there, and points to the other ways', async () => {
    showPage({ empty: true, noAddress: true, noNetworkAddress: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK_NO_ADDRESS));
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.reach.network.label') }));
    expect(await within(dialog).findByText(t('fleet.invite.noNetworkAddress'))).toBeInTheDocument();
    await waitFor(() => expect(writes('/api/fleet/invites')).toHaveLength(2));
    expect(within(dialog).queryByRole('button', { name: t('fleet.reach.network.label') })).toBeNull();
    expect(within(dialog).getByRole('button', { name: t('fleet.invite.otherWays') })).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.invite.waiting'))).toBeNull();
  });

  it('keeps the three ways to add a machine beside This FLUJO\'s panel when "Other ways" opens it on an empty fleet', async () => {
    showPage({ empty: true, noAddress: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.invite.otherWays') }));
    await screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name: 'Studio PC' }) });
    const empty = screen.getByTestId('fleet-empty');
    expect(empty).toHaveAttribute('data-layout', 'narrow');
    for (const title of ['fleet.empty.inviteTitle', 'fleet.empty.linkTitle', 'fleet.empty.cloudTitle'] as const) {
      expect(within(empty).getByRole('button', { name: t(title) })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: t('fleet.panel.close') }));
    await waitFor(() => expect(screen.getByTestId('fleet-empty')).toHaveAttribute('data-layout', 'wide'));
  });

  it('points from an invite without an address to the other ways in on this FLUJO', async () => {
    showPage({ noAddress: true });
    await waitFor(() => tree());
    fireEvent.click(screen.getByRole('button', { name: t('fleet.page.addMachine') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.invite.otherWays') }));
    const panel = await screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name: 'Studio PC' }) });
    expect(await within(panel).findByRole('switch', { name: t('fleet.reach.tailscale.label') })).toBeInTheDocument();
  });

  it('names the machine that joined through an invite, never the activity line', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.inviteTitle') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText(t('fleet.invite.linkLabel'))).toHaveValue(FIXTURE_INVITE_LINK));
    FakeEventSource.push({ id: 'joined-1', at: new Date().toISOString(), kind: 'machine.linked', machineId: 'fm_brand_new', text: 'Linked with Garage box' });
    expect(await within(dialog).findByText(t('fleet.joined.title', { name: t('fleet.link.anotherFlujo') }))).toBeInTheDocument();
    expect(within(dialog).queryByText(/Linked with/)).toBeNull();
  });

  it('explains a pasted invite without an address and checks a failed invite again on request', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.linkTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: FIXTURE_INVITE_LINK_NO_ADDRESS } });
    expect(await within(dialog).findByText(t('fleet.link.noAddress'), {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: t('fleet.link.linkIt') })).toBeDisabled();
    expect(writes('/api/fleet/links/preview')).toHaveLength(0);

    mock.failPreviewOnce();
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: FIXTURE_INVITE_LINK } });
    const retry = await within(dialog).findByRole('button', { name: t('fleet.problem.retry') }, { timeout: 5_000 });
    expect(within(dialog).getByRole('button', { name: t('fleet.link.linkIt') })).toBeDisabled();
    fireEvent.click(retry);
    expect(await within(dialog).findByRole('group', { name: WORDS }, { timeout: 5_000 })).toHaveTextContent(/cedar.*lantern/);
    expect(writes('/api/fleet/links/preview')).toHaveLength(2);
    expect(within(dialog).getByRole('button', { name: t('fleet.link.wordsMatch') })).toBeEnabled();
  });

  it('links a pasted invite after showing its four words, then celebrates', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.linkTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: `  ${FIXTURE_INVITE_LINK}\n` } });
    expect(await within(dialog).findByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern/);
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.link.wordsMatch') }));
    expect(await within(dialog).findByText(t('fleet.joined.title', { name: 'Office desktop' }))).toBeInTheDocument();
    expect(writes('/api/fleet/links')[0].body).toEqual({ invite: FIXTURE_INVITE_LINK });
    expect(within(dialog).queryByText(t('fleet.joined.compare'))).toBeNull();
  });

  it('shows the words right after linking when they could not be checked before', async () => {
    showPage({ empty: true, noPreview: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.linkTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(t('fleet.link.pasteLabel')), { target: { value: FIXTURE_INVITE_LINK } });
    expect(await within(dialog).findByText(t('fleet.link.wordsAfter'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.link.linkIt') }));
    expect(await within(dialog).findByText(t('fleet.joined.compare'))).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern.*quartz.*river/);
  });

  it('starts a cloud FLUJO and follows its steps until it joins', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    expect(await within(dialog).findByLabelText(t('fleet.account.tokenId'), { exact: false })).toBeInTheDocument();
    expect(await within(dialog).findByText(t('fleet.account.modalWorkspace', { workspace: 'studio-lab' }))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.account.useModalLogin') }));

    const start = await within(dialog).findByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) });
    fireEvent.change(within(dialog).getByLabelText(t('fleet.cloud.name')), { target: { value: 'Modal helper' } });
    fireEvent.click(start);
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ provider: 'modal', accountId: 'acc-modal-profile', name: 'Modal helper', size: { cpus: 4 } });

    const steps = await within(dialog).findByRole('list', { name: t('fleet.cloud.steps') });
    const events = fixture.createSteps('cr-1', 'done');
    for (const step of events.slice(0, 3)) FakeEventSource.push(step);
    await waitFor(() => expect(within(steps).getByText(t('fleet.cloud.stepHelp.boot'))).toBeInTheDocument());
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.problem.showDetails') }));
    expect(await within(dialog).findByText(events[2].text)).toBeInTheDocument();
    for (const step of events.slice(3)) FakeEventSource.push(step);
    expect(await within(dialog).findByText(t('fleet.joined.title', { name: 'Modal helper' }))).toBeInTheDocument();
  });
});

describe('the cloud form', () => {
  async function openCloudForm(options: FleetMockOptions, provider: string) {
    showPage(options);
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.page.addMachine') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: t('fleet.add.cloud') }));
    fireEvent.click(await within(dialog).findByRole('radio', { name: provider }));
    return dialog;
  }

  it('says a RunPod machine keeps its data on a network volume when RunPod offers CPU sizes only, and sends that', async () => {
    const dialog = await openCloudForm({ runpodLinked: true, runpodCpuOnly: true }, 'RunPod');
    expect(within(dialog).getByRole('radio', { name: 'RunPod' })).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cloud.accountReady')));
    const storage = await within(dialog).findByTestId('fleet-cloud-storage');
    expect(within(storage).queryByRole('radiogroup')).toBeNull();
    expect(within(storage).getByText(t('fleet.storage.volume'))).toBeInTheDocument();
    expect(within(storage).getByText(t('fleet.storage.volumeHelp'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.storage.disk'))).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.cloud.start', { provider: 'RunPod' }) }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ provider: 'runpod', storage: 'network-volume', size: { cpus: 2, memoryGb: 8, diskGb: 20 } });
  });

  it('offers RunPod "With a GPU", lets it keep its data on its own disk, and prices each size for the storage chosen', async () => {
    const dialog = await openCloudForm({ runpodLinked: true }, 'RunPod');
    const storage = await within(dialog).findByRole('radiogroup', { name: t('fleet.storage.title') });
    const disk = () => within(storage).getByRole('radio', { name: new RegExp(`^${t('fleet.storage.disk')}`) });
    const volume = () => within(storage).getByRole('radio', { name: new RegExp(`^${t('fleet.storage.volume')}`) });
    const sizes = within(dialog).getByRole('radiogroup', { name: t('fleet.cloud.size') });
    const gpuRadio = () => within(sizes).getByRole('radio', { name: new RegExp(`^${t('fleet.size.withGpu')}`) });
    const gpuCard = () => gpuRadio().closest('label') as HTMLElement;

    fireEvent.click(within(sizes).getAllByRole('radio')[0]);
    expect(disk()).toBeDisabled();
    expect(volume()).toBeChecked();
    expect(within(storage).getByText(t('fleet.storage.diskNeedsGpu'), { exact: false })).toBeInTheDocument();

    fireEvent.click(gpuRadio());
    await waitFor(() => expect(disk()).toBeChecked());
    expect(within(gpuCard()).getByText(t('fleet.cost.sleepingPerMonth', { amount: '$2.00' }))).toBeInTheDocument();
    expect(within(gpuCard()).getByText(t('fleet.cost.note.asleepDiskDouble', { gb: 10 }), { exact: false })).toBeInTheDocument();

    fireEvent.click(volume());
    expect(within(gpuCard()).queryByText(t('fleet.cost.sleepingPerMonth', { amount: '$2.00' }))).toBeNull();
    expect(within(gpuCard()).getByText(t('fleet.cost.note.asleepVolume', { gb: 10 }), { exact: false })).toBeInTheDocument();
    expect(within(gpuCard()).queryByText(t('fleet.cost.note.asleepDiskDouble', { gb: 10 }), { exact: false })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.cloud.start', { provider: 'RunPod' }) }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ provider: 'runpod', storage: 'network-volume', size: { gpu: 'NVIDIA RTX 2000 Ada Generation' } });
  });

  it('says what each power choice means at the provider picked, also while this computer is off', async () => {
    const dialog = await openCloudForm({ runpodLinked: true }, 'RunPod');
    expect(await within(dialog).findByText(t('fleet.power.help.sleep.runpod'))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.power.help.always.paid'))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    expect(await within(dialog).findByText(t('fleet.power.help.sleep.modal'))).toBeInTheDocument();
    expect(within(dialog).getByText(t('fleet.power.help.always.modal'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.power.help.always.paid'))).toBeNull();
  });

  it('words the power choice of a machine for its own provider', async () => {
    showPage();
    fireEvent.click(await waitFor(() => within(tree()).getByRole('button', { name: 'Fly backup' })));
    const panel = await screen.findByRole('region', { name: t('fleet.panel.machineLabel', { name: 'Fly backup' }) });
    fireEvent.click(within(panel).getByRole('button', { name: t(CONTROL_KEYS['set-power']) }));
    const power = await screen.findByRole('dialog', { name: t('fleet.power.dialogTitle', { name: 'Fly backup' }) });
    expect(within(power).getByText(t('fleet.power.help.sleep.fly'))).toBeInTheDocument();
    expect(within(power).getByText(t('fleet.power.help.always.paid'))).toBeInTheDocument();
  });

  it('stops saying it keeps going once reading the steps shows the machine failed', async () => {
    showPage({ empty: true, failCreation: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.account.useModalLogin') }));
    const start = await within(dialog).findByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) });
    jest.useFakeTimers();
    try {
      fireEvent.click(start);
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(within(dialog).getByText(t('fleet.cloud.canClose'))).toBeInTheDocument();
      for (let read = 0; read < 2; read += 1) {
        FakeEventSource.fleetChanged();
        await act(() => jest.advanceTimersByTimeAsync(4_000));
      }
      expect(within(dialog).getByText('The machine did not answer within 6 minutes.')).toBeInTheDocument();
      expect(within(dialog).queryByText(t('fleet.cloud.canClose'))).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads out what each way to add a machine does, and which provider accounts work', async () => {
    showPage({ empty: true });
    const cloud = await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') });
    expect(cloud).toHaveAccessibleDescription(t('fleet.empty.cloudBody'));
    fireEvent.click(cloud);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: 'Fly.io' })).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cloud.noAccount')));
  });

  it('says when the sizes and the machines being made cannot be read, and reads again on request', async () => {
    showPage({ failMachinesInfo: true });
    expect(await screen.findByText(t('fleet.page.buildingUnreadable'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('fleet.page.addMachine') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: t('fleet.add.cloud') }));
    fireEvent.click(await within(dialog).findByRole('radio', { name: 'Modal' }));
    expect(await within(dialog).findByText(t('fleet.cloud.sizesUnreadable'))).toBeInTheDocument();
    expect(within(dialog).queryByText(t('fleet.cloud.noPrices'))).toBeNull();
    const before = mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet/machines').length;
    fireEvent.click(within(dialog).getAllByRole('button', { name: t('fleet.problem.retry') })[0]);
    await waitFor(() => expect(mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet/machines').length).toBeGreaterThan(before));
  });

  it('keeps the idle minutes as typed until the field is left', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.account.useModalLogin') }));
    const minutes = await within(dialog).findByLabelText(t('fleet.power.idleMinutes'));
    fireEvent.change(minutes, { target: { value: '' } });
    expect(minutes).toHaveValue(null);
    fireEvent.change(minutes, { target: { value: '30' } });
    expect(minutes).toHaveValue(30);
    fireEvent.change(minutes, { target: { value: '' } });
    fireEvent.blur(minutes);
    expect(minutes).toHaveValue(30);
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ power: 'sleep-when-idle', idleMinutes: 30 });
  });
});

describe('a cloud FLUJO with copies', () => {
  it('asks before a key travels to the new machine, and can leave the keys here', async () => {
    showPage({ empty: true });
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.empty.cloudTitle') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Modal' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: t('fleet.account.useModalLogin') }));
    const start = await within(dialog).findByRole('button', { name: t('fleet.cloud.start', { provider: 'Modal' }) });
    fireEvent.click(within(dialog).getByText(t('fleet.cloud.copyTitle')));
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /GPT 6\.1/ }));
    const secrets = within(dialog).getByRole('switch', { name: new RegExp(t('fleet.copy.withSecrets')) });
    expect(secrets).not.toBeChecked();
    fireEvent.click(secrets);
    fireEvent.click(start);
    const ask = await screen.findByTestId('fleet-secrets-confirm');
    expect(ask).toHaveTextContent('GPT 6.1');
    expect(writes('/api/fleet/machines')).toHaveLength(0);
    fireEvent.click(within(ask).getByRole('button', { name: t('fleet.copy.secretsWithout') }));
    await waitFor(() => expect(writes('/api/fleet/machines')).toHaveLength(1));
    expect(writes('/api/fleet/machines')[0].body).toMatchObject({ copy: { items: [{ kind: 'model', id: 'mdl-gpt' }], withSecrets: false } });
  });
});

describe('provider accounts', () => {
  it('shows the provider’s own words when it refuses a key', async () => {
    showPage();
    fireEvent.click(await screen.findByRole('button', { name: t('fleet.page.accounts') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.accounts.add') }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'RunPod' }));
    fireEvent.change(within(dialog).getByLabelText(t('fleet.account.apiKey'), { exact: false }), { target: { value: 'rpa_bad' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t('fleet.account.checkAndSave') }));
    expect(await within(dialog).findAllByText(fixture.runpodRefusal.message)).not.toHaveLength(0);
    fireEvent.click(within(dialog).getAllByRole('button', { name: t('fleet.problem.showDetails') }).at(-1) as HTMLElement);
    expect(within(dialog).getAllByText(fixture.runpodRefusal.detail ?? '').length).toBeGreaterThan(0);
    expect(writes('/api/fleet/accounts')[0]).toMatchObject({ body: { provider: 'runpod', secret: { apiKey: 'rpa_bad' } }, ownerHeader: true });
  });

  it('says before removing an account that its machines go first, and says it plainly when some are left', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    const de: Translator = (key, values) => translate('de', key, values);
    showPage();
    fireEvent.click(await screen.findByRole('button', { name: de('fleet.page.accounts') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: de('fleet.account.removeNamed', { label: 'Fly.io personal' }) }));
    const confirm = await screen.findByRole('dialog', { name: de('fleet.account.removeTitle', { label: 'Fly.io personal' }) });
    expect(confirm).toHaveTextContent(de('fleet.account.removeBody'));
    fireEvent.click(within(confirm).getByRole('button', { name: de('fleet.account.remove') }));
    expect(await screen.findAllByText(de('fleet.problemCode.ACCOUNT_IN_USE'))).not.toHaveLength(0);
    expect(screen.getAllByText(de('fleet.problemCode.ACCOUNT_IN_USE.action')).length).toBeGreaterThan(0);
    expect(screen.queryByText(de('fleet.problemCode.MACHINE_BUSY'))).toBeNull();
  });
});
