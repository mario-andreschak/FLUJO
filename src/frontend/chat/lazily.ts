import { lazyOptional } from '@/frontend/lazy';

/** With all its cards, so that no name stands there without its question. A person waits for them, so they go before what comes later. */
export const WhatGoesOn = lazyOptional(
  () => import(/* webpackChunkName: "talk", webpackFetchPriority: "high" */ './WhatGoesOn').then(cards => cards.WhatGoesOn),
  { name: 'WhatGoesOn' },
);
