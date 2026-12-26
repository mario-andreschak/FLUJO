# A full disk is said in plain words until there is room again, and a save that failed leaves nothing behind

Without room FLUJO's page showed "FLUJO is taking longer than usual", the page Machines
said "Ready", and a team member showed "ENOSPC". Each try left an empty file in the
folder of the linked machines.

A save goes through `savingInto` (`src/utils/diskRoom.ts`), which remembers that there
was no room and looks until as much fits as was to be saved; no number of free gigabytes
is assumed. Private files are written with `writePrivateFile` (`src/utils/privateFile.ts`),
which removes its half-written file whatever failed.

Enforced by:
- `__tests__/utils/diskRoom.test.ts`
- `__tests__/workspace/unfinishedFolders.test.ts`
- `__tests__/workspace/workspaceDiscoveryRetry.test.ts`
- `__tests__/fleet/fleetDescribe.test.ts`
- `__tests__/fleet/overviewControls.test.ts`
- `__tests__/frontend/components/Fleet/MachinesPage.test.tsx`
