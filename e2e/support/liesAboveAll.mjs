/** Whether nothing else can be seen or reached: it fills the window, and whoever points anywhere points at it. */
export const liesAboveAll = part => part.evaluate(element => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return left <= 0 && top <= 0 && Math.ceil(right) >= innerWidth && Math.ceil(bottom) >= innerHeight
    && [0.01, 0.5, 0.99].flatMap(x => [0.01, 0.5, 0.99].map(y => document.elementFromPoint(x * innerWidth, y * innerHeight)))
      .every(found => element.contains(found));
});
