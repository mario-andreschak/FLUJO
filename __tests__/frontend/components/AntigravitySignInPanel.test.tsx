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
  error: refused('sign_in_required', 'Antigravity is not signed in to Google on this computer. Sign in under AI models.', 401),
};

function show(status: AntigravityAccountStatus, wrap: (panel: React.ReactElement) => React.ReactElement = panel => panel) {
  const onChanged = jest.fn();
  const view = render(<ThemeProvider theme={createTheme()}>{wrap(<AntigravitySignInPanel status={status} onChanged={onChanged} />)}</ThemeProvider>);
  return { onChanged, ...view };
}

beforeEach(() => {
  jest.mocked(modelService.startAntigravitySignIn).mockReset()
    .mockImplementation(async () => ({ state: 'link', attemptId: ATTEMPT, url: CODE_LINK, mode: 'code', expiresInMs: 5 * 60_000 }));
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
  expect(screen.getByText(/If a Google sign-in page opened by itself in a browser on the computer running FLUJO, close it/)).toBeInTheDocument();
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
  jest.mocked(modelService.startAntigravitySignIn).mockResolvedValue({ state: 'link', attemptId: ATTEMPT, url: LOOPBACK_LINK, mode: 'loopback', expiresInMs: 60_000 });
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

/** Starts a sign-in whose link has 30 seconds left, and lets them run out. */
async function letLinkExpire() {
  jest.useFakeTimers();
  jest.mocked(modelService.startAntigravitySignIn).mockImplementationOnce(async () => ({ state: 'link', attemptId: ATTEMPT, url: CODE_LINK, mode: 'code', expiresInMs: 30_000 }));
  const shown = show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect(await screen.findByRole('link', { name: 'Open Google sign-in' })).toBeInTheDocument();
  expect(screen.getByText(/^This sign-in link expires in 0:[23]\d\.$/)).toBeInTheDocument();
  await act(async () => { jest.advanceTimersByTime(30_000); });
  return shown;
}

it('counts the link down from the server\'s time left, whatever this browser\'s clock says', async () => {
  jest.useFakeTimers({ now: new Date('2001-01-01T00:00:00Z') });
  show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect(await screen.findByText('This sign-in link expires in 5:00.')).toBeInTheDocument();
  await act(async () => { jest.advanceTimersByTime(61_000); });
  expect(screen.getByText('This sign-in link expires in 3:59.')).toBeInTheDocument();
});

it('drops a link that ran out, says so once and ends the attempt', async () => {
  await letLinkExpire();
  expect(screen.getByText('The sign-in took too long. Start sign-in again.')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Open Google sign-in' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
  expect(modelService.cancelAntigravitySignIn).toHaveBeenCalledWith(ATTEMPT);
});

it('shows the real reason when a new sign-in after an expired link is refused', async () => {
  await letLinkExpire();
  jest.mocked(modelService.startAntigravitySignIn).mockRejectedValueOnce(refused('antigravity_sign_in_one_person', 'Only the first admin may use it.'));
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect(await screen.findByText(/only the first admin may use this computer's Google sign-in for Antigravity/)).toBeInTheDocument();
  expect(screen.queryByText('The sign-in took too long. Start sign-in again.')).not.toBeInTheDocument();
});

it('shows no expiry next to "Signed in" when agy was already signed in on the new try', async () => {
  const { rerender } = await letLinkExpire();
  jest.mocked(modelService.startAntigravitySignIn).mockResolvedValueOnce({ state: 'signed_in' });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  await act(async () => { await Promise.resolve(); });
  rerender(<ThemeProvider theme={createTheme()}><AntigravitySignInPanel status={{ kind: 'signed_in' }} onChanged={jest.fn()} /></ThemeProvider>);
  expect(screen.getByText('Signed in to Google through Antigravity on this computer.')).toBeInTheDocument();
  expect(screen.queryByText('The sign-in took too long. Start sign-in again.')).not.toBeInTheDocument();
});

it('lets a finish that is under way decide, even when the link runs out meanwhile', async () => {
  jest.useFakeTimers();
  jest.mocked(modelService.startAntigravitySignIn).mockImplementationOnce(async () => ({ state: 'link', attemptId: ATTEMPT, url: CODE_LINK, mode: 'code', expiresInMs: 5_000 }));
  let settle: (value: { state: 'signed_in' }) => void = () => undefined;
  jest.mocked(modelService.finishAntigravitySignIn).mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  const { onChanged } = show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  await screen.findByRole('link', { name: 'Open Google sign-in' });
  fireEvent.change(screen.getByLabelText('Code from the Antigravity page'), { target: { value: '4/0Abc' } });
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
  await act(async () => { jest.advanceTimersByTime(10_000); });
  expect(screen.queryByText('The sign-in took too long. Start sign-in again.')).not.toBeInTheDocument();
  await act(async () => { settle({ state: 'signed_in' }); });
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('The sign-in took too long. Start sign-in again.')).not.toBeInTheDocument();
  expect(modelService.cancelAntigravitySignIn).not.toHaveBeenCalled();
});

it('signs out only after the person confirms, and says what that also signs out', async () => {
  const { onChanged } = show({ kind: 'signed_in' });
  expect(screen.getByText('Signed in to Google through Antigravity on this computer.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByText(/your own agy in a terminal is signed out too/)).toBeInTheDocument();
  expect(screen.getByText('Antigravity chats and agents that are still running on this sign-in are stopped first, within 2 minutes.')).toBeInTheDocument();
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
  expect(await screen.findByText('This Antigravity CLI does not offer what FLUJO needs. Update the CLI and FLUJO.')).toBeInTheDocument();
  expect(screen.getByText('Signed in to Google through Antigravity on this computer.')).toBeInTheDocument();
  expect(onChanged).not.toHaveBeenCalled();
});

it('shows the one-person rule without any button (PR 1)', () => {
  show({ kind: 'failed', error: refused('antigravity_sign_in_one_person', 'Only the first admin may use the computer\'s Antigravity sign-in.') });
  expect(screen.getByText(/only the first admin may use this computer's Google sign-in for Antigravity/)).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByText(/opened by itself in a browser/)).not.toBeInTheDocument();
});

it('points a suspended account to Google\'s appeal and to Test model, and offers only Sign out (PR 1)', async () => {
  const appeal = 'https://forms.gle/AbCdEfGh12';
  const { onChanged } = show({ kind: 'failed', error: refused('antigravity_sign_in_suspended', `Google has suspended Antigravity. To appeal, use ${appeal} while signed in.`) });
  expect(screen.getByText(/Google has suspended Antigravity for the Google account signed in on this computer/)).toBeInTheDocument();
  expect(screen.getByText(/choose Test model on the model to use the sign-in again/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: appeal })).toHaveAttribute('href', appeal);
  expect(screen.queryByRole('button', { name: 'Sign in with Google' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of Google' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(modelService.signOutAntigravity).toHaveBeenCalledTimes(1);
});

it.each([
  ['an outdated agy', refused('agy_outdated', 'Antigravity CLI 1.4.8 is too old for FLUJO. Run "agy update".', 503), 'The Antigravity CLI on this computer is too old for FLUJO. Run "agy update" to get 1.5.22 or newer in the 1.x series, then try again.'],
  ['an agy that would not start', refused('agy_start_failed', 'The official Antigravity CLI could not start.', 503), 'The official Antigravity CLI could not start. Repair its installation, then try again.'],
  ['missing host access', refused('HOST_ACCESS_REQUIRED', 'This AI runs as a command-line program on the server computer.'), 'With several people on this FLUJO, only admins and people an admin trusted with host access may start the Antigravity CLI on the computer running FLUJO. Ask an admin.'],
  ['an unknown failure', new Error('Unable to connect to the server.'), 'Could not load Antigravity models. Check the CLI installation and your API key or account sign-in, then retry. Saved model names are kept.'],
])('shows %s in FLUJO\'s words without offering a sign-in', (_case, error, text) => {
  show({ kind: 'failed', error });
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Sign in with Google' })).not.toBeInTheDocument();
});

it('links Google\'s install page when agy could not be installed', () => {
  show({ kind: 'failed', error: refused('agy_missing', 'Could not install the official Antigravity CLI.', 503) });
  expect(screen.getByRole('link', { name: 'https://antigravity.google/cli' })).toHaveAttribute('target', '_blank');
});

it.each([
  ['requires a plan', 'subscription_required', /Google requires an eligible Antigravity plan for this account\. See/],
  ['asks for a verification', 'verification_required', /Google asks to verify this account or its eligibility/],
])('offers signing in again and signing out to switch accounts when Google %s', async (_case, code, text) => {
  const { onChanged } = show({ kind: 'failed', error: refused(code, 'Google refused this account.', 502) });
  expect(screen.getByText(text)).toBeInTheDocument();
  if (code === 'subscription_required') {
    expect(screen.getByRole('link', { name: 'https://antigravity.google/docs/plans/' })).toHaveAttribute('rel', 'noopener noreferrer');
  }
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByText(/your own agy in a terminal is signed out too/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of Google' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

it('says that running chats stop first while it signs in', async () => {
  let reply: (value: { state: 'signed_in' }) => void = () => undefined;
  jest.mocked(modelService.startAntigravitySignIn).mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  show(NOT_SIGNED_IN);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect(await screen.findByText('Starting Google sign-in…')).toBeInTheDocument();
  expect(screen.getByText('Antigravity chats and agents that are still running on this sign-in are stopped first, within 2 minutes.')).toBeInTheDocument();
  await act(async () => { reply({ state: 'signed_in' }); });
});

it('speaks the person\'s language', async () => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  show(NOT_SIGNED_IN, panel => <I18nProvider>{panel}</I18nProvider>);
  expect(await screen.findByText('Antigravity ist auf diesem Computer nicht bei Google angemeldet.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Mit Google anmelden' })).toBeInTheDocument();
});

it('tells agy problems in the person\'s language too', async () => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  show({ kind: 'failed', error: refused('agy_outdated', 'Antigravity CLI 1.4.8 is too old for FLUJO.', 503) }, panel => <I18nProvider>{panel}</I18nProvider>);
  expect(await screen.findByText(/Die Antigravity CLI auf diesem Computer ist zu alt für FLUJO\. Führe "agy update" aus, um 1\.5\.22/)).toBeInTheDocument();
});
