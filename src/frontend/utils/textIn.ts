/** The text an element shows, also where a word is made of several pieces. Ask for one place after the other. */
export function textIn(element: Node) {
  const pieces: Array<{ node: Node; from: number }> = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = '';
  while (walker.nextNode()) {
    pieces.push({ node: walker.currentNode, from: text.length });
    text += walker.currentNode.nodeValue ?? '';
  }
  let reached = 0;
  const pieceAt = (at: number) => {
    while (pieces[reached + 1]?.from <= at) reached += 1;
    return pieces[reached];
  };
  return {
    text,
    rangeOf(from: number, to: number): StaticRange {
      const first = pieceAt(from);
      const last = pieceAt(to - 1);
      return new StaticRange({
        startContainer: first.node, startOffset: from - first.from, endContainer: last.node, endOffset: to - last.from,
      });
    },
  };
}
