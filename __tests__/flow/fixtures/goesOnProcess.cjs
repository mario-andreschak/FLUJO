'use strict';
// FLUJO in a process of its own, to be killed: the chats, their runs, the storage and the connection to the tool server
// are the real ones. It tells its parent what a person would see, and takes the person's answers.
const path = require('node:path');
const { importTasksPackage } = require('../../helpers/runSources.cjs');

const [aiAddress, ...chats] = process.argv.slice(2);
const source = (file) => require(path.join(process.cwd(), 'src', file));

const node = (id, type, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const edge = (from, to, edgeType = 'standard') => ({ id: `${from}-${to}`, source: from, target: to, data: { edgeType } });
const agent = (id, prompt, nodes = [], edges = []) => ({
  id, name: id,
  nodes: [node('start', 'start'), node('work', 'process', { boundModel: 'played', promptTemplate: prompt }),
    node('tools', 'mcp', { boundServer: 'effects', enabledTools: ['read_it', 'send_it'] }), ...nodes],
  edges: [edge('start', 'work'), edge('work', 'tools', 'mcp'), ...edges],
});

async function firstStart() {
  const { saveItem, loadItem } = source('utils/storage/backend');
  if (await loadItem('models', undefined)) return;
  const { flowService } = source('backend/services/flow');
  await flowService.saveFlow(agent('helper', 'You are the helper.'));
  await flowService.saveFlow(agent('worker', 'You are the worker.', [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step' })], [edge('work', 'helper_step')]));
  await saveItem('mcp_servers', { effects: {
    name: 'effects', transport: 'stdio', command: process.execPath, args: [path.join(__dirname, 'effectServer.cjs')], rootPath: '', disabled: false,
    env: { EFFECTS: process.env.EFFECTS, TOOL_MS: process.env.TOOL_MS }, _buildCommand: '', _installCommand: '',
  } });
  await saveItem('models', [{ id: 'played', name: 'played', provider: 'openai', adapter: 'openai', ApiKey: 'played', baseUrl: aiAddress }]);
}

(async () => {
  await importTasksPackage();
  source('backend/services/workspace/layoutReadiness').setWorkspaceLayoutPreparation(Promise.resolve());
  await firstStart();
  const { sendMessage } = source('backend/execution/flow/chatMessages');
  const { startChatDelivery } = source('backend/execution/flow/chatDelivery');
  const { loadConversationState } = source('backend/execution/flow/loadConversationState');
  const { flushConversationLog } = source('backend/execution/flow/conversationLog');
  const { shownStatus } = source('backend/execution/flow/pendingInputs');
  const { answerMatter, openMattersOf } = source('backend/services/pendingInputs/openMatters');
  const { goOnAfterRestart } = source('backend/services/pendingInputs/goOnAfterRestart');
  const { conversationNow, openChats } = source('backend/execution/flow/conversationList');

  process.on('message', async ({ id, action }) => {
    try {
      const { input } = await answerMatter(id, { action }, true);
      process.send({ answered: id, outcome: input.outcome });
    } catch (error) {
      process.send({ failed: String(error?.stack ?? error) });
    }
  });

  const setup = { answerer: { kind: 'agent', id: 'worker', name: 'worker' }, apps: [], level: 'never' };
  await goOnAfterRestart();
  for (const chat of chats) await sendMessage(chat, { clientId: `first-${chat}`, text: `Work on ${chat}.`, when: 'now', setup });
  await startChatDelivery();
  process.send({ started: true });

  for (;;) {
    await goOnAfterRestart();
    const list = await openChats();
    const seen = {};
    for (const id of list.ids()) {
      const state = await loadConversationState(id);
      if (!state) continue;
      seen[id] = {
        status: shownStatus(state), listed: conversationNow(list.get(id)).status, parent: state.parentRunId, error: state.lastError?.message,
        matters: (await openMattersOf(id)).matters.map(({ id: matter, kind, actions, options }) => ({ id: matter, kind, actions, options })),
        messages: state.messages.map(({ id: message, role, content, tool_calls: calls, tool_call_id: call, flujoNotice }) => ({
          id: message, role, content, calls: calls?.map((each) => [each.id, each.function.name, each.function.arguments]), call, flujoNotice,
        })),
      };
    }
    await Promise.all(Object.keys(seen).map((id) => flushConversationLog(id)));
    process.send({ seen });
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
})().catch((error) => process.send({ failed: String(error?.stack ?? error) }));
