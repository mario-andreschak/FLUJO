# A deleted thing comes back once, also when the first try ended in between

A thing is created first, and only then its entry leaves the Trash. When FLUJO ends in between, or the file of the entry is in use for a moment, the entry is still there although the thing is back. So `restoreTrashItem` hands `placeFor` to whoever brings a thing back: ask it where the thing goes before you save it, inside the lock of the list it goes into, and create nothing when it says that the thing is there.

Enforced by:
- `__tests__/workspace/everydayDataFurther.test.ts`
- `__tests__/trash/trashService.test.ts`
