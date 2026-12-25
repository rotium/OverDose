/**
 * The bare step-change divider for the compact Home shot preview (no axes, no
 * room for names). The larger shot charts draw the full step layer instead —
 * see `stepLayer.ts`. Draws in device pixels, in a uPlot `draw` hook.
 */

/** Plot-area overshoot for the divider line, top and bottom. */
export const STEP_OVERSHOOT = 16;

const LINE = 'rgba(255, 255, 255, 0.5)';

/** The dashed neutral divider line at a boundary's x. */
export const drawStepLine = (
  ctx: CanvasRenderingContext2D,
  xPos: number,
  top: number,
  bottom: number,
): void => {
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(xPos, top);
  ctx.lineTo(xPos, bottom);
  ctx.stroke();
};
