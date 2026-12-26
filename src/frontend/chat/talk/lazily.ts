import { lazyEssential, lazyOptional } from '@/frontend/lazy';

/** The page of a chat brings its talk along. Start does without, unless something goes on in the chats. */
export const ChatTalk = lazyEssential(() => import(/* webpackChunkName: "talk" */ './ChatTalk').then(talk => talk.ChatTalk), {
  name: 'ChatTalk',
  loading: () => null,
});

export const MatterCard = lazyOptional(() => import(/* webpackChunkName: "talk" */ './cards/MatterCard').then(cards => cards.MatterCard), {
  name: 'MatterCard',
});

export const HeldCard = lazyOptional(() => import(/* webpackChunkName: "talk" */ './cards/HeldCard').then(cards => cards.HeldCard), {
  name: 'HeldCard',
});
