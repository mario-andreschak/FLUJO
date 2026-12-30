/** @jest-environment node */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connectionLine } from '@/frontend/components/models/page/modelFacts';
import { translate } from '@/frontend/i18n/messages';
import type { Model } from '@/shared/types/model';
import { connectionOf } from '@/shared/types/model/connection';
import type { StorageKey } from '@/shared/types/storage';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

interface StandInOllamaModel {
  contextLength: number;
  tagRemoteHost?: string;
  showRemoteHost?: string;
}

class StandInOllamaServer {
  private server!: Server;
  rootUrl = '';
  v1Url = '';
  readonly models = new Map<string, StandInOllamaModel>();

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const port = (this.server.address() as AddressInfo).port;
    this.rootUrl = `http://127.0.0.1:${port}`;
    this.v1Url = `${this.rootUrl}/v1`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private resolveModel(requested: string): StandInOllamaModel | undefined {
    return this.models.get(requested)
      ?? (!requested.includes(':') ? this.models.get(`${requested}:latest`) : undefined);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.rootUrl);
    if (req.method === 'GET' && url.pathname === '/api/tags') {
      const models = [...this.models.entries()].map(([name, info]) => ({
        name,
        ...(info.tagRemoteHost ? { remote_host: info.tagRemoteHost } : {}),
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      const data = [...this.models.keys()].map((id) => ({ id, object: 'model' }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/show') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
      const found = body.model ? this.resolveModel(body.model) : undefined;
      if (!found) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'model not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ...(found.showRemoteHost ? { remote_host: found.showRemoteHost } : {}),
          model_info: {
            'general.architecture': 'test',
            'test.context_length': found.contextLength,
          },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  }
}

const lineOf = (item: Model): string =>
  connectionLine(connectionOf(item), { t: (key, values) => translate('en', key, values) });

describe('Asking Ollama whether a model runs in its cloud instead of reading the name', () => {
  let ollama: StandInOllamaServer;
  let flujo: RealChatServer;

  beforeAll(async () => {
    ollama = new StandInOllamaServer();
    await ollama.start();
    ollama.models.set('kimi-k2.5:latest', {
      contextLength: 262_144,
      tagRemoteHost: 'https://ollama.com:443',
      showRemoteHost: 'https://ollama.com:443',
    });
    ollama.models.set('writer-pro:latest', {
      contextLength: 262_144,
      showRemoteHost: 'https://ollama.com:443',
    });
    ollama.models.set('local-note:cloud', {
      contextLength: 262_144,
    });
    flujo = await RealChatServer.start();
  });

  afterAll(async () => {
    await flujo.close();
    await ollama.stop();
  });

  it('asks Ollama on listing, save and update so cloud models without "cloud" in the name report internet and local models with ":cloud" report this computer', async () => {
    const listedRes = await fetch('/api/model/provider', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: ollama.v1Url, profileId: 'ollama' }),
    });
    expect(listedRes.status).toBe(200);
    const { models: catalog } = (await listedRes.json()) as {
      models: Array<{ id: string; passedOnTo?: string }>;
    };
    expect(catalog.find((item) => item.id === 'kimi-k2.5:latest')?.passedOnTo).toBe('ollama.com');
    expect(catalog.find((item) => item.id === 'writer-pro:latest')?.passedOnTo).toBe('ollama.com');
    expect(catalog.find((item) => item.id === 'local-note:cloud')?.passedOnTo).toBeUndefined();

    const createCloud = await fetch('/api/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'ollama-kimi',
        name: 'kimi-k2.5',
        displayName: 'Kimi K2.5',
        provider: 'ollama',
        adapter: 'openai',
        baseUrl: ollama.v1Url,
        ApiKey: '',
      } satisfies Model),
    });
    expect(createCloud.status).toBe(201);
    const createdCloud = (await createCloud.json()) as Model;
    expect(createdCloud.passedOnTo).toBe('ollama.com');
    expect(connectionOf(createdCloud)).toEqual({ kind: 'cloud', name: 'ollama.com' });
    expect(lineOf(createdCloud)).toBe('Answers on the internet at ollama.com, through Ollama');

    const createLocal = await fetch('/api/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'ollama-local-named-cloud',
        name: 'local-note:cloud',
        displayName: 'Local Note',
        provider: 'ollama',
        adapter: 'openai',
        baseUrl: ollama.v1Url,
        ApiKey: '',
      } satisfies Model),
    });
    expect(createLocal.status).toBe(201);
    const createdLocal = (await createLocal.json()) as Model;
    expect(createdLocal.passedOnTo).toBeUndefined();
    expect(connectionOf(createdLocal)).toEqual({ kind: 'here' });
    expect(lineOf(createdLocal)).toBe('Runs on this computer, costs nothing');

    const switchToCloud = await fetch('/api/model/ollama-local-named-cloud', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'writer-pro' }),
    });
    expect(switchToCloud.status).toBe(200);
    const switchedToCloud = (await switchToCloud.json()) as Model;
    expect(switchedToCloud.passedOnTo).toBe('ollama.com');
    expect(connectionOf(switchedToCloud)).toEqual({ kind: 'cloud', name: 'ollama.com' });

    const switchBackToLocal = await fetch('/api/model/ollama-local-named-cloud', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'local-note:cloud' }),
    });
    expect(switchBackToLocal.status).toBe(200);
    const switchedLocal = (await switchBackToLocal.json()) as Model;
    expect(switchedLocal.passedOnTo).toBeUndefined();
    expect(connectionOf(switchedLocal)).toEqual({ kind: 'here' });
  });

  it('asks Ollama for already-saved models without passedOnTo when loading models', async () => {
    const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
    const existing = await loadItem<Model[]>('models' as StorageKey, []);
    await saveItem('models' as StorageKey, [
      ...existing.filter((item) => item.id !== 'legacy-writer'),
      {
        id: 'legacy-writer',
        name: 'writer-pro:latest',
        displayName: 'Legacy Writer',
        provider: 'ollama',
        adapter: 'openai',
        baseUrl: ollama.v1Url,
        ApiKey: '',
      },
    ]);

    const res = await fetch('/api/model');
    expect(res.status).toBe(200);
    const listed = (await res.json()) as Model[];
    const writer = listed.find((item) => item.id === 'legacy-writer')!;
    expect(writer).toBeDefined();
    expect(writer.passedOnTo).toBe('ollama.com');
    expect(connectionOf(writer)).toEqual({ kind: 'cloud', name: 'ollama.com' });
    expect(lineOf(writer)).toBe('Answers on the internet at ollama.com, through Ollama');

    await waitUntil(async () => {
      const stored = await loadItem<Model[]>('models' as StorageKey, []);
      return stored.find((item) => item.id === 'legacy-writer')?.passedOnTo === 'ollama.com';
    }, { waitingFor: 'discovered passedOnTo written back to models storage' });

    const { admitCatalogModel } = flujo.part<typeof import('@/backend/services/model/catalogAdmission')>('backend/services/model/catalogAdmission');
    expect((await admitCatalogModel('legacy-writer')).model.passedOnTo).toBe('ollama.com');
  });

  it('retries asking Ollama when a model was saved before being pulled onto the Ollama server', async () => {
    let now = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const createUnpulled = await fetch('/api/model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'pulled-later-cloud',
          name: 'future-writer:latest',
          displayName: 'Future Writer',
          provider: 'ollama',
          adapter: 'openai',
          baseUrl: ollama.v1Url,
          ApiKey: '',
        } satisfies Model),
      });
      expect(createUnpulled.status).toBe(201);
      expect(((await createUnpulled.json()) as Model).passedOnTo).toBeUndefined();

      ollama.models.set('future-writer:latest', {
        contextLength: 262_144,
        showRemoteHost: 'https://ollama.com:443',
      });
      now += 6_000;

      const res = await fetch('/api/model');
      expect(res.status).toBe(200);
      const listed = (await res.json()) as Model[];
      const discovered = listed.find((item) => item.id === 'pulled-later-cloud');
      expect(discovered?.passedOnTo).toBe('ollama.com');
    } finally {
      nowSpy.mockRestore();
    }
  });
});
