/**
 * The time a message arrived, told to the model (#1701).
 *
 * The system prompt is frozen per conversation and step so the provider's prompt
 * cache keeps repeats cheap (#249), so a changing value such as the time can never
 * go there. Instead FLUJO writes one line when a new message enters the
 * conversation, saves it on the message, and sends it after the message's own
 * text on every request: the same bytes each time, so the history stays
 * append-only. Older messages without a line are sent as they always were.
 */
import type { FlujoChatMessage } from '@/shared/types/chat';
import { PlacesInChats, placesInChat } from './grownChat';
import { AFTER_CUT_OFF_LINE, FOLDER_LINE, FOLDER_THERE_LINE, OWN_LINES, clockLine, isClockLine, withoutOwnLines } from '@/utils/shared/ownLines';

/**
 * Keeps the lines saved earlier (a client may send history without them) and writes
 * one on the newest user message this turn brings. Only that one: messages a caller
 * resends as history were not sent now, and a wrong time is worse than none.
 */
export function stampTurnClock(
  incoming: FlujoChatMessage[],
  previous: readonly FlujoChatMessage[],
  now: Date = new Date(Date.now()),
): FlujoChatMessage[] {
  const known = placesInChat(previous);
  let newest = -1;
  for (let index = 0; index < incoming.length; index++) {
    const message = incoming[index];
    const { clock: suppliedClock, ...fields } = message;
    const kept = previous[known.last(message.id) ?? -1]?.clock;
    const next = isClockLine(kept) ? { ...fields, clock: kept } : isClockLine(suppliedClock) ? message : fields as FlujoChatMessage;
    incoming[index] = next;
    if (next.role === 'user' && !known.has(next.id)) newest = index;
  }
  if (newest >= 0 && !incoming[newest].clock) {
    incoming[newest] = {
      ...incoming[newest],
      clock: clockLine(now, incoming[newest].timeZone),
      ...(previous.findLast((message) => message.role === 'assistant')?.cutOff === 'length'
        ? { afterCutOff: true as const } : {}),
    };
  }
  return incoming;
}

const chatsWithFolder = new PlacesInChats(({ workingFolder }) => workingFolder ? [workingFolder] : []);

/**
 * Writes the chat's folder on the message sent now: the last one, when nothing answered it
 * yet. The others keep the folder `previous` has for them, like their time.
 */
export function stampWorkingFolder(
  messages: FlujoChatMessage[],
  previous: readonly FlujoChatMessage[],
  folder: string | undefined,
): FlujoChatMessage[] {
  const last = messages.length - 1;
  const changed = messages.findIndex((message, index) => message !== previous[index]);
  const unchanged = changed < 0 ? last : changed;
  const told = new Map(previous.slice(unchanged).map((message) => [message.id, message.workingFolder]));
  const lost = folder === undefined && chatsWithFolder.of(previous).size > 0 ? '' : undefined;
  for (let index = Math.max(0, unchanged); index <= last; index++) {
    const { workingFolder, ...message } = messages[index];
    const saved = told.get(message.id);
    const now = index === last && message.role === 'user' ? folder ?? lost ?? saved : saved;
    if (now !== workingFolder) {
      messages[index] = { ...message, ...(now === undefined ? {} : { workingFolder: now }) } as FlujoChatMessage;
    }
  }
  return messages;
}

/** For an outside agent, which gets none of this computer's tools. */
export function withoutWorkingFolder(messages: readonly FlujoChatMessage[]): FlujoChatMessage[] {
  return messages.map((message) => ({ ...message, workingFolder: undefined }));
}

/** For an AI on another machine: the folder is on this one, where only the tools of this one reach it. */
export function withFolderOnMachine(messages: readonly FlujoChatMessage[], machine: string): FlujoChatMessage[] {
  return messages.map(({ workingFolder, ...message }) => (workingFolder === undefined ? message : {
    ...message,
    folderThere: `${FOLDER_THERE_LINE}${machine}. ${workingFolder
      ? `This chat works there in the folder ${workingFolder}. Only tools that run on ${machine} reach it.`
      : 'This chat works in no folder there now.'}`,
  }));
}

export const isFolderLine = (line: string): boolean => line.startsWith(FOLDER_LINE);
export const isFolderThereLine = (line: string): boolean => line.startsWith(FOLDER_THERE_LINE);

/** A message that arrives while a run is working (a correction, an event) gets its line when it arrives. */
export function stampArrival(message: FlujoChatMessage, now: Date = new Date(Date.now())): FlujoChatMessage {
  return message.role === 'user' && !isClockLine(message.clock)
    ? { ...message, clock: clockLine(now, message.timeZone) }
    : message;
}

/**
 * A message another FLUJO sent has that FLUJO's lines in its text. They go where this FLUJO keeps its own, so the AI
 * reads the same and nobody else does. The folder it worked in there is not kept: the chat here has one of its own.
 */
export function withLinesApart<Message extends Pick<FlujoChatMessage, 'role' | 'content' | 'clock' | 'afterCutOff' | 'folderThere'>>(message: Message): Message {
  if (message.role !== 'user') return message;
  const { content } = message;
  const text = typeof content === 'string' ? content : content?.at(-1);
  const end = typeof text === 'string' ? text : text?.type === 'text' ? text.text : '';
  const lines = OWN_LINES.exec(end)?.[0].trim().split('\n');
  if (!lines) return message;
  const said = withoutOwnLines(end);
  const folderThere = lines.find(isFolderThereLine);
  return {
    ...message,
    content: typeof content === 'string' ? said : [...content!.slice(0, -1), ...(said ? [{ type: 'text', text: said }] : [])],
    clock: message.clock ?? lines.find(isClockLine),
    ...(folderThere ? { folderThere } : {}),
    ...(lines.includes(AFTER_CUT_OFF_LINE) ? { afterCutOff: true } : {}),
  };
}
/** The time and folder of the newest user message that has them: an isolated step's brief was sent then. */
export function latestFlujoLines(messages: readonly FlujoChatMessage[]): Pick<FlujoChatMessage, 'clock' | 'workingFolder' | 'folderThere'> {
  const newest = messages.findLast((message) => message.role === 'user' && isClockLine(message.clock));
  return { clock: newest?.clock, workingFolder: newest?.workingFolder, folderThere: newest?.folderThere };
}
