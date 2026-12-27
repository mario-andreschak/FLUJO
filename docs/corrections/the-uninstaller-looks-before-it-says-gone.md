# The Windows uninstaller looks before it says that FLUJO is gone

The uninstaller handed the folder to a hidden helper and said "FLUJO has been
uninstalled" at once. When a virus scanner held a file, the helper gave up in a
log nobody reads and everything stayed. `Remove-FolderUntilGone` removes the
folder in the window the person sees and returns why it is still there. The note
that says where FLUJO is goes last, so the uninstaller can be run again.

Enforced by:
- `tests/installer-repository.test.mjs`
