/** @jest-environment jsdom */
/**
 * Under an answer of a Fleet model (#1954): a button that opens the conversation on the machine that ran it, and
 * once per chat, in plain words, why it answered without that machine's tools.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@mui/material/styles';
import ChatMessages from '@/frontend/components/Chat/ChatMessages';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { openMachine } from '@/frontend/components/Fleet/openMachine';
import { FLEET_CALLER_TOOLS_SINCE, shortenedResultNote, type FleetResultText } from '@/shared/fleetModels';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate } from '@/frontend/i18n/core';
import { LOCALE_STORAGE_KEY, SUPPORTED_LOCALES, type SupportedLocale } from '@/frontend/i18n/locales';

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Fleet/openMachine', () => ({
  ...jest.requireActual('@/frontend/components/Fleet/openMachine'),
  openMachine: jest.fn(async () => null),
  reserveWindow: () => null,
}));

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';

function renderChat(messages: FlujoChatMessage[]) {
  return render(
    <ThemeProvider theme={createAppTheme('light')}>
      <ChatMessages messages={messages} conversationId="here" onToggleDisabled={() => undefined} onSplitConversation={() => undefined} />
    </ThemeProvider>,
  );
}

const older = `Fly.io 1 needs FLUJO ${FLEET_CALLER_TOOLS_SINCE} or newer for tools, so this model answered without them. Update Fly.io 1 on the Fleet page.`;

it('says once per chat that an older machine answered without its tools', () => {
  renderChat([
    { id: 'u1', timestamp: 1, role: 'user', content: 'What is in marker.txt?' },
    { id: 'a1', timestamp: 2, role: 'assistant', content: 'I cannot read files.', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', notice: 'older-machine' } },
    { id: 'u2', timestamp: 3, role: 'user', content: 'Try again.' },
    { id: 'a2', timestamp: 4, role: 'assistant', content: 'Still cannot.', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', notice: 'older-machine' } },
  ]);
  expect(screen.getAllByText(older)).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Open on/ })).not.toBeInTheDocument();
});

it('opens the conversation on the machine that ran the answer', () => {
  renderChat([
    { id: 'a1', timestamp: 2, role: 'assistant', content: 'It says MARKER.', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'b-conversation' } },
  ]);
  expect(screen.queryByRole('note')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open on Fly.io 1' }));
  expect(openMachine).toHaveBeenCalledWith(expect.anything(), expect.any(String), MACHINE, null, expect.any(Function), expect.stringContaining('b-conversation'));
});

it('opens the machine from a second opinion that was added to the chat', () => {
  renderChat([
    { id: 'a1', timestamp: 2, role: 'user', content: 'I disagree.', agentMessage: { senderConversationId: 'x', senderName: 'Fast', kind: 'message' }, fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'b-guest' } } as FlujoChatMessage,
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Open on Fly.io 1' }));
  expect(openMachine).toHaveBeenLastCalledWith(expect.anything(), expect.any(String), MACHINE, null, expect.any(Function), expect.stringContaining('b-guest'));
});

it('says how a run on the other machine ended when it did not finish there, under each answer', () => {
  renderChat([
    { id: 'a1', timestamp: 1, role: 'assistant', content: 'Half.', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'b-1', notice: 'stopped' } },
    { id: 'a2', timestamp: 2, role: 'assistant', content: '', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'b-2', notice: 'paused' } },
    { id: 'a3', timestamp: 3, role: 'assistant', content: 'Part', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'b-3', notice: 'cut-off' } },
    { id: 'a4', timestamp: 4, role: 'assistant', content: 'More', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'b-4', notice: 'cut-off' } },
  ]);
  expect(screen.getByText('Fly.io 1 stopped this run before it finished. Open the chat there to see what it did.')).toBeInTheDocument();
  expect(screen.getByText('The run on Fly.io 1 is paused. Open the chat there to go on.')).toBeInTheDocument();
  expect(screen.getAllByText('The connection to Fly.io 1 ended before its run finished. Open the chat there to see how it went.')).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Open on Fly.io 1' })).toHaveLength(4);
});

it('names where each tool step of the other machine ran in the opened step, and offers no Tool Tester for it', () => {
  renderChat([
    { id: 'u1', timestamp: 1, role: 'user', content: 'What is in marker.txt?' },
    {
      id: 's1', timestamp: 2, role: 'assistant', content: '',
      tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_text_file', arguments: '{"path":"marker.txt"}' } }],
      mcpToolCalls: { r1: { serverName: 'filesystem · Fly.io 1', toolName: 'read_text_file', machine: 'Fly.io 1' } },
    },
    { id: 't1', timestamp: 3, role: 'tool', tool_call_id: 'r1', content: 'MARKER' },
    { id: 'a1', timestamp: 4, role: 'assistant', content: 'It says MARKER.', fleetRun: { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'b-1' } },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Show call and result' }));
  expect(screen.getByLabelText('Where this tool ran: filesystem · Fly.io 1')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Run in Tool Tester' })).not.toBeInTheDocument();
});

it('still offers the Tool Tester for a step of this machine\'s own tool server, and names it', () => {
  renderChat([
    {
      id: 's1', timestamp: 2, role: 'assistant', content: '',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_text_file', arguments: '{}' } }],
      mcpToolCalls: { c1: { serverName: 'filesystem', toolName: 'read_text_file' } },
    },
    { id: 't1', timestamp: 3, role: 'tool', tool_call_id: 'c1', content: 'here' },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Show call and result' }));
  expect(screen.getByLabelText('Where this tool ran: filesystem')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Run in Tool Tester' })).toBeInTheDocument();
});

describe('a tool result FLUJO wrote about, in the person\'s language', () => {
  afterEach(() => window.localStorage.clear());

  function openResult(content: string, fleetText?: FleetResultText, locale: SupportedLocale = 'en') {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    const view = render(
      <I18nProvider>
        <ThemeProvider theme={createAppTheme('light')}>
          <ChatMessages
            messages={[
              {
                id: 's1', timestamp: 2, role: 'assistant', content: '',
                tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_text_file', arguments: '{}' } }],
                mcpToolCalls: { r1: { serverName: 'filesystem · Fly.io 1', toolName: 'read_text_file', machine: 'Fly.io 1' } },
              },
              { id: 't1', timestamp: 3, role: 'tool', tool_call_id: 'r1', content, ...(fleetText ? { fleetText } : {}) },
            ]}
            conversationId="here" onToggleDisabled={() => undefined} onSplitConversation={() => undefined}
          />
        </ThemeProvider>
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: translate(locale, 'chat.messages.showTool') }));
    return view;
  }

  const STAYED = 'The result of this tool stayed on Fly.io 1.';
  const SHORTENED = `FIRST PART${shortenedResultNote(1234)}`;

  it.each(SUPPORTED_LOCALES.map(locale => locale.code))('says in %s that a result stayed on the other machine', locale => {
    const view = openResult(STAYED, { code: 'result-stayed', machineName: 'Fly.io 1' }, locale);
    expect(view.container).toHaveTextContent('Fly.io 1');
    if (locale === 'en') expect(view.container).toHaveTextContent(STAYED);
    else expect(view.container).not.toHaveTextContent(STAYED);
  });

  it('shows a shortened result with its note in the person\'s language instead of the English line', () => {
    const view = openResult(SHORTENED, { code: 'result-shortened', machineName: 'Fly.io 1', dropped: 1234 }, 'de');
    expect(view.container).toHaveTextContent('FIRST PART');
    expect(view.container).toHaveTextContent('1.234');
    expect(view.container).not.toHaveTextContent('more characters stay');
  });

  it('shows the stored text as the AI reads it under Raw', () => {
    const view = openResult(SHORTENED, { code: 'result-shortened', machineName: 'Fly.io 1', dropped: 1234 }, 'de');
    fireEvent.click(view.container.querySelector('input[type="checkbox"]')!);
    expect(view.container).toHaveTextContent('1234 more characters stay');
  });

  it('shows an earlier chat and an older machine\'s result as they were saved', () => {
    const earlier = openResult(STAYED, undefined, 'de');
    expect(earlier.container).toHaveTextContent(STAYED);
    earlier.unmount();
    expect(openResult(SHORTENED, undefined, 'de').container).toHaveTextContent('1234 more characters stay');
  });
});
