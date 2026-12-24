import { literalTexts, literalValues, propertyName } from '../styleText.mjs';

const LONGEST_MS = 200;
const MOTION = new Set(['transition', 'transitionDuration', 'animation', 'animationDuration']);
const TRANSITION_COMPONENTS = new Set(['Fade', 'Grow', 'Slide', 'Zoom', 'Collapse']);

const isSlow = (text) => [...text.matchAll(/(?:^|[\s,])(\d*\.?\d+)\s*(ms|s)\b/gi)]
  .some(([, value, unit]) => Number(value) * (unit.toLowerCase() === 's' ? 1000 : 1) > LONGEST_MS);

export default {
  meta: {
    type: 'problem',
    docs: { description: `UI code does not blur content or add motion longer than ${LONGEST_MS} ms` },
    schema: [],
    messages: {
      blur: 'Remove blur from this UI. Use a solid theme surface.',
      slow: `Keep UI motion at ${LONGEST_MS} ms or less, or remove it when it does not explain a state change.`,
    },
  },
  create(context) {
    return {
      Property(node) {
        const name = propertyName(node);
        if (/^(?:Webkit)?(?:backdropFilter|filter)$/i.test(name) && literalTexts(node.value).some((text) => /blur\s*\(/i.test(text))) {
          context.report({ node, messageId: 'blur' });
        }
        if (MOTION.has(name) && literalTexts(node.value).some(isSlow)) context.report({ node, messageId: 'slow' });
      },
      JSXAttribute(node) {
        if (node.name?.name !== 'timeout' || !TRANSITION_COMPONENTS.has(node.parent.name?.name)) return;
        if (literalValues(node.value).some((value) => Number(value) > LONGEST_MS)) context.report({ node, messageId: 'slow' });
      },
    };
  },
};
