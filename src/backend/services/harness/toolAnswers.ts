const sanitizeToolName = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');

/**
 * Turns the name a tool call arrived under into the tool's own name. Depending on the
 * path that is `mcp_<tool>_<hash>`, `server::tool` or, in a self-orchestrating adapter,
 * `server__tool`.
 */
export function toolNameFromCall(name: string): string {
  if (name.includes('::')) return name.slice(name.lastIndexOf('::') + 2);
  const encoded = /^mcp_(.+)_[a-z0-9]+$/.exec(name);
  if (encoded) return encoded[1];
  if (name.includes('__')) return name.slice(name.lastIndexOf('__') + 2);
  return name;
}

/** A long name is cut short when it is encoded, so the called name can be a prefix. */
export function isSameTool(called: string, wanted: string): boolean {
  const clean = sanitizeToolName(wanted);
  return called === wanted || called === clean || (called.length >= 40 && clean.startsWith(called));
}

/** The answers a person wrote for the tools of an example. A list answers call by call, then keeps giving its last entry. */
export function givenToolAnswers(answers: Record<string, string | string[]> = {}): (name: string) => string | undefined {
  const served = new Map<string, number>();
  return name => {
    const called = toolNameFromCall(name);
    const match = Object.entries(answers).find(([wanted]) => wanted === name || isSameTool(called, wanted));
    if (!match) return undefined;
    const [tool, reply] = match;
    if (typeof reply === 'string') return reply;
    const index = served.get(tool) ?? 0;
    served.set(tool, index + 1);
    return reply[Math.min(index, reply.length - 1)];
  };
}
