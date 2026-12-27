# Saved drafts carry the exact revision they were saved from

A retry must send that revision and keep a newer save by another person until the conflict is shown and retried deliberately.

Enforced by:
- `__tests__/frontend/components/AvatarConnectionSetup.test.tsx`
- `__tests__/sharedItems/twoEditors.test.ts`
- `protects a newly saved World connection from another editor before a corrected retry` in `__tests__/sharedItems/twoEditors.test.ts`
