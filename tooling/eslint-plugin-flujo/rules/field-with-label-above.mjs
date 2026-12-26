const fieldWithLabelAbove = {
  meta: {
    type: 'problem',
    docs: { description: 'Fields come from ui/Field.tsx, so that their label stands above them everywhere' },
    schema: [],
    messages: {
      field:
        'A TextField of its own has its label inside the frame, where it is small, moves and gets cut. Use `Field` from '
        + '`@/frontend/components/ui`: `label` stands above, `help` and `error` below, `type="search"` for a search, '
        + '`isLabelHidden` where the name stands beside the field already.',
    },
  },
  create(context) {
    return {
      'ImportDeclaration[source.value="@mui/material"] > ImportSpecifier[imported.name="TextField"]'(node) {
        context.report({ node, messageId: 'field' });
      },
      'ImportDeclaration[source.value=/^@mui.material.TextField/]'(node) {
        context.report({ node, messageId: 'field' });
      },
    };
  },
};

export default fieldWithLabelAbove;
