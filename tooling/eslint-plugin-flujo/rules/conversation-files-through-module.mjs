const RAW_COLLECTION_CALLS = new Set([
  'deleteCollectionItem',
  'getCollectionItemStats',
  'listCollectionItemEntriesStrict',
  'listCollectionItems',
  'loadCollectionItem',
  'saveCollectionItem',
]);
const RAW_ITEM_CALLS = new Set(['clearItem', 'loadItem', 'loadItemForBackup', 'saveItem']);
const RAW_STATE_FILE_READ = 'withConversationSnapshot';
const CHAT_CODE = /\/src\/(?:backend\/execution|app\/v1\/chat|backend\/services\/subflowTasks)\//;
const CHAT_FOLDERS = new Set([
  'conversation-logs',
  'conversation-messages',
  'conversation-summaries',
]);
const IMPLEMENTATION_FILES = [
  '/src/backend/execution/flow/conversationFiles.ts',
  '/src/utils/storage/backend.ts',
];

function valueOf(node) {
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : undefined;
  if (node.type === 'TemplateLiteral') return node.quasis.map(quasi => quasi.value.cooked ?? '').join('');
  return undefined;
}

function calleeName(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    return node.property.name;
  }
  return undefined;
}

/** A key that is one of the named ones (`StorageKey.MODELS`) can never be a chat's. */
function isNamedStorageKey(node) {
  return node?.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'StorageKey';
}

function isChatKey(node) {
  const key = node?.type === 'TSAsExpression' ? node.expression : node;
  return key !== undefined && /^conversations\//.test(valueOf(key) ?? '');
}

function isWorkspaceConversationPath(node, value) {
  if (CHAT_FOLDERS.has(value) || /(?:^|[/\\])db[/\\]conversation-(?:logs|messages|summaries)(?:[/\\]|$)/.test(value)) {
    return true;
  }
  if (value !== 'conversations') return /(?:^|[/\\])db[/\\]conversations(?:[/\\]|$)/.test(value);
  const call = node.parent?.type === 'CallExpression' ? node.parent : undefined;
  if (!call || calleeName(call.callee) !== 'join') return false;
  return call.arguments.some(argument => valueOf(argument) === 'db')
    || call.arguments.some(argument => argument.type === 'CallExpression'
      && ['getWorkspaceDataDir', 'getWorkspaceDbDir'].includes(calleeName(argument.callee)));
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Read and write chat files only through conversationFiles.ts' },
    schema: [],
    messages: {
      throughModule:
        "Chat storage belongs to conversationFiles.ts. Add the operation there and call it instead of naming or opening the chat folder here.",
    },
  },
  create(context) {
    const filename = context.getFilename().replaceAll('\\', '/');
    if (IMPLEMENTATION_FILES.some(suffix => filename.endsWith(suffix))) return {};
    const isChatCode = CHAT_CODE.test(filename);
    const rawItemCalls = new Set(RAW_ITEM_CALLS);
    const report = node => context.report({ node, messageId: 'throughModule' });
    const visitString = node => {
      const value = valueOf(node);
      if (value !== undefined && isWorkspaceConversationPath(node, value)) report(node);
    };
    return {
      Literal: visitString,
      TemplateLiteral: visitString,
      ImportSpecifier(node) {
        if (node.imported.name === RAW_STATE_FILE_READ) report(node);
        if (RAW_ITEM_CALLS.has(node.imported.name)) rawItemCalls.add(node.local.name);
      },
      CallExpression(node) {
        const name = calleeName(node.callee), key = node.arguments[0];
        if (rawItemCalls.has(name) && key && (isChatKey(key) || (isChatCode && !isNamedStorageKey(key)))) report(key);
        if (!RAW_COLLECTION_CALLS.has(name)) return;
        if (valueOf(node.arguments[0]) === 'conversations') report(node.arguments[0]);
      },
    };
  },
};
