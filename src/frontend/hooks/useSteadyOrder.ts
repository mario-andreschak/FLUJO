import { useState } from 'react';

/** Once it is seen, each keeps its place: what comes later stands behind it, wherever it would belong. */
export function useSteadyOrder(wanted: readonly string[], isSeen: boolean): readonly string[] {
  const [order, setOrder] = useState(wanted);
  const next = isSeen
    ? [...order.filter(name => wanted.includes(name)), ...wanted.filter(name => !order.includes(name))]
    : wanted;
  const isSame = next.length === order.length && next.every((name, at) => name === order[at]);
  if (!isSame) setOrder(next);
  return isSame ? order : next;
}
