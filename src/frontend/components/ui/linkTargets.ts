/** `[name]: address "title"`, and nothing behind it. A note at the foot of the page, `[^1]: …`, is something else. */
const LINK_TARGET = /^ {0,3}\[([^\]^][^\]\n]*)\]:[ \t]*(?:<[^<>\n]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\r?$/gm;
const NAMED = /\[([^[\]]+)\]/g;

/** What the links of a text can name anywhere in it: each name with the line that says where it leads. */
export type LinkTargets = ReadonlyMap<string, string>;

const nameOf = (written: string) => written.trim().replace(/\s+/g, ' ').toLowerCase();

export function linkTargetsIn(text: string, isInCode: (at: number) => boolean = () => false): LinkTargets {
  const targets = new Map<string, string>();
  if (!text.includes(']:')) return targets;
  for (const { 0: line, 1: written, index } of text.matchAll(LINK_TARGET)) {
    const name = nameOf(written);
    if (!targets.has(name) && !isInCode(index)) targets.set(name, line.trimEnd());
  }
  return targets;
}

/** Only the ones this text names, a line each. */
export function targetsNamedIn(text: string, targets: LinkTargets): string {
  if (!targets.size) return '';
  const names = new Set([...text.matchAll(NAMED)].map(([, written]) => nameOf(written)));
  return [...names].flatMap(name => targets.get(name) ?? []).join('\n');
}
