// The same action looked different on different pages: three trash cans for
// "delete", one circular arrow for "restart", "retry" and "refresh" (#1565).
// Action icons come from one table so a page cannot pick its own.
const ACTION_BY_FAMILY = new Map([
  ['Delete', 'Delete'],
  ['DeleteOutline', 'Delete'],
  ['Edit', 'Edit'],
  ['ContentCopy', 'Copy'],
  ['PlayArrow', 'Run'],
  ['Stop', 'Stop'],
  ['Refresh', 'Refresh'],
  ['Autorenew', 'Refresh'],
  ['Cached', 'Refresh'],
  ['RestartAlt', 'Restart'],
  ['Replay', 'Retry'],
  ['SettingsBackupRestore', 'Reset'],
  ['ToggleOn', 'Enable'],
  ['ToggleOff', 'Disable'],
]);

const ICON_NAME = /^([A-Za-z]+?)(Outlined|Rounded|Sharp|TwoTone)?$/;
const TABLE_FILE = /[\\/]src[\\/]frontend[\\/]components[\\/]shared[\\/]actionIcons\.ts$/;
const PER_ICON_PATH =/^@mui\/icons-material\/([A-Za-z]+)$/;

export function actionFor(iconName) {
  const match = ICON_NAME.exec(iconName);
  return match ? ACTION_BY_FAMILY.get(match[1]) : undefined;
}

const MESSAGE = 'The {{icon}} icon stands for an action. Use ActionIcon.{{action}} from '
  + '@/frontend/components/shared/actionIcons so the action looks the same on every page. '
  + 'If this button does something else, add that action to the table there and use it.';

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'Take icons for actions (delete, edit, copy, run, stop, refresh, reset, restart, retry, enable, disable) from the shared ActionIcon table' },
    schema: [],
    messages: { useTable: MESSAGE },
  },
  create(context) {
    if (TABLE_FILE.test(context.filename)) return {};
    const report = (node, icon) => {
      const action = actionFor(icon);
      if (action) context.report({ node, messageId: 'useTable', data: { icon, action } });
    };
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (typeof source !== 'string') return;
        const perIcon = PER_ICON_PATH.exec(source);
        if (perIcon) {
          report(node, perIcon[1]);
          return;
        }
        if (source !== '@mui/icons-material') return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') report(specifier, specifier.imported.name);
        }
      },
    };
  },
};
