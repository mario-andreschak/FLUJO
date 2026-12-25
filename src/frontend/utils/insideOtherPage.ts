/** This page stands inside another page of FLUJO, such as the chat beside the steps of an agent. */
export const isInsideOtherPage = (): boolean => window.frameElement?.getAttribute('data-flujo-avatar-panel') === 'true';

/** The agent somebody tries here, beside its steps. */
export const triedAgent = (): string | undefined => window.frameElement?.getAttribute('data-tried-agent') ?? undefined;
