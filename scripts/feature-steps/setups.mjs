// What scripts/feature-steps/run.mjs prepares before a step file runs, keyed by the file's name in
// docs/feature-map/steps/. A bullet marked "(needs …)" there must have an entry here whose
// `provides` says, in plain words, what it sets up.
//
// An entry may have:
//   provides  what it sets up (required for "needs" bullets)
//   env       launch settings for the FLUJO the file runs on; values may be functions of { root }
//   before    async ({ baseUrl, dataDir, stub, root, log }) → { route?, cleanup?, ...anything after() needs }
//   after     async ({ baseUrl, dataDir, page, prepared }) → checks what the steps changed, beyond the screen
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { freePort } from '../flujo-drive.mjs';
import { STUB_MODEL_ID, startStubModel } from '../first-journey/stub-model.mjs';
import { startStandInRegistry } from './stand-in-registry.mjs';

const WAIT = 120_000;

export async function api(baseUrl, route, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(new URL(route, baseUrl), {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(WAIT),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} answered ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : undefined;
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

export const STUB_MODEL = Object.freeze({ id: 'feature-steps-model', displayName: 'Local stand-in AI' });

/** Connects the local stand-in model, as "AI models" would; the built-in FLUJO agent adopts the first one. */
export async function connectStubModel({ baseUrl, stub }) {
  const models = await api(baseUrl, '/api/model');
  if ((Array.isArray(models) ? models : models?.models ?? []).some((model) => model.id === STUB_MODEL.id)) return;
  await api(baseUrl, '/api/model', {
    id: STUB_MODEL.id, name: STUB_MODEL_ID, displayName: STUB_MODEL.displayName, provider: 'openai', adapter: 'openai',
    ApiKey: 'stand-in-key-not-a-secret', baseUrl: stub.url,
  });
}

const node = (id, type, properties = {}, label = `${type} step`) => ({ id, type, position: { x: 0, y: 0 }, data: { type, label, properties } });
const edge = (source, target, edgeType = 'standard') => ({ id: `${source}->${target}`, source, target, type: 'custom', data: { edgeType } });

/** start → AI step on the stand-in model → finish; runnable, so a Persona may use it as its Core Flow. */
export function aiAgent(id, name, extraNodes = [], extraEdges = []) {
  const nodes = [node(`${id}-start`, 'start'), node(`${id}-ai`, 'process', { boundModel: STUB_MODEL.id, inputMode: 'full-history' }, 'Answer'),
    node(`${id}-finish`, 'finish'), ...extraNodes];
  return { id, name, nodes, edges: [edge(`${id}-start`, `${id}-ai`), edge(`${id}-ai`, `${id}-finish`), ...extraEdges] };
}

/** start → finish: the smallest agent FLUJO saves. */
export function plainAgent(id, name) {
  return { id, name, nodes: [node(`${id}-start`, 'start'), node(`${id}-finish`, 'finish')], edges: [edge(`${id}-start`, `${id}-finish`)] };
}

/** An agent whose step asks another agent. */
export function callingAgent(id, name, calls) {
  return {
    id, name,
    nodes: [node(`${id}-start`, 'start'), node(`${id}-call`, 'subflow', { subflowId: calls }, 'Ask another agent'), node(`${id}-finish`, 'finish')],
    edges: [edge(`${id}-start`, `${id}-call`), edge(`${id}-call`, `${id}-finish`)],
  };
}

/** An agent whose AI step uses one app. */
export function appAgent(id, name, server, tools = ['hello']) {
  return aiAgent(id, name, [node(`${id}-app`, 'mcp', { boundServer: server, enabledTools: tools }, server)], [edge(`${id}-ai`, `${id}-app`, 'mcp')]);
}

/** An agent whose AI step always offers code mode (`run_tool_script`) over one app. */
export function codeModeAgent(id, name, server, tools = ['hello']) {
  const agent = appAgent(id, name, server, tools);
  return {
    ...agent,
    nodes: agent.nodes.map((step) => (step.id === `${id}-ai`
      ? { ...step, data: { ...step.data, properties: { ...step.data.properties, codeMode: 'on' } } }
      : step)),
  };
}

const flowById = async (baseUrl, id) => api(baseUrl, `/api/flow/${encodeURIComponent(id)}`).catch(() => null);
const flowStep = (flow, type) => flow?.nodes.find((candidate) => candidate.type === type);

/** The tiny "hello" server of the bundle fixture, connected as a local app that runs in its own folder. */
async function addHelloApp(baseUrl, root, name) {
  const folder = path.join(root, '__tests__/mcp/fixtures/mcpb-hello/server');
  await api(baseUrl, '/api/mcp/servers', {
    name, transport: 'stdio', command: 'node', args: [path.join(folder, 'index.js')], cwd: folder, env: {}, disabled: false,
  });
}

const POLITE = 'Always say please.';
/** An AI for tests of agents: it calls the agent's tool, is polite when told to, and writes, judges and learns when asked to. */
function improvingPlan({ messages = [], tools = [] }) {
  const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
  const answer = (content) => ({ role: 'assistant', content });
  if (system.startsWith('You improve')) return answer(JSON.stringify({ prompt: POLITE, rationale: 'The answers were not polite.' }));
  if (system.startsWith('Extract one')) return answer('{"lesson":"Ask for polite words."}');
  if (system.startsWith('You are a fixed')) {
    const polite = JSON.stringify(messages.at(-1)).includes('please.');
    return answer(JSON.stringify({ quality: polite ? 4 : 1, compliant: true, explanation: polite ? 'Polite and complete.' : 'Not polite.' }));
  }
  const result = messages.filter((message) => message.role === 'tool').at(-1)?.content;
  const hello = tools.find((tool) => tool.function.name.endsWith('hello'))?.function.name;
  if (hello && !result) return { ...answer(null), tool_calls: [{ id: 'call_hello', type: 'function', function: { name: hello, arguments: '{"name":"Ana"}' } }] };
  return answer(`${system.includes(POLITE) ? 'Here you are, please.' : 'Here.'} ${result ?? ''}`);
}

/** The checks share a FLUJO: a Persona goes away after its own check, so the next one finds a single "Open desk". */
const deletePersona = (baseUrl, id) => api(baseUrl, `/v1/personas/${id}`, undefined, 'DELETE');

async function withMia({ baseUrl, stub }) {
  await connectStubModel({ baseUrl, stub });
  const role = await api(baseUrl, '/v1/roles', { name: 'Reader', prompt: 'You read books aloud.' });
  const { persona } = await api(baseUrl, '/v1/personas', {
    name: 'Mia', mission: 'Reads books aloud.', roleVersionId: role.currentVersionId, idempotencyKey: `feature-steps-mia-${Date.now()}`,
  });
  return { personaId: persona.id, cleanup: () => deletePersona(baseUrl, persona.id) };
}

const WEATHER_PACKAGE = 'feature-check/weather';

/** An agent with an app that needs a key, on the stand-in model. */
function weatherPackage(version, port, agentName = 'Weather helper') {
  return {
    schemaVersion: 1, id: WEATHER_PACKAGE, name: 'Weather package', version, publisher: 'feature-check',
    description: 'An agent that looks up the weather with an app that needs a key.', tags: ['weather'],
    secrets: [{ name: 'WEATHER_KEY', description: 'Weather key', required: true }],
    mcpServers: [{
      name: 'weather', transport: 'streamable', installOrigin: { sourceType: 'remote', url: `http://127.0.0.1:${port}/mcp` },
      envDeclarations: [], headerDeclarations: [{ name: 'Authorization', isSecret: true, secretRef: 'WEATHER_KEY' }],
    }],
    models: [{
      id: STUB_MODEL.id, name: STUB_MODEL_ID, displayName: STUB_MODEL.displayName, provider: 'openai', adapter: 'openai',
      apiKeyRef: { kind: 'none' },
    }],
    flows: [{ flow: appAgent('weather-helper', agentName, 'weather', ['where']) }],
    plannedExecutions: [],
  };
}

/** The weather service and a registry with its package and enough others to need scrolling. */
async function weatherWorld({ baseUrl, stub, root }) {
  await connectStubModel({ baseUrl, stub });
  const port = await freePort();
  const services = [];
  const startService = (servicePort, tools = '') => services.push(spawn(process.execPath,
    [path.join(root, '__tests__/mcp/fixtures/httpToolServer.mjs'), '--port', String(servicePort)],
    { stdio: 'inherit', env: { ...process.env, NEEDED_HEADER_KEY: 'weather', MORE_TOOLS: tools } }));
  startService(port);
  const others = Array.from({ length: 44 }, (_, index) => `Sample package ${String(index + 1).padStart(2, '0')}`);
  const registry = await startStandInRegistry(new Map([
    ...others.map((name) => [`feature-check/${name.replaceAll(' ', '-').toLowerCase()}`, { name, version: '1.0.0', description: 'One of many.' }]),
    [WEATHER_PACKAGE, weatherPackage('1.0.0', port)],
  ]));
  await api(baseUrl, '/api/registry/settings', { baseUrl: registry.url });
  const cleanup = async () => {
    const { packages } = await api(baseUrl, '/api/packages/installed');
    if (packages.some((pkg) => pkg.packageName === 'Weather package')) await api(baseUrl, '/api/packages/uninstall', { packageName: 'Weather package' });
    for (const service of services) service.kill();
    await registry.close();
  };
  return { registry, startService, cleanup };
}

const appNames = async (baseUrl) => {
  const servers = await api(baseUrl, '/api/mcp/servers');
  return (Array.isArray(servers) ? servers : servers?.servers ?? []).map((server) => server.name);
};

const WITH_AI = {
  provides: 'the local stand-in model, which the built-in FLUJO agent adopts as its AI',
  async before({ baseUrl, stub }) {
    await connectStubModel({ baseUrl, stub });
    return {};
  },
};

export const SETUPS = {
  'improve-agents-journey.json': {
    provides: 'an AI stand-in that can improve instructions, a local app "greeter" and an agent "Shop helper" with three answered chats that used it',
    async before({ baseUrl, root }) {
      const ai = await startStubModel({ plan: improvingPlan });
      try {
        await api(baseUrl, '/api/model', { id: 'improving-ai', name: STUB_MODEL_ID, displayName: 'Improving AI', provider: 'openai', adapter: 'openai',
          ApiKey: 'stand-in-key-not-a-secret', baseUrl: ai.url });
        await addHelloApp(baseUrl, root, 'greeter');
        const agent = appAgent('shop-helper', 'Shop helper', 'greeter');
        Object.assign(flowStep(agent, 'process').data.properties, { boundModel: 'improving-ai', promptTemplate: 'Answer the customer.' });
        await api(baseUrl, '/api/flow', agent);
        for (const question of ['When do you open?', 'Do you ship to Spain?', 'Can I return shoes?']) {
          await api(baseUrl, '/v1/chat/completions', { model: 'flow-Shop helper', messages: [{ role: 'user', content: question }] });
        }
        return { cleanup: () => ai.close() };
      } catch (error) {
        await ai.close();
        throw error;
      }
    },
    async after({ baseUrl }) {
      const step = flowStep(await flowById(baseUrl, 'shop-helper'), 'process');
      expect(step.data.properties.promptTemplate === 'Answer the customer.', `After going back the agent should have its own instructions, but has: ${step.data.properties.promptTemplate}`);
      const { runs } = await api(baseUrl, '/api/harness');
      const { candidates } = await api(baseUrl, `/api/harness/${runs[0].id}?download=1`);
      const calls = candidates.flatMap((candidate) => candidate.probes.flatMap((probe) => probe.toolTrace));
      expect(calls.length > 0 && calls.every((call) => call.answeredBy === 'recorded'), `The test should only use recorded answers of "greeter", but had: ${JSON.stringify(calls)}`);
    },
  },
  'connected-apps-bundle-install.json': {
    async after({ dataDir }) {
      const folder = path.join(dataDir, 'workspaces', 'default-workspace', 'mcp-servers', 'mcpb', 'hello-bundle');
      expect(existsSync(folder), `The hello-bundle app is in the trash without its bundle folder: ${folder}`);
    },
  },
  'connected-apps-bundle-signed.json': {
    provides: 'a FLUJO started with NODE_EXTRA_CA_CERTS naming the test signing authority, so the test signature counts as checked',
    env: { NODE_EXTRA_CA_CERTS: ({ root }) => path.join(root, '__tests__/mcp/fixtures/mcpb-signed/test-root-ca.pem') },
  },
  'connected-apps-over-http.json': {
    provides: 'a local app "http-app" whose program answers over HTTP on the port FLUJO gives it',
    async before({ baseUrl, dataDir, root }) {
      const pidFile = path.join(dataDir, 'http-app.pids');
      await api(baseUrl, '/api/mcp/servers', {
        name: 'http-app', transport: 'stdio', command: 'node',
        args: [path.join(root, '__tests__/mcp/fixtures/httpToolServer.mjs'), '--port', '${port}'],
        env: { PID_FILE: pidFile }, http: { url: 'http://127.0.0.1:${port}/mcp', type: 'streamable' }, disabled: false,
      });
      return { pidFile };
    },
    async after({ prepared }) {
      const pids = readFileSync(prepared.pidFile, 'utf8').trim().split('\n').map(Number);
      expect(pids.length >= 4, `Restarting "http-app" should start its program again, but it ran ${pids.length / 2} time(s).`);
      const running = () => pids.filter((pid) => { try { return process.kill(pid, 0); } catch { return false; } });
      for (let tries = 0; running().length > 0 && tries < 40; tries += 1) await new Promise((resolve) => { setTimeout(resolve, 250); });
      expect(running().length === 0, `Programs of "http-app" still run after "Delete app": ${running().join(', ')}`);
    },
  },
  'connected-apps-delete-in-use.json': {
    provides: 'a local app "notes-app" and an agent whose step uses it',
    async before({ baseUrl, stub, root }) {
      await connectStubModel({ baseUrl, stub });
      await addHelloApp(baseUrl, root, 'notes-app');
      await api(baseUrl, '/api/flow', appAgent('notes-helper', 'Notes helper', 'notes-app'));
      return {};
    },
    async after({ baseUrl }) {
      const servers = await api(baseUrl, '/api/mcp/servers');
      const names = (Array.isArray(servers) ? servers : servers?.servers ?? []).map((server) => server.name);
      expect(names.includes('notes-app'), `"notes-app" did not come back after "Restore": ${names.join(', ')}`);
      const helper = flowStep(await flowById(baseUrl, 'notes-helper'), 'mcp');
      expect(helper?.data.properties.boundServer === 'notes-app', `"Notes helper" should still use notes-app, not ${helper?.data.properties.boundServer}`);
    },
  },
  'help-page.json': WITH_AI,
  'help-ask.json': WITH_AI,
  'meetings-start-and-follow.json': WITH_AI,
  'agents-system-prompt-run.json': WITH_AI,
  'agents-code-mode-run.json': {
    provides: 'the stand-in model, a local app "hello-app" and an agent "Code mode helper" whose AI step has code mode on',
    async before({ baseUrl, stub, root }) {
      await connectStubModel({ baseUrl, stub });
      await addHelloApp(baseUrl, root, 'hello-app');
      await api(baseUrl, '/api/flow', codeModeAgent('code-mode-helper', 'Code mode helper', 'hello-app'));
      return {};
    },
  },
  'agents-code-mode-live-output.json': {
    provides: 'the stand-in model and an agent "Live output helper" whose AI step has code mode on over the built-in Bash app\'s `run` tool, removed again afterwards so later checks see `bash` used only by the built-in agent',
    async before({ baseUrl, stub }) {
      await connectStubModel({ baseUrl, stub });
      await api(baseUrl, '/api/flow', codeModeAgent('live-output-helper', 'Live output helper', 'bash', ['run']));
      return { cleanup: () => api(baseUrl, '/api/flow/live-output-helper', undefined, 'DELETE') };
    },
  },
  'roles-template.json': WITH_AI,
  'personas-create.json': {
    provides: 'the stand-in model',
    async before({ baseUrl, stub }) {
      await connectStubModel({ baseUrl, stub });
      return {};
    },
    async after({ baseUrl }) {
      const personas = await api(baseUrl, '/v1/personas');
      const bea = personas.find(({ name }) => name === 'Bea');
      expect(bea?.mission === 'Keeps the garden notes.', `"Bea" should keep the garden notes, but there is ${JSON.stringify(bea)}`);
      await deletePersona(baseUrl, bea.id);
    },
  },
  'personas-memory-bring-back.json': {
    provides: 'the stand-in model and an agent with memory "Mia" made from the template "Reader"',
    before: withMia,
  },
  'personas-task-bring-back.json': {
    provides: 'the stand-in model and an agent with memory "Mia" made from the template "Reader"',
    before: withMia,
  },
  'personas-version-bring-back.json': {
    provides: 'the stand-in model and an agent with memory "Mia" made from the template "Reader"',
    before: withMia,
    async after({ baseUrl, prepared }) {
      const { persona } = await api(baseUrl, `/v1/personas/${prepared.personaId}`);
      expect(persona.mission === 'Read every new book.', `Mia should be for "Read every new book." again, but is for "${persona.mission}"`);
    },
  },
  'personas-delete-bring-back.json': {
    provides: 'the stand-in model and an agent with memory "Mia" made from the template "Reader"',
    before: withMia,
    async after({ baseUrl, prepared }) {
      const { persona } = await api(baseUrl, `/v1/personas/${prepared.personaId}`);
      expect(persona.name === 'Mia', 'Mia should be back after "Bring back".');
    },
  },
  'agents-delete-in-use.json': {
    provides: 'the stand-in model, an agent "Research", an agent "Coordinator" that asks "Research", '
      + 'a switched-on automation "Morning research" that runs it, and an agent with memory "Jim" made from the template "Researcher"',
    async before({ baseUrl, stub }) {
      await connectStubModel({ baseUrl, stub });
      await api(baseUrl, '/api/flow', aiAgent('research', 'Research'));
      await api(baseUrl, '/api/flow', callingAgent('coordinator', 'Coordinator', 'research'));
      const { execution } = await api(baseUrl, '/api/planned-executions', {
        name: 'Morning research', enabled: true, flowId: 'research', prompt: 'Look up what changed overnight.',
        trigger: { type: 'schedule', cron: '0 3 1 1 *' },
      });
      const role = await api(baseUrl, '/v1/roles', { name: 'Researcher', prompt: 'You research topics carefully and report back.' });
      const { persona } = await api(baseUrl, '/v1/personas', { name: 'Jim', roleVersionId: role.currentVersionId, idempotencyKey: 'feature-steps-jim' });
      return { executionId: execution.id, personaId: persona.id, cleanup: () => deletePersona(baseUrl, persona.id) };
    },
    async after({ baseUrl, prepared }) {
      expect(await flowById(baseUrl, 'research'), 'The agent "Research" did not come back after "Restore".');
      const coordinator = flowStep(await flowById(baseUrl, 'coordinator'), 'subflow');
      expect(coordinator?.data.properties.subflowId === 'research', `"Coordinator" should still ask Research, but asks ${coordinator?.data.properties.subflowId}`);
      const { executions = [] } = await api(baseUrl, '/api/planned-executions');
      const automation = executions.map((entry) => entry.execution ?? entry).find((entry) => entry.id === prepared.executionId);
      expect(automation?.enabled && automation.flowId === 'research', 'The automation "Morning research" should still be on and run Research.');
      const { persona } = await api(baseUrl, `/v1/personas/${prepared.personaId}`);
      expect(persona.composition.coreFlowRef === 'research', `Jim should still work with Research, but has ${persona.composition.coreFlowRef}.`);
    },
  },
  'automations-list.json': {
    provides: 'the local stand-in model, which the built-in FLUJO agent adopts as its AI',
    async before({ baseUrl, stub }) {
      await connectStubModel({ baseUrl, stub });
      return {};
    },
    async after({ baseUrl }) {
      const { executions = [], paused } = await api(baseUrl, '/api/planned-executions');
      const automation = executions.find(({ execution }) => execution.name === 'Morning news');
      expect(automation?.execution.enabled && !paused, 'The automation "Morning news" should be back and switched on.');
      expect(automation.lastRun?.status === 'completed', `Its last run should be done, but is ${automation.lastRun?.status}.`);
    },
  },
  'automations-day-and-map.json': {
    provides: 'an automation "Morning news" that asks the built-in FLUJO agent every day at 08:00',
    async before({ baseUrl }) {
      const flows = await api(baseUrl, '/api/flow');
      const flujo = (Array.isArray(flows) ? flows : flows.flows).find(({ name }) => name === 'FLUJO');
      const { execution } = await api(baseUrl, '/api/planned-executions', {
        name: 'Morning news', enabled: true, flowId: flujo.id, prompt: 'Say good morning.', trigger: { type: 'schedule', cron: '0 8 * * *' },
      });
      return { cleanup: () => api(baseUrl, `/api/planned-executions/${execution.id}`, undefined, 'DELETE') };
    },
  },
  'packages-install-and-use.json': {
    provides: 'the stand-in model, a small online app that needs a key, and a local stand-in registry with 45 packages, '
      + 'one of which ("Weather package") brings an agent that uses this app',
    before: weatherWorld,
  },
  'packages-needs-key.json': {
    provides: 'the same stand-ins as packages-install-and-use.json',
    before: weatherWorld,
  },
  'packages-update-uninstall.json': {
    provides: 'the same stand-ins as packages-install-and-use.json, with version 1.0.0 of "Weather package" installed and 1.1.0 published since, whose app is at another address and has one tool more',
    async before(context) {
      const world = await weatherWorld(context);
      try {
        const installed = await api(context.baseUrl, '/api/packages/install', {
          source: 'registry', packageId: WEATHER_PACKAGE, secrets: { WEATHER_KEY: 'Bearer weather' },
          modelMappings: { [STUB_MODEL.id]: STUB_MODEL.id }, consentGranted: true,
        });
        expect(installed.ok, `The package did not install: ${JSON.stringify(installed.errors)}`);
        const newPort = await freePort();
        world.startService(newPort, 'forecast');
        world.registry.packages.set(WEATHER_PACKAGE, weatherPackage('1.1.0', newPort, 'Weather helper two'));
        return world;
      } catch (error) {
        await world.cleanup();
        throw error;
      }
    },
    async after({ baseUrl }) {
      expect(!(await appNames(baseUrl)).includes('weather'), 'The app "weather" of the package is still there after uninstalling.');
      const flows = await api(baseUrl, '/api/flow');
      const left = (Array.isArray(flows) ? flows : flows?.flows ?? []).filter((flow) => flow.name?.startsWith('Weather helper'));
      expect(left.length === 0, `Agents of the package are still there after uninstalling: ${left.map((flow) => flow.name).join(', ')}`);
    },
  },
  'packages-uninstall-in-use.json': {
    provides: 'a package "Feature check helpers" installed from a local stand-in registry, whose agent "Package helper" '
      + 'is asked by an agent "Package user" outside the package',
    async before({ baseUrl }) {
      await api(baseUrl, '/api/flow', plainAgent('package-helper-source', 'Package helper'));
      const built = await api(baseUrl, '/api/packages/build', {
        selection: { flowIds: ['package-helper-source'] },
        metadata: { id: 'feature-check/helpers', name: 'Feature check helpers', version: '1.0.0', description: 'One helper agent.' },
      });
      expect(built.ok && built.json, `The package could not be built: ${(built.errors ?? []).join('; ')}`);
      await api(baseUrl, '/api/flow/package-helper-source', undefined, 'DELETE');
      const registry = await startStandInRegistry(new Map([['feature-check/helpers', JSON.parse(built.json)]]));
      try {
        await api(baseUrl, '/api/registry/settings', { baseUrl: registry.url });
        const installed = await api(baseUrl, '/api/packages/install', { source: 'registry', packageId: 'feature-check/helpers', consentGranted: true });
        const helperId = installed.created?.find((item) => item.type === 'flow')?.id;
        expect(installed.ok && helperId, `The package did not install: ${JSON.stringify(installed.errors ?? installed)}`);
        await api(baseUrl, '/api/flow', callingAgent('package-user', 'Package user', helperId));
        return { helperId, cleanup: () => registry.close() };
      } catch (error) {
        await registry.close();
        throw error;
      }
    },
    async after({ baseUrl, prepared }) {
      expect(await flowById(baseUrl, prepared.helperId), 'The package agent "Package helper" did not come back after "Undo".');
      const step = flowStep(await flowById(baseUrl, 'package-user'), 'subflow');
      expect(step?.data.properties.subflowId === prepared.helperId, `"Package user" should still ask Package helper, but asks ${step?.data.properties.subflowId}`);
    },
  },
};
