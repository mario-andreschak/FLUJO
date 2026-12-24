import path from 'node:path';

const CHAT_FOLDERS = new Set(['api', 'store', 'talk', 'box', 'list', 'details', 'setup']);

function normalized(value) {
  return value.replaceAll('\\', '/');
}

function folderFromFile(filename) {
  const match = normalized(filename).match(/\/src\/frontend\/chat\/([^/]+)(?:\/|$)/);
  return match && CHAT_FOLDERS.has(match[1]) ? match[1] : undefined;
}

function targetFolder(filename, source) {
  const alias = source.match(/^@\/frontend\/chat\/([^/]+)/);
  if (alias && CHAT_FOLDERS.has(alias[1])) return alias[1];
  if (!source.startsWith('.')) return undefined;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(normalized(filename)), source));
  return folderFromFile(resolved);
}

function typeOnly(node) {
  return node.importKind === 'type'
    || (node.specifiers.length > 0 && node.specifiers.every(specifier => specifier.importKind === 'type'));
}

const chatFolderImports = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep the new chat feature folders independent' },
    schema: [],
    messages: {
      siblingFeature: 'Import shared chat state through store. Feature folders do not depend on one another.',
      apiTypesOnly: 'Import only server contract types from api. Page behavior belongs in store.',
      apiOwnsServerOnly: 'The api folder talks only to the server and shared contracts. Move page state to store.',
    },
  },
  create(context) {
    const owner = folderFromFile(context.filename);
    if (!owner) return {};
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (typeof source !== 'string') return;
        const target = targetFolder(context.filename, source);
        if (!target || target === owner) return;
        if (owner === 'api') {
          context.report({ node, messageId: 'apiOwnsServerOnly' });
          return;
        }
        if (target === 'store') return;
        if (target === 'api') {
          if (!typeOnly(node)) context.report({ node, messageId: 'apiTypesOnly' });
          return;
        }
        context.report({ node, messageId: 'siblingFeature' });
      },
    };
  },
};

export default chatFolderImports;
