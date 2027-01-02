/** Adding a machine on the page Machines (#1888): an invitation, a pasted invitation and a rented machine. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FIXTURE_INVITE_LINK, FIXTURE_INVITE_LINK_NETWORK, FIXTURE_INVITE_LINK_NO_ADDRESS, IDS } from '../../../fixtures/fleet/fleetFixture';
import { FakeEventSource, WORDS, answerOnce, details, fixture, hold, mock, openedAt, showPage, startsWith, t, writes } from '../../../fixtures/fleet/fleetPage';

type Options = NonNullable<Parameters<typeof showPage>[0]>;
const TITLES = { invite: 'machines.add.invite', paste: 'machines.add.paste', cloud: 'machines.add.cloud' } as const;

async function showAdd(way: keyof typeof TITLES, options: Options = { empty: true }) {
  showPage({ ...options, at: `?add=${way}` });
  return screen.findByRole('dialog', { name: t(TITLES[way]) });
}

describe('an invitation', () => {
  const link = (sheet: HTMLElement) => within(sheet).findByLabelText(t('fleet.invite.linkLabel'));

  it('shows its link, the four words and how long it is good, and can be copied', async () => {
    const sheet = await showAdd('invite');
    expect(await link(sheet)).toHaveValue(FIXTURE_INVITE_LINK);
    expect(within(sheet).getByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern.*quartz.*river/);
    expect(within(sheet).getByText(/\b(10:00|9:5\d)\b/)).toBeInTheDocument();
    expect(writes('/api/fleet/invites')[0].ownerHeader).toBe(true);
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.invite.copy') }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(FIXTURE_INVITE_LINK));
  });

  it('without an address gets one with one click: computers in the home network may reach this one', async () => {
    const sheet = await showAdd('invite', { empty: true, noAddress: true });
    expect(await link(sheet)).toHaveValue(FIXTURE_INVITE_LINK_NO_ADDRESS);
    expect(within(sheet).getByText(t('fleet.invite.noAddressTitle'))).toBeInTheDocument();
    expect(within(sheet).queryByText(t('fleet.invite.waiting'))).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.reach.network.label') }));
    await waitFor(async () => expect(await link(sheet)).toHaveValue(FIXTURE_INVITE_LINK_NETWORK));
    expect(within(sheet).queryByText(t('fleet.invite.noAddressTitle'))).toBeNull();
    expect(writes('/api/fleet/reach')).toEqual([expect.objectContaining({ method: 'PATCH', body: { network: true }, ownerHeader: true })]);
    fireEvent.click(within(sheet).getByRole('button', { name: t('machines.invite.noConnection') }));
    expect(await within(sheet).findByText(t('fleet.invite.firewallHint'))).toBeInTheDocument();
  });

  it('says in Docker that the address of the computer is missing, and leads to where it is given', async () => {
    const sheet = await showAdd('invite', { empty: true, noAddress: true, insideContainer: true });
    fireEvent.click(await within(sheet).findByRole('button', { name: t('fleet.reach.network.label') }));
    expect(await within(sheet).findByText(t('fleet.invite.container'))).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.invite.setAddress') }));
    expect(await screen.findByTestId('fleet-reach-container')).toHaveTextContent('FLUJO_FLEET_PUBLIC_URL');
  });

  it('says when this computer has no address in the home network, and leads to the other ways', async () => {
    const sheet = await showAdd('invite', { empty: true, noAddress: true, noNetworkAddress: true });
    fireEvent.click(await within(sheet).findByRole('button', { name: t('fleet.reach.network.label') }));
    expect(await within(sheet).findByText(t('fleet.invite.noNetworkAddress'))).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.invite.otherWays') }));
    expect(await screen.findByRole('switch', { name: t('fleet.reach.tailscale.label') })).toBeInTheDocument();
    expect(openedAt()).toBe(`?machine=${IDS.studio}&show=reach`);
  });

  it('opens the machine that took it', async () => {
    const sheet = await showAdd('invite', {});
    await link(sheet);
    FakeEventSource.push({ id: 'joined-1', at: new Date().toISOString(), kind: 'machine.linked', machineId: IDS.home, text: 'Connected with Home server' });
    expect(await details('Home server')).toBeInTheDocument();
    expect(openedAt()).toBe(`?machine=${IDS.home}`);
  });
});

describe('a pasted invitation', () => {
  const paste = (sheet: HTMLElement, value: string) => fireEvent.change(within(sheet).getByLabelText(t('fleet.link.pasteLabel')), { target: { value } });

  it('without an address says so, and one that could not be checked is checked again', async () => {
    const sheet = await showAdd('paste');
    paste(sheet, FIXTURE_INVITE_LINK_NO_ADDRESS);
    expect(await within(sheet).findByText(t('fleet.link.noAddress'))).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: t('common.add') })).toBeDisabled();
    expect(writes('/api/fleet/links/preview')).toHaveLength(0);

    mock.failPreviewOnce();
    paste(sheet, FIXTURE_INVITE_LINK);
    fireEvent.click(await within(sheet).findByRole('button', { name: t('ui.tryAgain') }));
    expect(await within(sheet).findByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern/);
    expect(writes('/api/fleet/links/preview')).toHaveLength(2);
    expect(within(sheet).getByRole('button', { name: t('fleet.link.wordsMatch') })).toBeEnabled();
  });

  it('shows the four words first, then connects and opens the machine', async () => {
    const sheet = await showAdd('paste');
    paste(sheet, `  ${FIXTURE_INVITE_LINK}\n`);
    expect(await within(sheet).findByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern/);
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.link.wordsMatch') }));
    expect(await screen.findByText(t('machines.linked', { name: 'Office desktop' }))).toBeInTheDocument();
    expect(await details('Office desktop')).toBeInTheDocument();
    expect(writes('/api/fleet/links')[0].body).toEqual({ invite: FIXTURE_INVITE_LINK });
  });

  describe('of an older FLUJO', () => {
    const connect = async () => {
      const sheet = await showAdd('paste', { empty: true, noPreview: true });
      paste(sheet, FIXTURE_INVITE_LINK);
      expect(await within(sheet).findByText(t('fleet.link.wordsAfter'))).toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole('button', { name: t('common.add') }));
      expect(await within(sheet).findByRole('group', { name: WORDS })).toHaveTextContent(/cedar.*lantern.*quartz.*river/);
      return sheet;
    };

    it('is connected all the same when the words are closed unread, and says so', async () => {
      await connect();
      fireEvent.click(screen.getByRole('button', { name: t('ui.close') }));
      expect(await screen.findByText(t('machines.linked', { name: 'Office desktop' }))).toBeInTheDocument();
      expect(await details('Office desktop')).toBeInTheDocument();
    });

    it('has its words compared right after connecting', async () => {
      const sheet = await connect();
      fireEvent.click(within(sheet).getByRole('button', { name: t('machines.link.same') }));
      expect(await details('Office desktop')).toBeInTheDocument();
    });

    it('is disconnected when the words differ', async () => {
      const sheet = await connect();
      fireEvent.click(within(sheet).getByRole('button', { name: t('machines.link.different') }));
      await waitFor(() => expect(writes(`/api/fleet/links/${IDS.office}`)).toEqual([expect.objectContaining({ method: 'DELETE' })]));
      expect(await screen.findByText(t('machines.unlinked', { name: 'Office desktop' }))).toBeInTheDocument();
    });
  });
});

describe('a rented machine', () => {
  const pick = async (sheet: HTMLElement, provider: string) => fireEvent.click(await within(sheet).findByRole('radio', { name: startsWith(provider) }));
  const start = (sheet: HTMLElement, _provider: string) => within(sheet).findByRole('button', { name: t('common.create') });
  const made = () => writes('/api/fleet/machines').map((call) => call.body);

  /** Modal with the login this computer already has. */
  async function withModal(options: Options = { empty: true }) {
    const sheet = await showAdd('cloud', options);
    await pick(sheet, 'Modal');
    fireEvent.click(await within(sheet).findByRole('button', { name: t('fleet.account.useModalLogin') }));
    await start(sheet, 'Modal');
    return sheet;
  }

  it('starts with the account this computer already has, and its steps go on in its details until it is there', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    const sheet = await withModal();
    fireEvent.change(within(sheet).getByLabelText(t('fleet.cloud.name')), { target: { value: 'Modal helper' } });
    fireEvent.click(await start(sheet, 'Modal'));
    await waitFor(() => expect(made()).toHaveLength(1));
    expect(made()[0]).toMatchObject({ provider: 'modal', accountId: 'acc-modal-profile', name: 'Modal helper', size: { cpus: 4 } });

    const helper = await details('Modal helper');
    expect(openedAt()).toBe('?machine=creation%3Acr-1');
    expect(helper).toHaveTextContent(t('fleet.cloud.canClose'));
    for (const step of fixture.createSteps('cr-1', 'done').slice(0, 3)) FakeEventSource.push(step);
    expect(await within(helper).findByText(t('fleet.cloud.stepHelp.boot'))).toBeInTheDocument();
    await waitFor(() => {
      FakeEventSource.fleetChanged();
      expect(openedAt()).toBe(`?machine=${IDS.office}`);
    }, { interval: 300 });
    expect(await details('Modal helper')).toBeInTheDocument();
  });

  it('says why in one line when it could not begin and the window was closed meanwhile', async () => {
    const sheet = await withModal();
    const answer = hold('POST /api/fleet/machines');
    fireEvent.click(await start(sheet, 'Modal'));
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(sheet).not.toBeInTheDocument());
    answerOnce('POST /api/fleet/machines', { status: 500, body: { problem: { code: 'INTERNAL', message: 'Modal refused the card.', at: new Date().toISOString() } } });
    await act(async () => answer());
    expect(await screen.findByText(`${t('fleet.cloud.defaultName', { provider: 'Modal' })}: Modal refused the card.`)).toBeInTheDocument();
  });

  it('stops saying it goes on once the machine failed', async () => {
    const sheet = await withModal({ empty: true, failCreation: true });
    fireEvent.click(await start(sheet, 'Modal'));
    await waitFor(() => {
      FakeEventSource.fleetChanged();
      expect(screen.getByText('The machine did not answer within 6 minutes.')).toBeInTheDocument();
    }, { interval: 300 });
    expect(screen.queryByText(t('fleet.cloud.canClose'), { exact: false })).toBeNull();
  });

  it('says for each place what it is and whether its account works', async () => {
    const sheet = await showAdd('cloud', {});
    expect(await within(sheet).findByRole('radio', { name: startsWith('Fly.io') })).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cloud.accountReady')));
    expect(within(sheet).getByRole('radio', { name: /^RunPod/ })).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cloud.accountBroken')));
  });

  it('shows the connected accounts in the same window', async () => {
    const sheet = await showAdd('cloud', {});
    const accounts = await within(sheet).findByRole('button', { name: startsWith(t('fleet.accounts.title')) });
    expect(within(sheet).queryByRole('list', { name: t('fleet.accounts.listLabel') })).toBeNull();
    fireEvent.click(accounts);
    expect(within(sheet).getByRole('list', { name: t('fleet.accounts.listLabel') })).toBeInTheDocument();
  });

  it('keeps its data on a network volume when RunPod offers sizes without a GPU only', async () => {
    const sheet = await showAdd('cloud', { runpodLinked: true, runpodCpuOnly: true });
    await pick(sheet, 'RunPod');
    const storage = await within(sheet).findByRole('region', { name: t('fleet.storage.title') });
    expect(within(storage).queryByRole('radiogroup')).toBeNull();
    expect(storage).toHaveTextContent(t('fleet.storage.volumeHelp'));
    fireEvent.click(await start(sheet, 'RunPod'));
    await waitFor(() => expect(made()[0]).toMatchObject({ provider: 'runpod', storage: 'network-volume', size: { cpus: 2, memoryGb: 8, diskGb: 20 } }));
  });

  it('may keep its data on its own disk with a GPU, and each size says its price for the storage chosen', async () => {
    const sheet = await showAdd('cloud', { runpodLinked: true });
    await pick(sheet, 'RunPod');
    const storage = await within(sheet).findByRole('radiogroup', { name: t('fleet.storage.title') });
    const disk = () => within(storage).getByRole('radio', { name: startsWith(t('fleet.storage.disk')) });
    const volume = () => within(storage).getByRole('radio', { name: startsWith(t('fleet.storage.volume')) });
    const sizes = within(sheet).getByRole('radiogroup', { name: t('fleet.cloud.size') });
    const gpu = () => within(sizes).getByRole('radio', { name: startsWith(t('fleet.size.withGpu')) });
    expect(sizes).not.toHaveTextContent('cpu3c');

    fireEvent.click(within(sizes).getAllByRole('radio')[0]);
    expect(disk()).toBeDisabled();
    expect(volume()).toBeChecked();
    expect(disk()).toHaveAccessibleDescription(expect.stringContaining(t('fleet.storage.diskNeedsGpu')));

    fireEvent.click(gpu());
    await waitFor(() => expect(disk()).toBeChecked());
    expect(gpu()).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cost.sleepingPerMonth', { amount: '$2.00' })));
    expect(gpu()).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cost.note.asleepDiskDouble', { gb: 10 })));

    fireEvent.click(volume());
    expect(gpu()).toHaveAccessibleDescription(expect.stringContaining(t('fleet.cost.note.asleepVolume', { gb: 10 })));
    expect(gpu()).not.toHaveAccessibleDescription(expect.stringContaining(t('fleet.cost.note.asleepDiskDouble', { gb: 10 })));
    fireEvent.click(await start(sheet, 'RunPod'));
    await waitFor(() => expect(made()[0]).toMatchObject({ storage: 'network-volume', size: { gpu: 'NVIDIA RTX 2000 Ada Generation' } }));
  });

  it('says what sleeping and staying on mean at the place chosen', async () => {
    const sheet = await showAdd('cloud', { runpodLinked: true });
    await pick(sheet, 'RunPod');
    expect(await within(sheet).findByText(t('fleet.power.help.sleep.runpod'))).toBeInTheDocument();
    expect(within(sheet).getByText(t('fleet.power.help.always.paid'))).toBeInTheDocument();
    await pick(sheet, 'Modal');
    expect(await within(sheet).findByText(t('fleet.power.help.sleep.modal'))).toBeInTheDocument();
    expect(within(sheet).getByText(t('fleet.power.help.always.modal'))).toBeInTheDocument();
  });

  it('keeps the quiet minutes as typed until the field is left', async () => {
    const sheet = await withModal();
    const minutes = within(sheet).getByLabelText(t('fleet.power.idleMinutes'));
    fireEvent.change(minutes, { target: { value: '' } });
    expect(minutes).toHaveValue(null);
    fireEvent.change(minutes, { target: { value: '30' } });
    fireEvent.change(minutes, { target: { value: '' } });
    fireEvent.blur(minutes);
    expect(minutes).toHaveValue(30);
    fireEvent.click(await start(sheet, 'Modal'));
    await waitFor(() => expect(made()[0]).toMatchObject({ power: 'sleep-when-idle', idleMinutes: 30 }));
  });

  it('can take things along, and asks before a key leaves this computer', async () => {
    const sheet = await withModal();
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.cloud.copyTitle') }));
    fireEvent.click(await within(sheet).findByRole('button', { name: `${t('machines.has.models')} (4)` }));
    fireEvent.click(await within(sheet).findByRole('checkbox', { name: /GPT 6\.1/ }));
    const secrets = within(sheet).getByRole('switch', { name: t('fleet.copy.withSecrets') });
    expect(secrets).not.toBeChecked();
    fireEvent.click(secrets);
    fireEvent.click(await start(sheet, 'Modal'));
    expect(await within(sheet).findByText(t('fleet.copy.secretsModels', { list: 'GPT 6.1' }))).toBeInTheDocument();
    expect(made()).toHaveLength(0);
    fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.copy.secretsWithout') }));
    await waitFor(() => expect(made()[0]).toMatchObject({ copy: { items: [{ kind: 'model', id: 'mdl-gpt' }], withSecrets: false } }));
  });

  it('says when the sizes cannot be read, and reads again on request', async () => {
    const sheet = await showAdd('cloud', { failMachinesInfo: true });
    await pick(sheet, 'Modal');
    expect(await within(sheet).findByText(t('fleet.cloud.sizesUnreadable'))).toBeInTheDocument();
    expect(within(sheet).queryByText(t('fleet.cloud.noPrices'))).toBeNull();
    const reads = () => mock.calls.filter((call) => call.method === 'GET' && call.path === '/api/fleet/machines').length;
    const before = reads();
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: t('ui.tryAgain') })); });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });
});
