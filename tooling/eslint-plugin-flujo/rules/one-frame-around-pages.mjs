const SECOND_BARS = new Set(['AppBar', 'BottomNavigation']);
const FORMER_HEIGHTS = /--(?:app-bar|active-subnav|subnav)-height/;

const oneFrameAroundPages = {
  meta: {
    type: 'problem',
    docs: { description: 'The left column is the only frame of the app: no page brings a bar of its own' },
    schema: [],
    messages: {
      secondBar: 'AppFrame stands around every page. Put the title and its main button in PageHead, and a new place into places.ts.',
      noBar: 'No bar stands above a page. Use var(--page-height) for a page as high as the window and var(--page-top) for what sticks at its top.',
    },
  },
  create(context) {
    const checkText = (node, text) => {
      if (FORMER_HEIGHTS.test(text)) context.report({ node, messageId: 'noBar' });
    };
    return {
      ImportSpecifier(node) {
        if (/^@mui\/material/.test(node.parent.source.value) && SECOND_BARS.has(node.imported.name)) {
          context.report({ node, messageId: 'secondBar' });
        }
      },
      ImportDefaultSpecifier(node) {
        const [, part] = /^@mui\/material\/(\w+)$/.exec(node.parent.source.value) ?? [];
        if (SECOND_BARS.has(part)) context.report({ node, messageId: 'secondBar' });
      },
      Literal(node) {
        if (typeof node.value === 'string') checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.raw);
      },
    };
  },
};

export default oneFrameAroundPages;
