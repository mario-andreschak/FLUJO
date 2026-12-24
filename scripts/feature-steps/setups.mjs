// What scripts/feature-steps/run.mjs prepares before a step file runs, keyed by the file's name in
// docs/feature-map/steps/. A bullet marked "(needs …)" there must have an entry here whose
// `provides` says, in plain words, what it sets up.
//
// An entry may have:
//   provides  what it sets up (required for "needs" bullets)
//   env       launch settings for the FLUJO the file runs on; values may be functions of { root }
//   before    async ({ baseUrl, dataDir, stub, root, log }) → { route?, cleanup?, ...anything after() needs }
//   after     async ({ baseUrl, dataDir, page, prepared }) → checks what the steps changed, beyond the screen
import { existsSync } from 'node:fs';
import path from 'node:path';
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

/** Connects the local stand-in model, as "AI Setup" would; the built-in FLUJO agent adopts the first one. */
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

/** An agent whose AI step uses one Connected App. */
export function appAgent(id, name, server, tools = ['hello']) {
  return aiAgent(id, name, [node(`${id}-app`, 'mcp', { boundServer: server, enabledTools: tools }, server)], [edge(`${id}-ai`, `${id}-app`, 'mcp')]);
}

/** An agent whose AI step always offers code mode (`run_tool_script`) over one Connected App. */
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
      expect(!existsSync(folder), `Deleting the hello-bundle app left its bundle folder behind: ${folder}`);
    },
  },
  'connected-apps-bundle-signed.json': {
    provides: 'a FLUJO started with NODE_EXTRA_CA_CERTS naming the test signing authority, so the test signature counts as checked',
    env: { NODE_EXTRA_CA_CERTS: ({ root }) => path.join(root, '__tests__/mcp/fixtures/mcpb-signed/test-root-ca.pem') },
  },
  'connected-apps-delete-in-use.json': {
    provides: 'a local app "notes-app" and two agents whose steps use it',
    async before({ baseUrl, stub, root }) {
      await connectStubModel({ baseUrl, stub });
      await addHelloApp(baseUrl, root, 'notes-app');
      await addHelloApp(baseUrl, root, 'notes-app-2');
      await api(baseUrl, '/api/flow', appAgent('notes-helper', 'Notes helper', 'notes-app'));
      await api(baseUrl, '/api/flow', appAgent('notes-reader', 'Notes reader', 'notes-app'));
      return {};
    },
    async after({ baseUrl }) {
      const servers = await api(baseUrl, '/api/mcp/servers');
      const names = (Array.isArray(servers) ? servers : servers?.servers ?? []).map((server) => server.name);
      expect(!names.includes('notes-app'), `"notes-app" is still a Connected App after "Delete app": ${names.join(', ')}`);
      const helper = flowStep(await flowById(baseUrl, 'notes-helper'), 'mcp');
      expect(helper?.data.properties.boundServer === 'notes-app-2', `"Notes helper" should use notes-app-2 now, not ${helper?.data.properties.boundServer}`);
      const reader = flowStep(await flowById(baseUrl, 'notes-reader'), 'mcp');
      expect(!reader?.data.properties.boundServer, `"Notes reader" should be left without an app, but uses ${reader?.data.properties.boundServer}`);
    },
  },
  'agents-system-prompt-run.json': {
    provides: 'the local stand-in model, which the built-in FLUJO agent adopts as its AI',
    async before({ baseUrl, stub }) {
      await connectStubModel({ baseUrl, stub });
      return {};
    },
  },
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
  'agents-delete-in-use.json': {
    provides: 'the stand-in model, agents "Research" and "Research v2", an agent "Coordinator" that asks "Research", '
      + 'a switched-on automation "Morning research" that runs it, and a Persona "Jim" made from a Role "Researcher"',
    async before({ baseUrl, stub }) {
      await connectStubModel({ baseUrl, stub });
      await api(baseUrl, '/api/flow', aiAgent('research', 'Research'));
      await api(baseUrl, '/api/flow', aiAgent('research-v2', 'Research v2'));
      await api(baseUrl, '/api/flow', callingAgent('coordinator', 'Coordinator', 'research'));
      const { execution } = await api(baseUrl, '/api/planned-executions', {
        name: 'Morning research', enabled: true, flowId: 'research', prompt: 'Look up what changed overnight.',
        trigger: { type: 'schedule', cron: '0 3 1 1 *' },
      });
      const role = await api(baseUrl, '/v1/roles', { name: 'Researcher', prompt: 'You research topics carefully and report back.' });
      const { persona } = await api(baseUrl, '/v1/personas', { name: 'Jim', roleVersionId: role.currentVersionId, idempotencyKey: 'feature-steps-jim' });
      return { executionId: execution.id, personaId: persona.id };
    },
    async after({ baseUrl, prepared }) {
      for (const id of ['research', 'research-v2']) expect(!(await flowById(baseUrl, id)), `The agent "${id}" still exists after "Delete agent".`);
      const coordinator = flowStep(await flowById(baseUrl, 'coordinator'), 'subflow');
      expect(!coordinator?.data.properties.subflowId, `"Coordinator" should have an empty step now, but asks ${coordinator?.data.properties.subflowId}`);
      const { executions = [] } = await api(baseUrl, '/api/planned-executions');
      const automation = executions.map((entry) => entry.execution ?? entry).find((entry) => entry.id === prepared.executionId);
      expect(automation && automation.enabled === false, 'The automation "Morning research" should be turned off.');
      const { persona } = await api(baseUrl, `/v1/personas/${prepared.personaId}`);
      expect(persona.lifecycleState === 'sleeping', `Jim should be paused (asleep) after his Core Flow was removed, but is ${persona.lifecycleState}.`);
      expect(!persona.composition.coreFlowRef, `Jim should have no Core Flow now, but has ${persona.composition.coreFlowRef}.`);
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
      expect(!(await flowById(baseUrl, prepared.helperId)), 'The package agent "Package helper" still exists after uninstalling.');
      const step = flowStep(await flowById(baseUrl, 'package-user'), 'subflow');
      expect(step?.data.properties.subflowId === 'default-agent-flujo', `"Package user" should ask FLUJO now, but asks ${step?.data.properties.subflowId}`);
    },
  },
};
