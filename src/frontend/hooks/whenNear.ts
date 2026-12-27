/** How far around the window, in heights of whatever scrolls. */
const AROUND = '100%';

const tellers = new WeakMap<Element, (isNear: boolean) => void>();
let view: IntersectionObserver | undefined;

export const knowsWhatIsNear = () => typeof IntersectionObserver !== 'undefined';

/** Says when this element comes near what the person sees, and when it is far again. Returns how to stop it. */
export function whenNear(element: Element, tell: (isNear: boolean) => void): () => void {
  if (!knowsWhatIsNear()) {
    tell(true);
    return () => undefined;
  }
  const watching = view ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) tellers.get(target)?.(isIntersecting);
  }, { scrollMargin: AROUND, rootMargin: AROUND });
  tellers.set(element, tell);
  watching.observe(element);
  return () => {
    tellers.delete(element);
    watching.unobserve(element);
  };
}
