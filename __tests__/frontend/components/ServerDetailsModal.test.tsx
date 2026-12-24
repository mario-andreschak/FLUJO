/**
 * Regression tests for ServerDetailsModal Escape handling and ToolTester focus
 * preservation (issue #1846).
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    formatNumber: (n: number) => String(n),
  }),
}));

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: {} }),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: jest.fn(),
    verbose: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock('@/frontend/components/AskFlujo/AskFlujoButton', () => ({
  __esModule: true,
  default: () => <button type="button">Ask FLUJO</button>,
}));

jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({
  __esModule: true,
  default: () => <button type="button">Report a bug</button>,
}));

jest.mock('@/frontend/components/mcp/MCPToolManager', () => ({
  __esModule: true,
  default: () => <div data-testid="mock-tool-manager">tools</div>,
}));

jest.mock('@/frontend/components/mcp/MCPCapabilitiesManager', () => ({
  __esModule: true,
  default: () => <div />,
}));

jest.mock('@/frontend/components/mcp/MCPSkillsManager', () => ({
  __esModule: true,
  default: () => <div />,
}));

jest.mock('@/frontend/components/mcp/MCPEnvManager/EnvEditor', () => ({
  __esModule: true,
  default: ({ onSave }: { onSave: (env: Record<string, string>) => Promise<void> }) => (
    <button type="button" onClick={() => { onSave({ MODE: 'other' }).then(savedEnv, refusedEnv); }}>save env</button>
  ),
}));
const savedEnv = jest.fn();
const refusedEnv = jest.fn();

jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/frontend/components/shared/SchemaParamsForm', () => ({
  __esModule: true,
  default: () => <div data-testid="mock-schema-form" />,
}));

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

jest.mock('remark-gfm', () => ({
  __esModule: true,
  default: () => undefined,
}));

import ServerDetailsModal from '@/frontend/components/mcp/MCPServerManager/ServerDetailsModal';
import ToolTester from '@/frontend/components/mcp/MCPToolManager/ToolTester';

describe('ServerDetailsModal Escape handling (#1846)', () => {
  it('closes on Escape even when focus dropped to document.body', () => {
    const onClose = jest.fn();
    render(
      <ServerDetailsModal
        server={{ name: 'filesystem', shownName: undefined, status: 'connected' }}
        onClose={onClose}
        onSaveEnv={jest.fn()}
        onServerRestart={jest.fn()}
      />,
    );

    // Simulate browser focus-fixup resetting activeElement to document.body after
    // an inner button (such as "Test tool") becomes disabled.
    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on Escape from document.body when another modal is stacked on top', () => {
    const onClose = jest.fn();
    render(
      <ServerDetailsModal
        server={{ name: 'filesystem', shownName: undefined, status: 'connected' }}
        onClose={onClose}
        onSaveEnv={jest.fn()}
        onServerRestart={jest.fn()}
      />,
    );

    const upperModal = document.createElement('div');
    upperModal.className = 'MuiModal-root';
    document.body.appendChild(upperModal);
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      upperModal.remove();
    }
  });
});

it('says why the environment of an app was not saved (#1970)', async () => {
  render(
    <ServerDetailsModal
      server={{ name: 'filesystem', shownName: undefined, status: 'connected', env: { MODE: 'safe' } }}
      onClose={jest.fn()}
      onSaveEnv={jest.fn(async () => ({ ok: false as const, nameTaken: false, hostAccessRequired: true }))}
      onServerRestart={jest.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'mcp.details.env' }));
  fireEvent.click(screen.getByRole('button', { name: 'save env' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('mcp.server.hostAccessNeeded');
  // The editor keeps what was typed and does not restart the app.
  expect(refusedEnv).toHaveBeenCalled();
  expect(savedEnv).not.toHaveBeenCalled();
});

describe('ToolTester focus preservation (#1846)', () => {
  it('moves focus off the Test tool button to the tester container before disabling it', async () => {
    let resolveCall!: (result: { success: boolean; output: string }) => void;
    const onTestTool = jest.fn(
      () => new Promise<{ success: boolean; output: string }>((resolve) => { resolveCall = resolve; }),
    );

    const { container } = render(
      <ToolTester
        serverName="filesystem"
        tools={[{ name: 'read_file', description: 'Read a file', inputSchema: { type: 'object', properties: {} } }]}
        onTestTool={onTestTool}
        prefill={{ toolName: 'read_file', arguments: {} }}
      />,
    );

    const testButton = screen.getByRole('button', { name: 'mcp.tester.test' });
    act(() => {
      testButton.focus();
    });
    expect(document.activeElement).toBe(testButton);

    fireEvent.click(testButton);

    expect(testButton).toBeDisabled();
    expect(document.activeElement).not.toBe(document.body);
    expect(container.contains(document.activeElement)).toBe(true);

    await act(async () => {
      resolveCall({ success: true, output: '{"data":{"content":[{"type":"text","text":"ok"}]}}' });
    });
  });
});
