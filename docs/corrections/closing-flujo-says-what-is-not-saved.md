# FLUJO never closes or updates over something unsaved without a word

With a full disk an answer, a chat or an automation can wait to be saved. Closing or updating FLUJO in that moment lost it,
and nobody was told. `allWaitingSaves()` in `src/utils/durableSave.ts` now knows everything that waits, and the server tells
its launcher (`src/backend/launcher.ts`), in all seven languages:

- The desktop app asks: wait, try again, or close anyway. A Windows setup started by hand asks the running app to quit and
  waits for as long as it says that something is not saved, never for a fixed time (`waitUntilGone` in `desktop/src/closing.mjs`).
- `npm start` and `flujo` say it in one line after Ctrl+C and close once it is saved. Ctrl+C again closes at once.
- `flujo-setup.exe`, the one-line install and the uninstaller ask a running FLUJO to close the way Ctrl+C does, say what is not
  saved yet and go on once FLUJO is gone (`Stop-FlujoOnceSaved` in `scripts/installer-functions.ps1`). Only what is left then is ended by force.
- An update starts the new version only once everything is saved.
- A signal from the system (shutdown, `docker stop`) is never held up. FLUJO tries each save once more, then ends.

A retry saves the chat FLUJO holds at that moment, never a copy from when the disk was full: a chat restored from a backup,
or saved and renamed meanwhile, would be replaced by its older self (`src/backend/execution/flow/saveChatLater.ts`).

A new record that waits for the disk goes through `saveUntilStored` or `HeldCollection`, so it is counted by itself.

Enforced by:
- `__tests__/storage/launcher.test.ts`
- `__tests__/flow/chatOnFullDisk.test.ts`
- `__tests__/newVersions/newVersions.test.ts`
- `scripts/bootstrap-launcher.test.mjs` (Ctrl+C with both launchers)
- `desktop/test/closing.test.mjs`
- `tests/installer-repository.test.mjs` (the waiting setup and uninstaller, on Windows)
