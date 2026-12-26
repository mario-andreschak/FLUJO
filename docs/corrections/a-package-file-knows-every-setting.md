# A package file knows every setting

An agent with a stand-in AI could not be saved as a file: the setting was new, the form of the file was strict, and the
person read the words of the program. An app that exists only on this computer stopped the whole file.

`src/shared/types/package/fileFields.ts` says for each setting of an AI model, an agent and an automation whether it goes
into the entry, beside it (`modelExtras`, which an older FLUJO passes over) or stays. The compiler refuses a new setting
until it stands there. What cannot travel becomes a note, and the file is made.

Enforced by:
- `MODEL_IN_FILE`, `AGENT_IN_FILE` and `AUTOMATION_IN_FILE` in `src/shared/types/package/fileFields.ts`
- `__tests__/packages/agentAsFile.test.ts`
