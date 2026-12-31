const REMOVERS = new Set(['rm', 'rmSync']);

const calledName = ({ callee }) => (callee.type === 'MemberExpression' && !callee.computed ? callee.property : callee).name;

const optionOf = (options, name) => options.properties.find((property) => property.type === 'Property'
  && !property.computed && (property.key.name ?? property.key.value) === name);

export default {
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: { description: 'Require tests to try again when a folder they remove is still in use' },
    schema: [],
    messages: {
      onlyOnce:
        'This removes a folder in one try. On a busy computer a program that is about to end, or a late write of the '
        + 'code under test, still puts a file there, and the test fails by chance with ENOTEMPTY, EBUSY or EPERM. Add '
        + '`maxRetries: 10, retryDelay: 100` to the options (`npx eslint --fix <file>` does it).',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const [, options] = node.arguments;
        if (options?.type !== 'ObjectExpression' || !REMOVERS.has(calledName(node))) return;
        if (optionOf(options, 'recursive')?.value.value !== true || optionOf(options, 'maxRetries')) return;
        context.report({
          node: options,
          messageId: 'onlyOnce',
          fix: (fixer) => fixer.insertTextAfter(options.properties.at(-1), ', maxRetries: 10, retryDelay: 100'),
        });
      },
    };
  },
};
