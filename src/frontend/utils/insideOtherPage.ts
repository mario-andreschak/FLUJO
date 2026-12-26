import type { AtWork } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/mapEditing';

/** This page stands inside another page of FLUJO, such as the chat beside the steps of an agent. */
export const isInsideOtherPage = (): boolean => window.frameElement?.getAttribute('data-flujo-avatar-panel') === 'true';

/** The agent somebody tries here, beside its steps. */
export const triedAgent = (): string | undefined => window.frameElement?.getAttribute('data-tried-agent') ?? undefined;

/** Where the try is now, for the page around it. */
export interface TryNews {
  chat?: string;
  /** The work that goes on. */
  run?: string;
  atWork?: AtWork;
}

const NEWS = 'flujo-try';

export const tellTry = (news: TryNews): void => {
  window.frameElement?.dispatchEvent(new CustomEvent<TryNews>(NEWS, { detail: news }));
};

export function onTryNews(frame: HTMLElement, hear: (news: TryNews) => void): () => void {
  const listener = (event: Event) => hear((event as CustomEvent<TryNews>).detail);
  frame.addEventListener(NEWS, listener);
  return () => frame.removeEventListener(NEWS, listener);
}
