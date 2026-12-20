// libuv copies exactly as many bytes as the file had when the copy began. When
// another program shortens the file meanwhile (SQLite empties its -wal file on
// close), the copy on Linux asks for the missing bytes forever: the promise
// never settles and a CPU core stays busy. That froze Antigravity chats after
// Google refused a request, and every release check with them.
const COPIES = new Set(['copyFile', 'copyFileSync', 'cp', 'cpSync']);
const FILE_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);

const MESSAGE = '{{name}} never ends on Linux when another program shortens the file while it is copied. '
  + "Use copyChangingFile from '@/utils/copyChangingFile', which stops at the end of the file.";

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Copy files only through src/utils/copyChangingFile.ts' },
    schema: [],
    messages: { endlessCopy: MESSAGE },
  },
  create(context) {
    const fileObjects = new Set();
    const report = (node, name) => context.report({ node, messageId: 'endlessCopy', data: { name } });
    const isFileObject = (node) => (node.type === 'Identifier' && fileObjects.has(node.name))
      || (node.type === 'MemberExpression' && node.property.name === 'promises' && isFileObject(node.object));
    return {
      ImportDeclaration(node) {
        if (!FILE_MODULES.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          const name = specifier.type === 'ImportSpecifier' ? specifier.imported.name : undefined;
          if (COPIES.has(name)) report(specifier, name);
          else if (name === undefined || name === 'promises') fileObjects.add(specifier.local.name);
        }
      },
      MemberExpression(node) {
        if (COPIES.has(node.property.name) && isFileObject(node.object)) report(node, node.property.name);
      },
    };
  },
};
