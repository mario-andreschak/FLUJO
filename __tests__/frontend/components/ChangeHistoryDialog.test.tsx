import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ChangeHistoryDialog from '@/frontend/components/shared/sharedEditing/ChangeHistoryDialog';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate } from '@/frontend/i18n/core';
import { catalogs } from '@/frontend/i18n/messages';
import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';

const mockRestore = jest.fn();
jest.mock('@/frontend/services/sharedItems', () => ({
  getEditBase: () => null,
  loadHistory: async (_kind: string, _id: string, before?: number) => before === 4 ? {
    enabled: true,
    entries: [{ entryId: 'e0', at: Date.UTC(2025, 1, 1), action: 'created', actor: { userId: 'u3', name: 'Clara' }, revision: 'r0' }],
  } : ({
    enabled: true,
    older: 4,
    entries: [
      { entryId: 'e2', at: Date.UTC(2026, 11, 8, 10), action: 'saved', actor: { userId: 'u2', name: 'Anna' }, revision: 'r2' },
      { entryId: 'e1', at: Date.UTC(2026, 11, 7, 9), action: 'created', actor: { userId: 'u1', name: 'Ben' }, revision: 'r1' },
    ],
  }),
  loadHistoryEntry: async () => ({
    entry: { entryId: 'e1', at: Date.UTC(2026, 11, 7, 9), action: 'created', actor: { userId: 'u1', name: 'Ben' }, revision: 'r1', snapshot: { name: 'Mail' } },
  }),
  restoreHistoryEntry: () => mockRestore(),
}));

const englishDialogWords = Object.entries(catalogs.en)
  .filter(([key]) => key.startsWith('changeHistory.') || key === 'common.close')
  .map(([, text]) => text.replace(/\{\w+\}/g, '').replace(/[()]/g, '').trim())
  .filter(text => text.length > 3);

describe('who changed what', () => {
  beforeEach(() => {
    localStorage.clear();
    mockRestore.mockResolvedValue({ ok: true, item: { name: 'Mail' } });
  });

  it('shows the changes before the newest ones on request', async () => {
    render(<I18nProvider><ChangeHistoryDialog open kind="model" itemId="item-1" onClose={() => {}} /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Show older changes' }));
    expect(await screen.findByText(/Clara/)).toBeInTheDocument();
    expect(screen.getByText(/Anna/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show older changes' })).not.toBeInTheDocument();
  });

  it('says that the key has to be entered again when the older version uses another address', async () => {
    mockRestore.mockResolvedValue({ ok: true, item: { name: 'Mail' }, keyNeeded: 'api.openai.com' });
    render(<I18nProvider><ChangeHistoryDialog open kind="model" itemId="item-1" onClose={() => {}} /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore this version' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/newest version again\. The saved key belongs to api\.openai\.com\. Enter the key to use here\.$/);
  });

  it('explains in the reader\'s language that an app\'s older version needs host access', async () => {
    localStorage.setItem('flujo.locale', 'de');
    mockRestore.mockResolvedValue({ ok: false, error: 'English server text', conflict: null, hostAccessRequired: true });
    render(<I18nProvider><ChangeHistoryDialog open kind="mcp-server" itemId="files" onClose={() => {}} /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: translate('de', 'changeHistory.restore') }));
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('de', 'mcp.server.hostAccessNeeded', { name: 'files' }));
  });

  it.each(SUPPORTED_LOCALES.filter(({ code }) => code !== 'en').map(({ code }) => code))(
    'speaks %s from the title to the restore message, for every kind of item',
    async locale => {
      localStorage.setItem('flujo.locale', locale);
      for (const [kind, title] of [['flow', 'changeHistory.title.flow'], ['model', 'changeHistory.title.model'], ['mcp-server', 'changeHistory.title.mcpServer']] as const) {
        const { unmount } = render(<I18nProvider><ChangeHistoryDialog open kind={kind} itemId="item-1" onClose={() => {}} /></I18nProvider>);
        const dialog = await screen.findByRole('dialog', { name: translate(locale, title) });
        const list = await within(dialog).findByRole('list', { name: translate(locale, 'changeHistory.listLabel') });
        expect(list).toHaveTextContent(translate(locale, 'changeHistory.newest', { action: translate(locale, 'changeHistory.action.saved') }));
        fireEvent.click(within(dialog).getAllByRole('button', { name: translate(locale, 'changeHistory.view') })[1]);
        await within(dialog).findByRole('heading', { level: 3 });
        fireEvent.click(within(dialog).getByRole('button', { name: translate(locale, 'changeHistory.restore') }));
        await within(dialog).findByRole('status');
        within(dialog).getByRole('button', { name: translate(locale, 'common.close') });
        for (const english of englishDialogWords) expect(dialog.textContent).not.toContain(english);
        unmount();
      }
    },
  );
});
