// The same action looked different on different pages: three trash cans for
// "delete", one circular arrow for "restart", "retry" and "refresh" (#1565).
// Action icons come from one table so a page cannot pick its own.
const ACTION_BY_FAMILY = new Map([
  ['Delete', 'Delete'],
  ['DeleteOutline', 'Delete'],
  ['Edit', 'Edit'],
  ['ContentCopy', 'Copy'],
  ['PlayArrow', 'Run'],
  ['PlayCircle', 'Resume'],
  ['PlayCircleOutline', 'Resume'],
  ['PlayCircleFilled', 'Resume'],
  ['Stop', 'Stop'],
  ['StopCircle', 'Stop'],
  ['Refresh', 'Refresh'],
  ['Autorenew', 'Refresh'],
  ['Cached', 'Refresh'],
  ['RestartAlt', 'Restart'],
  ['Replay', 'Retry'],
  ['SettingsBackupRestore', 'Reset'],
  ['ToggleOn', 'Enable'],
  ['ToggleOff', 'Disable'],
  ['Unarchive', 'Reopen'],
]);

const ICON_NAME = /^([A-Za-z]+?)(Outlined|Rounded|Sharp|TwoTone)?$/;
const TABLE_FILE = /[\\/]src[\\/]frontend[\\/]components[\\/]shared[\\/]actionIcons\.ts$/;
const BARREL = /^@mui\/icons-material(?:\/esm)?(?:\/index(?:\.js)?)?$/;
const PER_ICON_PATH = /^@mui\/icons-material\/(?:esm\/)?([A-Za-z]+)(?:\.js)?$/;

export function actionFor(iconName) {
  const match = ICON_NAME.exec(iconName);
  return match ? ACTION_BY_FAMILY.get(match[1]) : undefined;
}

const MESSAGE = 'The {{icon}} icon stands for an action. Use ActionIcon.{{action}} from '
  + '@/frontend/components/shared/actionIcons so the action looks the same on every page. '
  + 'If this button does something else, add that action to the table there and use it.';

const NAMESPACE_MESSAGE = 'Import icons from @mui/icons-material by name, not as a namespace, so action icons '
  + 'can be checked. Icons for actions come from ActionIcon in @/frontend/components/shared/actionIcons.';

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'Take icons for actions (copy, delete, edit, enable, disable, refresh, reopen, reset, restart, resume, retry, run, stop) from the shared ActionIcon table' },
    schema: [],
    messages: { useTable: MESSAGE, noNamespace: NAMESPACE_MESSAGE },
  },
  create(context) {
    if (TABLE_FILE.test(context.filename)) return {};
    const report = (node, icon) => {
      const action = actionFor(icon);
      if (action) context.report({ node, messageId: 'useTable', data: { icon, action } });
    };
    const checkModule = (node, specifiers, nameOf) => {
      const source = node.source?.value;
      if (typeof source !== 'string') return;
      if (BARREL.test(source)) {
        if (node.type === 'ExportAllDeclaration') context.report({ node, messageId: 'noNamespace' });
        for (const specifier of specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') context.report({ node: specifier, messageId: 'noNamespace' });
          const name = nameOf(specifier);
          if (name) report(specifier, name);
        }
        return;
      }
      const perIcon = PER_ICON_PATH.exec(source);
      if (perIcon) report(node, perIcon[1]);
    };
    const nodeName = (node) => node?.name ?? node?.value;
    return {
      ImportDeclaration(node) {
        checkModule(node, node.specifiers, (s) => (s.type === 'ImportSpecifier' ? nodeName(s.imported) : undefined));
      },
      ExportNamedDeclaration(node) {
        if (node.source) checkModule(node, node.specifiers, (s) => nodeName(s.local));
      },
      ExportAllDeclaration(node) {
        checkModule(node, [], () => undefined);
      },
    };
  },
};
