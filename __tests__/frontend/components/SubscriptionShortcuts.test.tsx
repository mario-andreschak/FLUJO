/**
 * #1740: the subscriptions found on the computer running FLUJO, each one click
 * away, driven by recorded answers of /api/model/subscriptions.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';

import SubscriptionShortcuts from '@/frontend/components/models/SubscriptionShortcuts';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import type { SubscriptionDetectionResponse } from '@/shared/types/model/subscriptions';

const MODEL: Model = { id: 'm1', name: 'gpt-6-luna', displayName: 'Codex (your subscription)', ApiKey: '', provider: 'codex', adapter: 'codex-cli' };
const FOUND: SubscriptionDetectionResponse = {
  subscriptions: [
    { provider: 'codex', found: true, ready: true },
    { provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' },
    { provider: 'antigravity-cli', found: true, ready: false, next: 'not-allowed' },
  ],
  added: [],
};

const originalFetch = global.fetch;
const answer = (body: unknown, ok = true) => Promise.resolve({ ok, status: ok ? 200 : 503, json: async () => body } as Response);

function show(detection: SubscriptionDetectionResponse, suggestion: { ok: boolean; body: unknown } = { ok: true, body: { model: MODEL } }) {
  global.fetch = jest.fn((_url: string, init?: RequestInit) =>
    init?.method === 'POST' ? answer(suggestion.body, suggestion.ok) : answer(detection)) as unknown as typeof fetch;
  const props = { onUseModel: jest.fn(async () => undefined), onOpenSetup: jest.fn(), onModelsAdded: jest.fn() };
  const view = render(<ThemeProvider theme={createTheme()}><I18nProvider><SubscriptionShortcuts {...props} /></I18nProvider></ThemeProvider>);
  return { ...props, ...view };
}

afterEach(() => { global.fetch = originalFetch; });

it('adds a ready Codex subscription with one click', async () => {
  const { onUseModel } = show(FOUND);
  fireEvent.click(await screen.findByRole('button', { name: 'Use my Codex subscription' }));
  await waitFor(() => expect(onUseModel).toHaveBeenCalledWith(MODEL));
  expect(global.fetch).toHaveBeenCalledWith('/api/model/subscriptions', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ provider: 'codex' }),
  }));
});

it('opens the Claude step for its token and offers nothing to a person who may not use a sign-in', async () => {
  const { onOpenSetup } = show(FOUND);
  fireEvent.click(await screen.findByRole('button', { name: 'Use my Claude subscription' }));
  expect(onOpenSetup).toHaveBeenCalledWith('claude-subscription');
  expect(screen.getByText(/FLUJO needs one token from claude setup-token/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Use my Antigravity subscription' })).not.toBeInTheDocument();
  expect(screen.getByText(/only the person it belongs to may use it/)).toBeInTheDocument();
});

it('says so when the model cannot be fetched', async () => {
  const { onUseModel } = show(FOUND, { ok: false, body: { error: 'no model' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Use my Codex subscription' }));
  expect(await screen.findByText(/FLUJO could not connect this subscription/)).toBeInTheDocument();
  expect(onUseModel).not.toHaveBeenCalled();
});

it('shows nothing when nothing was found, and reports models FLUJO added on its own', async () => {
  const { onModelsAdded } = show({
    subscriptions: [{ provider: 'codex', found: false, ready: false }],
    added: ['m1'],
  });
  await waitFor(() => expect(onModelsAdded).toHaveBeenCalledTimes(1));
  expect(screen.queryByText('Found on this computer')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
