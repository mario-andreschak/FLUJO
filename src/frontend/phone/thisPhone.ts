/** Which kind of phone or tablet this is. An iPad says it is a Mac, but no Mac has a screen for several fingers. */
export function phoneKind(): 'apple' | 'android' | undefined {
  const { userAgent, maxTouchPoints } = navigator;
  if (userAgent.includes('Android')) return 'android';
  return /iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1) ? 'apple' : undefined;
}

export const isPhone = (): boolean => phoneKind() !== undefined;

/** FLUJO was opened from the home screen, or as an app of its own on a computer: there are no bars of a browser. */
export const isOnHomeScreen = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

interface PhoneHints { getHighEntropyValues(names: string[]): Promise<{ model?: string }> }

/** What the person calls it in a list of their phones. */
export async function nameOfPhone(): Promise<string> {
  const { userAgent, userAgentData } = navigator as Navigator & { userAgentData?: PhoneHints };
  if (phoneKind() === 'apple') return userAgent.includes('iPhone') ? 'iPhone' : 'iPad';
  const hints = await userAgentData?.getHighEntropyValues(['model']).catch(() => undefined);
  return hints?.model || 'Android';
}
