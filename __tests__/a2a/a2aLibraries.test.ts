/** @jest-environment node */
/** FLUJO and programs made with the official A2A library, of protocol 1.0 and of 0.3, each asking the other. */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import * as newer from '@a2a-js/sdk';
import * as newerClient from '@a2a-js/sdk/client';
import * as newerServer from '@a2a-js/sdk/server';
import * as newerExpress from '@a2a-js/sdk/server/express';
import * as olderClient from 'a2a-js-sdk-0.3/client';
import * as olderServer from 'a2a-js-sdk-0.3/server';
import * as olderExpress from 'a2a-js-sdk-0.3/server/express';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { FlujoChatMessage } from '@/shared/types/chat';

const runFlowMock = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (input: FlowRunInput) => runFlowMock(input) }));

import { GET as cardRoute } from '@/app/.well-known/agent-card.json/route';
import { POST as askRoute } from '@/app/v1/a2a/route';
import { registerA2APeer } from '@/backend/services/a2a';
import { a2aModelFor, getStoredA2APeer } from '@/backend/services/a2a/peers';
import { flowService } from '@/backend/services/flow';
import { A2AAdapter } from '@/backend/services/model/adapters/a2aAdapter';
import type { CompletionInput } from '@/backend/services/model/adapters/types';

type WebApp = RequestListener & { use(path: string, handler: unknown): void };
const express = jest.requireActual<() => WebApp>('express');

const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PICTURE_URL = `data:image/png;base64,${PICTURE}`;
const VERSIONS = ['1.0', '0.3'] as const;
type Version = typeof VERSIONS[number];

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-a2a-libraries-'));
  process.env.FLUJO_DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe.each(VERSIONS)('an agent made with the library of protocol %s', (version) => {
  let server: Server;
  let base: string;
  let modes: string[];
  let app: WebApp;
  let got: unknown[];

  function newerAgent(streaming: boolean): void {
    const card = newer.AgentCard.fromJSON({
      name: 'Painter', description: 'Paints.', version: '1', capabilities: { streaming }, defaultInputModes: modes, defaultOutputModes: ['text/plain'],
      supportedInterfaces: [{ url: `${base}/rpc`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
      skills: [{ id: 'paint', name: 'Painting', description: '', tags: [] }],
    });
    const requestHandler = new newerServer.DefaultRequestHandler(card, new newerServer.InMemoryTaskStore(), {
      async execute({ taskId, contextId, userMessage }, bus) {
        got = userMessage.parts.map((part) => newer.Part.toJSON(part));
        const { AgentEvent } = newerServer;
        bus.publish(AgentEvent.task(newer.Task.fromJSON({ id: taskId, contextId, status: { state: 'TASK_STATE_WORKING' } })));
        bus.publish(AgentEvent.artifactUpdate(newer.TaskArtifactUpdateEvent.fromJSON({
          taskId, contextId, artifact: { artifactId: 'a', parts: [{ text: 'Here it is.' }, { raw: PICTURE, filename: 'answer.png', mediaType: 'image/png' }] },
        })));
        bus.publish(AgentEvent.statusUpdate(newer.TaskStatusUpdateEvent.fromJSON({ taskId, contextId, status: { state: 'TASK_STATE_COMPLETED' } })));
        bus.finished();
      },
      cancelTask: async () => undefined,
    }, undefined, undefined, undefined, undefined, undefined, { validateInputModes: true });
    app.use('/.well-known/agent-card.json', newerExpress.agentCardHandler({ agentCardProvider: requestHandler }));
    app.use('/rpc', newerExpress.jsonRpcHandler({ requestHandler, userBuilder: newerExpress.UserBuilder.noAuthentication }));
  }

  function olderAgent(streaming: boolean): void {
    const requestHandler = new olderServer.DefaultRequestHandler({
      name: 'Painter', description: 'Paints.', version: '1', capabilities: { streaming }, defaultInputModes: modes, defaultOutputModes: ['text/plain'],
      protocolVersion: '0.3.0', url: `${base}/rpc`, skills: [{ id: 'paint', name: 'Painting', description: '', tags: [] }],
    }, new olderServer.InMemoryTaskStore(), {
      async execute({ taskId, contextId, userMessage }, bus) {
        got = userMessage.parts;
        bus.publish({ kind: 'task', id: taskId, contextId, status: { state: 'working' } });
        bus.publish({
          kind: 'artifact-update', taskId, contextId,
          artifact: { artifactId: 'a', parts: [{ kind: 'text', text: 'Here it is.' }, { kind: 'file', file: { bytes: PICTURE, name: 'answer.png', mimeType: 'image/png' } }] },
        });
        bus.publish({ kind: 'status-update', taskId, contextId, status: { state: 'completed' }, final: true });
        bus.finished();
      },
      cancelTask: async () => undefined,
    });
    app.use('/.well-known/agent-card.json', olderExpress.agentCardHandler({ agentCardProvider: requestHandler }));
    app.use('/rpc', olderExpress.jsonRpcHandler({ requestHandler, userBuilder: olderExpress.UserBuilder.noAuthentication }));
  }

  function speaks(spoken: Version, streaming: boolean): void {
    app = express();
    (spoken === '1.0' ? newerAgent : olderAgent)(streaming);
  }

  async function connect(streaming: boolean) {
    server = createServer((request, response) => app(request, response));
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    speaks(version, streaming);
    await registerA2APeer({ id: 'peer_1', url: base });
    return a2aModelFor('peer_1');
  }

  const question = {
    role: 'user',
    content: [
      { type: 'text', text: 'Paint this.' },
      { type: 'text', text: '[Attached file "house.png"]' },
      { type: 'image_url', image_url: { url: PICTURE_URL } },
    ],
  };

  async function ask(model: Awaited<ReturnType<typeof connect>>, messages: object[] = [question]) {
    const { transcript } = await new A2AAdapter().createCompletion({
      caller: 'flujo', model, conversationId: 'chat-1', nodeId: 'step-1', messages,
    } as unknown as CompletionInput);
    return transcript![0] as FlujoChatMessage;
  }

  beforeEach(() => { got = []; });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  });

  it.each([true, false])('gets a question with a picture and answers with one (streaming: %s)', async (streaming) => {
    modes = ['text/plain', 'image/png'];
    const message = await ask(await connect(streaming));
    expect((await getStoredA2APeer('peer_1'))?.card.protocolVersion).toMatch(version);
    expect(got).toEqual([
      expect.objectContaining({ text: 'Paint this.\n[Attached file "house.png"]' }),
      version === '1.0'
        ? expect.objectContaining({ raw: PICTURE, filename: 'house.png', mediaType: 'image/png' })
        : { kind: 'file', file: { bytes: PICTURE, name: 'house.png', mimeType: 'image/png' } },
    ]);
    expect(message).toMatchObject({ content: 'Here it is.', media: [{ type: 'image', name: 'answer.png', mimeType: 'image/png', data: PICTURE }] });
    expect(message).not.toHaveProperty('filesLeftOut');
  });

  it('gets no picture when its card does not say that it takes one, and the chat names what stayed out', async () => {
    modes = ['text/plain'];
    const message = await ask(await connect(false));
    expect(got).toHaveLength(1);
    expect(JSON.stringify(got)).toContain('was not sent, because you do not take files of this kind');
    expect(message.filesLeftOut).toEqual([{ type: 'image', name: 'house.png' }]);
  });

  it('gets each picture once, with the message it belongs to', async () => {
    modes = ['image/*', 'image/png'];
    const model = await connect(false);
    const first = await ask(model);
    await ask(model, [question, { role: 'assistant', content: first.content }, { role: 'user', content: 'And now in red.' }]);
    expect(got).toEqual([expect.objectContaining({ text: 'And now in red.' })]);
  });

  if (version === '1.0') {
    it('is asked again without a picture its card promised to take and then refused', async () => {
      modes = ['image'];
      const message = await ask(await connect(false));
      expect(got).toEqual([expect.objectContaining({ text: expect.stringContaining('You did not take the attached files') })]);
      expect(message.filesLeftOut).toEqual([{ type: 'image', name: 'house.png' }]);
    });

    it('that refuses a picture of an earlier question is not named as missing under the answer to a later one', async () => {
      modes = ['image'];
      const later = { role: 'user', content: 'And now in red.' };
      expect(await ask(await connect(false), [question, { role: 'assistant', content: 'Nice house.' }, later])).not.toHaveProperty('filesLeftOut');
      expect(got).toEqual([expect.objectContaining({ text: expect.stringContaining('You did not take the attached files') })]);
    });
  }

  it('is still asked after it was updated to the other version', async () => {
    modes = ['image/png'];
    const model = await connect(false);
    const other = VERSIONS.find((spoken) => spoken !== version)!;
    speaks(other, false);
    await expect(ask(model)).resolves.toMatchObject({ content: 'Here it is.' });
    expect((await getStoredA2APeer('peer_1'))?.card.protocolVersion).toMatch(other);
  });
});

describe.each(VERSIONS)('a program made with the library of protocol %s', (version) => {
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set('host', 'localhost:4200');
    const request = new NextRequest(url, { method: init?.method ?? 'GET', headers, ...(init?.body ? { body: init.body as string } : {}) });
    return request.method === 'GET' ? cardRoute(request) : askRoute(request);
  }) as unknown as typeof fetch;

  beforeEach(async () => {
    await flowService.saveFlow({
      id: 'flow-architect', name: 'System Architect',
      nodes: [
        { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } },
        { id: 'finish-1', type: 'finish', position: { x: 200, y: 0 }, data: { type: 'finish', label: 'Finish', properties: {} } },
      ],
      edges: [{ id: 'e', source: 'start-1', target: 'finish-1' }],
    });
    runFlowMock.mockReset().mockImplementation(async (input) => ({
      status: 'completed',
      outputText: 'A house.',
      messages: [...(input.messages ?? []), { id: 'answer', role: 'assistant', content: 'A house.', timestamp: 1 }],
      sharedState: {},
    }) as unknown as FlowRunResult);
  });

  /** What the library makes of FLUJO's answers, in one shape for both versions. */
  async function program(speaks: Version) {
    const url = 'http://localhost:4200';
    if (speaks === '1.0') {
      const client = await new newerClient.ClientFactory({
        transports: [new newerClient.JsonRpcTransportFactory({ fetchImpl })],
        cardResolver: new newerClient.DefaultAgentCardResolver({ fetchImpl }),
      }).createFromUrl(url);
      const params = (mediaType: string) => newer.SendMessageRequest.fromJSON({
        message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: 'What is this?' }, { raw: PICTURE, filename: 'house.png', mediaType }] },
        metadata: { skillId: 'flow-architect' },
      });
      return {
        send: async (type = 'image/png') => newer.Task.toJSON(await client.sendMessage(params(type)) as newer.Task) as { id: string },
        read: async (id: string) => newer.Task.toJSON(await client.getTask({ id, tenant: '' })),
        stream: async () => {
          const events: unknown[] = [];
          for await (const event of client.sendMessageStream(params('image/png'))) events.push(newer.StreamResponse.toJSON(event));
          return events;
        },
      };
    }
    const client = await new olderClient.ClientFactory({
      transports: [new olderClient.JsonRpcTransportFactory({ fetchImpl })],
      cardResolver: new olderClient.DefaultAgentCardResolver({ fetchImpl }),
    }).createFromUrl(url);
    const params = (mimeType: string) => ({
      message: {
        kind: 'message' as const, messageId: randomUUID(), role: 'user' as const,
        parts: [{ kind: 'text' as const, text: 'What is this?' }, { kind: 'file' as const, file: { bytes: PICTURE, name: 'house.png', mimeType } }],
      },
      metadata: { skillId: 'flow-architect' },
    });
    return {
      send: async (type = 'image/png') => await client.sendMessage(params(type)) as { id: string },
      read: (id: string) => client.getTask({ id }),
      stream: async () => {
        const events: unknown[] = [];
        for await (const event of client.sendMessageStream(params('image/png'))) events.push(event);
        return events;
      },
    };
  }

  const done = version === '1.0' ? 'TASK_STATE_COMPLETED' : 'completed';
  const answer = { artifacts: [{ parts: [{ text: 'A house.' }] }], status: { state: done } };

  it('asks a FLUJO agent about a picture and gets the answer', async () => {
    const { send, read } = await program(version);
    const task = await send();
    expect(task).toMatchObject(answer);
    await expect(read(task.id)).resolves.toMatchObject(answer);
    expect(runFlowMock.mock.calls[0][0].messages?.[0].content).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'text', text: '[Attached file "house.png"]' },
      { type: 'image_url', image_url: { url: PICTURE_URL } },
    ]);
  });

  it('hears how the work goes', async () => {
    const events = await (await program(version)).stream();
    expect(events[0]).toMatchObject(version === '1.0' ? { task: { status: { state: 'TASK_STATE_WORKING' } } } : { kind: 'status-update', status: { state: 'working' } });
    expect(events.at(-1)).toMatchObject(version === '1.0' ? { statusUpdate: { status: { state: done } } } : { status: { state: done }, final: true });
    expect(JSON.stringify(events)).toContain('A house.');
  });

  it('is told which files FLUJO takes when it sends another one', async () => {
    const asked = (await program(version)).send('application/x-tar');
    // The library of 0.3 says it in its own words.
    await expect(asked).rejects.toThrow(version === '1.0' ? 'FLUJO does not take files of the type "application/x-tar".' : 'Incompatible content types');
    expect(runFlowMock).not.toHaveBeenCalled();
  });
});
