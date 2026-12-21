// Answers FLUJO's fleet routes from the fixture, for page tests (mocked fetch) and the screenshot script
// (Playwright page.route). Only erasable TypeScript, so plain Node can load it.
import type { FleetCopyRequest, FleetMachineView, FleetOverview, FleetProvider } from '@/shared/types/fleet';
import type { CreationStep, CreationView } from '@/frontend/components/Fleet/routeShapes';
import type { FleetFixture } from './fleetFixture';

export interface FleetMockCall {
  method: string;
  path: string;
  body: unknown;
  ownerHeader: boolean;
}

export interface FleetMockAnswer {
  status: number;
  body: unknown;
}

export interface FleetMockOptions {
  empty?: boolean;
  /** GET /api/fleet fails after the first answer (the "couldn't refresh" banner). */
  failRefresh?: boolean;
  /** POST /api/fleet/links/preview is not there (the words show after linking instead). */
  noPreview?: boolean;
}

const CREATION_ORDER: CreationStep[] = ['prepare', 'create', 'boot', 'link', 'copy', 'done'];

export interface FleetMock {
  calls: FleetMockCall[];
  overview: () => FleetOverview;
  answer: (method: string, url: string, body: unknown, ownerHeader?: boolean) => FleetMockAnswer | null;
}

const LOCAL_MODELS = [
  { id: 'mdl-opus', name: 'claude-opus', displayName: 'Claude Opus', provider: 'claude-subscription' },
  { id: 'mdl-gpt', name: 'gpt-6.1', displayName: 'GPT 6.1', provider: 'codex' },
  { id: 'mdl-qwen', name: 'qwen3.5-coder', displayName: 'Qwen 3.5 Coder', provider: 'ollama' },
  { id: 'mdl-agy', name: 'gemini', displayName: 'Gemini (Antigravity)', provider: 'antigravity-cli' },
];
const LOCAL_FLOWS = [{ id: 'flow-research', name: 'Research assistant' }, { id: 'flow-review', name: 'Code reviewer' }];
const LOCAL_SERVERS = [{ name: 'github' }, { name: 'filesystem' }, { name: 'browser' }];

function problemAnswer(status: number, problem: unknown): FleetMockAnswer {
  return { status, body: { problem } };
}

export function createFleetMock(fixture: FleetFixture, options: FleetMockOptions = {}): FleetMock {
  const calls: FleetMockCall[] = [];
  let overview: FleetOverview = options.empty ? fixture.emptyOverview : fixture.overview;
  let overviewReads = 0;
  const allMachines = (): FleetMachineView[] => [overview.thisMachine, ...overview.machines];
  const machine = (id: string) => allMachines().find((entry) => entry.machineId === id) ?? null;
  let creations: CreationView[] = [];
  const join = (joined: FleetMachineView) => {
    overview = { ...overview, machines: [...overview.machines.filter((entry) => entry.machineId !== joined.machineId), joined] };
  };
  /** Every read of the creations moves a running one a step further, so progress shows without the live stream. */
  const advanceCreations = () => {
    creations = creations.map((entry) => {
      if (entry.state !== 'running') return entry;
      const next = CREATION_ORDER[Math.min(CREATION_ORDER.indexOf(entry.step) + 1, CREATION_ORDER.length - 1)];
      if (next !== 'done') return { ...entry, step: next };
      join({ ...fixture.linkedMachine, machineId: entry.machineId ?? 'm-cloud', name: entry.name ?? 'Cloud FLUJO', kind: entry.provider ?? 'modal' });
      return { ...entry, step: next, state: 'done' };
    });
  };

  const answer = (method: string, url: string, body: unknown, ownerHeader = false): FleetMockAnswer | null => {
    const path = new URL(url, 'http://flujo.test').pathname;
    calls.push({ method, path, body, ownerHeader });
    const parts = path.split('/').filter(Boolean);
    const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

    if (path === '/api/model' && method === 'GET') return { status: 200, body: LOCAL_MODELS };
    if (path === '/api/flow' && method === 'GET') return { status: 200, body: LOCAL_FLOWS };
    if (path === '/api/mcp/servers' && method === 'GET') return { status: 200, body: LOCAL_SERVERS };
    if (parts[0] === 'api' && parts[1] === 'ultrateam' && method === 'PATCH') return { status: 200, body: { ok: true } };
    if (parts[0] !== 'api' || parts[1] !== 'fleet') return null;

    if (path === '/api/fleet' && method === 'GET') {
      overviewReads += 1;
      if (options.failRefresh && overviewReads > 1) {
        return problemAnswer(502, { code: 'PEER_UNREACHABLE', message: 'FLUJO couldn’t reach Home server.', detail: 'connect ETIMEDOUT 192.168.1.20:4200', action: 'Check that Home server is on.', at: new Date().toISOString() });
      }
      return { status: 200, body: overview };
    }
    if (path === '/api/fleet/invites' && method === 'POST') return { status: 201, body: fixture.invite };
    if (path === '/api/fleet/this' && method === 'PATCH') {
      const name = typeof record.name === 'string' ? record.name : overview.thisMachine.name;
      overview = { ...overview, thisMachine: { ...overview.thisMachine, name } };
      return { status: 200, body: { card: { machineId: overview.thisMachine.machineId, name }, fingerprint: overview.thisMachine.fingerprint } };
    }
    if (path === '/api/fleet/links/preview' && method === 'POST') {
      return options.noPreview ? { status: 404, body: { error: 'Not found' } } : { status: 200, body: fixture.linkPreview };
    }
    if (path === '/api/fleet/links' && method === 'POST') {
      const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : undefined;
      join({ ...fixture.linkedMachine, ...(name ? { name } : {}) });
      return { status: 201, body: { ...fixture.linkAnswer, link: { ...fixture.linkAnswer.link, ...(name ? { localName: name } : {}) } } };
    }
    if (parts[2] === 'links' && parts[3]) {
      const target = machine(parts[3]);
      if (!target) return problemAnswer(404, { code: 'NOT_LINKED', message: 'That machine isn’t linked.', at: new Date().toISOString() });
      if (method === 'DELETE') {
        overview = { ...overview, machines: overview.machines.filter((entry) => entry.machineId !== parts[3]) };
        return { status: 200, body: { peerTold: target.state === 'online' } };
      }
      if (method === 'PATCH') {
        const name = typeof record.name === 'string' ? record.name : target.name;
        overview = { ...overview, machines: overview.machines.map((entry) => (entry.machineId === target.machineId ? { ...entry, name } : entry)) };
        return { status: 200, body: { link: { machineId: target.machineId, localName: name } } };
      }
    }
    if (path === '/api/fleet/machines' && method === 'GET') {
      const answer = { status: 200, body: { ...fixture.machinesInfo, creations } };
      advanceCreations();
      return answer;
    }
    if (path === '/api/fleet/machines' && method === 'POST') {
      const creationId = `cr-${creations.length + 1}`;
      const at = new Date().toISOString();
      creations = [...creations, {
        creationId,
        provider: record.provider as FleetProvider,
        name: String(record.name ?? 'Cloud FLUJO'),
        state: 'running',
        step: 'prepare',
        machineId: `m-cloud-${creations.length + 1}`,
        startedAt: at,
        updatedAt: at,
      } as CreationView];
      return { status: 202, body: { creationId } };
    }
    if (parts[2] === 'machines' && parts[3]) {
      const target = machine(parts[3]);
      if (!target) return problemAnswer(404, { code: 'MACHINE_NOT_FOUND', message: 'That machine is gone.', at: new Date().toISOString() });
      if (parts[4] === 'open' && method === 'POST') return { status: 200, body: { url: `http://127.0.0.1:1/fleet-open/${target.machineId}`, expiresAt: new Date(Date.now() + 60_000).toISOString() } };
      if (parts[4] === 'resources' && method === 'GET') return { status: 200, body: fixture.resources };
      if (parts[4] === 'use' && method === 'POST') {
        const name = String(record.id ?? 'item');
        return { status: 200, body: { kind: record.kind, machineId: target.machineId, localId: `local-${name}`, name: `${name} (${target.name})`, updated: false } };
      }
      if (parts[4] === 'copy' && method === 'POST') {
        const items: FleetCopyRequest['items'] = Array.isArray(record.items) ? record.items : [];
        return {
          status: 200,
          body: {
            results: items.map((item) => (item.kind === 'mcp-server' && item.id === 'browser'
              ? { item, ok: false, problem: { code: 'COPY_PARTIAL', message: 'browser needs Chrome, which isn’t installed there.', detail: 'spawn chromium ENOENT', action: 'Install Chrome on that machine, then copy browser again.', at: new Date().toISOString() } }
              : { item, ok: true })),
          },
        };
      }
      if (parts[4] === 'actions' && method === 'POST') {
        if (record.action === 'delete') {
          overview = { ...overview, machines: overview.machines.filter((entry) => entry.machineId !== target.machineId) };
          return { status: 200, body: { machineId: target.machineId, state: 'deleting' } };
        }
        if (record.action === 'wake' && target.machineId === 'm-runpod') return problemAnswer(402, target.problem);
        const state = record.action === 'sleep' ? 'sleeping' : 'online';
        return { status: 200, body: { machineId: target.machineId, state } };
      }
    }
    if (path === '/api/fleet/accounts' && method === 'GET') return { status: 200, body: { accounts: overview.accounts } };
    if (path === '/api/fleet/accounts' && method === 'POST') {
      if (record.provider === 'runpod') return problemAnswer(401, fixture.runpodRefusal);
      const account = { accountId: `acc-new-${String(record.provider)}`, provider: record.provider, label: String(record.label ?? record.provider), status: 'linked', identity: 'you@example.test', checkedAt: new Date().toISOString() };
      overview = { ...overview, accounts: [...overview.accounts, account as FleetOverview['accounts'][number]] };
      return { status: 201, body: { account } };
    }
    if (path === '/api/fleet/accounts/modal-profile') {
      if (method === 'GET') return { status: 200, body: fixture.modalProfile };
      const account = { accountId: 'acc-modal-profile', provider: 'modal', label: 'Modal (studio-lab)', status: 'linked', identity: 'workspace studio-lab', balanceUsd: 23.4, checkedAt: new Date().toISOString() };
      overview = { ...overview, accounts: [...overview.accounts, account as FleetOverview['accounts'][number]] };
      return { status: 201, body: { account } };
    }
    if (parts[2] === 'accounts' && parts[3]) {
      const account = overview.accounts.find((entry) => entry.accountId === parts[3]);
      if (!account) return problemAnswer(404, { code: 'ACCOUNT_NOT_LINKED', message: 'That account is not linked.', at: new Date().toISOString() });
      if (parts[4] === 'check' && method === 'POST') return { status: 200, body: { account } };
      if (method === 'DELETE') {
        overview = { ...overview, accounts: overview.accounts.filter((entry) => entry.accountId !== account.accountId) };
        return { status: 200, body: { ok: true } };
      }
    }
    if (parts[2] === 'swarms' && parts[4] === 'action' && method === 'POST') return { status: 200, body: { ok: true } };
    return { status: 404, body: { error: `No fixture for ${method} ${path}` } };
  };

  return { calls, overview: () => overview, answer };
}
