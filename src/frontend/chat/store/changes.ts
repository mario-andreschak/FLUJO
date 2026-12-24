import type { ChangeAnswer, Positions } from '@/shared/types/chatPage';
import { detailOf, isGone, isRefusal, type Asking } from './asking';
import type { Core, OwnChange } from './core';
import type { Lanes } from './lanes';
import type { ProblemAbout } from './state';

export interface ChangeOrder<Answer extends ChangeAnswer> extends OwnChange {
  /** Changes with a lane in common go to the server one after the other. */
  lanes: readonly string[];
  request: () => Promise<Answer>;
  about: ProblemAbout;
  id: string;
  /** The sentence for a no. */
  refused: string;
  /** What this change is about being gone is what the person wanted. */
  goneIsFine?: boolean;
  /** The change also stays until this is so. */
  isIn?: () => boolean;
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

  const settle = () => {
    for (const [change, isIn] of [...accepted]) {
      if (!isIn()) continue;
      accepted.delete(change);
      core.dropChange(change);
    }
  };

  return {
    mark,
    /** The copies moved: changes they have now are no longer needed on top. */
    settle,
    settleWhen(change: OwnChange, isIn: () => boolean) {
      accepted.set(change, isIn);
      settle();
    },
    /** Returns the server's answer, or nothing when it said no. */
    async make<Answer extends ChangeAnswer>(order: ChangeOrder<Answer>): Promise<Answer | undefined> {
      const { about, id } = order;
      core.setProblem(about, id, undefined);
      core.addChange(order);
      core.publish();
      asking.wake();
      let reached = mark(order.chats);
      try {
        const answer = await lanes.run(order.lanes, () => asking.until(() => {
          reached = mark(order.chats);
          return order.request();
        }, {
          isFinal: isRefusal,
          onTrouble: error => core.setProblem(about, id, error
            ? { key: 'chat.page.notSavedYet', detail: detailOf(error) }
            : undefined),
        }));
        accepted.set(order, () => reached(answer.at) && (order.isIn?.() ?? true));
        settle();
        return answer;
      } catch (error) {
        core.dropChange(order);
        if (isGone(error)) onStale();
        if (!(order.goneIsFine && isGone(error))) {
          core.setProblem(about, id, { key: order.refused, detail: detailOf(error) });
        }
        core.publish();
        return undefined;
      }
    },
  };
}

export type Changes = ReturnType<typeof createChanges>;
