import type { ChatSetup } from '@/shared/types/chatPage';

type Answerer = ChatSetup['answerer'];

/** Where a new chat begins. The page of the chats without a chat shows the same. */
export const START = '/';
const CHATS = '/chat';

/** Names of what an address says beside the chat. */
export const AT_MESSAGE = 'message';
export const WITH_AGENT = 'flow';
const WITH_AI = 'ai';
export const DETAILS = 'details';
/** The chat with the newest answer of this automation. */
export const ANSWER_OF = 'automation';
/** The part of the details with all chats that belong together. */
export const CONNECTED_CHATS = 'map';

export function chatAddress(chatId?: string, { message, details }: { message?: string; details?: string } = {}): string {
  const query = new URLSearchParams({
    ...(chatId === undefined ? {} : { conversation: chatId }),
    ...(message === undefined ? {} : { [AT_MESSAGE]: message }),
    ...(details === undefined ? {} : { [DETAILS]: details }),
  }).toString();
  return `${chatId === undefined ? START : CHATS}${query && `?${query}`}`;
}

/** Where a chat with this AI begins, without an agent. */
export const newChatWithAi = (id: string): string => `${START}?${new URLSearchParams({ [WITH_AI]: id })}`;

/** Who answers in the new chat a link begins. The page finds out the name. */
export function answererOfLink(params: URLSearchParams): Answerer | undefined {
  const agent = params.get(WITH_AGENT);
  if (agent) return { kind: 'agent', id: agent, name: '' };
  const ai = params.get(WITH_AI);
  return ai ? { kind: 'ai', id: ai, name: '' } : undefined;
}

const AT_STEP = 'step';
const ALONE = 'alone';

/** What somebody tries of an agent: all of it, or from one step on, or only that step. */
export interface PartToTry {
  step?: string;
  alone?: boolean;
}

export const tryAddress = (agent: string, { step, alone }: PartToTry): string => `${CHATS}?${new URLSearchParams({
  [WITH_AGENT]: agent, ...(step ? { [AT_STEP]: step } : {}), ...(step && alone ? { [ALONE]: '1' } : {}),
})}`;

/** Where the agent of a link begins. */
export function startOfLink(params: URLSearchParams): ChatSetup['options'] {
  const step = params.get(AT_STEP);
  return step ? { startAt: step, ...(params.has(ALONE) ? { alone: true } : {}) } : undefined;
}

/** A part of the chats: the list shows it, beside the page for a new chat. */
const LIST_OF = 'list';
const MEETINGS = 'meetings';
const NEEDS_YOU = 'needs-you';
const FAILED = 'failed';
const listOf = (part: string) => `${START}?${new URLSearchParams({ [LIST_OF]: part })}`;
export const ALL_MEETINGS = listOf(MEETINGS);
export const CHATS_THAT_NEED_YOU = listOf(NEEDS_YOU);
/** They stand in the same group, behind the questions. */
export const CHATS_THAT_FAILED = listOf(FAILED);
export const listOfLink = (params: URLSearchParams) =>
  ([MEETINGS, NEEDS_YOU, FAILED] as const).find(part => part === params.get(LIST_OF));

const WITH_MEETING = 'meeting';
/** Where a meeting is set up. An agent with memory takes part in it already. */
export const newMeeting = (agentWithMemory = ''): string => `${START}?${new URLSearchParams({ [WITH_MEETING]: agentWithMemory })}`;

/** The meeting a link begins, and who is to take part in any case. */
export function meetingOfLink(params: URLSearchParams): { withWhom?: Answerer } | undefined {
  const agent = params.get(WITH_MEETING);
  if (agent === null) return undefined;
  return agent ? { withWhom: { kind: 'memory', id: agent, name: '' } } : {};
}

/** Meetings had a page of their own. Links to it lead to the same place among the chats. */
export function placeOfMeetingLink(old: URLSearchParams): string {
  const { meeting, new: begins, personaId, personaName: _name, ...others } = Object.fromEntries(old);
  const address = meeting ? chatAddress(meeting) : begins ? newMeeting(personaId) : ALL_MEETINGS;
  const more = new URLSearchParams(others).toString();
  return more ? `${address}&${more}` : address;
}

/** Start and the chats are one page, so nothing is loaded anew between them. */
export const CHAT_PAGES = [START, CHATS];
export const isChatPage = (pathname: string): boolean => CHAT_PAGES.includes(pathname);

export const chatOfAddress = ({ pathname, searchParams }: Pick<URL, 'pathname' | 'searchParams'>): string | undefined =>
  isChatPage(pathname) ? searchParams.get('conversation') ?? undefined : undefined;
