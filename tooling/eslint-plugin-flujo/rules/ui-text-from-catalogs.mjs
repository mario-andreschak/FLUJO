import { literalTexts } from '../styleText.mjs';

const READ_OUT = new Set([
  'label', 'title', 'aria-label', 'alt', 'description', 'help', 'helperText', 'tooltip', 'primary', 'secondary', 'says', 'summary', 'heading',
  'subheader', 'actionLabel', 'confirmLabel', 'emptyText',
]);
/** Names under which the program keeps a text until it shows it. `message` and `error` are words of the program: <Reason> puts them behind "Details". */
const KEPT_FOR_LATER = new Set(['label', 'title', 'description', 'text', 'placeholder', 'help', 'helperText', 'tooltip', 'hint', 'heading', 'subtitle']);
const SHOWS = /^(?:set|show|notify|toast|announce|say)(?:$|[A-Z])/;
const WORD = /\p{L}{2,}/u;
const SENTENCE = /^\p{Lu}\p{L}*\s+\p{L}/u;

const VISIBLE_IN_BRACES = new Set(['Literal', 'TemplateLiteral', 'ConditionalExpression', 'LogicalExpression', 'BinaryExpression']);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Words a person reads or hears come from the seven-language catalogs' },
    schema: [{ type: 'object', properties: { names: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
    messages: {
      fromCatalog: 'Put “{{text}}” in the catalogs under src/frontend/i18n in all seven languages and show it with t(). A name that is the same in every language goes into the `names` option of this rule.',
    },
  },
  create(context) {
    const names = new Set(context.options[0]?.names ?? []);
    const report = (node, texts, isWords) => {
      const text = texts.map((value) => value.replace(/\s+/g, ' ').trim()).find((value) => isWords.test(value) && !names.has(value));
      if (text) context.report({ node, messageId: 'fromCatalog', data: { text } });
    };
    return {
      JSXText(node) {
        if (node.parent.openingElement?.name.name !== 'code') report(node, [node.value.replace(/&\w+;/g, ' ')], WORD);
      },
      'JSXElement > JSXExpressionContainer, JSXFragment > JSXExpressionContainer'(node) {
        if (node.parent.openingElement?.name.name === 'code' || !VISIBLE_IN_BRACES.has(node.expression.type)) return;
        report(node, visibleTexts(node.expression), WORD);
      },
      JSXAttribute(node) {
        const name = node.name.type === 'JSXIdentifier' ? node.name.name : '';
        if (READ_OUT.has(name)) report(node, visibleTexts(node.value), WORD);
        if (name === 'placeholder') report(node, visibleTexts(node.value), SENTENCE);
      },
      Property(node) {
        const name = node.computed ? '' : node.key.name ?? node.key.value;
        if (KEPT_FOR_LATER.has(name)) report(node, visibleTexts(node.value), SENTENCE);
      },
      CallExpression(node) {
        const name = node.callee.name ?? node.callee.property?.name ?? '';
        if (SHOWS.test(name)) for (const given of node.arguments) report(given, visibleTexts(given), SENTENCE);
      },
    };
  },
};

/** Texts written into the expression itself, not those handed to a function such as t('…'). */
function visibleTexts(node) {
  if (!node) return [];
  if (node.type === 'JSXExpressionContainer') return visibleTexts(node.expression);
  if (node.type === 'ConditionalExpression') return [...visibleTexts(node.consequent), ...visibleTexts(node.alternate)];
  if (node.type === 'LogicalExpression') return [...(node.operator === '&&' ? [] : visibleTexts(node.left)), ...visibleTexts(node.right)];
  if (node.type === 'BinaryExpression') return [...visibleTexts(node.left), ...visibleTexts(node.right)];
  if (node.type === 'TemplateLiteral') return [...node.quasis.map((quasi) => quasi.value.cooked ?? ''), ...node.expressions.flatMap(visibleTexts)];
  return node.type === 'Literal' ? literalTexts(node) : [];
}
