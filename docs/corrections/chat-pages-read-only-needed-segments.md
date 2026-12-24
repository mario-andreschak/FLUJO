# Chat pages read only the segments they need

A bounded chat read must not hydrate the complete transcript or scan its log. The newest page calculates its range from segment counts, and anchored pages use the segment ID locator before checking the exact message ID in the candidate segment. Descriptors written before the locator was added remain readable through a segment scan.

Enforced by:
- `__tests__/flow/conversationPublicationDurability.test.ts`
- `src/backend/execution/flow/conversationFiles.ts`
