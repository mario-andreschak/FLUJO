/** Whether a step may use a tool of its app. An app without a list, such as one that did not answer when it was added, may use all. */
export const mayUseTool = (enabledTools: unknown, tool: string): boolean => !Array.isArray(enabledTools) || enabledTools.includes(tool);
