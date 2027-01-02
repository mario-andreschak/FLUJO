import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { TestMachine } from './fleetMachines';

const appRoot = path.resolve(__dirname, '../../src/app');

function routeOf(pathname: string): { file: string; params: Record<string, string | string[]> } | undefined {
  let folder = appRoot;
  const parts = pathname.split('/').filter(Boolean);
  const params: Record<string, string | string[]> = {};
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (existsSync(path.join(folder, part))) {
      folder = path.join(folder, part);
      continue;
    }
    const entries = existsSync(folder) ? readdirSync(folder) : [];
    const single = entries.find(name => /^\[\w+\]$/.test(name));
    if (single) {
      params[single.slice(1, -1)] = decodeURIComponent(part);
      folder = path.join(folder, single);
      continue;
    }
    const catchAll = entries.find(name => /^\[\.\.\.\w+\]$/.test(name));
    if (catchAll) {
      params[catchAll.slice(4, -1)] = parts.slice(i).map(decodeURIComponent);
      folder = path.join(folder, catchAll);
      break;
    }
    return undefined;
  }
  return existsSync(path.join(folder, 'route.ts')) ? { file: path.join(folder, 'route.ts'), params } : undefined;
}

type RouteHandler = (
  request: Request,
  context: { params: Promise<Record<string, string | string[]>> },
) => Promise<Response>;

/** What this route of FLUJO answers when it runs on that machine. */
export async function dispatchToMachine(
  machine: TestMachine,
  workspace: string,
  incoming: Request,
): Promise<Response> {
  return machine.run(async () => {
    const { runWithWorkspace } = require('@/utils/workspace') as typeof import('@/utils/workspace');
    return runWithWorkspace(workspace, async () => {
      const { NextRequest } = require('next/server') as typeof import('next/server');
      const url = new URL(incoming.url);
      const route = routeOf(url.pathname);
      const handler = route && (require(route.file) as Record<string, RouteHandler | undefined>)[incoming.method];
      if (!handler) return new Response('Not found', { status: 404 });
      const headers = new Headers(incoming.headers);
      if (!headers.has('x-flujo-workspace')) headers.set('x-flujo-workspace', workspace);
      if (!headers.has('host')) headers.set('host', url.host);
      const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD' && incoming.body !== null;
      return handler(
        new NextRequest(url, {
          method: incoming.method,
          headers,
          signal: incoming.signal,
          ...(hasBody ? { body: incoming.body as ReadableStream, duplex: 'half' as const } : {}),
        }),
        { params: Promise.resolve(route.params) },
      );
    });
  });
}

export function connectionRefused(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(`connect ECONNREFUSED ${origin}`), { code: 'ECONNREFUSED' }),
  });
}
