import { fleetErrorWords } from '@/frontend/components/Chat/fleetTexts';
import { antigravitySays } from '@/frontend/components/models/antigravityProblemText';
import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { sayRest } from '@/frontend/utils/meetingWords';
import { isProblemCode, type ProblemCode } from '@/shared/problemCodes';
import type { ConversationListItem, Matter, MissingThing } from '@/shared/types/chatPage';
import { serviceNameOf } from '@/shared/types/model/serviceNames';

/** A row, or what else ended with its `source`: a meeting goes on in the meeting. */
type Ended = ConversationListItem | Pick<ConversationListItem, 'lastError' | 'recovery'> & Pick<Matter, 'source'>;
export type Asked = Pick<ConversationListItem, 'waitingFor' | 'waitingAbout' | 'waitingText' | 'status' | 'missing'> & Ended;

const NOBODY = { starter: 'chat.missing.no.starter', owner: 'automations.state.waits.no.owner' } as const;

/** What a row is called. What is missing may have no name any more. */
export function nameOfRow({ title, missing }: Pick<ConversationListItem, 'title' | 'missing'>, t: Translator): string {
  if (title || !missing) return title;
  return t(missing.kind === 'starter' || missing.kind === 'owner' ? NOBODY[missing.kind] : 'chat.missing.noName');
}

/** That something is gone, or that a person may not run things any more. */
export function missingTitle(kind: MissingThing['kind'], name: string, t: Translator): string {
  switch (kind) {
    case 'starter': return name ? t('chat.missing.starter', { name }) : t(NOBODY.starter);
    case 'owner': return name ? t('automations.state.waits.owner', { name }) : t(NOBODY.owner);
    default: return name ? t('chat.missing.deleted', { name }) : t('chat.missing.noNameDeleted');
  }
}

/** What cannot do its work because something is missing. */
export function missingWords({ kind, automations, agents }: MissingThing, { tp }: Pick<ReturnType<typeof useI18n>, 'tp'>): string {
  if (kind === 'starter' || kind === 'owner') return tp('chat.missing.automationsWait', automations.length);
  return [
    ...(automations.length ? [tp(kind === 'app' ? 'chat.missing.automationsNeedApp' : 'chat.missing.automationsNeedAgent', automations.length)] : []),
    ...(agents.length ? [tp('chat.missing.agentsNeedAgent', agents.length)] : []),
  ].join(' · ');
}

const hasNoCredit = ({ httpStatus, code = '', providerType = '', message }: NonNullable<Ended['lastError']>): boolean =>
  httpStatus === 402 || /insufficient_quota|billing/i.test(`${code} ${providerType}`) || /credit balance is too low/i.test(message);

/** A service also answers 404 when the AI is there but cannot do what was asked, such as use tools, or the settings of the account there leave it out. */
const isNoSuchAi = ({ httpStatus, code = '', message }: NonNullable<Ended['lastError']>): boolean =>
  code === 'model_not_found' || (httpStatus === 404 && !/\bsupport|\bpolicy\b|\ballowed providers\b/i.test(message));

/** What helps with these is no new try. */
const HELPED_OTHERWISE = new Set(['authorization', 'context_limit']);
/** Only a change of the agent helps with these. */
const HELPED_IN_AGENT: ReadonlySet<ProblemCode> = new Set(['step-without-agent', 'step-leads-nowhere', 'agents-in-a-circle', 'human-step-incomplete', 'human_step_too_long']);

interface EndedWords {
  /** Why the work of the chat ended. */
  title: string;
  /** What helps. */
  help?: string;
  /** The help says to try again, so it stands only where one can. */
  isHelpToTryAgain: boolean;
  /** The title in the few words that a row has room for. */
  short: string;
  /** The settings of the AI are what helps. */
  isInAi?: true;
  /** The agent has to be changed. */
  isInAgent?: true;
}

/** Why the work of a chat ended before it was done. The words of the program that failed stand under "Details". */
export function endedWords({ lastError, recovery, source }: Ended, { t, locale }: Pick<ReturnType<typeof useI18n>, 't' | 'locale'>): EndedWords | undefined {
  const words = (title: string, help?: string, short = title, isHelpToTryAgain = true) => ({ title, help, short, isHelpToTryAgain });
  const machine = fleetErrorWords(lastError?.fleet, t, locale);
  if (machine) return words(machine.message, machine.said, machine.message, false);
  const rest = sayRest(lastError?.code, t);
  if (rest) return words(rest);
  if (source === 'meeting' && lastError) return words(t('chat.card.error.unknown'), t('chat.meeting.openHelp'), t('chat.list.notDone'), false);
  if (recovery?.classification === 'interrupted') return words(t('chat.card.wasClosed'), undefined, t('chat.list.stoppedWithFlujo'));
  if (!lastError) return undefined;
  if (isProblemCode(lastError.code)) {
    const said = words(t(`problem.${lastError.code}`), undefined, t('chat.list.notDone'));
    return HELPED_IN_AGENT.has(lastError.code) ? { ...said, isHelpToTryAgain: false, isInAgent: true } : said;
  }
  const antigravity = antigravitySays(lastError, t);
  if (antigravity) return words(antigravity);
  if (lastError.app) return words(t(`automations.reason.${lastError.app.kind}`, { app: lastError.app.app }), t('chat.card.errorHelp.app-silent'));
  if (hasNoCredit(lastError)) {
    const service = lastError.provider && serviceNameOf(lastError.provider);
    return words(service ? t('chat.card.error.credit', { name: service }) : t('chat.card.error.someCredit'), t('chat.card.errorHelp.credit'));
  }
  if (lastError.code === 'asks_itself') return { ...words(t('chat.card.error.asksItself'), t('chat.card.errorHelp.asksItself'), undefined, false), isInAi: true };
  if (isNoSuchAi(lastError)) return { ...words(t('chat.card.error.noSuchAi'), t('chat.card.errorHelp.noSuchAi'), t('chat.list.noSuchAi')), isInAi: true };
  const kind = lastError.errorClass ?? 'unknown';
  return words(t(`chat.card.error.${kind}`), t(`chat.card.errorHelp.${kind}`), kind === 'unknown' ? t('chat.list.notDone') : undefined, !HELPED_OTHERWISE.has(kind));
}

/** What a chat asks the person: in their language where FLUJO itself asks, else as it was written. */
export function waitingWords(asked: Asked, i18n: Pick<ReturnType<typeof useI18n>, 't' | 'tp' | 'locale'>): string | undefined {
  const { t } = i18n;
  const { waitingFor, waitingAbout, waitingText, missing } = asked;
  if (missing) return missingWords(missing, i18n);
  if (waitingAbout?.permission) return t(`chat.permission.${waitingAbout.permission}`);
  if (waitingAbout?.skill) return t('chat.card.wantsSkill', { name: waitingAbout.skill.name });
  if (waitingFor === 'decision') return endedWords(asked, i18n)?.title ?? t('chat.card.cutOff');
  if (waitingFor === 'note' && waitingText) return t('chat.list.wantsToRemember', { text: waitingText });
  if (waitingAbout?.helper) return t('chat.list.wantsHelper', { helper: waitingAbout.helper });
  if (waitingAbout?.own) return t('chat.list.wantsTo', { what: t(`flujo.does.${waitingAbout.own}`) });
  if (waitingFor !== 'approval' || !waitingText) return waitingText;
  return t('chat.list.wants', { tool: waitingText.replaceAll(/_+/g, ' ') });
}
