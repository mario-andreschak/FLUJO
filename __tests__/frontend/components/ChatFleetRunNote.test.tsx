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

const older = 'Fly.io 1 runs an older FLUJO; update it on the Fleet page to let this model use its tools.';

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
