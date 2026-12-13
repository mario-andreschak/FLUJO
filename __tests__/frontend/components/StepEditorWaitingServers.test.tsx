/**
 * A switched-on tool server that is not running (closed for being unused, or
 * not started yet) reports "disconnected" and starts on its next use (#1776).
 * The step editor still offers its tools and resources: loading them is that
 * use. A switched-off server still reads as not connected.
 */
import { render, screen, waitFor } from '@testing-library/react';
import type { TranslationKey } from '@/frontend/i18n';
import ServerResources from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ProcessNodePropertiesModal/ServerTools/ServerResources';
import ServerTools from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ProcessNodePropertiesModal/ServerTools/ServerTools';

jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (key: TranslationKey, values?: Record<string, string | number>) => {
      const { translate } = jest.requireActual<typeof import('@/frontend/i18n')>('@/frontend/i18n');
      return translate('en', key, values);
    },
  }),
}));
const mockListServerResources = jest.fn();
jest.mock('@/frontend/services/mcp', () => ({
  mcpService: { listServerResources: (...args: unknown[]) => mockListServerResources(...args) },
}));

const waiting = { nodeId: 'mcp-1', serverName: 'files', status: 'disconnected', disabled: false, enabledTools: ['read_file'] };
const switchedOff = { ...waiting, disabled: true };
const promptBuilderRef = { current: null };

function renderTools(node: typeof waiting, tools: Array<{ name: string; description: string }>) {
  return render(
    <ServerTools
      isLoadingServers={false}
      connectedMcpNodes={[node]}
      serverToolsMap={tools.length ? { files: tools.map(tool => ({ ...tool, inputSchema: { type: 'object' as const } })) } : {}}
      serverStatuses={{ files: node.status }}
      isLoadingTools={{}}
      handleSelectToolServer={jest.fn()}
      handleInsertToolBinding={jest.fn()}
      selectedToolServerNodeId="mcp-1"
      selectedNodeId="process-1"
      isLoadingSelectedServerTools={false}
      promptBuilderRef={promptBuilderRef}
    />,
  );
}

beforeEach(() => mockListServerResources.mockReset());

describe('step editor with a server that starts on its next use', () => {
  it('lists the resources of a switched-on server that is not running', async () => {
    mockListServerResources.mockResolvedValue({
      resources: [{ uri: 'file:///notes.md', name: 'notes.md' }], resourceTemplates: [],
    });
    render(<ServerResources connectedMcpNodes={[waiting]} handleInsertResourceBinding={jest.fn()} promptBuilderRef={promptBuilderRef} />);

    expect(await screen.findByText('notes.md')).toBeInTheDocument();
    expect(mockListServerResources).toHaveBeenCalledWith('files');
    expect(screen.queryByText(/is not connected/)).not.toBeInTheDocument();
  });

  it('still says a switched-off server is not connected', async () => {
    mockListServerResources.mockResolvedValue({ resources: [], resourceTemplates: [], error: "Server 'files' is disabled." });
    render(<ServerResources connectedMcpNodes={[switchedOff]} handleInsertResourceBinding={jest.fn()} promptBuilderRef={promptBuilderRef} />);

    await waitFor(() => expect(screen.getByText(/Server “files” is not connected/)).toBeInTheDocument());
  });

  it('shows the loaded tools of a switched-on server that is not running', () => {
    renderTools(waiting, [{ name: 'read_file', description: 'Read a file' }]);

    expect(screen.getByText('read_file')).toBeInTheDocument();
    expect(screen.queryByText(/is not connected/)).not.toBeInTheDocument();
  });

  it('says a switched-off server without tools is not connected', () => {
    renderTools(switchedOff, []);

    expect(screen.getByText('Server “files” is not connected. Connect it to view its tools.')).toBeInTheDocument();
  });
});
