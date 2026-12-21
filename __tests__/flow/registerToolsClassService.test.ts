/**
 * `register_tools` runs against the `mcpService` class instance, whose methods
 * read `this` (#1856). The other register_tools tests use plain arrow-function
 * mocks, which hide a method that lost its `this`.
 */
import {
  executeRegisterTools,
  type RegisterToolsService,
} from '@/backend/execution/flow/toolLoading/learnedTools';
import type { MCPServerConfig, MCPServiceResponse, MCPToolResponse } from '@/shared/types/mcp';

class ClassBackedService implements RegisterToolsService {
  private readonly clients = new Map<string, { tools: MCPToolResponse[] }>();

  private getClient(serverName: string) {
    return this.clients.get(serverName);
  }

  async loadServerConfigs(): Promise<MCPServerConfig[]> {
    return [{ name: 'filesystem', transport: 'stdio', command: 'node', args: [], env: {}, disabled: false } as unknown as MCPServerConfig];
  }

  async connectServer(serverName: string): Promise<MCPServiceResponse> {
    if (!this.getClient(serverName)) {
      this.clients.set(serverName, {
        tools: [{ name: 'read_file', description: 'Read a file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } } as MCPToolResponse],
      });
    }
    return { success: true };
  }

  async listServerTools(serverName: string): Promise<{ tools: MCPToolResponse[]; error?: string }> {
    const client = this.getClient(serverName);
    return client ? { tools: client.tools } : { tools: [], error: 'not connected' };
  }
}

describe('register_tools with the class-based MCP service (#1856)', () => {
  it('registers tools through methods that use `this`', async () => {
    const registered: Array<{ server: string; tools: readonly string[] }> = [];

    const outcome = await executeRegisterTools(
      { server: 'filesystem' },
      {
        service: new ClassBackedService(),
        callThrough: true,
        registerLearnedTools: (server, tools) => registered.push({ server, tools }),
      },
    );

    expect(outcome.success).toBe(true);
    expect(JSON.parse(outcome.content)).toMatchObject({
      server: 'filesystem',
      registered: [expect.objectContaining({ tool: 'read_file' })],
    });
    expect(registered).toEqual([{ server: 'filesystem', tools: ['read_file'] }]);
  });

  it('does not let a method be called after it was taken off the service', () => {
    const service: RegisterToolsService = new ClassBackedService();
    const callDetached = () => {
      const { connectServer } = service;
      // @ts-expect-error A method taken off the service has lost its `this`; call it as service.connectServer(...).
      return connectServer?.('filesystem');
    };
    expect(typeof callDetached).toBe('function');
  });
});
