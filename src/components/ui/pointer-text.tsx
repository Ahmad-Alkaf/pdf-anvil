/**
 * Text that depends on the primary pointer: `mouse` for a mouse or a trackpad, `touch` for a touch
 * screen. It uses the same media query (`pointer: coarse`) that keeps the page buttons of `PageGrid`
 * visible, so the hint and the buttons always agree. CSS picks the string; nothing changes after
 * the first paint.
 */
export function PointerText({ mouse, touch }: { mouse: string; touch: string }) {
  return (
    <>
      <span className="pointer-coarse:hidden">{mouse}</span>
      <span className="hidden pointer-coarse:inline">{touch}</span>
    </>
  );
}
