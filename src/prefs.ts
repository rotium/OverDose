/**
 * User-tunable display preferences. Today these are compile-time constants
 * threaded through component props; once a Settings screen lands they'll
 * live in a UserPrefsContext (or a persisted store) and the same prop
 * surface stays — just the source changes.
 *
 * Keep this module side-effect-free: types + defaults only. The actual
 * wiring to React/Solid state belongs in a UserPrefsContext that we'll
 * add when the config screen exists.
 */

import type { LogLevel } from './debugLog';
import { PROFILE_USE_ENABLED } from './profile/profileUseSwitch';

/**
 * Line smoothing for the live brew chart. Trade-offs:
 *   - `linear`   — straight segments between samples; sharp corners at
 *                  every data point. Most faithful to the underlying data.
 *   - `rounded`  — same geometry as linear, but with round line caps/joins
 *                  so corners render as small arcs. Slightly softer look
 *                  without modifying the data path. Matches fl_chart's
 *                  default appearance (the gateway).
 *   - `spline`   — cubic spline interpolation through every sample. Very
 *                  smooth, but invents path between samples — can mask
 *                  micro-variations and slightly over/undershoot at sharp
 *                  transitions.
 */
export type ChartSmoothing = 'linear' | 'rounded' | 'spline';

export const DEFAULT_CHART_SMOOTHING: ChartSmoothing = 'rounded';

/**
 * Per-trace visibility for the live brew chart, toggled by clicking the
 * legend. All-visible by default; the user can hide noise (e.g. temperature)
 * to focus on pressure/flow.
 *
 * `targets` is a single flag for all three dashed target traces — toggling
 * pressure-target and flow-target independently isn't a feature anyone
 * has asked for, so they ride together.
 */
export interface TraceVisibility {
  pressure: boolean;
  flow: boolean;
  weightFlow: boolean;
  weight: boolean;
  /** Every temperature line (and, with separate lanes, the temperature lane).
   *  Which lines those are is `ShotTemperature`. Was `mixTemp`. */
  temp: boolean;
  targets: boolean;
  /** Vertical profile step-boundary lines on the chart. */
  steps: boolean;
}

export type TraceKey = keyof TraceVisibility;

/** Stored visibility over the defaults, so keys added later take their
 *  default. A blob saved before `temp` carries its old `mixTemp` flag over. */
export const loadTraceVisibility = (raw: unknown): TraceVisibility => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: TraceVisibility = { ...DEFAULT_TRACE_VISIBILITY };
  for (const k of Object.keys(out) as TraceKey[]) {
    if (typeof src[k] === 'boolean') out[k] = src[k] as boolean;
  }
  if (typeof src.temp !== 'boolean' && typeof src.mixTemp === 'boolean') out.temp = src.mixTemp;
  return out;
};

/**
 * Which temperatures the shot chart (live and review) draws:
 *  - `coffee` — the profile's temperature (the coffee target) and what the
 *               coffee got, at the group.
 *  - `mix`    — those, plus the machine's mix target and mix water, faded:
 *               how the firmware steered the water to get the coffee there.
 */
export type ShotTemperature = 'coffee' | 'mix';
export const SHOT_TEMPERATURES: readonly ShotTemperature[] = ['coffee', 'mix'];
export const DEFAULT_SHOT_TEMPERATURE: ShotTemperature = 'coffee';

export const DEFAULT_TRACE_VISIBILITY: TraceVisibility = {
  pressure: true,
  flow: true,
  weightFlow: true,
  weight: true,
  temp: true,
  targets: true,
  steps: true,
};

/**
 * Step dividers on the compact brew-prep profile thumbnail. Off — the
 * thumbnail is glanceable and dividers add noise there.
 */
export const DEFAULT_PROFILE_CHART_STEPS_THUMBNAIL = false;

/**
 * Full-size profile chart (the profile picker's preview). Each field picks how
 * one part of the chart is drawn; see `profile/rulesChart.ts`. Local display
 * prefs (per device), not gateway-shared.
 *
 *  - `width`       — step column widths: `compressed` (each step's max time
 *                    ^ 0.65, so long steps shrink but short ones stay short)
 *                    or `time` (true time).
 *  - `lanes`       — `shared`: one 0–12 scale; `separate`: pressure, flow
 *                    and temperature in a lane each, with their own scales.
 *                    Also used by the shot chart (live and review), so the
 *                    two always match.
 *  - `repeat`      — when following steps share the same exit, limit or
 *                    target: label it `once`, on `each` step, or `none` (no
 *                    exit/limit labels at all; the marks still draw).
 *  - `exits`       — pressure/flow exit rules as tinted `zones`, dashed
 *                    `lines`, or `off`.
 *  - `limits`      — limiter as a `hatch`ed cap, a `dotted` line, or `off`.
 *  - `temperature` — a `line` on the ÷10 scale, a number `row`, or `off`.
 *  - `axis`        — `grid` and scale, or `minimal` (targets written on
 *                    their lines).
 *  - `timeRow`     — each step's max time under the chart.
 *  - `rulesRow`    — each step's own weight/volume rules under that.
 */
export interface ProfileChartOptions {
  width: 'compressed' | 'time';
  lanes: 'shared' | 'separate';
  repeat: 'once' | 'each' | 'none';
  exits: 'zones' | 'lines' | 'off';
  limits: 'hatch' | 'dotted' | 'off';
  temperature: 'line' | 'row' | 'off';
  axis: 'grid' | 'minimal';
  timeRow: boolean;
  rulesRow: boolean;
}

export const DEFAULT_PROFILE_CHART: ProfileChartOptions = {
  width: 'compressed',
  lanes: 'shared',
  repeat: 'once',
  exits: 'zones',
  limits: 'hatch',
  temperature: 'line',
  axis: 'grid',
  timeRow: true,
  rulesRow: true,
};

/** Allowed values of each choice field, in display order (default first). */
export const PROFILE_CHART_CHOICES = {
  width: ['compressed', 'time'],
  lanes: ['shared', 'separate'],
  repeat: ['once', 'each', 'none'],
  exits: ['zones', 'lines', 'off'],
  limits: ['hatch', 'dotted', 'off'],
  temperature: ['line', 'row', 'off'],
  axis: ['grid', 'minimal'],
} as const satisfies {
  [K in keyof ProfileChartOptions]?: readonly ProfileChartOptions[K][];
};

/** Rebuild options from a stored blob: unknown or invalid fields fall back to
 *  their defaults, so an older or hand-edited blob can never break the chart. */
export const sanitizeProfileChart = (raw: unknown): ProfileChartOptions => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: ProfileChartOptions = { ...DEFAULT_PROFILE_CHART };
  for (const [k, allowed] of Object.entries(PROFILE_CHART_CHOICES)) {
    const v = src[k];
    if ((allowed as readonly unknown[]).includes(v)) {
      (out as unknown as Record<string, unknown>)[k] = v;
    }
  }
  for (const k of ['timeRow', 'rulesRow'] as const) {
    if (typeof src[k] === 'boolean') out[k] = src[k] as boolean;
  }
  return out;
};

/** The profile picker list's sorts (labels live with the picker). Last and
 *  Most brewed only while shot counts are on (PROFILE_USE_ENABLED). */
export type PickerSort = 'az' | 'za' | 'last' | 'most' | 'author' | 'source' | 'type';
export const PICKER_SORT_KEYS: readonly PickerSort[] = (
  ['az', 'za', 'last', 'most', 'author', 'source', 'type'] as const
).filter((k) => PROFILE_USE_ENABLED || (k !== 'last' && k !== 'most'));

/** The profile picker's filters, in the order its bar shows them. Brewed only
 *  while shot counts are on (PROFILE_USE_ENABLED). */
export type PickerFilterKey = 'type' | 'author' | 'source' | 'brewed' | 'style' | 'scale';
export const PICKER_FILTER_KEYS: readonly PickerFilterKey[] = (
  ['type', 'author', 'source', 'brewed', 'style', 'scale'] as const
).filter((k) => PROFILE_USE_ENABLED || k !== 'brewed');

/**
 * The profile picker's list:
 *  - `filters`     — which filter buttons the bar shows (any, or none); the
 *                    bar keeps PICKER_FILTER_KEYS order.
 *  - `thumbnails`  — a small curve in each row; off, the list is narrower and
 *                    the profile gets the room.
 *  - `hideUtility` — leave calibration and cleaning profiles out when choosing
 *                    for a shot or a recipe (the Library always lists all).
 *  - `sort` / `groups` — the last sort picked, and whether it folds into groups.
 */
export interface ProfilePickerOptions {
  filters: PickerFilterKey[];
  thumbnails: boolean;
  hideUtility: boolean;
  sort: PickerSort;
  groups: boolean;
}

export const DEFAULT_PROFILE_PICKER: ProfilePickerOptions = {
  filters: PROFILE_USE_ENABLED ? ['type', 'author', 'brewed'] : ['type', 'author'],
  thumbnails: true,
  hideUtility: true,
  sort: PROFILE_USE_ENABLED ? 'last' : 'az',
  groups: true,
};

/** Rebuild from a stored blob; anything unknown takes its default. */
export const sanitizeProfilePicker = (raw: unknown): ProfilePickerOptions => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: ProfilePickerOptions = { ...DEFAULT_PROFILE_PICKER, filters: [...DEFAULT_PROFILE_PICKER.filters] };
  if (Array.isArray(src.filters)) {
    out.filters = PICKER_FILTER_KEYS.filter((k) => (src.filters as unknown[]).includes(k));
  }
  if (PICKER_SORT_KEYS.includes(src.sort as PickerSort)) out.sort = src.sort as PickerSort;
  for (const k of ['thumbnails', 'hideUtility', 'groups'] as const) {
    if (typeof src[k] === 'boolean') out[k] = src[k] as boolean;
  }
  return out;
};

/**
 * What the brew screen's profile picker had set when it last closed, so it
 * reopens the same way: the ticked values per filter field, and the folded
 * groups per sort. Not the search text (a one-off that would quietly hide
 * profiles). Device-local.
 */
export interface PickerMemory {
  filters: Record<string, string[]>;
  folded: Record<string, string[]>;
}

export const EMPTY_PICKER_MEMORY: PickerMemory = { filters: {}, folded: {} };

const stringLists = (raw: unknown): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      const list = v.filter((x): x is string => typeof x === 'string');
      if (list.length) out[k] = list;
    }
  }
  return out;
};

export const sanitizePickerMemory = (raw: unknown): PickerMemory => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { filters: stringLists(src.filters), folded: stringLists(src.folded) };
};

/**
 * Step list under the profile picker's chart: `name` (name and max time),
 * `rules` (adds the step's target and every rule that can end it), or `full`
 * (adds jump/ramp, temperature and limiter). Default `rules`.
 */
export type ProfileStepList = 'name' | 'rules' | 'full';
export const PROFILE_STEP_LISTS: readonly ProfileStepList[] = ['name', 'rules', 'full'];
export const DEFAULT_PROFILE_STEP_LIST: ProfileStepList = 'rules';

/** Whether the profile picker's chart shows its rules (exits, limits,
 *  temperature numbers, weight/volume row) or the simple view. Flipped from
 *  the icon in the chart's corner. Default on. */
export const DEFAULT_PROFILE_CHART_RULES = true;

/** Whether the shot chart (live during a brew, and shot review) shows the
 *  step rules — exit zones, limits, the running step's rules and what ended
 *  each step — or the simple view. Flipped from the icon in the chart's
 *  corner; separate from the profile picker's switch. Default on. */
export const DEFAULT_SHOT_CHART_RULES = true;

/**
 * Order of the recipe tiles on the Home picker:
 *  - `custom` — the user's manual arrangement (the recipe array position,
 *               edited in the Library "Arrange Home" side-sheet). Default, so
 *               Home keeps its existing order until the user rearranges.
 *  - `az` / `za` — sort by recipe name, case-insensitive, ascending/descending.
 * The Library recipes list itself is always shown A–Z regardless of this; this
 * pref governs only the Home picker. Recently-used / most-used are deferred
 * (need brew-event tracking the app doesn't collect yet).
 */
export type RecipeSortMode = 'custom' | 'az' | 'za';
export const DEFAULT_RECIPE_SORT_MODE: RecipeSortMode = 'custom';

/**
 * Display unit for the water-tank level. Reaprime streams `currentLevel` in
 * mm; the skin defaults to converting to mL for the user-facing readout.
 * `both` shows mL with a small mm secondary.
 */
export type WaterUnit = 'mL' | 'mm' | 'both';
export const DEFAULT_WATER_UNIT: WaterUnit = 'mL';

/**
 * Whether a scale is part of the setup. Default true. When false, the skin
 * hides scale UI (the header status pill, the dashboard scale readout) so a
 * scaleless user isn't shown a permanently-offline badge.
 */
export const DEFAULT_HAS_SCALE = true;

/**
 * Desired steam-boiler target temperature (°C) — OverDose owns this value (the
 * skin's "memory"). The DE1 has no "steam enabled" flag: steam is on when the
 * machine's `targetSteamTemp >= 130` and off when it's 0, so turning steam off
 * zeroes the machine value and would otherwise lose the configured temperature.
 * We keep the desired here, push it to the machine on enable (and re-assert it
 * on focus), and only read the on/off *state* back from the machine. Default to
 * the DE1 steam ceiling; the editor clamps to 130–170 (see SteamSection).
 */
export const DEFAULT_STEAM_TARGET_TEMP = 170;
export const STEAM_TEMP_MIN = 130;
export const STEAM_TEMP_MAX = 170;

/**
 * Steam mode — how the steam boiler is governed, chosen from the Home steam
 * toggle:
 *  - `off`  — heater off (`targetSteamTemp = 0`); steam prep still opens but
 *             its Start is an inline "turn on steam".
 *  - `on`   — held at the desired steam temp whenever the machine is awake.
 *  - `auto` — app-managed warm-on-demand + auto-off, configured in Settings
 *             (flavour / idle temp / timeout).
 * On/Off are wired first; Auto's runtime behaviour is a later phase, so for
 * now selecting Auto only records the preference (no steam write).
 */
export type SteamMode = 'off' | 'auto' | 'on';
export const DEFAULT_STEAM_MODE: SteamMode = 'on';

/**
 * Auto-mode flavour — what triggers the boiler to warm up:
 *  - `eco`   — warm on any machine activity (brew/flush/water, tablet), like
 *              the Decent app's Eco-Steam. Most likely to be ready; more idle
 *              power.
 *  - `smart` — warm only when a steam recipe / Explore → Steam is opened.
 *              Saves the most power.
 */
export type SteamAutoFlavor = 'eco' | 'smart';
export const DEFAULT_STEAM_AUTO_FLAVOR: SteamAutoFlavor = 'smart';

/**
 * What steam falls back to when Auto goes idle. `0` = fully off (cold; biggest
 * saving, slowest reheat); any value `>= STEAM_IDLE_TEMP_MIN` is a warm hold
 * (a lower hold than the steam-on threshold still cuts reheat time). The
 * settings UI presents this as Off vs. a temperature. Default Off.
 */
export const DEFAULT_STEAM_IDLE_TEMP = 0;
/** Lowest warm-hold temperature; below this, idle is treated as Off. */
export const STEAM_IDLE_TEMP_MIN = 50;
export const STEAM_IDLE_TEMP_MAX = STEAM_TEMP_MAX;
/** Temp used when the user switches idle to "keep warm" from Off. */
export const DEFAULT_STEAM_IDLE_WARM = 130;

/**
 * Minutes before Auto drops the boiler to the idle temperature — counted from
 * inactivity (Eco) or last steam use / steam-recipe close (Smart). Default 10
 * (matches the Decent app's Eco-Steam).
 */
export const DEFAULT_STEAM_AUTO_TIMEOUT_MIN = 10;
export const STEAM_AUTO_TIMEOUT_MIN_MIN = 1;
export const STEAM_AUTO_TIMEOUT_MIN_MAX = 60;

/**
 * Developer log verbosity. Default `info`: error/warn/info always emit (so a
 * real gateway always captures the session narrative for post-hoc debugging),
 * while the chattier debug/trace levels stay off until a developer raises the
 * level in Settings → About → Developer. See `debugLog.ts` for the level model.
 */
export const DEFAULT_LOG_LEVEL: LogLevel = 'info';

/** Play a short audio cue when the machine goes to sleep / wakes. Default on. */
export const DEFAULT_SOUND_CUES = true;

/**
 * How the wand purge after a steam stop is triggered. The DE1 needs a stop
 * command to *also* drive the purge; on a two-tap machine (`steamPurgeMode=1`)
 * one stop only parks the wand and a second is needed to purge. We model the
 * choice as a skin strategy that also writes the firmware `steamPurgeMode`:
 *
 *  - `firmware`  — let the machine purge itself: write `steamPurgeMode=0`, so a
 *                  single stop both ends steam and runs the ~5 s purge. No dwell
 *                  control (firmware-fixed). Default — deterministic, no waiting.
 *  - `autoFlush` — write `steamPurgeMode=1` (machine parks on stop), then the
 *                  skin auto-fires the purge after `steamAutoFlushSec`. Gives a
 *                  configurable dwell to keep the wand in the milk before it
 *                  puffs.
 *  - `manual`    — write `steamPurgeMode=1`; the skin shows a Purge button and
 *                  the user fires the purge when ready.
 *
 * `autoFlush`/`manual` set the machine to two-tap, which ALSO makes the
 * physical steam button require two presses — surfaced in the Machine tab copy.
 */
export type SteamPurgeStrategy = 'firmware' | 'autoFlush' | 'manual';
export const DEFAULT_STEAM_PURGE_STRATEGY: SteamPurgeStrategy = 'firmware';

/** Dwell (seconds) the wand stays parked before `autoFlush` fires the purge. */
export const DEFAULT_STEAM_AUTO_FLUSH_SEC = 3;

/**
 * How a shot decides to auto-stop. The gateway only ever stops on weight
 * (with a scale) or volume (without one); this preference picks which target
 * OverDose sends, so the *intent* is explicit instead of implied:
 *
 *  - `auto`   — today's behavior: send both, let the gateway pick (scale →
 *               weight, no scale → volume). The safe default.
 *  - `weight` — stop at the target yield (needs a scale; otherwise won't stop).
 *  - `volume` — stop at the target volume (only takes effect with no scale —
 *               the gateway ignores volume while a scale is connected).
 *  - `off`    — never auto-stop; the shot ends on the profile's own steps or
 *               a manual stop.
 *
 * This is the global default; it can be overridden per shot in the prep card,
 * where only the modes that can actually fire (given the live scale state) are
 * offered. See `src/autoStop.ts` for the logic.
 */
export type AutoStopMode = 'auto' | 'weight' | 'volume' | 'off';
export const DEFAULT_AUTO_STOP_MODE: AutoStopMode = 'auto';

/**
 * Default hot-water temperature (°C) — the bottom of the water step's
 * resolution chain (prep edit → recipe step → this). Unlike the steam target
 * temp, this is never asserted onto the machine on its own: it only seeds the
 * prep screen, which then pushes the whole `hotWaterData` block. So it stays a
 * *local* pref — there's no continuous re-assertion for two instances to fight
 * over (contrast [[overdose-steam-pref-sync]]).
 */
export const DEFAULT_HOT_WATER_TEMP_C = 90;
export const HOT_WATER_TEMP_MIN_C = 50;
export const HOT_WATER_TEMP_MAX_C = 100;

/**
 * Whether hot water auto-stops at its target by default.
 *
 * Deliberately a boolean, not an {@link AutoStopMode}: water is 1 g per mL, so
 * "by weight" and "by volume" were never two different targets — they're two
 * ways of reading the same one. Asking the user to choose between them here
 * would be asking them to pick a *sensor*, which isn't a preference anyone
 * holds. That choice lives in prep instead, and only when a scale is connected.
 *
 * Separate from {@link DEFAULT_AUTO_STOP_MODE} rather than sharing it: some
 * people ride the espresso stop by hand, and sharing would silently make every
 * hot-water pour manual too.
 */
export const DEFAULT_HOT_WATER_AUTO_STOP = true;
