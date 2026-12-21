/**
 * "What it may do here" on a machine's panel (#1894): the saved permissions show at once, before the page has read
 * the fleet again, and a refused save stays on screen.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ScopeEditor from '@/frontend/components/Fleet/ScopeEditor';
import type { FleetActionRunner } from '@/frontend/components/Fleet/useFleetAction';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { IDS, fleetFixture } from '../../../fixtures/fleet/fleetFixture';

const t = (key: TranslationKey, values?: Record<string, string | number>) => translate('en', key, values);

function runner(answer: Awaited<ReturnType<FleetActionRunner['run']>>) {
  const run = jest.fn(async () => answer) as unknown as FleetActionRunner['run'] & jest.Mock;
  return { run, isPending: () => false, anyPending: false } satisfies FleetActionRunner;
}

function show(actions: FleetActionRunner, onSaved = jest.fn()) {
  const machine = fleetFixture().overview.machines.find((entry) => entry.machineId === IDS.home);
  if (!machine) throw new Error('the fixture has no home server');
  render(<I18nProvider><ScopeEditor machine={machine} actions={actions} onSaved={onSaved} /></I18nProvider>);
  return within(screen.getByTestId('fleet-scope-editor'));
}

it('shows the saved permissions at once, without waiting for the page to read the fleet again', async () => {
  const actions = runner({ ok: true, status: 200, data: {} });
  const onSaved = jest.fn();
  const editor = show(actions, onSaved);
  expect(editor.getByText(/Chat/)).toBeInTheDocument();
  fireEvent.click(editor.getByRole('button', { name: t('fleet.scopes.change') }));
  fireEvent.click(editor.getByRole('checkbox', { name: new RegExp(`^${t('fleet.scope.chat')}`) }));
  fireEvent.click(editor.getByRole('button', { name: t('fleet.common.save') }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(t('fleet.scopes.saved', { name: 'Home server' })));
  expect(actions.run).toHaveBeenCalledWith(`${IDS.home}:scopes`, `/api/fleet/links/${IDS.home}`, { method: 'PATCH', body: { scopesGranted: ['read', 'models', 'tools', 'operate'] } });
  expect(editor.getByText([t('fleet.scope.read'), t('fleet.scope.models'), t('fleet.scope.tools'), t('fleet.scope.operate')].join(', '))).toBeInTheDocument();
});

it('keeps a refused save on screen with the choices still open', async () => {
  const actions = runner({ ok: false, status: 400, problem: { code: 'INVALID_REQUEST', message: 'Scopes are a list of: read, chat.', at: new Date().toISOString() } });
  const editor = show(actions);
  fireEvent.click(editor.getByRole('button', { name: t('fleet.scopes.change') }));
  fireEvent.click(editor.getByRole('button', { name: t('fleet.common.save') }));
  expect(await editor.findByText('Scopes are a list of: read, chat.')).toBeInTheDocument();
  expect(editor.getByRole('checkbox', { name: new RegExp(`^${t('fleet.scope.chat')}`) })).toBeChecked();
});
