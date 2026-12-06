// How far the page may ask the window buttons to move from their place: left
// by the sidebar's width at most, down by a few pixels.
const farthestLeft = -400;
const farthestDown = 40;

export function buttonPlace(
  base: { x: number; y: number },
  x: unknown,
  y: unknown
) {
  const left = typeof x === "number" && Number.isFinite(x) ? x : 0;
  const down = typeof y === "number" && Number.isFinite(y) ? y : 0;
  return {
    x: Math.round(base.x + Math.min(0, Math.max(farthestLeft, left))),
    y: Math.round(base.y + Math.min(farthestDown, Math.max(0, down))),
  };
}
