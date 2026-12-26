/**
 * "Keep up to date there" in a machine's panel (#1892): what is chosen is saved at once, keys only after a question,
 * and what stayed as it is there can be replaced.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import KeepInStep from '@/frontend/components/Fleet/KeepInStep';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate } from '@/frontend/i18n/messages';
import type { FleetMachineView, FleetScope } from '@/shared/types/fleet';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { fixture, installFetch, mock, t } from '../../../fixtures/fleet/fleetPage';
import type { FleetMockOptions } from '../../../fixtures/fleet/fleetRoutes';

const PATH = `/api/fleet/machines/${IDS.laptop}/in-step`;
const name = 'Travel laptop';
const sent = () => mock.calls.filter((call) => call.path === PATH && call.method === 'PATCH').map((call) => call.body);
const toggle = (label: string) => screen.getByRole('switch', { name: label });

const openChoice = async () => fireEvent.click(await screen.findByRole('button', { name: t('machines.inStep.choose') }));

async function show(options: FleetMockOptions = {}, scopesHeld?: FleetScope[]) {
  installFetch(options);
  const laptop = fixture.overview.machines.find((machine) => machine.machineId === IDS.laptop) as FleetMachineView;
  render(<I18nProvider><KeepInStep machine={{ ...laptop, ...(scopesHeld ? { scopesHeld } : {}) }} /></I18nProvider>);
  await waitFor(() => expect(mock.calls.some((call) => call.path === PATH)).toBe(true));
}

it('saves each choice at once and says that everything is up to date', async () => {
  await show();
  await openChoice();
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(toggle('Agents'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(t('fleet.inStep.upToDate')));
  await waitFor(() => expect(toggle('AI models')).toBeEnabled());
  fireEvent.click(toggle('AI models'));
  await waitFor(() => expect(toggle('AI models')).toBeChecked());
  expect(sent()).toEqual([{ kinds: ['flow'] }, { kinds: ['model', 'flow'] }]);
});

it('says that agents with memory stay and how one goes along', async () => {
  await show();
  await openChoice();
  expect(toggle('Agents')).toHaveAccessibleDescription(expect.stringMatching(/Agents with memory stay where they are.*“Copy to it”/));
});

it('sends keys along only after the person said yes', async () => {
  await show({ inStep: { kinds: ['model'] } });
  await openChoice();
  const keys = screen.getByRole('switch', { name: t('fleet.inStep.keys') });
  fireEvent.click(keys);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('fleet.common.cancel') }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sent()).toEqual([]);

  fireEvent.click(keys);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: t('fleet.copy.secretsSend') }));
  await waitFor(() => expect(sent()).toEqual([{ withKeys: true }]));
  await waitFor(() => expect(keys).toBeChecked());
});

it('names what was not replaced there, why, and replaces one or all', async () => {
  const flow = { kind: 'flow' as const, id: 'research' };
  const speech = { kind: 'setting' as const, id: 'speech_settings' };
  const gone = { kind: 'model' as const, id: 'gpt' };
  await show({ inStep: {
    kinds: ['model', 'flow', 'setting'],
    leftAlone: [{ item: flow, name: 'Research', why: 'changed' }, { item: speech, name: 'speech_settings', why: 'different' }, { item: gone, name: 'GPT', why: 'deleted' }],
  } });
  expect(await screen.findByText('Changed on both; not replaced')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(t('fleet.inStep.restUpToDate'));
  expect(screen.getByText('Setting "Voice and speech"')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add again there: AI model "GPT"' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Replace there: Agent "Research"' }));
  await waitFor(() => expect(screen.queryByText('Agent "Research"')).toBeNull());
  await waitFor(() => expect(screen.getByRole('button', { name: t('fleet.inStep.replaceAll') })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: t('fleet.inStep.replaceAll') }));
  await waitFor(() => expect(screen.queryByText(t('fleet.inStep.leftAlone', { name }))).toBeNull());
  expect(sent()).toEqual([{ replace: [flow] }, { replace: [speech, gone] }]);
});

it('says what waits for a machine that is away, and what could not be brought there', async () => {
  await show({ inStep: {
    kinds: ['mcp-server'], waiting: 2, away: true,
    failed: [{ item: { kind: 'mcp-server', id: 'search' }, name: 'search', problem: { code: 'COPY_PARTIAL', message: 'This machine does not have Python.', at: '2026-12-24T00:00:00.000Z' } }],
  } });
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 changes wait until Travel laptop is back'));
  expect(screen.getByText('App "search"')).toBeInTheDocument();
  expect(screen.getByText(/does not have Python/)).toBeInTheDocument();
});

it('gives the reason in the language of the person, with the exact words behind a button', async () => {
  window.localStorage.setItem('flujo.locale', 'de');
  try {
    await show({ inStep: {
      kinds: ['mcp-server'],
      failed: [{ item: { kind: 'mcp-server', id: 'search' }, name: 'search', problem: { code: 'APP_PROGRAM_MISSING', message: 'This machine does not have Python.', at: '2026-12-24T00:00:00.000Z' } }],
    } });
    expect(await screen.findByText('App „search“')).toBeInTheDocument();
    expect(screen.getByText('Dem anderen Rechner fehlt ein Programm, das diese App braucht.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: translate('de', 'ui.details') }));
    expect(screen.getByText(/does not have Python/)).toBeVisible();
  } finally {
    window.localStorage.removeItem('flujo.locale');
  }
});

it('shows what a save came to although the page is refreshed meanwhile', async () => {
  installFetch({ inStep: { kinds: ['model'] } });
  const laptop = fixture.overview.machines.find((machine) => machine.machineId === IDS.laptop) as FleetMachineView;
  const panel = (machine: FleetMachineView) => <I18nProvider><KeepInStep machine={machine} /></I18nProvider>;
  const { rerender } = render(panel(laptop));
  await openChoice();
  const answers = global.fetch;
  let finish = () => {};
  const saved = new Promise<void>((resolve) => { finish = resolve; });
  global.fetch = jest.fn(async (...args: Parameters<typeof fetch>) => {
    if (args[1]?.method !== 'PATCH') return answers(...args);
    await saved;
    return { ok: false, status: 403, text: async () => JSON.stringify({ problem: { code: 'SCOPE_DENIED', message: 'Not allowed there.', at: '2026-12-24T00:00:00.000Z' } }) } as Response;
  }) as typeof fetch;
  fireEvent.click(toggle('Agents'));
  rerender(panel({ ...laptop }));
  finish();
  expect(await screen.findByText('Not allowed there.')).toBeInTheDocument();
});

it('says what to allow there instead of showing switches that cannot work', async () => {
  await show({}, ['read', 'chat']);
  expect(await screen.findByText(t('fleet.inStep.needManage', { name }))).toBeInTheDocument();
  expect(screen.queryByRole('switch')).toBeNull();
});
