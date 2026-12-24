'use strict';
// FLUJO in a process of its own, to be killed: the chats, their runs, the storage and the connection to the tool server
// are the real ones. It tells its parent what a person would see, and takes the person's answers.
const path = require('node:path');
const { importTasksPackage } = require('../../helpers/runSources.cjs');

const [aiAddress, ...chats] = process.argv.slice(2);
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

async function firstStart() {
  const { saveItem, loadItem } = source('utils/storage/backend');
  const { flowService } = source('backend/services/flow');
  for (const chat of chats) if (!await flowService.getFlow(`worker-${chat}`)) await flowService.saveFlow(worker(chat));
  if (await loadItem('models', undefined)) return;
  await flowService.saveFlow(agent('helper', 'You are the helper.', 'work'));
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
  const { loadConversationState } = source('backend/execution/flow/loadConversationState');
  const { flushConversationLog } = source('backend/execution/flow/conversationLog');
  const { shownStatus } = source('backend/execution/flow/pendingInputs');
  const { isNestedStep, shownMessages } = source('backend/execution/flow/shownMessages');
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

  await goOnAfterRestart({ full: true });
  for (const chat of chats) {
    const setup = { answerer: { kind: 'agent', id: `worker-${chat}`, name: chat }, apps: [], level: 'never' };
    await sendMessage(chat, { clientId: `first-${chat}`, text: `Work on ${chat}.`, when: 'now', setup });
  }
  process.send({ started: true });

  for (;;) {
    await goOnAfterRestart({ full: false });
    const list = await openChats();
    const seen = {};
    for (const id of list.ids()) {
      const state = await loadConversationState(id);
      if (!state) continue;
      seen[id] = {
        status: shownStatus(state), listed: conversationNow(list.get(id)).status, parent: state.parentRunId, error: state.lastError?.message,
        matters: (await openMattersOf(id)).matters.map(({ id: matter, kind, actions, options }) => ({ id: matter, kind, actions, options })),
        messages: shownMessages(state).filter((message) => !isNestedStep(message)).map(({ id: message, role, content, tool_calls: calls, tool_call_id: call, flujoNotice, outOfContext }) => ({
          id: message, role, content, calls: calls?.map((each) => [each.id, each.function.name, each.function.arguments]), call, flujoNotice, outOfContext,
        })),
      };
    }
    await Promise.all(Object.keys(seen).map((id) => flushConversationLog(id)));
    process.send({ seen });
    // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the pause between two looks of a process that runs until it is killed
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
})().catch((error) => process.send({ failed: String(error?.stack ?? error) }));
