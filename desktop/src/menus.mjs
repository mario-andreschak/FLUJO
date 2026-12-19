import { Menu, clipboard, shell } from 'electron';

const GUIDE_URL = 'https://github.com/mario-andreschak/FLUJO/blob/main/docs/start-here/README.md';

export function applicationMenu({ t, actions }) {
  const mac = process.platform === 'darwin';
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    {
      label: t('file'),
      submenu: [
        { label: t('openInBrowser'), click: actions.openInBrowser },
        { type: 'separator' },
        { label: t('closeWindow'), role: 'close' },
        ...(mac ? [] : [{ label: t('quit'), accelerator: 'Ctrl+Q', click: actions.quit }]),
      ],
    },
    {
      label: t('edit'),
      submenu: [
        { label: t('undo'), role: 'undo' }, { label: t('redo'), role: 'redo' }, { type: 'separator' },
        { label: t('cut'), role: 'cut' }, { label: t('copy'), role: 'copy' }, { label: t('paste'), role: 'paste' },
        { label: t('selectAll'), role: 'selectAll' },
      ],
    },
    {
      label: t('view'),
      submenu: [
        { label: t('reload'), role: 'reload' }, { type: 'separator' },
        { label: t('actualSize'), role: 'resetZoom' }, { label: t('zoomIn'), role: 'zoomIn' },
        { label: t('zoomIn'), role: 'zoomIn', accelerator: 'CommandOrControl+=', visible: false, acceleratorWorksWhenHidden: true },
        { label: t('zoomOut'), role: 'zoomOut' }, { type: 'separator' },
        { label: t('fullScreen'), role: 'togglefullscreen' }, { label: t('developerTools'), role: 'toggleDevTools' },
      ],
    },
    {
      label: t('help'),
      role: 'help',
      submenu: [
        { label: t('guide'), click: () => void shell.openExternal(GUIDE_URL) },
        { label: t('checkForUpdates'), click: actions.checkForUpdates },
        { label: t('showLog'), click: actions.showLog },
      ],
    },
  ]);
}

export function trayMenu({ t, actions, update, startsAtSignIn, keepsRunning }) {
  return Menu.buildFromTemplate([
    { label: t('open'), click: actions.show },
    { label: t('openInBrowser'), click: actions.openInBrowser },
    { type: 'separator' },
    ...(startsAtSignIn === null ? [] : [{ label: t('startAtSignIn'), type: 'checkbox', checked: startsAtSignIn, click: ({ checked }) => actions.setStartAtSignIn(checked) }]),
    { label: t('keepRunning'), type: 'checkbox', checked: keepsRunning, click: ({ checked }) => actions.setKeepRunning(checked) },
    { type: 'separator' },
    ...(update ? [{ label: t(update.ready ? 'updateReady' : 'updateAvailable', { version: update.version }), click: actions.update }]
      : [{ label: t('checkForUpdates'), click: actions.checkForUpdates }]),
    { label: t('showLog'), click: actions.showLog },
    { type: 'separator' },
    { label: t('quit'), click: actions.quit },
  ]);
}

/** Electron shows nothing on a right click by itself. */
export function contextMenu({ t, contents, params, openInBrowser }) {
  const { editFlags, isEditable, selectionText, linkURL, mediaType, misspelledWord, dictionarySuggestions } = params;
  const groups = [
    misspelledWord ? dictionarySuggestions.map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })) : [],
    linkURL ? [{ label: t('openLink'), click: () => openInBrowser(linkURL) }, { label: t('copyLink'), click: () => clipboard.writeText(linkURL) }] : [],
    mediaType === 'image' ? [
      { label: t('copyImage'), click: () => contents.copyImageAt(params.x, params.y) },
      { label: t('saveImage'), click: () => contents.downloadURL(params.srcURL) },
    ] : [],
    [
      ...(isEditable ? [{ label: t('cut'), role: 'cut', enabled: editFlags.canCut }] : []),
      ...(isEditable || selectionText ? [{ label: t('copy'), role: 'copy', enabled: editFlags.canCopy }] : []),
      ...(isEditable ? [{ label: t('paste'), role: 'paste', enabled: editFlags.canPaste }] : []),
      { label: t('selectAll'), role: 'selectAll' },
    ],
  ].filter((group) => group.length);
  return Menu.buildFromTemplate(groups.flatMap((group, index) => (index ? [{ type: 'separator' }, ...group] : group)));
}
