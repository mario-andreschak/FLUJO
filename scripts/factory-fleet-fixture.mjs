// E2E fixture for FLUJO#1817: FACTORY's real fleet operator and real fleet view server (control door), on a fleet
// whose cloud provider (Fly) is a stand-in, the same way FACTORY's own tests run it. Nothing leaves this machine.
//   node scripts/factory-fleet-fixture.mjs <FACTORY checkout> <work dir> <port>
// Writes <work dir>/viewer.token and control.token, then serves 127.0.0.1:<port>/v1/fleets with fleet "velita-a".
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const without = (value, names) => Object.fromEntries(Object.entries(value).filter(([key]) => !names.includes(key)));

const [factoryDir, workDir, port] = process.argv.slice(2);
const load = path => import(pathToFileURL(join(resolve(factoryDir), path)).href);
const { validateCloudLitePlan, secret, hash } = await load('src/cloud-lite/protocol.mjs');
const { FactoryCloudLiteFleet, RUNTIME_SETTINGS_COMMAND } = await load('src/cloud-lite/fleet.mjs');
const { createFleetOperator, createFleetPresentationServer } = await load('src/fleet-operator/index.mjs');
const { teamsOf } = await load('src/issue-intake/index.mjs');

mkdirSync(workDir, { recursive: true });
const token = () => randomBytes(32).toString('base64url');
const viewer = token(), control = token();
writeFileSync(join(workDir, 'viewer.token'), viewer);
writeFileSync(join(workDir, 'control.token'), control);

// Fly as FACTORY's tests model it: machines keep state and settings, start/stop change the state.
function fakeFly() {
  const state = { machines: [], versions: [] };
  const value = (args, name) => args[args.indexOf(name) + 1];
  const effortOf = v => JSON.parse(Buffer.from(v, 'base64').toString()).plan.reasoningEffort;
  const run = async (args, options = {}) => {
    const [noun, verb] = args;
    if (noun === 'secrets' && verb === 'import') { state.versions.push(options.input.trim().split('=').slice(1).join('=')); return ''; }
    if (noun === 'machine' && verb === 'exec' && args[3] === RUNTIME_SETTINGS_COMMAND) {
      const machine = state.machines.find(item => item.id === args[2]);
      const seen = machine.state !== 'started' ? { runtime: 'starting' } : { runtime: 'running', settingsSha256: hash(machine.secret), reasoningEffort: effortOf(machine.secret) };
      return `FACTORY_RUNTIME_SETTINGS ${JSON.stringify(seen)}\n`;
    }
    if (noun === 'volumes') return JSON.stringify({ id: `vol_${Math.random().toString(36).slice(2)}` });
    if (noun === 'machine' && verb === 'list') {
      const listed = JSON.stringify(state.machines.map(machine => without(machine, ['settling', 'secret'])));
      for (const machine of state.machines) if (machine.state === 'replacing' && --machine.settling <= 0) machine.state = 'started';
      return listed;
    }
    if (noun === 'machine' && verb === 'update') {
      const machine = state.machines.find(item => item.id === args[2]);
      machine.config = JSON.parse(readFileSync(value(args, '--machine-config'), 'utf8'));
      machine.secret = state.versions.at(-1);
      if (!args.includes('--skip-start')) { machine.state = 'replacing'; machine.settling = 1; } else machine.state = 'created';
      return '';
    }
    if (noun === 'machine' && verb === 'start') { state.machines.find(item => item.id === args[2]).state = 'started'; return ''; }
    if (noun === 'machine' && verb === 'stop') { state.machines.find(item => item.id === args[2]).state = 'stopped'; return ''; }
    return '';
  };
  const infrastructure = { run, buildMachineConfig: () => ({ init: { cmd: ['upstream-runtime'] }, services: [] }),
    createMachine: async ({ name, config }) => { const kept = without(config, ['files']); state.machines.push({ id: `machine${state.machines.length}`, name, state: 'started', config: structuredClone(kept), secret: state.versions.at(-1) }); } };
  return { state, infrastructure };
}

const provider = { id: 'selfhosted', name: 'Self-hosted model', envKey: 'SELF_HOSTED_MODEL_KEY', model: 'qwen4',
  baseUrls: ['https://model-a.example.test/v1'], contextWindow: 262144, autoCompactTokenLimit: 80000, efforts: ['medium', 'high', 'xhigh'] };
const plan = validateCloudLitePlan({ runId: 'e2e-1817', app: 'gs-e2e-1817', repository: 'flujo-app/velita', goal: 'Fix the Velita issues',
  machines: 2, agentsPerMachine: 2, model: 'qwen4', subagentModel: 'qwen4', modelProvider: provider, reasoningEffort: 'high' });
const fly = fakeFly();
const fleetDir = join(workDir, 'fleet');
const bundlePath = join(workDir, 'sdk.tgz'); writeFileSync(bundlePath, 'sdk-bytes');
const keys = { providerKey: secret(), deployKey: ['-----BEGIN', 'OPENSSH PRIVATE KEY-----\nfixture-only\n-----END', 'OPENSSH PRIVATE KEY-----\n'].join(' ') };
const fleet = new FactoryCloudLiteFleet({ directory: fleetDir, infrastructure: fly.infrastructure });
await fleet.deploy(plan, { image: 'ghcr.io/example/worker@sha256:' + 'a'.repeat(64), bundlePath, ...keys });
// The coordinator on m0: agents and two board tasks that are pieces of GitHub issues.
fleet.request = async path => {
  if (path !== '/operator/status') throw new Error(`Unexpected ${path}`);
  if (fly.state.machines[0].state !== 'started') throw new Error('Original coordinator Machine is not started.');
  const live = fleet.state.plan;
  return { traceSequence: 0, plan: live,
    agents: Array.from({ length: live.machines * live.agentsPerMachine }, (_, index) => {
      const m = Math.floor(index / live.agentsPerMachine);
      return { id: `m${m}-a${index % live.agentsPerMachine}`, machine: `m${m}`, role: 'builder', nativeRuntime: { threadStatus: 'idle', turnStatus: index === 1 ? 'inProgress' : 'completed' } };
    }),
    workflows: [
      { taskId: 'velita-412', problem: 'Fix the captions on portrait phones', assignee: 'm0-a1', status: 'running' },
      { taskId: 'velita-7', problem: 'Spanish voice greets in English', assignee: 'm1-a0', status: 'ready' },
    ] };
};
// An issue intake with two pieces; cancel and retry change them as the real intake would.
const records = { 'velita-412': { taskId: 'velita-412', issue: 412, status: 'working' }, 'velita-7': { taskId: 'velita-7', issue: 7, status: 'assigned' } };
const intake = { records, teamsOf, cfg: { label: 'swarm' },
  async tick() { return { queue: [{ key: '412' }, { key: '7' }, { key: '33' }], events: [] }; },
  async cancelTask(taskId) { records[taskId].status = 'cancelled'; return `${taskId} cancelled: it waits for a person.`; },
  async retryTask(taskId, { freshTeam }) { records[taskId].status = 'assigned'; return `${taskId} sent round again${freshTeam ? ' with a fresh team' : ''}.`; } };
const operator = createFleetOperator({ fleet, keys: () => keys, bundlePath, intervalMs: 4000, pollMs: 1, intake });
const controller = new AbortController();
operator.run({ signal: controller.signal }).catch(error => { console.error('operator stopped:', error.message); process.exit(1); });

const server = createFleetPresentationServer({ token: viewer, controlToken: control, fleets: [{ id: 'velita-a', directory: fleetDir }] });
server.listen(Number(port), '127.0.0.1', () => console.log(`fleet fixture ready on 127.0.0.1:${port}`));
process.on('SIGTERM', () => { controller.abort(); server.close(); process.exit(0); });
