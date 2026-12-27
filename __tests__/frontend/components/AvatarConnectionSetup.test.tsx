import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConnectionSetup from '@/frontend/components/AvatarWorld/ConnectionSetup';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, type SupportedLocale } from '@/frontend/i18n/locales';
import type { AvatarConnectionCandidate } from '@/shared/types/avatar';
const saved: AvatarConnectionCandidate = { id: 'saved:model', kind: 'saved-model', modelId: 'model', label: 'My work model', host: 'flujo-server', runtime: 'available', authentication: 'configured', verification: 'untested', nextAction: 'use-and-test', modelChoices: [{ id: 'sonnet', label: 'sonnet', source: 'saved' }] };
function renderSetup(locale: SupportedLocale, props: Partial<Parameters<typeof ConnectionSetup>[0]> = {}) {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  return render(<I18nProvider><ConnectionSetup onClose={jest.fn()} onVerified={jest.fn()} onOther={jest.fn()} {...props} /></I18nProvider>);
}
describe('avatar setup connects through Flujo', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ candidates: [saved] }) }));
    global.fetch = fetchMock;
  });
  it('does not test providers during discovery and leaves a failed test editable', async () => {
    const verified = jest.fn(async () => {}), close = jest.fn();
    renderSetup('es', { onClose: close, onVerified: verified });
    fireEvent.click(await screen.findByRole('button', { name: /My work model/ }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ ready: false, test: { ok: false, diagnosis: 'No tool roundtrip' } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar y comprobar' }));
    await screen.findByRole('alert');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/avatar/work-model');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ modelId: 'model' });
    expect(verified).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Conectar y comprobar' })).toBeEnabled();
  });
  it('waits for the verified backend preference before entering the world', async () => {
    const verified = jest.fn(async () => {}), close = jest.fn();
    renderSetup('pt', { onClose: close, onVerified: verified });
    fireEvent.click(await screen.findByRole('button', { name: /My work model/ }));
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ ready: true, test: { ok: true } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar e verificar' }));
    await waitFor(() => expect(verified).toHaveBeenCalledTimes(1));
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('uses a password field for Claude tokens and keeps them out of the visible guidance', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ candidates: [{ ...saved, id: 'claude-subscription', kind: 'claude-subscription', modelId: undefined, label: 'Claude', authentication: 'needs-connection', nextAction: 'connect-token', modelChoices: [{ id: 'sonnet', label: 'sonnet', source: 'fallback' }] }] }) });
    renderSetup('es');
    fireEvent.click(await screen.findByRole('button', { name: /Claude/ }));
    const token = screen.getByLabelText('Código de acceso de Claude');
    expect(token).toHaveAttribute('type', 'password');
    fireEvent.change(token, { target: { value: 'PRIVATE_OAUTH_TOKEN' } });
    expect(document.body.textContent).not.toContain('PRIVATE_OAUTH_TOKEN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('keeps a corrected connection when someone else saves before its retry', async () => {
    const candidate = { ...saved, id: 'claude-subscription', kind: 'claude-subscription', modelId: undefined,
      label: 'Claude', authentication: 'needs-connection', nextAction: 'connect-token',
      modelChoices: [{ id: 'sonnet', label: 'sonnet', source: 'fallback' }] };
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ candidates: [candidate] }) });
    renderSetup('en');
    fireEvent.click(await screen.findByRole('button', { name: /Claude/ }));
    const value = screen.getByLabelText('Access code for Claude');
    fireEvent.change(screen.getByLabelText('The AI that thinks and works'), { target: { value: 'sonnet' } });
    fireEvent.change(value, { target: { value: 'first-value' } });
    fetchMock
      .mockResolvedValueOnce({ ok: true, headers: new Headers({ 'x-flujo-revision': 'h-created' }), json: async () => ({ id: 'draft-id' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ready: false, test: { ok: false, diagnosis: 'Try again' } }) });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect and verify' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Connect and verify' }));
    await screen.findByRole('alert');

    fireEvent.change(value, { target: { value: 'corrected-value' } });
    fetchMock.mockResolvedValueOnce({
      ok: false, status: 409,
      json: async () => ({ code: 'EDIT_CONFLICT', currentRevision: 'h-theirs', error: 'Anna saved this AI model while you were editing it.' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Connect and verify' }));
    await screen.findByText('Somebody saved a change just now. Look at the newest version, then try again.');
    expect(fetchMock.mock.calls[3][1].headers).toMatchObject({ 'x-flujo-base-revision': 'h-created' });

    fetchMock
      .mockResolvedValueOnce({ ok: true, headers: new Headers({ 'x-flujo-revision': 'h-corrected' }), json: async () => ({ id: 'draft-id' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ready: true, test: { ok: true } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Connect and verify' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6));

    expect(fetchMock.mock.calls[1][0]).toBe('/api/model');
    expect(fetchMock.mock.calls[1][1].method).toBe('POST');
    expect(fetchMock.mock.calls[3][0]).toBe('/api/model/draft-id');
    expect(fetchMock.mock.calls[3][1].method).toBe('PUT');
    expect(fetchMock.mock.calls[4][1].headers).toMatchObject({ 'x-flujo-base-revision': 'h-theirs' });
  });
  it('never preselects an unverified subscription model hint', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ candidates: [{ ...saved, id: 'codex-subscription', kind: 'codex-subscription', modelId: undefined, label: 'Codex', authentication: 'login-detected', modelChoices: [{ id: 'unverified-hint', label: 'unverified-hint', source: 'host-cache', updatedAt: Date.now() }] }] }) });
    renderSetup('en');
    fireEvent.click(await screen.findByRole('button', { name: /Codex/ }));
    expect(screen.getByLabelText('The AI that thinks and works')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Connect and verify' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('The AI that thinks and works'), { target: { value: 'my-model' } });
    expect(screen.getByRole('button', { name: 'Connect and verify' })).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('speaks the app language, including languages the old world copy lacked', async () => {
    renderSetup('de');
    expect(await screen.findByRole('heading', { name: 'Verbinde deine KI' })).toBeInTheDocument();
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('de');
  });
});
