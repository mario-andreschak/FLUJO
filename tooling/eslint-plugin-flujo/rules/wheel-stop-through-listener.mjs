const definitionOf = (scope, name) => scope && (scope.set.get(name)?.defs[0]?.node ?? definitionOf(scope.upper, name));

const wheelStopThroughListener = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow preventDefault() in onWheel, which React ignores' },
    schema: [],
    messages: {
      passive: 'React listens to the wheel passively, so preventDefault() in onWheel does nothing and the page scrolls anyway. Add the listener in an effect: element.addEventListener("wheel", listener, { passive: false }).',
    },
  },
  create(context) {
    return {
      "JSXAttribute[name.name='onWheel']"(node) {
        const handler = node.value?.expression;
        const written = handler?.type === 'Identifier' ? definitionOf(context.sourceCode.getScope(node), handler.name) : handler;
        if (written && context.sourceCode.getText(written).includes('.preventDefault(')) context.report({ node, messageId: 'passive' });
      },
    };
  },
};

export default wheelStopThroughListener;
