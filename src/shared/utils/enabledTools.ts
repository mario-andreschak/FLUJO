/** An app without a list, such as one that did not answer when it was added, gives a step all its tools. */
export const hasAllTools = (enabledTools: unknown): boolean => !Array.isArray(enabledTools);

/** Whether a step may use a tool of its app. */
export const mayUseTool = (enabledTools: unknown, tool: string): boolean => hasAllTools(enabledTools) || (enabledTools as string[]).includes(tool);
