/**
 * The Fleet accounts list (#1976): a refusal from "Check again" stays only until the account is read again, and a
 * balance older than the last answer says when it was read.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccountsDialog from '@/frontend/components/Fleet/AccountsDialog';
import type { FleetActionRunner } from '@/frontend/components/Fleet/useFleetAction';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { FleetProviderAccountView } from '@/shared/types/fleet';

const refusal = { code: 'PROVIDER_AUTH_REJECTED' as const, message: 'RunPod refused the API key.', at: '2026-12-21T10:00:00.000Z' };
const working: FleetProviderAccountView = {
  accountId: 'acct_1', provider: 'runpod', label: 'RunPod (owner@example.com)', status: 'linked', identity: 'owner@example.com',
  balanceUsd: 4.5, balanceReadAt: '2026-12-21T10:00:00.000Z', checkedAt: '2026-12-21T10:00:00.000Z',
};

function refusingActions(): FleetActionRunner {
  return {
    run: async <T,>() => ({ ok: true, status: 200, data: { account: { ...working, status: 'invalid', problem: refusal } } as T }),
    isPending: () => false,
    anyPending: false,
  };
}

function dialog(accounts: FleetProviderAccountView[], actions: FleetActionRunner) {
  return (
    <I18nProvider>
      <AccountsDialog open accounts={accounts} actions={actions} onClose={() => undefined} onChanged={() => undefined} onNotice={() => undefined} />
    </I18nProvider>
  );
}

it('a refusal from "Check again" goes away once a later read finds the account working', async () => {
  const actions = refusingActions();
  const { rerender } = render(dialog([working], actions));
  fireEvent.click(screen.getByRole('button', { name: 'Check RunPod (owner@example.com) again' }));
  await waitFor(() => expect(screen.getByText('RunPod refused the API key.')).toBeTruthy());

  rerender(dialog([{ ...working, checkedAt: '2026-12-21T10:05:00.000Z', balanceReadAt: '2026-12-21T10:05:00.000Z' }], actions));
  expect(screen.queryByText('RunPod refused the API key.')).toBeNull();
  expect(screen.getByText('Working')).toBeTruthy();
});

it('a balance from an older reading says when it was read', () => {
  render(dialog([{ ...working, checkedAt: '2026-12-21T10:05:00.000Z' }], refusingActions()));
  expect(screen.getByText(/Balance \$4\.50 \(read /)).toBeTruthy();
});
