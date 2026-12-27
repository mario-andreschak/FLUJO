# Machine changes tell open pages to read again

Saving a machine change announces a Fleet change so marks and lists update without waiting for a return to the page.

Enforced by:
- `__tests__/fleet/machineChanges.test.ts`
- `TOPIC_OF_COLLECTION` in `src/utils/workspaceChanges.ts`
