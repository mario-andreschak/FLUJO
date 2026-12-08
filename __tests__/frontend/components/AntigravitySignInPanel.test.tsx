/**
 * The panel that signs Antigravity on the computer running FLUJO in to Google
 * and out again (#1478), driven by recorded answers of the sign-in routes.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';

jest.mock('@/frontend/services/model', () => ({
  modelService: {
    startAntigravitySignIn: jest.fn(),
    finishAntigravitySignIn: jest.fn(),
    cancelAntigravitySignIn: jest.fn(),
    signOutAntigravity: jest.fn(),
  },
}));

import AntigravitySignInPanel, { type AntigravityAccountStatus } from '@/frontend/components/models/AntigravitySignInPanel';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import { modelService } from '@/frontend/services/model';

const ATTEMPT = '3f0b8c1e-7d2a-4c55-9b61-0d6a4e8f2c17';
const CODE_LINK = 'https://accounts.google.com/o/oauth2/auth?client_id=c&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=s';
const LOOPBACK_LINK = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=c&redirect_uri=http%3A%2F%2F127.0.0.1%3A8085%2F&response_type=code&state=s';

/** A failed request as the frontend model service throws it: FLUJO's text, and the server's answer in `data`. */
function refused(code: string, message: string, status = 403): Error {
  return Object.assign(new Error(message), { status, data: { error: message, code } });
}

const NOT_SIGNED_IN: AntigravityAccountStatus = {
  kind: 'failed',
  error: refused('sign_in_required', 'Antigravity is not signed in to Google on this computer. Sign in under AI Setup.', 401),
};

function show(status: AntigravityAccountStatus, wrap: (panel: React.ReactElement) => React.ReactElement = panel => panel) {
  const onChanged = jest.fn();
  const view = render(<ThemeProvider theme={createTheme()}>{wrap(<AntigravitySignInPanel status={status} onChanged={onChanged} />)}</ThemeProvider>);
  return { onChanged, ...view };
}

beforeEach(() => {
  jest.mocked(modelService.startAntigravitySignIn).mockReset()
    .mockImplementation(async () => ({ state: 'link', attemptId: ATTEMPT, url: CODE_LINK, mode: 'code', expiresAt: Date.now() + 5 * 60_000 }));
  jest.mocked(modelService.finishAntigravitySignIn).mockReset().mockResolvedValue({ state: 'signed_in' });
  jest.mocked(modelService.cancelAntigravitySignIn).mockReset().mockResolvedValue({ state: 'cancelled' });
  jest.mocked(modelService.signOutAntigravity).mockReset().mockResolvedValue({ state: 'signed_out' });
});

afterEach(() => {
  jest.useRealTimers();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

it('says it is checking while the model list loads, with nothing to click', () => {
  show({ kind: 'loading' });
  expect(screen.getByText('Checking the Google sign-in of Antigravity on this computer…')).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('signs in with Google\'s link and the pasted code, then reloads the models', async () => {
  const { onChanged } = show(NOT_SIGNED_IN);
  expect(screen.getByText('Antigravity is not signed in to Google on this computer.')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  const link = await screen.findByRole('link', { name: 'Open Google sign-in' });
  expect(link).toHaveAttribute('href', CODE_LINK);
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(screen.getByText(/copy the code the Antigravity page shows and paste it here/)).toBeInTheDocument();
  expect(screen.getByText('If a browser window opened on this computer and you finished there, choose Finish sign-in without a code.')).toBeInTheDocument();
  expect(await screen.findByText('This sign-in link expires in 5:00.')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Code from the Antigravity page'), { target: { value: '  4/0Abc  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(modelService.finishAntigravitySignIn).toHaveBeenCalledWith(ATTEMPT, '4/0Abc');
  expect(screen.queryByRole('link', { name: 'Open Google sign-in' })).not.toBeInTheDocument();
});

it('asks for a browser on the computer running FLUJO for a loopback link, and finishes without a code', async () => {
  jest.mocked(modelService.startAntigravitySignIn).mockResolvedValue({ state: 'link', attemptId: ATTEMPT, url: LOOPBACK_LINK, mode: 'loopback', expiresAt: Date.now() + 60_000 });
  const { onChanged } = show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect(await screen.findByText(/in a browser on the computer running FLUJO and sign in there/)).toBeInTheDocument();
  expect(screen.queryByLabelText('Code from the Antigravity page')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(modelService.finishAntigravitySignIn).toHaveBeenCalledWith(ATTEMPT, undefined);
});

it('keeps the link after a mistyped code, and starts over after Google refused', async () => {
  show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  await screen.findByRole('link', { name: 'Open Google sign-in' });

  jest.mocked(modelService.finishAntigravitySignIn).mockRejectedValueOnce(refused('sign_in_code_invalid', 'Paste the code.', 400));
  fireEvent.change(screen.getByLabelText('Code from the Antigravity page'), { target: { value: 'oops' } });
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
  expect(await screen.findByText('Paste the code from the Antigravity page, or the full address of that page.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open Google sign-in' })).toBeInTheDocument();

  jest.mocked(modelService.finishAntigravitySignIn).mockRejectedValueOnce(refused('sign_in_not_approved', 'Google sign-in was not approved.', 502));
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
  expect(await screen.findByText('Google sign-in was not approved. Start sign-in again.')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Open Google sign-in' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
});

it('cancels the attempt', async () => {
  show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  await screen.findByRole('link', { name: 'Open Google sign-in' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(modelService.cancelAntigravitySignIn).toHaveBeenCalledWith(ATTEMPT));
  expect(screen.queryByRole('link', { name: 'Open Google sign-in' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
});

it('cancels a shown attempt when the panel closes', async () => {
  const { unmount } = show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  await screen.findByRole('link', { name: 'Open Google sign-in' });
  unmount();
  expect(modelService.cancelAntigravitySignIn).toHaveBeenCalledWith(ATTEMPT);
});

it('reloads the models at once when agy was already signed in', async () => {
  jest.mocked(modelService.startAntigravitySignIn).mockResolvedValue({ state: 'signed_in' });
  const { onChanged } = show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

it('shows when the link expired, without asking the server', async () => {
  jest.useFakeTimers();
  jest.mocked(modelService.startAntigravitySignIn).mockImplementation(async () => ({ state: 'link', attemptId: ATTEMPT, url: CODE_LINK, mode: 'code', expiresAt: Date.now() + 30_000 }));
  show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect(await screen.findByRole('link', { name: 'Open Google sign-in' })).toBeInTheDocument();
  expect(screen.getByText(/^This sign-in link expires in 0:[23]\d\.$/)).toBeInTheDocument();
  await act(async () => { jest.advanceTimersByTime(30_000); });
  expect(screen.getByText('The sign-in took too long. Start sign-in again.')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Open Google sign-in' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
  expect(modelService.cancelAntigravitySignIn).not.toHaveBeenCalled();
});

it('signs out only after the person confirms, and says what that also signs out', async () => {
  const { onChanged } = show({ kind: 'signed_in' });
  expect(screen.getByText('Signed in to Google through Antigravity on this computer.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByText(/your own agy in a terminal is signed out too/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
  expect(modelService.signOutAntigravity).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of Google' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(modelService.signOutAntigravity).toHaveBeenCalledTimes(1);
});

it('shows a failed sign-out in FLUJO\'s words and stays signed in', async () => {
  jest.mocked(modelService.signOutAntigravity).mockRejectedValue(refused('agy_incompatible', 'This Antigravity CLI does not support the required FLUJO integration.', 503));
  const { onChanged } = show({ kind: 'signed_in' });
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of Google' }));
  expect(await screen.findByText('This Antigravity CLI does not support the required FLUJO integration.')).toBeInTheDocument();
  expect(screen.getByText('Signed in to Google through Antigravity on this computer.')).toBeInTheDocument();
  expect(onChanged).not.toHaveBeenCalled();
});

it('shows the one-person rule without any button (PR 1)', () => {
  show({ kind: 'failed', error: refused('antigravity_sign_in_one_person', 'Only the first admin may use the computer\'s Antigravity sign-in.') });
  expect(screen.getByText('Only the first admin may use the computer\'s Antigravity sign-in.')).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('offers signing in again while Google\'s suspension stops runs (PR 1)', () => {
  show({ kind: 'failed', error: refused('antigravity_sign_in_suspended', 'Google has suspended Antigravity for this account.') });
  expect(screen.getByText('Google has suspended Antigravity for this account.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
});

it.each([
  ['an outdated agy', refused('agy_outdated', 'Antigravity CLI 1.4.8 is too old for FLUJO. Run "agy update".', 503), 'Antigravity CLI 1.4.8 is too old for FLUJO. Run "agy update".'],
  ['an unknown failure', new Error('Unable to connect to the server.'), 'Could not load Antigravity models. Check the CLI installation and your API key or account sign-in, then retry. Saved model names are kept.'],
])('shows %s without offering a sign-in', (_case, error, text) => {
  show({ kind: 'failed', error });
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Sign in with Google' })).not.toBeInTheDocument();
});

it('offers a new plan or account when Google requires a plan', () => {
  show({ kind: 'failed', error: refused('subscription_required', 'Google requires an eligible Antigravity plan for this account.', 502) });
  expect(screen.getByText(/Google requires an eligible Antigravity plan for this account\. See https:\/\/antigravity\.google\/docs\/plans\//)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
});

it('speaks the person\'s language', async () => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  show(NOT_SIGNED_IN, panel => <I18nProvider>{panel}</I18nProvider>);
  expect(await screen.findByText('Antigravity ist auf diesem Computer nicht bei Google angemeldet.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Mit Google anmelden' })).toBeInTheDocument();
});
