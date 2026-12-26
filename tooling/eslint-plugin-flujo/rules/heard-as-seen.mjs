const nameOf = (element) => element.name?.name;
const attribute = (element, name) => element.attributes.find((item) => item.type === 'JSXAttribute' && item.name?.name === name);
const SAYS_WHAT_IT_FOUND = new Set(['Found', 'Said']);

const heardAsSeen = {
  meta: {
    type: 'problem',
    docs: { description: 'Screen readers hear what the eye sees: names of icons, headings of menus, the result of a search' },
    schema: [],
    messages: {
      icon: 'MUI hides an icon from screen readers unless it has `titleAccess`, so this name is never heard. Use `titleAccess` instead of `aria-label`.',
      heading: 'A plain ListSubheader is read as an entry one could choose. Use MenuHeading from "@/frontend/components/ui".',
      search: 'A search changes a list without a sound. Use SearchField, or put <Found search={…} count={…} /> from "@/frontend/components/ui" beside the field.',
    },
  },
  create(context) {
    const icons = new Set();
    const searches = [];
    let says = false;
    return {
      ImportDeclaration(node) {
        const source = String(node.source.value);
        for (const { local, imported } of node.specifiers) {
          if (source.startsWith('@mui/icons-material')) icons.add(local.name);
          if (source.startsWith('@mui/material') && (imported?.name === 'ListSubheader' || source.endsWith('/ListSubheader'))) {
            context.report({ node, messageId: 'heading' });
          }
        }
      },
      JSXOpeningElement(node) {
        if (icons.has(nameOf(node)) && attribute(node, 'aria-label')) context.report({ node, messageId: 'icon' });
        if (SAYS_WHAT_IT_FOUND.has(nameOf(node)) || attribute(node, 'role')?.value?.value === 'status') says = true;
        if (attribute(node, 'type')?.value?.value === 'search') searches.push(node);
      },
      'Program:exit'() {
        if (!says) searches.forEach((node) => context.report({ node, messageId: 'search' }));
      },
    };
  },
};

export default heardAsSeen;
