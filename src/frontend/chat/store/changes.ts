import type { TranslationKey } from '@/frontend/i18n/messages';
import type { ChangeAnswer, Positions } from '@/shared/types/chatPage';
import { detailOf, isGone, isRefusal, statusOf, type Asking } from './asking';
import type { Core, OwnChange } from './core';
import type { Lanes } from './lanes';
import type { ChatProblem, ProblemAbout } from './state';

export interface ChangeOrder<Answer extends ChangeAnswer> extends OwnChange {
  /** Changes with a lane in common go to the server one after the other. */
  lanes: readonly string[];
  /** What it sets on each of its chats. The last change that sets the same counts. */
  sets?: readonly string[];
  /** Asks the server for this change on some of its chats, or on all of them. */
  request: (chats: readonly string[]) => Promise<Answer>;
  about: ProblemAbout;
  id: string;
  /** The chats that say what went wrong, for something that no longer stands there itself. */
  saidIn?: readonly string[];
  /** The sentence while there is no answer yet. */
  notYet?: TranslationKey;
  /** The sentence for a no. */
  refused: TranslationKey;
  /** Other sentences for a no with a certain number. */
  refusedWith?: Readonly<Record<number, TranslationKey>>;
  /** Set when it is fine that what this change is about is not there: what counts as the answer then. */
  whenGone?: Answer;
  /** The change also stays until this is so. */
  isIn?: () => boolean;
  /** The page made this change, not the person: nobody is told when it does not work. */
  byItself?: true;
}

interface Options {
  asking: Asking;
  core: Core;
  lanes: Lanes;
  /** Remembers where the copies are; what it returns says later whether they have reached the numbers of an answer. */
  mark: (chatIds: Iterable<string>) => (at: Positions) => boolean;
  /** The server does not know what the page shows. */
  onStale: () => void;
}

/**
 * The person's own changes. A change shows at once, on top of the server's copy. It goes when the copy has it, or when
 * the server says no. Nothing else ends it: while there is no answer the same request is made again.
 */
export function createChanges({ asking, core, lanes, mark, onStale }: Options) {
  const accepted = new Map<OwnChange, () => boolean>();
  /** In the order the person made them. Who is not on the way waits for another change, or for the next try. */
  const unanswered = new Map<ChangeOrder<ChangeAnswer>, { isOnItsWay: boolean }>();

  const settle = () => {
    for (const [change, isIn] of [...accepted]) {
      if (!isIn()) continue;
      accepted.delete(change);
      core.dropChange(change);
    }
  };

  const settleWhen = (change: OwnChange, isIn: () => boolean) => {
    if (isIn()) core.dropChange(change);
    else accepted.set(change, isIn);
  };

  return {
    mark,
    /** The copies moved: changes they have now are no longer needed on top. */
    settle,
    settleWhen,
    /**
     * The page goes away, and nothing waits any more: what the person did is asked for at once. The server may get these
     * requests in any order, so none asks for what a later change sets anew.
     */
    leave() {
      const setLater = new Set<string>();
      const requests: Array<() => Promise<unknown>> = [];
      for (const [{ chats, sets, request }, { isOnItsWay }] of [...unanswered].reverse()) {
        const left = [...chats].filter(chat => !sets?.every(what => setLater.has(`${what}:${chat}`)));
        if (!isOnItsWay && (left.length || !chats.size)) requests.unshift(() => request(left));
        for (const chat of chats) sets?.forEach(what => setLater.add(`${what}:${chat}`));
      }
      for (const request of requests) void request().catch(() => undefined);
    },
    /** Returns the server's answer, or nothing when it said no. */
    async make<Answer extends ChangeAnswer>(order: ChangeOrder<Answer>): Promise<Answer | undefined> {
      const { about, id, saidIn } = order;
      const say = (problem?: ChatProblem) => {
        if (!order.byItself) core.setProblem(about, id, problem && { ...problem, ...(saidIn ? { chats: saidIn } : {}) });
      };
      say();
      core.addChange(order);
      core.publish();
      asking.wake();
      let reached = mark(order.chats);
      unanswered.set(order, { isOnItsWay: false });
      const ask = async () => {
        unanswered.set(order, { isOnItsWay: true });
        try {
          return await order.request([...order.chats]);
        } catch (error) {
          unanswered.set(order, { isOnItsWay: false });
          throw error;
        }
      };
      try {
        const answer = await lanes.run(order.lanes, () => asking.until(() => {
          reached = mark(order.chats);
          return ask();
        }, {
          isFinal: isRefusal,
          onTrouble: error => say(error ? { key: order.notYet ?? 'chat.page.notSavedYet', detail: detailOf(error) } : undefined),
        })).catch((error: unknown) => {
          if (isGone(error)) onStale();
          if (!isGone(error) || !order.whenGone) throw error;
          say();
          return order.whenGone;
        });
        settleWhen(order, () => reached(answer.at) && (order.isIn?.() ?? true));
        return answer;
      } catch (error) {
        core.dropChange(order);
        say({ key: order.refusedWith?.[statusOf(error) ?? 0] ?? order.refused, detail: detailOf(error) });
        core.publish();
        return undefined;
      } finally {
        unanswered.delete(order);
      }
    },
  };
}

export type Changes = ReturnType<typeof createChanges>;
