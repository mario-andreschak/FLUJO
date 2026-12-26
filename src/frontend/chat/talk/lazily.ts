import { lazyEssential, lazyOptional } from '@/frontend/lazy';

/** The page of a chat brings its talk along. Start does without. */
export const ChatTalk = lazyEssential(() => import(/* webpackChunkName: "talk" */ './ChatTalk').then(talk => talk.ChatTalk), {
  name: 'ChatTalk',
  loading: () => null,
});

export const MatterCard = lazyOptional(() => import(/* webpackChunkName: "talk" */ './cards/MatterCard').then(cards => cards.MatterCard), {
  name: 'MatterCard',
});

export const DecisionCard = lazyOptional(() => import(/* webpackChunkName: "talk" */ './cards/DecisionCard').then(cards => cards.DecisionCard), {
  name: 'DecisionCard',
});
