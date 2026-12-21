// FLUJO refused its own key and lock files on RunPod, whose storage shows every file as 0666 whatever FLUJO sets,
// so a Fleet machine there never finished starting (#1942). Every check of the group and other permission bits goes
// through one helper, which knows the file systems a Fleet machine proved cannot keep them.
const MESSAGE = 'Check group and other permission bits with grantsOthers(stat, mask) from \'@/utils/privateFileMode\': '
  + 'it accepts the bits that a Fleet machine\'s storage always shows (RunPod, #1942) and keeps the check everywhere else.';

const GROUP_AND_OTHER_READ_WRITE = 0o066;

function maskValue(node) {
  if (node?.type === 'Literal' && typeof node.value === 'number') return node.value;
  if (node?.type === 'Literal' && typeof node.value === 'bigint') return Number(node.value);
  if (node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'BigInt'
    && node.arguments.length === 1) return maskValue(node.arguments[0]);
  return undefined;
}

const isModeRead = (node) => node?.type === 'MemberExpression' && !node.computed
  && node.property.type === 'Identifier' && node.property.name === 'mode';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Group and other permission bits are checked by grantsOthers(), which knows storage that cannot keep them' },
    schema: [],
    messages: { rawModeCheck: MESSAGE },
  },
  create(context) {
    return {
      BinaryExpression(node) {
        if (node.operator !== '&') return;
        const [read, mask] = isModeRead(node.left) ? [node.left, node.right] : [node.right, node.left];
        if (!isModeRead(read)) return;
        const value = maskValue(mask);
        if (value === undefined || (value & GROUP_AND_OTHER_READ_WRITE) === 0) return;
        let parent = node.parent;
        while (parent?.type === 'TSAsExpression' || parent?.type === 'ChainExpression') parent = parent.parent;
        if (parent?.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(parent.operator)) {
          context.report({ node, messageId: 'rawModeCheck' });
        }
      },
    };
  },
};
