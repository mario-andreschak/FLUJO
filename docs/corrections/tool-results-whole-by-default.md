# Tool results reach the model whole by default; moving large ones to a run resource happens only when someone picks a size, and only the half-window safety net works without being asked

#1500 switched the tool result limit on by default (16–64 KB) to keep the provider's prompt cache cheap. The owner found the cut-off results annoying and asked for it off by default with a slider instead (#1491). Saving money is not a reason to change what the model sees without being asked; offer it as a setting.

Enforced by:
- `__tests__/flow/toolResultLimit.test.ts` (the default is off, only the safety ceiling applies, old automatic settings read as off)
- `__tests__/flow/boundToolResult.test.ts` (with the defaults a 200 KB result goes whole, one larger than the whole window is moved)
- `DEFAULT_RUN_RESOURCE_SETTINGS` in `src/shared/types/runResources.ts`

Verified by:
- `npm run check:tool-result-limit`
