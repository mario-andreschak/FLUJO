import { lazyOptional } from '@/frontend/lazy';

/** With all its cards, so that no name stands there without its question. */
export const WhatGoesOn = lazyOptional(() => import(/* webpackChunkName: "talk" */ './WhatGoesOn').then(cards => cards.WhatGoesOn), {
  name: 'WhatGoesOn',
});
