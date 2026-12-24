import path from 'node:path';

const CHAT = '/src/frontend/chat/';

/** The folder under src/frontend/chat a file is in. Files beside the folders put them together and have none. */
function folderOf(filename) {
  const start = filename.indexOf(CHAT);
  const [folder, ...rest] = start < 0 ? [] : filename.slice(start + CHAT.length).split('/');
  return rest.length ? folder : undefined;
}

function targetFolder(filename, source) {
  const target = source.startsWith('.')
    ? path.posix.join(path.posix.dirname(filename), source)
    : source.replace(/^@\//, '/src/');
  return folderOf(`${target}/`);
}

function onlyTypes({ importKind, exportKind, specifiers = [] }) {
  return importKind === 'type' || exportKind === 'type'
    || (specifiers.length > 0 && specifiers.every(item => item.importKind === 'type' || item.exportKind === 'type'));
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
    const filename = context.filename.replaceAll('\\', '/');
    const owner = folderOf(filename);
    if (!owner) return {};
    const check = node => {
      const source = node.source?.value;
      if (typeof source !== 'string') return;
      const target = targetFolder(filename, source);
      if (!target || target === owner || (target === 'store' && owner !== 'api')) return;
      if (owner === 'api') context.report({ node, messageId: 'apiOwnsServerOnly' });
      else if (target !== 'api') context.report({ node, messageId: 'siblingFeature' });
      else if (owner !== 'store' && !onlyTypes(node)) context.report({ node, messageId: 'apiTypesOnly' });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};

export default chatFolderImports;
