/** This page stands inside another page of FLUJO, such as the chat beside the steps of an agent. */
export const isInsideOtherPage = (): boolean => window.frameElement?.getAttribute('data-flujo-avatar-panel') === 'true';
