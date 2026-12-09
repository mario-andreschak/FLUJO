// A file name went straight into `Content-Disposition`, and a download or
// preview of `报告.pdf`, `отчет.pdf` or `report-€.pdf` failed with 500: headers
// carry only Latin-1 (#1556). Every such header is built by one helper.
const MESSAGE = 'Build Content-Disposition with contentDisposition(kind, filename) from \'@/shared/contentDisposition\': '
  + 'it adds filename*=UTF-8\'\'… with an ASCII fallback, so any file name is a valid header.';

const isDispositionName = (node) => (node?.type === 'Literal' && typeof node.value === 'string'
  && node.value.toLowerCase() === 'content-disposition');
const isHelperCall = (node) => node?.type === 'CallExpression' && node.callee.type === 'Identifier'
  && node.callee.name === 'contentDisposition';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Content-Disposition headers are built by contentDisposition(), which handles any file name' },
    schema: [],
    messages: { rawDisposition: MESSAGE },
  },
  create(context) {
    return {
      Property(node) {
        if (isDispositionName(node.key) && !isHelperCall(node.value)) context.report({ node: node.value, messageId: 'rawDisposition' });
      },
      'CallExpression[callee.type="MemberExpression"]'(node) {
        const method = node.callee.property?.name;
        if ((method === 'set' || method === 'append') && isDispositionName(node.arguments[0]) && !isHelperCall(node.arguments[1])) {
          context.report({ node: node.arguments[1] ?? node, messageId: 'rawDisposition' });
        }
      },
    };
  },
};
