import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import {
  Show,
  createEffect,
  onCleanup,
  onMount,
  type Accessor,
  type Component,
} from 'solid-js';
import type { ProfileSnapshot } from '../api';
import type { LiveShotBuffers } from '../liveShot';
import {
  DEFAULT_CHART_SMOOTHING,
  DEFAULT_TRACE_VISIBILITY,
  type ChartSmoothing,
  type TraceVisibility,
} from '../prefs';
import { TRACE_COLOR, TRACE_TRANSFORM, controlledTarget } from './chartTraces';
import {
  AHEAD_SEC,
  LAYER_AXIS_SIZE,
  LAYER_PAD_TOP,
  canvasMeasure,
  inferStepEnd,
  layerSteps,
  layoutStepLayer,
  paintStepLayer,
  prepSpan,
  stepSpans,
  type EndKind,
  type LayerStep,
  type ShotSamples,
  type StepLayer,
} from './stepLayer';
import { RulesToggle } from './RulesToggle';

/**
 * Streaming uPlot chart for the live brew drawer. Hot path bypasses Solid
 * reactivity: a single createEffect tracks `frameCount`, then slices the
 * caller's typed-array buffers up to the current cursor and calls
 * `chart.setData()` once. Per-frame data never touches Solid signals.
 *
 * Single Y axis (~0–12, unitless). Per-trace transforms on the way in so
 * everything lands on one ruler:
 *
 *   pressure        raw     (bar, 0–~12)
 *   flow            raw     (mL/s, 0–~6)
 *   weight          ÷ 10    (g → 0–~5 for a 50 g shot)
 *   mixTemperature  ÷ 10    (°C → 8.0–9.5)
 *
 * Targets paint as dashed siblings using the same transforms. The readouts
 * row in LiveEspressoView carries the real units; the chart's y-axis is
 * purely a visual ruler.
 */
export interface LiveShotChartProps {
  buffers: LiveShotBuffers;
  frameCount: Accessor<number>;
  /** When provided, each step transition gets a label with the matching
   *  step's name from the profile. Null/undefined hides labels but still
   *  draws the vertical boundary lines. */
  profile?: Accessor<ProfileSnapshot | null>;
  /**
   * Line smoothing mode for the solid traces — see `ChartSmoothing` in
   * `src/prefs.ts`. Defaults to `DEFAULT_CHART_SMOOTHING` ('rounded'),
   * which softens corner pixels without modifying the data path.
   */
  smoothing?: ChartSmoothing;
  /**
   * Per-trace visibility. When provided and a flag flips, the matching
   * uPlot series is shown/hidden via `setSeries`. Defaults to
   * `DEFAULT_TRACE_VISIBILITY` (all visible).
   */
  visibility?: Accessor<TraceVisibility>;
  /** Step layer: the rules (default) or the simple view. */
  rules?: Accessor<boolean>;
  /** When set, a corner icon flips `rules`. */
  onRulesChange?: (rules: boolean) => void;
  /** The shot's stop target for "shot stops at …" ("36 g"); '' for none. */
  shotTarget?: Accessor<string>;
}

const X_SCALE = 'x';
const Y_SCALE = 'y';

// Per-trace transforms — shared with ShotMiniChart via `chartTraces.ts`.
// Centralising keeps the live chart and the historical mini chart aligned
// on units and visual scale.
const transform = TRACE_TRANSFORM;

// Pre-allocated scratch arrays for the transformed slices we hand to uPlot.
// uPlot wants AlignedData = number[][] (regular arrays), so we still allocate
// shallow JS arrays per setData() — but only of length `cursor`, not the
// 6000-frame buffer capacity. This is the hottest realistic alloc; we keep
// the typed buffers themselves immutable.
const sliceArray = (src: Float64Array, n: number, f: (x: number) => number): number[] => {
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = f(src[i]!);
  return out;
};

// A pressure/flow target, gapped where the step doesn't control it. The gap
// must be null: uPlot gaps only on null and joins across NaN with a line.
const sliceTarget = (src: Float64Array, other: Float64Array, n: number, f: (x: number) => number): (number | null)[] => {
  const out = new Array<number | null>(n);
  for (let i = 0; i < n; i++) {
    const v = controlledTarget(src[i]!, other[i]!);
    out[i] = v == null ? null : f(v);
  }
  return out;
};

const sliceXSeconds = (src: Float64Array, n: number): number[] => {
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = src[i]! / 1000;
  return out;
};

/**
 * Resolve effective per-series visibility from the user's preference set.
 * Extracted so we can unit-test the AND-logic that gates target lines on
 * both their primary AND the master `targets` flag — and so the chart's
 * effect stays a thin one-line-per-series translator.
 *
 * Returns one entry per uPlot series index (1-based; index 0 is the X
 * axis). Pure function — same input always yields same output, no side
 * effects.
 */
export const resolveSeriesVisibility = (
  v: TraceVisibility,
): Record<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, boolean> => ({
  1: v.pressure,
  2: v.flow,
  3: v.weight,
  4: v.mixTemp,
  5: v.weightFlow,
  // Target lines: shown only when BOTH the primary is shown AND the
  // master targets flag is on. If the user hides the targets master,
  // re-enabling a primary does NOT bring its target back.
  6: v.pressure && v.targets,
  7: v.flow && v.targets,
  8: v.mixTemp && v.targets,
});

/** The live buffers as the step layer reads them. While warming up, a real
 *  DE1 still reports the step the previous shot ended on, so those samples
 *  have no step: none is running yet. Exported for testing. */
export const liveStepSamples = (buffers: LiveShotBuffers): ShotSamples => ({
  get n() {
    return buffers.cursor;
  },
  t: (i) => buffers.tMs[i]! / 1000,
  frame: (i) => (buffers.substates[i] === 'preparingForShot' ? undefined : buffers.profileFrame[i]),
  pressure: (i) => buffers.pressure[i]!,
  flow: (i) => buffers.flow[i]!,
  weight: (i) => buffers.weight[i]!,
  preparing: (i) => buffers.substates[i] === 'preparingForShot',
});

/** The machine's latest target for a pump; undefined when it doesn't control
 *  it (the DE1 sends 0) or there are no samples. Exported for testing. */
export const liveRunTarget = (buffers: LiveShotBuffers, pump: 'pressure' | 'flow' | null | undefined): number | undefined => {
  const n = buffers.cursor;
  if (n < 1 || !pump) return undefined;
  const tp = buffers.targetPressure[n - 1]!;
  const tf = buffers.targetFlow[n - 1]!;
  return pump === 'pressure' ? controlledTarget(tp, tf) : controlledTarget(tf, tp);
};

/**
 * The step layer for the live buffers: works out the steps so far and what
 * ended each finished one (cached — a finished step's end never changes), and
 * lays them out for this draw. Null when the layer is off or there's no data.
 */
const createLiveStepLayer = (
  buffers: LiveShotBuffers,
  getProfile: () => ProfileSnapshot | null,
  getRules: () => boolean,
  getShotTarget: () => string,
) => {
  const samples = liveStepSamples(buffers);
  let stepsFor: ProfileSnapshot | null | undefined;
  let steps: LayerStep[] = [];
  const ends = new Map<string, EndKind | null>();
  let lastN = 0;
  return (u: uPlot): StepLayer | null => {
    const n = buffers.cursor;
    if (n < lastN) ends.clear(); // a new shot
    lastN = n;
    if (n < 1) return null;
    const profile = getProfile();
    if (profile !== stepsFor) {
      stepsFor = profile;
      steps = layerSteps(profile?.steps);
    }
    const spans = stepSpans(samples);
    const endKinds = spans.map((sp, k) => {
      if (k === spans.length - 1) return null;
      const key = `${sp.frame}@${sp.i0}`;
      if (!ends.has(key)) ends.set(key, inferStepEnd(steps[sp.frame]?.rule ?? null, samples, sp));
      return ends.get(key);
    });
    const prep = prepSpan(samples);
    if (prep) {
      spans.unshift(prep);
      endKinds.unshift(null);
    }
    if (!spans.length) return null;
    const last = spans.length - 1;
    const rules = getRules();
    const now = samples.t(n - 1);
    const run = steps[spans[last]!.frame]?.rule;
    const dpr = window.devicePixelRatio || 1;
    const bb = u.bbox;
    return layoutStepLayer({
      spans,
      steps,
      ends: endKinds,
      running: true,
      active: last,
      rules,
      now,
      aheadEnd: rules && run ? Math.min(spans[last]!.t0 + run.seconds, now + AHEAD_SEC) : undefined,
      runTarget: liveRunTarget(buffers, run?.pump),
      X: (t) => u.valToPos(t, X_SCALE, true) / dpr,
      Y: (v) => u.valToPos(v, Y_SCALE, true) / dpr,
      plot: {
        left: bb.left / dpr,
        top: bb.top / dpr,
        right: (bb.left + bb.width) / dpr,
        bottom: (bb.top + bb.height) / dpr,
      },
      shotTarget: getShotTarget(),
      measure: canvasMeasure(u.ctx),
    });
  };
};

const buildOptions = (
  width: number,
  height: number,
  buffers: LiveShotBuffers,
  getProfile: () => ProfileSnapshot | null,
  smoothing: ChartSmoothing,
  getSteps: () => boolean,
  getRules: () => boolean,
  getShotTarget: () => string,
): uPlot.Options => {
  const stepLayer = createLiveStepLayer(buffers, getProfile, getRules, getShotTarget);
  // Laid out once per draw (in drawAxes, under the traces), painted over them in `draw`.
  let layer: StepLayer | null = null;
  // For 'spline' we replace the path builder on each solid series. uPlot
  // ships a built-in cubic-spline path that draws a smooth curve through
  // every sample. Targets stay linear regardless — they're piecewise-
  // defined in the profile, and splining them would lie about the profile.
  const solidPaths =
    smoothing === 'spline' && uPlot.paths?.spline
      ? uPlot.paths.spline()
      : undefined;

  // 'rounded' (and 'spline' as a side benefit) sets the canvas line cap +
  // join to round, so trace corners render as small arcs rather than
  // mitered points. Applied via `drawClear` so it persists across each
  // frame — canvas state isn't reset by `clearRect`. Default canvas
  // values are butt/miter, which is what 'linear' falls back to.
  const useRoundJoins = smoothing !== 'linear';

  const solid = (stroke: string): uPlot.Series => ({
    stroke,
    width: 2,
    points: { show: false },
    scale: Y_SCALE,
    ...(solidPaths ? { paths: solidPaths } : {}),
  });

  return {
    width,
    height,
    legend: { show: false },
    cursor: { drag: { x: false, y: false }, show: false },
    // pxAlign:0 lets stroke coords land on sub-pixel positions so Canvas 2D
    // anti-aliasing actually engages on gentle slopes. The default (pxAlign
    // = 1) floors coords to integer pixels — good for crisp axis lines, but
    // it stair-steps any slope subtler than ~1px per data point. Brew data
    // is mostly slopes; we trade flat-line crispness for diagonal smoothness.
    pxAlign: 0,
    // Room above the plot for the step names band, when the step layer shows.
    padding: [() => (getSteps() ? LAYER_PAD_TOP : 12), null, null, null],
    scales: {
      // From 0; with the rules on, AHEAD_SEC of room past now, so the axis
      // grows smoothly instead of re-stretching when a step starts.
      [X_SCALE]: {
        time: false,
        range: (_u, _min, max) => [
          0,
          Math.max(1, (max ?? 0) + (getSteps() && getRules() ? AHEAD_SEC : 0)),
        ],
      },
      [Y_SCALE]: { range: [0, 12] },
    },
    axes: [
      {
        scale: X_SCALE,
        stroke: '#888',
        // No vertical grid: the step dividers mark time, as in the picker.
        grid: { show: false },
        ticks: { stroke: '#444', size: 4 },
        // Tick numbers, then the step row and "shot stops at" under them.
        size: () => (getSteps() ? LAYER_AXIS_SIZE : 50),
      },
      {
        scale: Y_SCALE,
        stroke: '#888',
        grid: { stroke: '#2a2a2a', width: 1 },
        ticks: { stroke: '#444', size: 4 },
        size: 36,
        splits: () => [0, 3, 6, 9, 12],
      },
    ],
    hooks: {
      drawClear: useRoundJoins
        ? [
            (u) => {
              u.ctx.lineCap = 'round';
              u.ctx.lineJoin = 'round';
            },
          ]
        : undefined,
      drawAxes: [
        (u) => {
          layer = getSteps() ? stepLayer(u) : null;
          if (layer) paintStepLayer(u.ctx, layer.under, window.devicePixelRatio || 1);
        },
      ],
      draw: [
        (u) => {
          if (layer) paintStepLayer(u.ctx, layer.over, window.devicePixelRatio || 1);
        },
      ],
    },
    series: [
      {},
      // Solid traces.
      solid(TRACE_COLOR.pressure),
      solid(TRACE_COLOR.flow),
      solid(TRACE_COLOR.weight),
      solid(TRACE_COLOR.mixTemperature),
      solid(TRACE_COLOR.weightFlow),
      // Dashed targets — always linear (no spline). Step-defined paths.
      {
        stroke: TRACE_COLOR.pressure,
        width: 1,
        dash: [5, 4],
        points: { show: false },
        scale: Y_SCALE,
      },
      {
        stroke: TRACE_COLOR.flow,
        width: 1,
        dash: [5, 4],
        points: { show: false },
        scale: Y_SCALE,
      },
      {
        stroke: TRACE_COLOR.mixTemperature,
        width: 1,
        dash: [5, 4],
        points: { show: false },
        scale: Y_SCALE,
      },
    ],
  };
};

export const LiveShotChart: Component<LiveShotChartProps> = (p) => {
  let container!: HTMLDivElement;
  let chart: uPlot | undefined;

  onMount(() => {
    const w = container.clientWidth || 600;
    const h = container.clientHeight || 320;
    // Empty initial dataset — one X channel + eight Y series:
    //   4 solid live + 1 solid weight-flow + 3 dashed targets
    //   (mix-temp's solid trace shares with its target; weight has no target).
    const empty: uPlot.AlignedData = [[], [], [], [], [], [], [], [], []];
    chart = new uPlot(
      buildOptions(
        w,
        h,
        p.buffers,
        () => p.profile?.() ?? null,
        p.smoothing ?? DEFAULT_CHART_SMOOTHING,
        () => p.visibility?.()?.steps ?? true,
        () => p.rules?.() ?? true,
        () => p.shotTarget?.() ?? '',
      ),
      empty,
      container,
    );

    // Reactive visibility — flips are driven by legend clicks in the
    // parent view. Effect fires once at mount (initial sync) and again on
    // every toggle. Series indices match the order in `buildOptions.series`:
    //   1 pressure · 2 flow · 3 weight · 4 mixTemp · 5 weightFlow
    //   6 targetPressure · 7 targetFlow · 8 targetMixTemp
    //
    // Target traces follow their primary AND the master `targets` flag:
    // hiding the primary takes its target with it (no use seeing a target
    // line without the live value to compare it to), and the master
    // switch hides all targets at once.
    createEffect(() => {
      const v = p.visibility?.() ?? DEFAULT_TRACE_VISIBILITY;
      const c = chart;
      if (!c) return;
      const shown = resolveSeriesVisibility(v);
      c.setSeries(1, { show: shown[1] });
      c.setSeries(2, { show: shown[2] });
      c.setSeries(3, { show: shown[3] });
      c.setSeries(4, { show: shown[4] });
      c.setSeries(5, { show: shown[5] });
      c.setSeries(6, { show: shown[6] });
      c.setSeries(7, { show: shown[7] });
      c.setSeries(8, { show: shown[8] });
    });

    // The step layer on/off and rules/simple change the plot's padding, the
    // axis height and the time range: re-fit the chart (same size re-runs the
    // layout) and recompute the scales. Skipped on the first run.
    let first = true;
    createEffect(() => {
      p.visibility?.()?.steps;
      p.rules?.();
      if (first) { first = false; return; }
      const c = chart;
      if (!c) return;
      c.setSize({ width: c.width, height: c.height });
      c.setData(c.data);
    });

    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      chart?.setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    ro.observe(container);

    onCleanup(() => {
      ro.disconnect();
      chart?.destroy();
    });
  });

  // Hot path. Tracking frameCount alone means Solid wakes us up exactly
  // once per appended frame; everything else runs as untracked reads.
  createEffect(() => {
    const n = p.frameCount();
    if (!chart || n === 0) return;
    const b = p.buffers;
    chart.setData([
      sliceXSeconds(b.tMs, n),
      sliceArray(b.pressure, n, transform.pressure),
      sliceArray(b.flow, n, transform.flow),
      sliceArray(b.weight, n, transform.weight),
      sliceArray(b.mixTemperature, n, transform.mixTemperature),
      sliceArray(b.weightFlow, n, transform.weightFlow),
      sliceTarget(b.targetPressure, b.targetFlow, n, transform.pressure),
      sliceTarget(b.targetFlow, b.targetPressure, n, transform.flow),
      sliceArray(b.targetMixTemperature, n, transform.mixTemperature),
    ]);
  });

  return (
    <div class="shot-chart-wrap">
      <div ref={container} class="live-shot-chart" data-testid="live-shot-chart" />
      <Show when={p.onRulesChange && (p.visibility?.()?.steps ?? true)}>
        <RulesToggle
          rules={p.rules?.() ?? true}
          onChange={(v) => p.onRulesChange?.(v)}
          testId="live-shot-chart-rules-toggle"
        />
      </Show>
    </div>
  );
};
