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
import type { TranslationKey } from '@/frontend/i18n/messages';
import { fleetActionLimitMs, type FleetMachineAction } from '@/shared/types/fleet';
import { IDS, fleetFixture } from '../../../fixtures/fleet/fleetFixture';

const t: Translator = (key, values) => translate('en', key, values);
const realFetch = global.fetch;

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }) as Response) as typeof fetch;
});

afterEach(() => {
  global.fetch = realFetch;
});

function showDockerMachine(run: jest.Mock) {
  const machine = fleetFixture().overview.machines.find((value) => value.machineId === IDS.docker);
  if (!machine) throw new Error('The fixture has no Docker machine.');
  const actions: FleetActionRunner = { run: run as FleetActionRunner['run'], isPending: () => false, anyPending: false };
  render(
    <ThemeProvider theme={createTheme()}>
      <I18nProvider>
        <MachinePanel machine={machine} actions={actions} onClose={jest.fn()} onChanged={jest.fn()} onNotice={jest.fn()} onRemoved={jest.fn()} onFlyInto={jest.fn()} />
      </I18nProvider>
    </ThemeProvider>,
  );
  return machine;
}

it.each([
  ['update', 'fleet.control.update'],
  ['restart', 'fleet.control.restart'],
] as const)('waits for %s as long as FLUJO may work on it', async (action: FleetMachineAction['action'], label: TranslationKey) => {
  const run = jest.fn(async () => ({ ok: true, status: 200, data: { machineId: IDS.docker, state: 'online' } }));
  const machine = showDockerMachine(run);
  fireEvent.click(screen.getByRole('button', { name: t(label) }));
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  const [, url, init] = run.mock.calls[0] as unknown as [string, string, FleetRequestInit];
  expect(url).toBe(`/api/fleet/machines/${encodeURIComponent(machine.machineId)}/actions`);
  expect(init).toMatchObject({ method: 'POST', body: { action } });
  expect(init.timeoutMs).toBeGreaterThan(fleetActionLimitMs(action));
});
