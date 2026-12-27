# Team results hide instructions for the agent

Whatever a team writes into its chat, the talk shows only what is meant for the person: the team's result under "Result from <lead>". Extra words that tell the chat's agent how to finish the answer stay in the model message and are never shown to the person.

Enforced by:
- `__tests__/ultrateam/chatDelivery.test.ts`
- `__tests__/ultrateam/teamRunner.test.ts`
