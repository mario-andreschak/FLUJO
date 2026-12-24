export interface StreamingMarkdownBlocks {
  finished: string[];
  open: string;
}

export function splitStreamingMarkdown(text: string): StreamingMarkdownBlocks {
  const finished: string[] = [];
  let rest = text;
  let inCode = false;

  while (rest) {
    const paragraphEnd = rest.indexOf('\n\n');
    const lineEnd = rest.indexOf('\n');
    const line = lineEnd >= 0 ? rest.slice(0, lineEnd + 1) : rest;
    const fence = /^\s*```/.test(line);
    const lineIsIndependent = /^(?:\s*(?:[-*+] |\d+\. )|\s*\|)/.test(line);

    if (lineEnd >= 0 && (inCode || fence)) {
      finished.push(line);
      rest = rest.slice(lineEnd + 1);
      if (fence) inCode = !inCode;
      continue;
    }
    if (paragraphEnd >= 0 && (!lineIsIndependent || paragraphEnd <= lineEnd + 1)) {
      finished.push(rest.slice(0, paragraphEnd + 2));
      rest = rest.slice(paragraphEnd + 2);
      continue;
    }
    if (lineEnd >= 0 && lineIsIndependent) {
      const nextLineBlank = rest.slice(lineEnd + 1).startsWith('\n');
      const end = lineEnd + (nextLineBlank ? 2 : 1);
      finished.push(rest.slice(0, end));
      rest = rest.slice(end);
      continue;
    }
    break;
  }

  return { finished, open: rest };
}
