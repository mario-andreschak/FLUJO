import type { FactoryTeam } from 'flujo-factory/team';

/** The longest message FACTORY's board takes, less the line that numbers a part. */
const PART_CHARACTERS = 20_000 - 100;

function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let from = 0; from < text.length;) {
    let to = Math.min(text.length, from + PART_CHARACTERS);
    if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1])) to -= 1;
    parts.push(text.slice(from, to));
    from = to;
  }
  return parts;
}

/**
 * Sends a message of any length to a team's board: one that is too long for it goes as numbered parts, in order. When
 * a later part is refused, the error says where to go on, so nobody hears the start twice.
 */
export async function sendBoardMessage(team: FactoryTeam, message: Record<string, unknown>): Promise<unknown> {
  const board = team.supervisor();
  if (typeof message.text !== 'string' || message.text.length <= PART_CHARACTERS) return board.call('factory_message', message);
  const parts = partsOf(message.text);
  let sent: unknown;
  for (const [index, part] of parts.entries()) {
    sent = await board.call('factory_message', { ...message, text: `(Part ${index + 1} of ${parts.length})\n${part}` }).catch((error: unknown) => {
      if (index === 0) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Only the first ${index} of ${parts.length} parts arrived: ${reason} Send only the rest, from “${part.slice(0, 80)}” on.`, { cause: error });
    });
  }
  return sent;
}
