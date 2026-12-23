import type { ShotTemperature, TraceVisibility } from '../prefs';
import { TRACE_COLOR } from './chartTraces';

/**
 * Lanes for the shot chart (live and review): everything on one 0–12 ruler
 * (`shared`), or pressure, flow and temperature in a lane each (`separate`).
 *
 * The chart stays one uPlot with three y scales — `y` (pressure, and weight
 * ÷10), `yf` (flow, weight flow) and `yt` (temperature in °C). Shared, they
 * all land on the 0–12 ruler (`yt` 0–120 °C is the old ÷10). Separate, each
 * scale's range is stretched so its values fill only its lane's slice of the
 * plot. One chart keeps one time axis, one crosshair and one step layer.
 */

export type Lanes = 'shared' | 'separate';

/** One lane: its slice of the plot height (fractions from the bottom) and
 *  the values it shows. */
export interface LaneSpec {
  lo: number;
  hi: number;
  min: number;
  max: number;
  ticks: number[];
}

export interface LaneLayout {
  pressure: LaneSpec;
  flow: LaneSpec;
  /** Null when the temperature is hidden: pressure and flow take its room. */
  temp: LaneSpec | null;
}

/** The temperature lane's scale, °C. Fixed, so it never jumps between shots. */
export const TEMP_LANE_MIN = 75;
export const TEMP_LANE_MAX = 100;

// The lower lanes leave out their top tick: it would sit on the lane above's 0.
export const laneLayout = (showTemp: boolean): LaneLayout =>
  showTemp
    ? {
        pressure: { lo: 0.57, hi: 1, min: 0, max: 12, ticks: [0, 4, 8, 12] },
        flow: { lo: 0.28, hi: 0.53, min: 0, max: 10, ticks: [0, 5] },
        temp: { lo: 0, hi: 0.24, min: TEMP_LANE_MIN, max: TEMP_LANE_MAX, ticks: [80, 90] },
      }
    : {
        pressure: { lo: 0.46, hi: 1, min: 0, max: 12, ticks: [0, 4, 8, 12] },
        flow: { lo: 0, hi: 0.42, min: 0, max: 10, ticks: [0, 5] },
        temp: null,
      };

/** The scale range that puts [min, max] in the lane's slice of the plot. */
export const laneRange = (l: LaneSpec): [number, number] => {
  const span = (l.max - l.min) / (l.hi - l.lo);
  const min = l.min - l.lo * span;
  return [min, min + span];
};

export interface ScaleRanges {
  y: [number, number];
  yf: [number, number];
  yt: [number, number];
}

export const scaleRanges = (lanes: Lanes, showTemp: boolean): ScaleRanges => {
  if (lanes === 'shared') return { y: [0, 12], yf: [0, 12], yt: [0, 120] };
  const l = laneLayout(showTemp);
  // Hidden temperature: its scale is parked out of the way (nothing draws on it).
  return { y: laneRange(l.pressure), yf: laneRange(l.flow), yt: l.temp ? laneRange(l.temp) : [0, 120] };
};

/** The left axis's ticks, as `y`-scale values with their labels. Separate:
 *  each lane's own ticks, temperature with °. */
export const axisTicks = (lanes: Lanes, showTemp: boolean): { at: number; label: string }[] => {
  if (lanes === 'shared') return [0, 3, 6, 9, 12].map((v) => ({ at: v, label: String(v) }));
  const r = scaleRanges(lanes, showTemp);
  const l = laneLayout(showTemp);
  const toY = (v: number, s: [number, number]) => r.y[0] + ((v - s[0]) / (s[1] - s[0])) * (r.y[1] - r.y[0]);
  const out: { at: number; label: string }[] = [];
  for (const v of l.pressure.ticks) out.push({ at: v, label: String(v) });
  for (const v of l.flow.ticks) out.push({ at: toY(v, r.yf), label: String(v) });
  if (l.temp) for (const v of l.temp.ticks) out.push({ at: toY(v, r.yt), label: `${v}°` });
  return out.sort((a, b) => a.at - b.at);
};

/** Which series show, by uPlot index (see `SERIES`). Targets need their
 *  primary and the `targets` master; the mix pair shows only in `mix`. */
export const seriesVisibility = (
  v: TraceVisibility,
  temperature: ShotTemperature,
): Record<number, boolean> => ({
  1: v.pressure,
  2: v.flow,
  3: v.weight,
  4: v.temp,
  5: v.weightFlow,
  6: v.pressure && v.targets,
  7: v.flow && v.targets,
  8: v.temp && v.targets,
  9: v.temp && temperature === 'mix',
  10: v.temp && v.targets && temperature === 'mix',
});

/** The mix pair is drawn in the temperature red, faded to the background. */
export const MIX_FADED = 'rgba(239, 68, 68, 0.35)';

/**
 * The shot chart's series, by uPlot index:
 *   1 pressure (y) · 2 flow (yf) · 3 weight ÷10 (y) · 4 coffee °C (yt) ·
 *   5 weight flow (yf) · 6 target pressure (y) · 7 target flow (yf) ·
 *   8 coffee target °C (yt) · 9 mix °C (yt) · 10 mix target °C (yt)
 */
export const SERIES_SCALE = ['x', 'y', 'yf', 'y', 'yt', 'yf', 'y', 'yf', 'yt', 'yt', 'yt'] as const;

/** Plot coordinates for the lane painters (CSS px). */
export interface LaneGeom {
  left: number;
  right: number;
  /** Value on the lane's scale → y. */
  Y: (v: number) => number;
  spec: LaneSpec;
}

/** Each lane's top and bottom (CSS px). */
export const laneBox = (g: LaneGeom): { top: number; bottom: number } => ({
  top: g.Y(g.spec.max),
  bottom: g.Y(g.spec.min),
});

const LANE_UNIT = { pressure: 'bar', flow: 'mL/s', temp: '°C' } as const;
const LANE_COLOR = { pressure: TRACE_COLOR.pressure, flow: TRACE_COLOR.flow, temp: TRACE_COLOR.mixTemperature } as const;

/** Under the traces: a faint panel per lane and its unit in the corner. */
export const paintLanes = (
  ctx: CanvasRenderingContext2D,
  lanes: Partial<Record<'pressure' | 'flow' | 'temp', LaneGeom>>,
  dpr: number,
): void => {
  ctx.save();
  ctx.scale(dpr, dpr);
  for (const [k, g] of Object.entries(lanes) as ['pressure' | 'flow' | 'temp', LaneGeom][]) {
    const { top, bottom } = laneBox(g);
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.025;
    ctx.fillRect(g.left, top, g.right - g.left, bottom - top);
    ctx.globalAlpha = 0.75;
    ctx.fillStyle = LANE_COLOR[k];
    ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(LANE_UNIT[k], g.right - 4, top + 3);
  }
  ctx.restore();
};

/**
 * Where the mix water was under its target: the gap between the two filled
 * in faint red, so a machine short of heat shows as one shape. Skips the
 * preparing phase (the firmware's mix target there is not a brewing one).
 */
export const paintShortfall = (
  ctx: CanvasRenderingContext2D,
  t: ArrayLike<number | null | undefined>,
  mix: ArrayLike<number | null | undefined>,
  mixTarget: ArrayLike<number | null | undefined>,
  preparing: (i: number) => boolean,
  X: (t: number) => number,
  Y: (c: number) => number,
  dpr: number,
): void => {
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = TRACE_COLOR.mixTemperature;
  ctx.globalAlpha = 0.3;
  for (let i = 1; i < t.length; i++) {
    const t0 = t[i - 1], t1 = t[i];
    const m0 = mix[i - 1], m1 = mix[i];
    const g0 = mixTarget[i - 1], g1 = mixTarget[i];
    if (t0 == null || t1 == null || m0 == null || m1 == null || g0 == null || g1 == null) continue;
    if (![m0, m1, g0, g1].every(Number.isFinite)) continue;
    if (preparing(i - 1) || preparing(i)) continue;
    if (!(g0 > m0 || g1 > m1)) continue;
    ctx.beginPath();
    ctx.moveTo(X(t0), Y(g0));
    ctx.lineTo(X(t1), Y(g1));
    ctx.lineTo(X(t1), Y(Math.min(m1, g1)));
    ctx.lineTo(X(t0), Y(Math.min(m0, g0)));
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
};

/**
 * The four temperature series (°C) from per-sample readings: the coffee pair
 * and the mix pair. A shot with no coffee temperature at all (older records)
 * draws its mix pair in the coffee's place, and no separate mix pair. A
 * target at 0 or missing is a gap (null), never a line on the floor.
 */
export const temperatureSeries = (
  n: number,
  group: (i: number) => number | undefined,
  groupTarget: (i: number) => number | undefined,
  mix: (i: number) => number | undefined,
  mixTarget: (i: number) => number | undefined,
): { coffee: number[]; coffeeTarget: (number | null)[]; mix: number[]; mixTarget: (number | null)[] } => {
  let hasGroup = false;
  for (let i = 0; i < n && !hasGroup; i++) hasGroup = (group(i) ?? 0) > 0;
  const val = (v: number | undefined) => (v != null && Number.isFinite(v) ? v : NaN);
  const tgt = (v: number | undefined) => (v != null && Number.isFinite(v) && v > 0 ? v : null);
  const coffee = new Array<number>(n);
  const coffeeTarget = new Array<number | null>(n);
  const mixOut = new Array<number>(n);
  const mixTargetOut = new Array<number | null>(n);
  for (let i = 0; i < n; i++) {
    if (hasGroup) {
      coffee[i] = val(group(i));
      coffeeTarget[i] = tgt(groupTarget(i));
      mixOut[i] = val(mix(i));
      mixTargetOut[i] = tgt(mixTarget(i));
    } else {
      coffee[i] = val(mix(i));
      coffeeTarget[i] = tgt(mixTarget(i));
      mixOut[i] = NaN;
      mixTargetOut[i] = null;
    }
  }
  return { coffee, coffeeTarget, mix: mixOut, mixTarget: mixTargetOut };
};
