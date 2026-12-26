import sortBy from 'lodash/sortBy';
import { chatNameOf, chatOfEnd, placeOfMatter, type ConversationListItem, type Matter, type MatterOptions, type MissingThing } from '@/shared/types/chatPage';
import { lineOf } from '@/shared/utils/lineOf';

type Asked = Pick<ConversationListItem, 'waitingFor' | 'waitingAbout' | 'waitingText' | 'status' | 'lastError' | 'recovery' | 'missing'>;

/** What a matter asks, as the row of its chat has it. */
export function askedBy({ id, kind, text, options }: Matter): Asked {
  const [question] = kind === 'question' ? options as MatterOptions['question'] | undefined ?? [] : [];
  const { permission, skill } = question ?? {};
  const { helper, own } = (kind === 'approval' ? (options as MatterOptions['approval'] | undefined)?.asks : undefined) ?? {};
  const { error, recovery } = kind === 'decision' ? options as MatterOptions['decision'] | undefined ?? {} : {};
  return {
    waitingFor: kind === 'task' || kind === 'ticket' ? 'question' : kind === 'missing' ? 'decision' : kind,
    ...(kind === 'missing' ? { missing: options as MissingThing } : {}),
    waitingText: lineOf(text),
    ...(permission || skill || helper || own ? { waitingAbout: { permission, skill, helper, own } } : {}),
    ...(error || chatOfEnd(id) !== undefined ? { status: 'error' as const, lastError: error, recovery } : {}),
  };
}

/**
 * The chats on linked machines that wait for the person, and what is missing, as rows of the list. More than that is not
 * known of them here.
 * One where all is answered stays while its machine is away and does not have the answers yet.
 */
export function rowsElsewhere(matters: Iterable<Matter>): Map<string, ConversationListItem> {
  const rows = new Map<string, ConversationListItem>();
  const openFirst = sortBy([...matters], [({ answeredAt }) => answeredAt !== undefined, placeOfMatter, 'askedAt']);
  for (const matter of openFirst) {
    const { chat: id, machine, askedAt, answeredAt, seenAt, isTry } = matter;
    if (!(machine || matter.kind === 'missing') || rows.has(id) || (answeredAt !== undefined && machine?.knownAt === undefined)) continue;
    const isRun = matter.source === 'automation';
    const row = {
      id, title: chatNameOf(matter), flowId: null, createdAt: askedAt, ...(isRun ? { source: 'schedule' as const } : {}),
      ...(machine ? { machine: machine.name } : {}), ...(isTry ? { isTry } : {}),
    };
    rows.set(id, machine && answeredAt !== undefined ? { ...row, updatedAt: answeredAt, elsewhere: { ...machine, isAnswered: true } } : {
      ...row, updatedAt: askedAt, ...(machine ? { elsewhere: machine } : {}), waitingSince: askedAt, ...(seenAt === undefined ? {} : { seenAt }), ...askedBy(matter),
    });
  }
  return rows;
}
