'use strict';
// FLUJO in a process of its own, to be killed: the chats, their runs, the storage and the connection to the tool server
// are the real ones. It tells its parent what a person would see, and takes the person's answers.
const { flushCompileCache } = require('node:module');
const path = require('node:path');
const { importTasksPackage } = require('../../helpers/runSources.cjs');

const [aiAddress, ...chats] = process.argv.slice(2);
const PASSPHRASE = 'only for this test';
const source = (file) => require(path.join(process.cwd(), 'src', file));

const node = (id, type, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const edge = (from, to, edgeType = 'standard') => ({ id: `${from}-${to}`, source: from, target: to, data: { edgeType } });
const agent = (id, prompt, first, nodes = [], edges = []) => ({
  id, name: id,
  nodes: [node('start', 'start'), node('work', 'process', { boundModel: 'played', promptTemplate: prompt }),
    node('tools', 'mcp', { boundServer: 'effects', enabledTools: ['read_it', 'send_it'] }), ...nodes],
  edges: [edge('start', first), edge('work', 'tools', 'mcp'), ...edges],
});
const fixedCall = (toolName, key) => ({ kind: 'toolCall', executionMode: 'real', serverName: 'effects', toolName, argumentsJson: JSON.stringify({ key }), result: '' });
const note = (content) => ({ kind: 'message', role: 'assistant', content });
/** A step without an AI does the first things, then the agent and its helper do the rest. */
const worker = (chat) => agent(`worker-${chat}`, 'You are the worker.', 'fixed', [
  node('fixed', 'static', { entries: [note('First note.'), fixedCall('send_it', `${chat}/8`), fixedCall('read_it', `${chat}/e`), fixedCall('send_it', `${chat}/9`), note('Second note.')] }),
  node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step' }),
], [edge('fixed', 'work'), edge('fixed', 'tools', 'mcp'), edge('work', 'helper_step')]);

/** The last chat is answered by an agent with memory that works the same way. */
const chatWithMemory = chats.at(-1);
async function agentWithMemory() {
  const { createRoleVersion, getRoleDefinition, saveRoleDefinition } = source('backend/services/enduringAgents/store');
  const { buildDefaultRoleBehaviorSlots } = source('backend/services/enduringAgents/roleBehaviorDefaults');
  const { ROLE_DEFINITION_SCHEMA_VERSION, ROLE_VERSION_SCHEMA_VERSION } = source('shared/types/enduringAgent');
  const [role, version] = [`role_${chatWithMemory}`, `version_${chatWithMemory}`];
  if (!await getRoleDefinition(role)) {
    await saveRoleDefinition({ schemaVersion: ROLE_DEFINITION_SCHEMA_VERSION, id: role, name: role, currentVersionId: version, createdAt: 1, updatedAt: 1 });
  }
  await createRoleVersion({
    schemaVersion: ROLE_VERSION_SCHEMA_VERSION, id: version, roleDefinitionId: role, version: 1, name: role, mission: 'Works.', createdAt: 1,
    coreFlowTemplate: worker(chatWithMemory), behaviorSlots: buildDefaultRoleBehaviorSlots(role, role),
    defaults: { autonomyLevel: 'propose_overrides', interruptionPolicy: 'queue', memory: { candidateLimitPerActivity: 3, coreMemoryMaxItems: 32 } },
  });
  const { persona } = await source('backend/services/enduringAgents').createPersonaFromRole({ name: 'Jim', roleVersionId: version, idempotencyKey: chatWithMemory });
  return { kind: 'memory', id: persona.id, name: persona.name };
}

async function until(isSo) {
  // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the pause between two looks for what the other process does first
  while (!await isSo()) await new Promise((resolve) => setTimeout(resolve, 30));
}

async function unlock() {
  const { saveItem, loadItem } = source('utils/storage/backend');
  const { newKeyring, wrapKeyring } = source('utils/encryption/format');
  if (chats.length > 0 && !await loadItem('encryption_key', undefined)) {
    await saveItem('encryption_key', await wrapKeyring(newKeyring(), 'user', PASSPHRASE, 'passphrase'));
  }
  await until(() => loadItem('encryption_key', undefined));
  await source('utils/encryption/secure').authenticate(PASSPHRASE);
}

async function firstStart() {
  const { saveItem, loadItem } = source('utils/storage/backend');
  if (chats.length === 0) return until(() => loadItem('models', undefined));
  const { flowService } = source('backend/services/flow');
  const saveOnce = async (flow) => {
    if (await flowService.getFlow(flow.id)) return;
    const { success, error } = await flowService.saveFlow(flow);
    if (!success) throw new Error(error);
  };
  for (const chat of chats) await saveOnce(worker(chat));
  await saveOnce(agent('helper', 'You are the helper.', 'work'));
  if (await loadItem('models', undefined)) return;
  await saveItem('mcp_servers', { effects: {
    name: 'effects', transport: 'stdio', command: process.execPath, args: [path.join(__dirname, 'effectServer.cjs')], rootPath: '', disabled: false,
    env: { EFFECTS: process.env.EFFECTS, TOOL_MS: process.env.TOOL_MS }, _buildCommand: '', _installCommand: '',
  } });
  await saveItem('models', [{ id: 'played', name: 'played', provider: 'openai', adapter: 'openai', ApiKey: 'played', baseUrl: aiAddress }]);
}

(async () => {
  await importTasksPackage();
  source('backend/services/workspace/layoutReadiness').setWorkspaceLayoutPreparation(Promise.resolve());
  await unlock();
  await firstStart();
  const withMemory = chatWithMemory && await agentWithMemory();
  const agents = source('backend/services/enduringAgents');
  for (const { id } of await agents.listPersonas()) await agents.inspectAndReconcilePersonaRuntime(id);
  await agents.startPersonaFlowDispatcher();
  const { sendMessage } = source('backend/execution/flow/chatMessages');
  const { readConversationPage } = source('backend/execution/flow/conversationPage');
  const { savedOutbox } = source('backend/execution/flow/chatOutboxStore');
  const { flushConversationLog } = source('backend/execution/flow/conversationLog');
  const { shownStatus } = source('backend/execution/flow/pendingInputs');
  const { isNestedStep } = source('backend/execution/flow/shownMessages');
  const { answerMatter, openMattersOf } = source('backend/services/pendingInputs/openMatters');
  const { goOnAfterRestart } = source('backend/services/pendingInputs/goOnAfterRestart');
  const { isStoppedConversation } = source('utils/shared/conversationStatus');
  const { conversationNow, openChats } = source('backend/execution/flow/conversationList');

  process.on('message', async ({ id, action }) => {
    try {
      const { input } = await answerMatter(id, { action }, true);
      if (input.outcome === 'refused') process.send({ refused: id });
    } catch (error) {
      process.send({ failed: String(error?.stack ?? error) });
    }
  });

  await goOnAfterRestart({ full: true });
  for (const chat of chats) {
    const answerer = chat === chatWithMemory ? withMemory : { kind: 'agent', id: `worker-${chat}`, name: chat };
    const setup = { answerer, apps: [], level: chat === chats[0] ? 'matters' : 'never' };
    const send = () => sendMessage(chat, { clientId: `first-${chat}`, text: `Work on ${chat}.`, when: 'now', setup });
    await until(() => send().then(() => true, (error) => {
      if (error.name !== 'ChatWorksElsewhereError') throw error;
      return false;
    }));
  }
  process.send({ started: true });
  // It is killed and does not come to its end, where Node keeps what it compiled for the next one.
  flushCompileCache();

  for (;;) {
    await goOnAfterRestart({ full: false });
    const list = await openChats(true);
    const seen = {};
    for (const id of list.ids()) {
      const { messages: waiting } = await savedOutbox(id);
      const page = await readConversationPage(id);
      if (!page) continue;
      const { state, messages } = page;
      const inTalk = new Set(messages.map((message) => message.id));
      seen[id] = {
        status: isStoppedConversation(state) ? 'stopped' : shownStatus(state), listed: conversationNow(list.get(id)).status, root: state.rootConversationId ?? id, error: state.lastError?.message,
        matters: (await openMattersOf(id, async () => new Map())).matters.map(({ id: matter, kind, actions, options }) => ({ id: matter, kind, actions, options })),
        messages: messages.filter((message) => !isNestedStep(message)).map(({ id: message, role, content, tool_calls: calls, tool_call_id: call, flujoNotice, outOfContext }) => ({
          id: message, role, content, calls: calls?.map((each) => [each.id, each.function.name, each.function.arguments]), call, flujoNotice, outOfContext,
        })).concat(waiting.filter(({ clientId }) => !inTalk.has(clientId)).map(({ clientId, text }) => ({ id: clientId, role: 'user', content: text }))),
      };
    }
    await Promise.all(Object.keys(seen).map((id) => flushConversationLog(id)));
    process.send({ seen });
    // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the pause between two looks of a process that runs until it is killed
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
})().catch((error) => process.send({ failed: String(error?.stack ?? error) }));
