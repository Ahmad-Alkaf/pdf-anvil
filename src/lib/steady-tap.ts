/** The second tap of a double tap comes in this time. */
const DOUBLE = 600;

interface Click {
  detail: number;
  clientX: number;
  clientY: number;
  timeStamp: number;
  target: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
}

/**
 * For a part of the page where a button can appear at the place of another one. The second tap of a double
 * tap on "Done" must not press "Create PDF", which is there after the first one. Use the result as `onClickCapture`.
 */
export function steadyTap() {
  let last: { target: Element; box: DOMRect; time: number } | null = null;
  return (e: Click) => {
    if (e.detail === 0) return; // from the keyboard, or from a script
    const element = e.target as Element;
    const target = element.closest("button, a, label") ?? element;
    const { clientX: x, clientY: y, timeStamp: time } = e;
    if (last && last.target !== target && time - last.time < DOUBLE) {
      const { left, right, top, bottom } = last.box;
      if (x >= left && x <= right && y >= top && y <= bottom) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    last = { target, box: target.getBoundingClientRect(), time };
  };
}
