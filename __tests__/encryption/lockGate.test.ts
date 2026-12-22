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
  await fs.rm(tmpDir, { recursive: true, force: true });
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
      'src/app/api/accounts/mode/route.ts',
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

  const GATED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

  function hasExportModifier(statement: ts.Statement): boolean {
    return ts.canHaveModifiers(statement)
      && Boolean(ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
  }

  function unprotectedMethodsInRoute(filePath: string, src: string): string[] {
    const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true);
    const defs = new Map<string, ts.Node>();
    const exported = new Map<string, ts.Node | undefined>();

    for (const statement of sf.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
        defs.set(statement.name.text, statement.body);
      } else if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.initializer) {
            defs.set(decl.name.text, decl.initializer);
          }
        }
      }
    }

    for (const statement of sf.statements) {
      if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const el of statement.exportClause.elements) {
          if (GATED_METHODS.has(el.name.text)) {
            const localName = el.propertyName ? el.propertyName.text : el.name.text;
            exported.set(el.name.text, defs.get(localName));
          }
        }
      } else if (hasExportModifier(statement)) {
        if (ts.isFunctionDeclaration(statement) && statement.name && GATED_METHODS.has(statement.name.text)) {
          if (statement.body) {
            exported.set(statement.name.text, statement.body);
          } else if (!exported.has(statement.name.text)) {
            exported.set(statement.name.text, defs.get(statement.name.text));
          }
        } else if (ts.isVariableStatement(statement)) {
          for (const decl of statement.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && GATED_METHODS.has(decl.name.text)) {
              exported.set(decl.name.text, decl.initializer);
            }
          }
        }
      }
    }

    const callsAssertUnlocked = (rootNode: ts.Node | undefined, visited = new Set<string>()): boolean => {
      if (!rootNode) return false;
      let found = false;
      const visit = (node: ts.Node): void => {
        if (found) return;
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'assertUnlocked') {
          found = true;
          return;
        }
        if (ts.isIdentifier(node) && !visited.has(node.text) && defs.has(node.text)) {
          visited.add(node.text);
          if (callsAssertUnlocked(defs.get(node.text), visited)) {
            found = true;
            return;
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(rootNode);
      return found;
    };

    if (exported.size === 0) {
      const hasOptionsOnly = sf.statements.some(statement =>
        hasExportModifier(statement)
        && ((ts.isFunctionDeclaration(statement) && statement.name?.text === 'OPTIONS')
          || (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(
            d => ts.isIdentifier(d.name) && d.name.text === 'OPTIONS',
          ))));
      return hasOptionsOnly ? [] : ['<no exported handler>'];
    }

    const missing: string[] = [];
    for (const [method, node] of exported.entries()) {
      if (!callsAssertUnlocked(node, new Set([method]))) {
        missing.push(method);
      }
    }
    return missing;
  }

  it('every exported HTTP method in /api and /v1 routes calls assertUnlocked or is allowlisted', () => {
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
      const missingMethods = unprotectedMethodsInRoute(file, src);
      for (const method of missingMethods) {
        offenders.push(`${rel} (${method})`);
      }
    }

    if (offenders.length > 0) {
      throw new Error('These routes never call assertUnlocked, so they serve data while the workspace is locked:\n'
        + `${offenders.join('\n')}\n`
        + 'Start each handler with `const locked = await assertUnlocked(); if (locked) return locked;` '
        + "(import { assertUnlocked } from '@/utils/encryption/lockGate'; pass { openai: true } under /v1). "
        + 'Only a route that must work before unlock and returns no workspace data goes on ALLOWLIST above, with its reason.');
    }
  });
});
