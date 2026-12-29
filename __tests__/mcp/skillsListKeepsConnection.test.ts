import { createHash } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { RequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { z } from 'zod';
import { createNegotiatingClient } from '@/backend/services/mcp/negotiatingClient';
import { listMcpSkills } from '@/backend/services/mcp/skills';
import { listServerSkills, type McpSkillsHost } from '@/backend/services/mcp/serviceSkills';
import { MCP_SKILLS_EXTENSION_ID } from '@/shared/types/mcp';
import type { MCPServerConfig, MCPStdioConfig } from '@/shared/types/mcp';

const manifest = '---\nname: demo-skill\ndescription: Demonstrate Skills\n---\nHello.\n';
const entry = {
  uri: 'skill://demo-skill/SKILL.md',
  frontmatter: { name: 'demo-skill', description: 'Demonstrate Skills' },
  resources: [{
    uri: 'skill://demo-skill/SKILL.md',
    digest: `sha256:${createHash('sha256').update(manifest).digest('hex')}`,
    size: Buffer.byteLength(manifest),
  }],
};

const config: MCPServerConfig = {
  name: 'skills-server',
  transport: 'stdio',
  command: 'node',
  args: ['server.js'],
  env: {},
  disabled: false,
  rootPath: '',
  _buildCommand: '',
  _installCommand: '',
} as MCPStdioConfig;

/** A Skills server like FLUJO's bundled one, answering through the client FLUJO really builds. */
async function connectedClient() {
  const server = new Server(
    { name: 'skills-reference', version: '1.0.0' },
    { capabilities: { resources: {}, extensions: { [MCP_SKILLS_EXTENSION_ID]: {} } } },
  );
  server.setRequestHandler(RequestSchema.extend({ method: z.literal('skills/list') }), async () =>
    ({ resultType: 'complete', skills: [entry] }));
  const client = createNegotiatingClient(config);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

function host(client: Partial<Client>): McpSkillsHost & { forceReconnect: jest.Mock } {
  return {
    getServerConfig: async () => config,
    connectServer: async () => ({ success: true }),
    getClient: () => client as Client,
    forceReconnect: jest.fn(async () => ({ success: false, error: 'not in this test' })),
    getServerSkill: async () => ({ success: false }),
  };
}

const skillsClient = (request: jest.Mock, ping: jest.Mock): Partial<Client> => ({
  getServerCapabilities: () => ({ extensions: { [MCP_SKILLS_EXTENSION_ID]: {} } }) as ReturnType<Client['getServerCapabilities']>,
  request: request as unknown as Client['request'],
  ping: ping as unknown as Client['ping'],
});

describe('listing MCP Skills keeps a working connection', () => {
  it('reads a complete skills/list result through the client FLUJO builds', async () => {
    const peer = await connectedClient();
    try {
      await expect(listMcpSkills(peer.client, true)).resolves.toMatchObject({
        resultType: 'complete',
        skills: [{ uri: entry.uri }],
      });
    } finally {
      await peer.close();
    }
  });

  it('does not restart a server that still answers when it refuses a listing', async () => {
    const backend = host(skillsClient(
      jest.fn(async () => { throw new Error('skills/list skills must be an array'); }),
      jest.fn(async () => ({})),
    ));
    const result = await listServerSkills(backend, 'skills-server');
    expect(result.error).toBe('skills/list skills must be an array');
    expect(backend.forceReconnect).not.toHaveBeenCalled();
  });

  it('reconnects once when the server no longer answers', async () => {
    const backend = host(skillsClient(
      jest.fn(async () => { throw new Error('Connection closed'); }),
      jest.fn(async () => { throw new Error('Connection closed'); }),
    ));
    const result = await listServerSkills(backend, 'skills-server');
    expect(result.error).toBe('Connection closed');
    expect(backend.forceReconnect).toHaveBeenCalledTimes(1);
  });

  it('connects again when the connection was replaced just after it was made', async () => {
    const client = skillsClient(jest.fn(async () => ({ resultType: 'complete', skills: [entry] })), jest.fn(async () => ({})));
    const connectServer = jest.fn(async () => ({ success: true }));
    const getClient = () => (connectServer.mock.calls.length > 1 ? client as Client : undefined);
    await expect(listServerSkills({ ...host(client), connectServer, getClient }, 'skills-server'))
      .resolves.toMatchObject({ availability: 'available', skills: [{ uri: entry.uri }] });
  });

  it('never says that an app without a connection has no skills', async () => {
    await expect(listServerSkills({ ...host({}), getClient: () => undefined }, 'skills-server'))
      .resolves.toMatchObject({ availability: 'available', error: "Failed to connect to MCP server 'skills-server'." });
    await expect(listMcpSkills(undefined, true)).rejects.toThrow('The MCP server is not connected.');
  });
});
