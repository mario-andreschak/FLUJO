/**
 * Tests for issue #77 (Stage 2/4 of the #16 custom-encryption fix): the full
 * API lockdown. While the store is in USER encryption mode and the server has
 * not been unlocked, every gated /api/* and /v1/* route must return HTTP 423
 * `encryption_locked` (OpenAI-shaped for /v1), SSE endpoints must 423 without
 * opening a stream, and DEFAULT mode must never be gated.
 *
 * These drive the REAL encryption/storage backend against a throwaway temp data
 * dir (via FLUJO_DATA_DIR), and enumerate the on-disk route tree to guarantee
 * deny-by-default coverage (a new route fails the guard test until it either
 * calls `assertUnlocked` or is consciously added to the allowlist).
 */
import { promises as fs } from 'fs';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import ts from 'typescript';
import { seedLegacyDefault } from './fixtures/legacyDefault';
import { makeLocalRequest } from '../utils/localRequest';

// Each test drives the REAL crypto path, i.e. one-or-more PBKDF2(100k-iteration)
// derivations, which is deliberately slow. Give generous headroom over the suite
// default so CPU/CI variance doesn't flake these out (mirrors dekInvariant.test.ts).
jest.setTimeout(60000);

let tmpDir: string;

function clearGlobalEncryptionState(): void {
  (global as any).__flujo_server_dek = undefined;
  (global as any).__flujo_encryption_sessions = undefined;
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-lockgate-'));
  process.env.FLUJO_DATA_DIR = tmpDir;
  clearGlobalEncryptionState();
});

afterEach(async () => {
  delete process.env.FLUJO_DATA_DIR;
  clearGlobalEncryptionState();
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Fresh module registry so route + gate + secure share one instance per test. */
async function load() {
  jest.resetModules();
  const secure = await import('@/utils/encryption/secure');
  const gate = await import('@/utils/encryption/lockGate');
  return { secure, gate };
}

describe('assertUnlocked / isLocked', () => {
  it('returns a 423 while USER-mode + locked, and null once unlocked', async () => {
    const { secure, gate } = await load();
    await secure.initializeEncryption('pw');

    expect(await gate.isLocked()).toBe(true);
    const locked = await gate.assertUnlocked();
    expect(locked).not.toBeNull();
    expect(locked!.status).toBe(423);
    await expect(locked!.json()).resolves.toEqual({ error: 'encryption_locked' });

    await secure.authenticate('pw');
    expect(await gate.isLocked()).toBe(false);
    expect(await gate.assertUnlocked()).toBeNull();
  });

  it('never gates DEFAULT mode', async () => {
    const { secure, gate } = await load();
    await seedLegacyDefault();
    await secure.initializeDefaultEncryption();
    expect(await gate.isLocked()).toBe(false);
    expect(await gate.assertUnlocked()).toBeNull();
  });

  it('emits the OpenAI error shape for /v1 with openai:true', async () => {
    const { secure, gate } = await load();
    await secure.initializeEncryption('pw');
    const locked = await gate.assertUnlocked({ openai: true });
    expect(locked!.status).toBe(423);
    await expect(locked!.json()).resolves.toEqual({
      error: {
        message: expect.any(String),
        type: 'encryption_locked',
        code: 'encryption_locked',
        param: null,
      },
    });
  });
});

describe('a representative gated /api route (env)', () => {
  const req = () => makeLocalRequest({ url: 'http://localhost/api/env?includeSecrets=false' });

  it('returns 423 while locked and succeeds after unlock', async () => {
    const { secure } = await load();
    await secure.initializeEncryption('pw');

    const { GET } = await import('@/app/api/env/route');

    const lockedRes = await GET(req());
    expect(lockedRes.status).toBe(423);
    await expect(lockedRes.json()).resolves.toEqual({ error: 'encryption_locked' });

    await secure.authenticate('pw');
    const okRes = await GET(req());
    expect(okRes.status).toBe(200);
    await expect(okRes.json()).resolves.toHaveProperty('variables');
  });

  it('is never gated in DEFAULT mode', async () => {
    const { secure } = await load();
    await seedLegacyDefault();
    await secure.initializeDefaultEncryption();
    const { GET } = await import('@/app/api/env/route');
    const res = await GET(req());
    expect(res.status).toBe(200);
  });
});

it('does not tell what is installed on this computer while locked', async () => {
  const { secure } = await load();
  await secure.initializeEncryption('pw');
  const { GET } = await import('@/app/api/setup/ai-cli/route');
  const res = await GET(makeLocalRequest({ url: 'http://localhost/api/setup/ai-cli' }));
  expect(res.status).toBe(423);
  await expect(res.json()).resolves.toEqual({ error: 'encryption_locked' });
});

describe('OpenAI-compatible /v1 route (models)', () => {
  it('returns an OpenAI-shaped 423 while locked', async () => {
    const { secure } = await load();
    await secure.initializeEncryption('pw');
    const { GET } = await import('@/app/v1/models/route');
    const res = await GET();
    expect(res.status).toBe(423);
    const body = await res.json();
    expect(body.error.code).toBe('encryption_locked');
    expect(body.error.type).toBe('encryption_locked');
  });
});

describe('a window in front of the lock', () => {
  it('hears that the keys were unlocked, on the stream that says only what changed', async () => {
    const { secure } = await load();
    const { followWorkspaceChanges } = await import('@/utils/workspaceChanges');
    const { GET } = await import('@/app/v1/chat/stream/route');
    await secure.initializeEncryption('pw');
    const controller = new AbortController();
    const ask = (query: string) => GET(new NextRequest(`http://localhost/v1/chat/stream${query}`, { headers: { host: 'localhost' }, signal: controller.signal }));
    expect((await ask('')).status).toBe(423);
    expect((await ask('?changes=only')).status).toBe(200);
    const forAllWindows = await ask('?list=0&chat=a&from=1&changes=too&fleet=');
    const reader = forAllWindows.body!.pipeThrough(new TextDecoderStream()).getReader();
    let said = '';
    while (!said.includes('event: hello\n') || !said.endsWith('\n\n')) said += (await reader.read()).value;
    expect(said).toContain('"from":{"chats":{}},"leftOut":["page","fleet"]');
    controller.abort();

    const told: string[] = [];
    const stop = followWorkspaceChanges((topic) => { told.push(topic); });
    await secure.authenticate('not it');
    expect(told).toEqual([]);
    await secure.authenticate('pw');
    expect(told).toContain('keys');
    stop();
  });
});

describe('SSE endpoint returns 423 immediately (no open stream)', () => {
  it('gates the conversation events stream while locked', async () => {
    const { secure } = await load();
    await secure.initializeEncryption('pw');
    const { GET } = await import(
      '@/app/v1/chat/conversations/[conversationId]/events/route'
    );
    const res = await GET({} as any, {
      params: Promise.resolve({ conversationId: 'abc' }),
    });
    expect(res.status).toBe(423);
    // A 423 must NOT be an event-stream (i.e. the stream was never opened).
    expect(res.headers.get('content-type') || '').not.toContain('text/event-stream');
  });
});

describe('deny-by-default coverage guard', () => {
  // Routes consciously kept reachable while locked so the UI can render the lock
  // screen and the external unlock route stays callable. Adding a route here is a
  // deliberate, reviewed decision.
  const ALLOWLIST = new Set(
    [
      'src/app/api/encryption/secure/route.ts',
      // Owner sign-in/logout has independent durable owner authority and must
      // work before encryption unlock; it returns no stored workspace secrets.
      // First-owner pairing authenticates its private one-time capability while locked.
      'src/app/api/owner/bootstrap/route.ts',
      'src/app/api/owner/session/route.ts',
      // Multi-user accounts (#574, #575) live in <data>/accounts/, outside every
      // workspace and its keyring. Signing in, tokens, people and teams must
      // work before anyone unlocks a workspace; they return no workspace data.
      'src/app/api/accounts/devices/route.ts',
      'src/app/api/accounts/mode/route.ts',
      'src/app/api/accounts/news/route.ts',
      'src/app/api/accounts/session/route.ts',
      'src/app/api/accounts/teams/route.ts',
      'src/app/api/accounts/tokens/route.ts',
      'src/app/api/accounts/users/route.ts',
      // Owner-authorized transfer restore writes only a fresh namespace under a
      // fresh recipient key; it cannot read or overwrite the locked source.
      'src/app/api/credential-transfer/restore/route.ts',
      // Owner + strict-loopback migration authenticates the explicit source
      // password or recovery journal while normal credential access is denied.
      'src/app/api/credential-migration/route.ts',
      'src/app/api/init/route.ts',
      // Installation-wide namespace discovery contains no workspace content and
      // must remain reachable so the locked shell can validate its active tab.
      'src/app/api/workspaces/route.ts',
      // The same for deleted workspaces: only their names and dates. A window
      // that was open in one offers it back before anybody unlocks another.
      'src/app/api/workspaces/deleted/route.ts',
      'src/app/api/workspaces/deleted/[name]/route.ts',
      // Strict-loopback instance proof contains no workspace data or bearer and
      // must permit discovery before storage migration/unlock has completed.
      'src/app/api/cloud/instance/route.ts',
      // Fleet peer protocol (#1883): installation-wide, authenticated by the
      // caller's signature (pairing by the invite proof), and returns no
      // workspace data. A call to anything else runs over loopback against the
      // target route, which keeps its own unlock check (a locked FLUJO answers 423).
      'src/app/api/fleet/protocol/card/route.ts',
      'src/app/api/fleet/protocol/inbox/route.ts',
      'src/app/api/fleet/protocol/pair/route.ts',
      'src/app/api/fleet/protocol/reply/route.ts',
      'src/app/api/fleet/protocol/rpc/route.ts',
      'src/app/api/fleet/protocol/unlink/route.ts',
      // Snapshot control has a separate strict-loopback + dedicated bearer
      // boundary. Status/abort/finalize must remain usable during encryption
      // transitions; USER snapshot capture itself refuses an unavailable DEK.
      'src/app/api/snapshot/abort/route.ts',
      'src/app/api/snapshot/begin/route.ts',
      'src/app/api/snapshot/download/route.ts',
      'src/app/api/snapshot/finalize/route.ts',
      'src/app/api/snapshot/info/route.ts',
      'src/app/api/snapshot/status/route.ts',
      // Bearer-protected bootstrap health must report locked/error state even
      // before workspace restoration or encryption initialization succeeds.
      'src/app/api/worker/status/route.ts',
      // Local-models (Ollama) onboarding: capability probe, model pull, and model
      // suggestion are secret-free and must work on FIRST LAUNCH, before encryption
      // is even configured. Registering the pulled model (POST /api/model) is what
      // carries the unlock requirement — see the comments in each route.
      'src/app/api/local-models/capability/route.ts',
      'src/app/api/local-models/pull/route.ts',
      'src/app/api/local-models/suggest/route.ts',
    ].map((p) => p.replace(/\\/g, '/'))
  );

  function findRouteFiles(dir: string, acc: string[] = []): string[] {
    for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) findRouteFiles(full, acc);
      else if (entry.name === 'route.ts') acc.push(full);
    }
    return acc;
  }

  const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];

  /** The exported methods of a route file that never reach `assertUnlocked`, also through its own helpers. */
  function ungatedMethods(file: string, source: string): string[] {
    const definitions = new Map<string, ts.Node[]>();
    const define = (name: string, node: ts.Node) => definitions.set(name, [...definitions.get(name) ?? [], node]);
    for (const statement of ts.createSourceFile(file, source, ts.ScriptTarget.Latest).statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) define(statement.name.text, statement);
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) define(declaration.name.text, declaration);
        }
      }
      if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) define(element.name.text, element);
      }
    }
    const reachesGate = (name: string, seen: Set<string>): boolean => {
      if (name === 'assertUnlocked') return true;
      if (seen.has(name)) return false;
      seen.add(name);
      const mentionsGate = (node: ts.Node): boolean => (ts.isIdentifier(node) && reachesGate(node.text, seen))
        || ts.forEachChild(node, child => mentionsGate(child) || undefined) === true;
      return (definitions.get(name) ?? []).some(mentionsGate);
    };
    const exported = METHODS.filter(method => definitions.has(method));
    return exported.length > 0 ? exported.filter(method => !reachesGate(method, new Set())) : ['no handler found'];
  }

  it('looks at each method of a route by itself', () => {
    const source = (deleteBody: string) => `
      async function shared() { return await assertUnlocked(); }
      export const GET = withWorkspaceRoute(async () => shared());
      export async function DELETE() { ${deleteBody} }`;
    expect(ungatedMethods('route.ts', source('return remove();'))).toEqual(['DELETE']);
    expect(ungatedMethods('route.ts', source('const locked = await assertUnlocked(); if (locked) return locked;'))).toEqual([]);
  });

  it('every method of every /api and /v1 route calls assertUnlocked or is allowlisted', () => {
    const root = process.cwd();
    const roots = ['src/app/api', 'src/app/v1'].map((d) => path.join(root, d));
    const files = roots.flatMap((d) => findRouteFiles(d));

    // Sanity: the tree must actually be discovered.
    expect(files.length).toBeGreaterThan(40);

    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(root, file).replace(/\\/g, '/');
      if (ALLOWLIST.has(rel)) continue;
      const src = fsSync.readFileSync(file, 'utf8');
      offenders.push(...ungatedMethods(file, src).map(method => `${method} ${rel}`));
    }

    if (offenders.length > 0) {
      throw new Error('These route methods never call assertUnlocked, so they answer while the workspace is locked:\n'
        + `${offenders.join('\n')}\n`
        + 'Start each handler with `const locked = await assertUnlocked(); if (locked) return locked;` '
        + "(import { assertUnlocked } from '@/utils/encryption/lockGate'; pass { openai: true } under /v1). "
        + 'Only a route that must work before unlock and returns no workspace data goes on ALLOWLIST above, with its reason.');
    }
  });
});
