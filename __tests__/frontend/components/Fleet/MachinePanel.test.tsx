/**
 * The machine panel's provider actions (#1885, #1894): the page waits as long as FLUJO may work on an action, so a
 * slow update or restart is never reported as timed out while it still runs.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import MachinePanel from '@/frontend/components/Fleet/MachinePanel';
import type { FleetActionRunner } from '@/frontend/components/Fleet/useFleetAction';
import type { FleetRequestInit } from '@/frontend/components/Fleet/api';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate, type Translator } from '@/frontend/i18n/core';
import { fleetActionLimitMs, type FleetMachineAction, type FleetMachineView } from '@/shared/types/fleet';
import { IDS, fleetFixture } from '../../../fixtures/fleet/fleetFixture';

const t: Translator = (key, values) => translate('en', key, values);
const realFetch = global.fetch;

function machineAnswers(resources: object) {
  const nothingInStep = { kinds: [], withKeys: false, working: false, waiting: 0, away: false, leftAlone: [], failed: [] };
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const body = String(input).endsWith('/in-step') ? nothingInStep : resources;
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body } as Response;
  }) as typeof fetch;
}

beforeEach(() => machineAnswers({}));

afterEach(() => {
  global.fetch = realFetch;
});

const NEWER_VERSION = '9.0.0';

function showDockerMachine(run: jest.Mock, change: Partial<FleetMachineView> = {}) {
  const found = fleetFixture().overview.machines.find((value) => value.machineId === IDS.docker);
  if (!found) throw new Error('The fixture has no Docker machine.');
  const machine = { ...found, ...change };
  const actions: FleetActionRunner = { run: run as FleetActionRunner['run'], isPending: () => false, anyPending: false };
  render(
    <ThemeProvider theme={createTheme()}>
      <I18nProvider>
        <MachinePanel machine={machine} actions={actions} onClose={jest.fn()} onChanged={jest.fn()} onNotice={jest.fn()} onRemoved={jest.fn()} onFlyInto={jest.fn()} thisVersion={NEWER_VERSION} />
      </I18nProvider>
    </ThemeProvider>,
  );
  return machine;
}

const pressRestart = () => fireEvent.click(screen.getByRole('button', { name: t('fleet.control.restart') }));
const pressUpdate = () => {
  fireEvent.click(screen.getByRole('button', { name: t('fleet.update.button', { version: NEWER_VERSION }) }));
  fireEvent.click(screen.getByRole('button', { name: t('fleet.update.confirm') }));
};

it('says beside the version of a machine that a newer one is there', () => {
  showDockerMachine(jest.fn(), { flujoVersion: '3.51.0', newerVersion: '3.52.0' });
  expect(screen.getByText('3.51.0 · 3.52.0 is there')).toBeVisible();
});

it('shows a slow answer as a quiet status instead of a red error', async () => {
  showDockerMachine(jest.fn(), { slowDescriptionAt: new Date(Date.now() - 2 * 60_000).toISOString() });
  expect(screen.getByText(/Answers slowly, seen 2 minutes ago/i)).toHaveAttribute('role', 'status');
  expect(screen.getByText('Answers slowly')).toBeInTheDocument();
  expect(screen.queryByText('Online')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  await waitFor(() => expect(screen.getByText(t('fleet.resources.empty'))).toBeInTheDocument());
});

it('says quietly that part of what it shows is still being read', async () => {
  showDockerMachine(jest.fn(), { stillReading: true });
  expect(screen.getByText(t('fleet.panel.stillReading'))).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).toBeNull();
  await waitFor(() => expect(screen.getByText(t('fleet.resources.empty'))).toBeInTheDocument());
});

it('lists the meetings and chats of a machine it may not open, and says how to allow opening them', async () => {
  const { resources } = fleetFixture();
  resources.older = { chats: 1_800, meetings: 0 };
  machineAnswers(resources);
  const { controls } = fleetFixture().overview.machines[0];
  showDockerMachine(jest.fn(), { controls: { ...controls, open: { available: false, reason: 'no-impersonate', why: 'Not allowed.' } } });
  fireEvent.click(await screen.findByRole('tab', { name: 'Meetings (1)' }));
  expect(screen.getByText('Weekly planning')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Weekly planning/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: new RegExp(t('meetings.new')) })).not.toBeInTheDocument();
  expect(screen.getByText(t('fleet.control.why.noImpersonate'), { selector: 'p' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: /^Chats/ }));
  expect(screen.getByText(t('fleet.resources.older', { count: '1,800' }))).toBeInTheDocument();
  expect(screen.getByText(t('fleet.control.why.noImpersonate'), { selector: 'p' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: /^AI models/ }));
  expect(screen.queryByText(t('fleet.control.why.noImpersonate'), { selector: 'p' })).not.toBeInTheDocument();
});

it.each([
  ['update', pressUpdate],
  ['restart', pressRestart],
] as const)('waits for %s as long as FLUJO may work on it', async (action: FleetMachineAction['action'], press: () => void) => {
  const run = jest.fn(async () => ({ ok: true, status: 200, data: { machineId: IDS.docker, state: 'online' } }));
  const machine = showDockerMachine(run);
  press();
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  const [, url, init] = run.mock.calls[0] as unknown as [string, string, FleetRequestInit];
  expect(url).toBe(`/api/fleet/machines/${encodeURIComponent(machine.machineId)}/actions`);
  expect(init).toMatchObject({ method: 'POST', body: { action } });
  expect(init.timeoutMs).toBeGreaterThan(fleetActionLimitMs(action));
});

it.each([
  ['older-version', 'fleet.address.olderVersion'],
  ['its-address', 'fleet.address.noEncryptedAddress'],
  ['our-address', 'fleet.address.reachesUsPlain'],
] as const)('says that the home network is not encrypted and why: %s', async (homeNetworkNotEncrypted, key) => {
  const route = { address: 'http://192.168.1.20:4210', kind: 'network', state: 'verified' } as const;
  const machine = showDockerMachine(jest.fn(), { homeNetworkNotEncrypted, routes: [route] });
  expect(screen.getByText(t(key, { name: machine.name }))).toBeInTheDocument();
  expect(screen.getByText(/Home network · not encrypted/i)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByText(t('fleet.resources.empty'))).toBeInTheDocument());
});

it('names an encrypted home-network address as encrypted, without a notice', async () => {
  showDockerMachine(jest.fn(), { routes: [{ address: 'https://192.168.1.20:4210', kind: 'network', state: 'verified' }] });
  expect(screen.getByText(/Home network · encrypted/i)).toBeInTheDocument();
  expect(screen.queryByText(/not encrypted/i)).toBeNull();
  await waitFor(() => expect(screen.getByText(t('fleet.resources.empty'))).toBeInTheDocument());
});
