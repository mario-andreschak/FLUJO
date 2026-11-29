/**
 * The SDK forgets a client's transport as soon as the connection closes. A
 * sandboxed server's container removal can close it before FLUJO's shutdown
 * runs, and that shutdown still has to find the sandbox to report its removal.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client as BetaClient, InMemoryTransport as BetaInMemoryTransport } from '@modelcontextprotocol/client';
import { clientTransport, rememberConnectedTransport } from '@/backend/services/mcp/sdkMarks';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

it('keeps the transport of a v1 client after the server closed the connection', async () => {
  const client = rememberConnectedTransport(new Client({ name: 'c', version: '1' }, { capabilities: {} }));
  const server = new Server({ name: 's', version: '1' }, { capabilities: {} });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  expect(clientTransport(client)).toBe(clientSide);

  await server.close();
  await settle();

  expect(client.transport).toBeUndefined();
  expect(clientTransport(client)).toBe(clientSide);
});

it('keeps the transport of a newer-SDK client after the server closed the connection', async () => {
  const client = rememberConnectedTransport(new BetaClient({ name: 'c', version: '1' }, { capabilities: {} }));
  const server = new Server({ name: 's', version: '1' }, { capabilities: {} });
  const [clientSide, serverSide] = BetaInMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide as never), client.connect(clientSide)]);

  await server.close();
  await settle();

  expect(client.transport).toBeUndefined();
  expect(clientTransport(client)).toBe(clientSide);
});
