import memoize from 'lodash/memoize';
import once from 'lodash/once';
import { v4 as uuid } from 'uuid';
import type {
  AgentState, AskedForOpinion, BranchHalf, ChatPageApi, MeetingWish, OpinionAction, RestoreMode, RevertPreview, WorkflowAction,
} from '@/frontend/chat/api';
import { mcpService } from '@/frontend/services/mcp';
import { getConversationMcpSkills, recordConversationMcpSkill } from '@/frontend/services/mcp/skillSessionStore';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { ChatGoalAction } from '@/shared/types/chatGoal';
import type { UltrateamAction } from '@/shared/types/ultrateam';
import type { createActions } from './actions';
import { detailOf, isRefusal, problemOf, statusOf, type Asking, type Waiting } from './asking';
import type { Changes } from './changes';
import type { Chats } from './chats';
import type { Core } from './core';
import type { Drafts } from './drafts';
import type { Lanes } from './lanes';
import { findMessage, messageAfter, placeMessage } from './messagePages';
import { withWords } from './mentions';
import { draftFileOf, draftSkillOf, workLane, type SendingMessages } from './sending';
import type { ChatProblem, NewWords, UndoOffer, WrittenBefore } from './state';
import type { Undos } from './undo';
import type { ChatWorkReader } from './work';

interface Options {
  api: ChatPageApi;
  asking: Asking;
  core: Core;
  changes: Changes;
  chats: Chats;
  lanes: Lanes;
  drafts: Drafts;
  sending: SendingMessages;
  actions: ReturnType<typeof createActions>;
  work: ChatWorkReader;
  undos: Undos;
}

/** The person went back in this chat. */
interface WentBack {
  chat: string;
  operationId: string;
  /** What went from the talk into the message box. */
  written?: WrittenBefore;
}

/** A branch says so when the server did not take the AI the person chose for it. */
export const OTHER_NOT_TAKEN = 'chat.branch.otherNotTaken';

/** What a person does with one place of a talk: leave a message out, go back to it, go on from it in another chat. */
export function createTalkActions({ api, asking, core, changes, chats, lanes, drafts, sending, actions, work, undos }: Options) {
  const nextAfter = async (
    chatId: string, messageId: string, fits: (message: FlujoChatMessage) => boolean,
  ): Promise<string | undefined> => {
    const look = () => messageAfter(core.server.content(chatId)?.pages ?? [], messageId, fits);
    let place = look();
    for (let last: string | undefined; place?.readFrom !== undefined && place.readFrom !== last; place = look()) {
      last = place.readFrom;
      await chats.readAfter(chatId, last);
    }
    if (!place || place.readFrom !== undefined) throw new Error('The messages behind this one could not be read.');
    return place.found?.id;
  };

  /** What the person did in this chat before comes first: the "Undo" on its way brings messages back. */
  const workBefore = (chatId: string) => lanes.idle([workLane(chatId)]);

  const goBackSays = (operationId: string, chat: string, problem?: ChatProblem) =>
    core.setProblem('go-back', operationId, problem && { ...problem, chats: [chat] });

  /** Files another program held did not go back. Once it is closed, "Try again" does only these. */
  const filesLeftSay = (operationId: string, chat: string, files: readonly string[]) => {
    const again = async () => {
      goBackSays(operationId, chat);
      try {
        filesLeftSay(operationId, chat, await asking.until(() => api.putFilesBack(chat, operationId, files), { isFinal: isRefusal }));
      } catch (error) {
        goBackSays(operationId, chat, { ...problemOf(error), again });
      }
    };
    if (files.length > 0) goBackSays(operationId, chat, { key: 'chat.goBack.filesLeft', values: { files: files.join(', ') }, again });
  };

  const askToUndo = (chat: string, operationId: string, onTrouble?: Waiting['onTrouble']) =>
    asking.until(() => api.undoGoBack(chat, operationId), { isFinal: isRefusal, onTrouble });

  /** The person may try it again, unless the chat went on: then nothing brings back what went. */
  const notUndone = (wentBack: WentBack, error: unknown) => {
    const { chat, operationId } = wentBack;
    const wentOn = statusOf(error) === 410;
    goBackSays(operationId, chat, wentOn ? { key: 'chat.goBack.cannotUndo', detail: detailOf(error) } : undefined);
    if (!wentOn) undos.offer({ ...undoOf(wentBack), says: ({ t }) => t(problemOf(error).key) });
  };

  const undoOf = (wentBack: WentBack): UndoOffer => ({
    says: ({ t }) => t('chat.goBack.done'),
    async undo() {
      const { chat, operationId, written } = wentBack;
      goBackSays(operationId, chat);
      try {
        const filesLeft = await lanes.run([workLane(chat)], () => askToUndo(chat, operationId, error => goBackSays(operationId, chat, error
          ? { key: 'chat.page.notSavedYet', detail: detailOf(error) }
          : undefined)));
        if (written) drafts.takeFromFront(chat, written);
        filesLeftSay(operationId, chat, filesLeft);
      } catch (error) {
        notUndone(wentBack, error);
      }
    },
  });

  return {
    async leaveOut(chatId: string, messageId: string, disabled: boolean) {
      const marked = memoize((message: FlujoChatMessage) => ({ ...message, disabled }));
      const messageIn = (pages = core.server.content(chatId)?.pages) => pages && findMessage(pages, messageId);
      await changes.make({
        chats: new Set([chatId]),
        content(content) {
          const message = messageIn(content?.pages);
          return content && message
            ? { ...content, pages: placeMessage(content.pages, marked(message)) ?? content.pages }
            : content;
        },
        lanes: [`leave-out:${messageId}`],
        sets: [`disabled:${messageId}`],
        request: () => api.leaveOut(chatId, messageId, disabled),
        about: 'message',
        id: messageId,
        refused: 'chat.page.marksNotSaved',
        isIn: () => Boolean((messageIn() ?? { disabled }).disabled) === disabled,
      });
    },
    /**
     * What goes when the person goes back to this message: their own message goes into the box again, an answer stays.
     * Nothing means that nothing stands behind it.
     */
    async previewGoBack(chatId: string, messageId: string, isMine: boolean): Promise<RevertPreview | undefined> {
      await workBefore(chatId);
      const first = isMine
        ? messageId
        : await nextAfter(chatId, messageId, ({ role, depth }) => role !== 'tool' && role !== 'system' && !depth);
      return first === undefined ? undefined : api.previewGoBack(chatId, first);
    },
    /**
     * `words` go from the talk into the message box, before the server is asked: no lost answer takes them away. What
     * the person called off is undone, because the server may have done it. What they send meanwhile waits for that.
     */
    async goBack(
      chat: string,
      { messageId, previewId }: RevertPreview,
      mode: RestoreMode,
      words?: NewWords,
      { signal, onTrouble }: Waiting = {},
    ) {
      const operationId = uuid();
      const written = words && {
        words: withWords(words.text, words.mentions),
        files: words.files?.map(draftFileOf),
        skills: words.skills?.map(key => draftSkillOf(chat, key)),
      };
      const putBack = written && drafts.putInFront(chat, written);
      const takeWordsAway = once(() => {
        if (putBack) drafts.takeFromFront(chat, putBack);
      });
      signal?.addEventListener('abort', takeWordsAway);
      await lanes.run([workLane(chat)], async () => {
        try {
          const filesLeft = await asking.until(
            () => api.goBack(chat, messageId, previewId, mode, operationId), { isFinal: isRefusal, onTrouble, signal },
          );
          if (!signal?.aborted) {
            undos.offer(undoOf({ chat, operationId, written: putBack }));
            filesLeftSay(operationId, chat, filesLeft);
          }
        } catch (error) {
          takeWordsAway();
          if (!signal?.aborted) throw error;
        }
        if (!signal?.aborted) return;
        await askToUndo(chat, operationId).catch((error: unknown) => {
          if (statusOf(error) !== 404) notUndone({ chat, operationId }, error);
        });
      });
      signal?.throwIfAborted();
    },
    /** With another `answerer` the branch says itself when the server did not take them. */
    async branchChat(
      chatId: string,
      messageId: string,
      { answerer, half, ...waiting }: Waiting & { answerer?: ChatSetup['answerer']; half?: BranchHalf } = {},
    ) {
      await workBefore(chatId);
      const setup = core.server.content(chatId)?.setup;
      const id = uuid();
      const branch = await asking.until(() => api.branchChat(chatId, messageId, id, half), { isFinal: isRefusal, ...waiting });
      if (waiting.signal?.aborted) void actions.deleteChats([branch]);
      waiting.signal?.throwIfAborted();
      if (setup && answerer) void actions.changeSetup(branch, { ...setup, answerer }, OTHER_NOT_TAKEN);
      return branch;
    },
    /**
     * The changed message stands in another version of the chat, with everything that was said before it. The version
     * before stays. What stands in the message box goes along, because for the person it is the same chat. A version that
     * nothing is sent to must not stay, also when the server made it and its answer got lost. `again`: the message is the
     * same, and gets another answer, also from another `answerer`.
     */
    async sendCorrected(
      chatId: string, messageId: string, words: NewWords,
      { again, answerer, ...waiting }: Waiting & { again?: boolean; answerer?: ChatSetup['answerer'] } = {},
    ) {
      await workBefore(chatId);
      const setup = core.server.content(chatId)?.setup;
      const id = uuid();
      const skillKeys = [...new Set([
        ...(words.skills ?? []),
        ...(core.state.getState().drafts.get(chatId)?.skills?.map(({ key }) => key) ?? []),
      ])];
      try {
        await asking.until(() => api.correctMessage(chatId, messageId, id, again), { isFinal: isRefusal, ...waiting });
        waiting.signal?.throwIfAborted();
        if (setup && answerer) await asking.until(() => api.changeSetup(id, { ...setup, answerer }), { isFinal: isRefusal, ...waiting });
        waiting.signal?.throwIfAborted();
        for (const key of skillKeys) {
          let parts: unknown;
          try { parts = JSON.parse(key); } catch { parts = undefined; }
          if (!Array.isArray(parts) || typeof parts[0] !== 'string' || typeof parts[1] !== 'string') continue;
          const [serverName, skillUri] = parts;
          await asking.until(async () => {
            const approved = await mcpService.approveServerSkill(serverName, id, skillUri);
            if (!approved.success) throw new Error(approved.error);
          }, { isFinal: isRefusal, ...waiting });
          waiting.signal?.throwIfAborted();
        }
      } catch (error) {
        void asking.until(() => api.dropVersion(id), { isFinal: isRefusal }).catch(() => undefined);
        throw error;
      }
      for (const loaded of getConversationMcpSkills(chatId)) recordConversationMcpSkill(id, loaded);
      drafts.move(chatId, id);
      sending.sendBeside(id, {
        ...words,
        files: words.files?.map(draftFileOf),
        skills: words.skills?.map(key => draftSkillOf(id, key)),
        when: 'now',
      });
      return id;
    },
    stopStep: (chatId: string, stepId: string) => api.stopStep(chatId, stepId),
    stateOfAgent: (agentId: string) => api.stateOfAgent(agentId),
    wakeAgent: (agentId: string, state: AgentState) => api.wakeAgent(agentId, state),
    async askAnotherAi(chatId: string, messageId: string, asked: AskedForOpinion) {
      await api.askAnotherAi(chatId, messageId, asked);
      await work.look(chatId, 'opinions');
    },
    async actOnSecondOpinion(chatId: string, id: string, action: OpinionAction) {
      await api.actOnSecondOpinion(id, action);
      await work.look(chatId, 'opinions');
    },
    async actOnGoal(chatId: string, action: ChatGoalAction) {
      await api.actOnGoal(chatId, action);
      await work.look(chatId, 'goal');
    },
    async actOnWorkflow(chatId: string, runId: string, action: WorkflowAction) {
      await api.actOnWorkflow(chatId, runId, action);
      await work.look(chatId, 'workflows');
    },
    /** A stopped team can be taken back like everything a person stops: it goes on, or is paused when it was. */
    async actOnTeam(chatId: string, teamId: string, action: UltrateamAction) {
      const before = core.state.getState().work.get(chatId)?.teams?.find(team => team.teamId === teamId);
      const act = async (does: UltrateamAction) => {
        await api.actOnTeam(teamId, does);
        await work.look(chatId, 'teams');
      };
      await act(action);
      if (action.action !== 'stop') return;
      const stopped: UndoOffer = {
        says: ({ t }) => t('chat.card.teamStopped'),
        undo: async () => {
          try {
            await act({ action: 'resume' });
            if (before?.status === 'paused') await act({ action: 'pause' });
          } catch (error) {
            undos.offer({ ...stopped, says: ({ t }) => t(problemOf(error).key) });
          }
        },
      };
      undos.offer(stopped);
    },
    async letHelpersGoOn(chatId: string, which: 'this' | 'all') {
      try {
        await api.letHelpersGoOn(chatId, which);
      } finally {
        await work.look(chatId, 'stuckHelpers');
      }
    },
    async goOnWithMeeting(chatId: string, rounds?: number) {
      await api.goOnWithMeeting(chatId, rounds);
      await work.look(chatId, 'meeting');
    },
    async askMeeting(chatId: string, wish: MeetingWish) {
      await api.askMeeting(chatId, wish);
      await work.look(chatId, 'meeting');
    },
  };
}
