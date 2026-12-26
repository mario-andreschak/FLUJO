# What a person asks to be remembered needs no question

"Remember that we close on Mondays" led to "Mira wants to remember: …". The tool takes the
words of the person (`user_words`), and FLUJO looks for them in what the person really
wrote, in the chat or as the message of the automation. Found there, the note counts at
once; found nowhere, or only on a web page, in a file or in an answer, it waits for a yes.
The word of the AI alone never decides whose words they are.

Enforced by:
- `__tests__/chat/notesToKeep.test.ts`

Verified by:
- `__tests__/enduringAgents/ownWords.test.ts`
