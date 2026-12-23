import {
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  useContext,
  type Accessor,
  type Component,
  type JSX,
} from 'solid-js';
import { log, type LogLevel } from './debugLog';
import {
  DEFAULT_AUTO_STOP_MODE,
  DEFAULT_HOT_WATER_TEMP_C,
  DEFAULT_HOT_WATER_AUTO_STOP,
  DEFAULT_CHART_SMOOTHING,
  DEFAULT_HAS_SCALE,
  DEFAULT_LOG_LEVEL,
  DEFAULT_SOUND_CUES,
  DEFAULT_STEAM_AUTO_FLAVOR,
  DEFAULT_STEAM_AUTO_FLUSH_SEC,
  DEFAULT_STEAM_AUTO_TIMEOUT_MIN,
  DEFAULT_STEAM_IDLE_TEMP,
  DEFAULT_STEAM_MODE,
  DEFAULT_STEAM_PURGE_STRATEGY,
  DEFAULT_STEAM_TARGET_TEMP,
  DEFAULT_SHOT_TEMPERATURE,
  SHOT_TEMPERATURES,
  loadTraceVisibility,
  DEFAULT_PROFILE_CHART_STEPS_THUMBNAIL,
  DEFAULT_PROFILE_STEP_LIST,
  DEFAULT_PROFILE_CHART_RULES,
  DEFAULT_SHOT_CHART_RULES,
  PROFILE_STEP_LISTS,
  sanitizeProfileChart,
  sanitizeProfilePicker,
  sanitizePickerMemory,
  type PickerMemory,
  type ProfilePickerOptions,
  type ProfileChartOptions,
  type ProfileStepList,
  type ShotTemperature,
  DEFAULT_RECIPE_SORT_MODE,
  DEFAULT_WATER_UNIT,
  type AutoStopMode,
  type ChartSmoothing,
  type RecipeSortMode,
  type SteamAutoFlavor,
  type SteamMode,
  type SteamPurgeStrategy,
  type TraceVisibility,
  type WaterUnit,
} from './prefs';
import { WATER_WARN_MM } from './water';

const STORAGE_KEY = 'starter-skin.prefs.v1';

/**
 * Gateway KV key for the shared wand-purge config. The strategy + dwell are
 * machine-scoped (they drive the firmware `steamPurgeMode`), so they live on
 * the gateway and are shared across every client of that gateway — the
 * localStorage blob is just a cold-start / offline mirror. Gateway is
 * canonical: a value found there on startup overrides the local mirror. See
 * docs/storage-sync.md. (Dedicated key rather than the full `prefs` blob — the
 * broader prefs sync is a separate effort.)
 */
const STEAM_PURGE_STORE_KEY = 'steamPurge';

/** The subset of prefs persisted to the gateway under STEAM_PURGE_STORE_KEY. */
interface SteamPurgeConfig {
  strategy: SteamPurgeStrategy;
  autoFlushSec: number;
}

/**
 * Steam policy shared across every OverDose client of a gateway (same
 * mechanism as {@link STEAM_PURGE_STORE_KEY}). This MUST be shared: the steam
 * controller reconciles `targetSteamTemp` in the background, so two instances
 * holding different desired temps fight over the machine setting. Sharing the
 * policy makes them agree. Display/device prefs deliberately stay local.
 */
const STEAM_POLICY_STORE_KEY = 'steamPolicy';

interface SteamPolicyConfig {
  mode: SteamMode;
  targetTemp: number;
  idleTemp: number;
  autoFlavor: SteamAutoFlavor;
  autoTimeoutMin: number;
}

/** Minimal gateway KV accessor surface (a subset of `api`), injected so the
 *  provider stays testable and so non-gateway contexts (tests) opt out simply
 *  by not passing it — in which case the prefs are localStorage-only. */
export interface GatewayStore {
  get: <T>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown) => Promise<void>;
}

const STEAM_PURGE_STRATEGIES: readonly SteamPurgeStrategy[] = [
  'firmware',
  'autoFlush',
  'manual',
];

const STEAM_MODES: readonly SteamMode[] = ['off', 'auto', 'on'];
const STEAM_AUTO_FLAVORS: readonly SteamAutoFlavor[] = ['eco', 'smart'];

/**
 * Shape persisted to localStorage. All fields optional so a future field
 * addition is forward-compatible with stored blobs from older versions —
 * missing keys fall back to defaults.
 */
interface PersistedPrefs {
  waterUnit?: WaterUnit;
  waterWarnMm?: number;
  chartSmoothing?: ChartSmoothing;
  traceVisibility?: Partial<TraceVisibility> & { mixTemp?: boolean };
  shotTemperature?: ShotTemperature;
  profileChart?: Partial<ProfileChartOptions>;
  profileStepList?: ProfileStepList;
  profilePicker?: Partial<ProfilePickerOptions>;
  brewPickerMemory?: PickerMemory;
  profileChartRules?: boolean;
  shotChartRules?: boolean;
  profileChartStepsThumbnail?: boolean;
  recipeSortMode?: RecipeSortMode;
  showSteamFlowSlider?: boolean;
  showWaterFlowSlider?: boolean;
  showFlushFlowSlider?: boolean;
  hasScale?: boolean;
  logLevel?: LogLevel;
  soundCues?: boolean;
  steamPurgeStrategy?: SteamPurgeStrategy;
  steamAutoFlushSec?: number;
  autoStopMode?: AutoStopMode;
  hotWaterTempC?: number;
  hotWaterAutoStop?: boolean;
  steamTargetTemp?: number;
  steamMode?: SteamMode;
  steamAutoFlavor?: SteamAutoFlavor;
  steamIdleTemp?: number;
  steamAutoTimeoutMin?: number;
}

export interface UserPrefsContextValue {
  waterUnit: Accessor<WaterUnit>;
  setWaterUnit: (u: WaterUnit) => void;
  waterWarnMm: Accessor<number>;
  setWaterWarnMm: (mm: number) => void;
  chartSmoothing: Accessor<ChartSmoothing>;
  setChartSmoothing: (s: ChartSmoothing) => void;
  traceVisibility: Accessor<TraceVisibility>;
  setTraceVisibility: (v: TraceVisibility) => void;
  /** Order of the Home recipe picker. Default `custom` (manual array order,
   *  arranged in the Library). See {@link RecipeSortMode}. */
  recipeSortMode: Accessor<RecipeSortMode>;
  setRecipeSortMode: (m: RecipeSortMode) => void;
  /** Update a single trace flag without rebuilding the whole object inline. */
  setTraceVisible: (k: keyof TraceVisibility, v: boolean) => void;
  /** Which temperatures the shot chart draws. See {@link ShotTemperature}. */
  shotTemperature: Accessor<ShotTemperature>;
  setShotTemperature: (v: ShotTemperature) => void;
  /** How the full-size profile chart (profile picker) is drawn. See
   *  {@link ProfileChartOptions}. */
  profileChart: Accessor<ProfileChartOptions>;
  /** Update a single profile-chart option. */
  setProfileChartOption: <K extends keyof ProfileChartOptions>(
    k: K,
    v: ProfileChartOptions[K],
  ) => void;
  /** The profile picker list's settings, sort and grouping. See
   *  {@link ProfilePickerOptions}. */
  profilePicker: Accessor<ProfilePickerOptions>;
  setProfilePickerOption: <K extends keyof ProfilePickerOptions>(
    k: K,
    v: ProfilePickerOptions[K],
  ) => void;
  /** The brew screen's profile picker filters and folds, kept between opens. */
  brewPickerMemory: Accessor<PickerMemory>;
  setBrewPickerMemory: (v: PickerMemory) => void;
  /** Detail level of the step list under the profile picker's chart. */
  profileStepList: Accessor<ProfileStepList>;
  setProfileStepList: (v: ProfileStepList) => void;
  /** Profile picker chart: rules shown (true) or the simple view (false). */
  profileChartRules: Accessor<boolean>;
  setProfileChartRules: (v: boolean) => void;
  /** Shot chart (live + review): rules shown (true) or the simple view (false). */
  shotChartRules: Accessor<boolean>;
  setShotChartRules: (v: boolean) => void;
  /** Whether the compact brew-prep profile thumbnail draws step dividers.
   *  Default off — the thumbnail is glanceable and dividers add noise. */
  profileChartStepsThumbnail: Accessor<boolean>;
  setProfileChartStepsThumbnail: (v: boolean) => void;
  /**
   * Whether the live steam view exposes an in-session steam-flow slider.
   * Default off — the value is still shown in the readouts row regardless;
   * the toggle is purely about whether a slider control appears below the
   * hero so the user can tune mid-session.
   */
  showSteamFlowSlider: Accessor<boolean>;
  setShowSteamFlowSlider: (v: boolean) => void;
  /** Whether the live hot-water view exposes a mid-pour flow slider. Default
   *  off; the flow value always shows in the readouts row regardless. */
  showWaterFlowSlider: Accessor<boolean>;
  setShowWaterFlowSlider: (v: boolean) => void;
  /** Whether the live flush view exposes a mid-flush flow slider. Default
   *  off. */
  showFlushFlowSlider: Accessor<boolean>;
  setShowFlushFlowSlider: (v: boolean) => void;
  /** Whether a scale is part of the setup. Default true. When false the skin
   *  hides scale UI (header pill + dashboard readout). */
  hasScale: Accessor<boolean>;
  setHasScale: (v: boolean) => void;
  /** Developer log verbosity. Default `info`. See `debugLog.ts`. */
  logLevel: Accessor<LogLevel>;
  setLogLevel: (v: LogLevel) => void;
  /** Play a short audio cue on the sleep/wake transition. Default on. */
  soundCues: Accessor<boolean>;
  setSoundCues: (v: boolean) => void;
  /** How the post-steam wand purge is triggered (and the firmware
   *  `steamPurgeMode` it writes through). Default `firmware`. */
  steamPurgeStrategy: Accessor<SteamPurgeStrategy>;
  setSteamPurgeStrategy: (v: SteamPurgeStrategy) => void;
  /** Dwell seconds before `autoFlush` fires the purge. */
  steamAutoFlushSec: Accessor<number>;
  setSteamAutoFlushSec: (v: number) => void;
  /** Global default auto-stop mode; overridable per shot in the prep card. */
  autoStopMode: Accessor<AutoStopMode>;
  setAutoStopMode: (v: AutoStopMode) => void;
  /** Default hot-water temperature (°C) — the bottom of the water step's
   *  resolution chain. Seeds prep; never asserted onto the machine on its own. */
  hotWaterTempC: Accessor<number>;
  setHotWaterTempC: (v: number) => void;
  /** Whether hot water auto-stops at its target by default. A boolean, not a
   *  mode: 1 mL is 1 g, so there is no weight-vs-volume target to choose. */
  hotWaterAutoStop: Accessor<boolean>;
  setHotWaterAutoStop: (v: boolean) => void;
  /**
   * Desired steam-boiler target temp (°C) — the skin owns this. The status
   * steam toggle pushes it to the machine (on) or 0 (off), and the machine is
   * re-synced to it on focus; only the on/off state is read back. Default 170.
   */
  steamTargetTemp: Accessor<number>;
  setSteamTargetTemp: (v: number) => void;
  /**
   * Steam mode (Off / Auto / On) chosen from the Home steam toggle. On/Off are
   * wired now; Auto's runtime behaviour lands in a later phase.
   */
  steamMode: Accessor<SteamMode>;
  setSteamMode: (v: SteamMode) => void;
  /** Auto-mode config: warm-up trigger flavour (Eco / Smart). */
  steamAutoFlavor: Accessor<SteamAutoFlavor>;
  setSteamAutoFlavor: (v: SteamAutoFlavor) => void;
  /** Auto-mode config: idle/"off" temperature the boiler drops to (°C). */
  steamIdleTemp: Accessor<number>;
  setSteamIdleTemp: (v: number) => void;
  /** Auto-mode config: minutes before dropping to the idle temperature. */
  steamAutoTimeoutMin: Accessor<number>;
  setSteamAutoTimeoutMin: (v: number) => void;
  /** Re-pull the shared steam policy from the gateway, adopting any change made
   *  by another OverDose instance. Resolves immediately (no-op) without a
   *  gateway. The steam controller calls this before re-asserting against an
   *  external machine change so instances converge instead of fighting. */
  refreshSteamPolicy: () => Promise<void>;
}

const Ctx = createContext<UserPrefsContextValue>();

const readPersisted = (storage: Storage): PersistedPrefs => {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as PersistedPrefs;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
};

export interface UserPrefsProviderProps {
  /** Injectable for tests; defaults to `globalThis.localStorage`. */
  storage?: Storage;
  /** Gateway KV accessor for shared (cross-client) prefs. When provided, the
   *  wand-purge config is read from the gateway on mount + window focus and
   *  written back on change. When absent (most tests), prefs are
   *  localStorage-only — no network. */
  gatewayStore?: GatewayStore;
  children?: JSX.Element;
}

export const UserPrefsProvider: Component<UserPrefsProviderProps> = (p) => {
  const storage = p.storage ?? globalThis.localStorage;
  const initial = readPersisted(storage);

  const [waterUnit, setWaterUnit] = createSignal<WaterUnit>(
    initial.waterUnit ?? DEFAULT_WATER_UNIT,
  );
  const [waterWarnMm, setWaterWarnMm] = createSignal<number>(
    initial.waterWarnMm ?? WATER_WARN_MM,
  );
  const [chartSmoothing, setChartSmoothing] = createSignal<ChartSmoothing>(
    initial.chartSmoothing ?? DEFAULT_CHART_SMOOTHING,
  );
  const [recipeSortMode, setRecipeSortMode] = createSignal<RecipeSortMode>(
    initial.recipeSortMode ?? DEFAULT_RECIPE_SORT_MODE,
  );
  const [traceVisibility, setTraceVisibility] = createSignal<TraceVisibility>(
    // Over the defaults, so keys added after a user's prefs were saved (e.g.
    // `steps`) take their default; an old `mixTemp` carries over to `temp`.
    loadTraceVisibility(initial.traceVisibility),
  );
  const [shotTemperature, setShotTemperature] = createSignal<ShotTemperature>(
    SHOT_TEMPERATURES.includes(initial.shotTemperature as ShotTemperature)
      ? (initial.shotTemperature as ShotTemperature)
      : DEFAULT_SHOT_TEMPERATURE,
  );
  const [profileChart, setProfileChart] = createSignal<ProfileChartOptions>(
    sanitizeProfileChart(initial.profileChart),
  );
  const [profilePicker, setProfilePicker] = createSignal<ProfilePickerOptions>(
    sanitizeProfilePicker(initial.profilePicker),
  );
  const [brewPickerMemory, setBrewPickerMemory] = createSignal<PickerMemory>(
    sanitizePickerMemory(initial.brewPickerMemory),
  );
  const [profileStepList, setProfileStepList] = createSignal<ProfileStepList>(
    PROFILE_STEP_LISTS.includes(initial.profileStepList as ProfileStepList)
      ? (initial.profileStepList as ProfileStepList)
      : DEFAULT_PROFILE_STEP_LIST,
  );
  const [profileChartRules, setProfileChartRules] = createSignal<boolean>(
    typeof initial.profileChartRules === 'boolean'
      ? initial.profileChartRules
      : DEFAULT_PROFILE_CHART_RULES,
  );
  const [shotChartRules, setShotChartRules] = createSignal<boolean>(
    typeof initial.shotChartRules === 'boolean'
      ? initial.shotChartRules
      : DEFAULT_SHOT_CHART_RULES,
  );
  const [profileChartStepsThumbnail, setProfileChartStepsThumbnail] =
    createSignal<boolean>(
      initial.profileChartStepsThumbnail ??
        DEFAULT_PROFILE_CHART_STEPS_THUMBNAIL,
    );
  const [showSteamFlowSlider, setShowSteamFlowSlider] = createSignal<boolean>(
    initial.showSteamFlowSlider ?? false,
  );
  const [showWaterFlowSlider, setShowWaterFlowSlider] = createSignal<boolean>(
    initial.showWaterFlowSlider ?? false,
  );
  const [showFlushFlowSlider, setShowFlushFlowSlider] = createSignal<boolean>(
    initial.showFlushFlowSlider ?? false,
  );
  const [hasScale, setHasScale] = createSignal<boolean>(
    initial.hasScale ?? DEFAULT_HAS_SCALE,
  );
  const [logLevel, setLogLevel] = createSignal<LogLevel>(
    initial.logLevel ?? DEFAULT_LOG_LEVEL,
  );
  const [soundCues, setSoundCues] = createSignal<boolean>(
    initial.soundCues ?? DEFAULT_SOUND_CUES,
  );
  const [steamPurgeStrategy, setSteamPurgeStrategy] =
    createSignal<SteamPurgeStrategy>(
      initial.steamPurgeStrategy ?? DEFAULT_STEAM_PURGE_STRATEGY,
    );
  const [steamAutoFlushSec, setSteamAutoFlushSec] = createSignal<number>(
    initial.steamAutoFlushSec ?? DEFAULT_STEAM_AUTO_FLUSH_SEC,
  );
  const [autoStopMode, setAutoStopMode] = createSignal<AutoStopMode>(
    initial.autoStopMode ?? DEFAULT_AUTO_STOP_MODE,
  );
  const [hotWaterTempC, setHotWaterTempC] = createSignal<number>(
    initial.hotWaterTempC ?? DEFAULT_HOT_WATER_TEMP_C,
  );
  const [hotWaterAutoStop, setHotWaterAutoStop] = createSignal<boolean>(
    initial.hotWaterAutoStop ?? DEFAULT_HOT_WATER_AUTO_STOP,
  );
  const [steamTargetTemp, setSteamTargetTemp] = createSignal<number>(
    initial.steamTargetTemp ?? DEFAULT_STEAM_TARGET_TEMP,
  );
  const [steamMode, setSteamMode] = createSignal<SteamMode>(
    initial.steamMode ?? DEFAULT_STEAM_MODE,
  );
  const [steamAutoFlavor, setSteamAutoFlavor] = createSignal<SteamAutoFlavor>(
    initial.steamAutoFlavor ?? DEFAULT_STEAM_AUTO_FLAVOR,
  );
  const [steamIdleTemp, setSteamIdleTemp] = createSignal<number>(
    initial.steamIdleTemp ?? DEFAULT_STEAM_IDLE_TEMP,
  );
  const [steamAutoTimeoutMin, setSteamAutoTimeoutMin] = createSignal<number>(
    initial.steamAutoTimeoutMin ?? DEFAULT_STEAM_AUTO_TIMEOUT_MIN,
  );

  const setTraceVisible = (k: keyof TraceVisibility, v: boolean) =>
    setTraceVisibility({ ...traceVisibility(), [k]: v });
  const setProfileChartOption = <K extends keyof ProfileChartOptions>(
    k: K,
    v: ProfileChartOptions[K],
  ) => setProfileChart({ ...profileChart(), [k]: v });
  const setProfilePickerOption = <K extends keyof ProfilePickerOptions>(
    k: K,
    v: ProfilePickerOptions[K],
  ) => setProfilePicker({ ...profilePicker(), [k]: v });

  // Persist on any change. The first run is a no-op write of the same content
  // we just hydrated — harmless and avoids a special-case "skip first" guard.
  createEffect(() => {
    const shape: PersistedPrefs = {
      waterUnit: waterUnit(),
      waterWarnMm: waterWarnMm(),
      chartSmoothing: chartSmoothing(),
      traceVisibility: traceVisibility(),
      shotTemperature: shotTemperature(),
      profileChart: profileChart(),
      profileStepList: profileStepList(),
      profilePicker: profilePicker(),
      brewPickerMemory: brewPickerMemory(),
      profileChartRules: profileChartRules(),
      shotChartRules: shotChartRules(),
      profileChartStepsThumbnail: profileChartStepsThumbnail(),
      recipeSortMode: recipeSortMode(),
      showSteamFlowSlider: showSteamFlowSlider(),
      showWaterFlowSlider: showWaterFlowSlider(),
      showFlushFlowSlider: showFlushFlowSlider(),
      hasScale: hasScale(),
      logLevel: logLevel(),
      soundCues: soundCues(),
      steamPurgeStrategy: steamPurgeStrategy(),
      steamAutoFlushSec: steamAutoFlushSec(),
      autoStopMode: autoStopMode(),
      hotWaterTempC: hotWaterTempC(),
      hotWaterAutoStop: hotWaterAutoStop(),
      steamTargetTemp: steamTargetTemp(),
      steamMode: steamMode(),
      steamAutoFlavor: steamAutoFlavor(),
      steamIdleTemp: steamIdleTemp(),
      steamAutoTimeoutMin: steamAutoTimeoutMin(),
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(shape));
  });

  // ── Gateway sync for shared steam config ──
  // The wand-purge config and the steam policy are machine-scoped: they drive
  // the machine and every OverDose client of a gateway must agree on them (two
  // instances with different steam desireds fight over `targetSteamTemp`). So
  // they live on the gateway, keyed separately; localStorage (above) is the
  // cold-start / offline mirror. Gateway is canonical: a value found there on
  // startup overrides the local mirror. Pull on mount + focus; push (debounced)
  // on change, but only after the initial pull resolves so the locally-hydrated
  // value can't clobber a newer gateway value. No-op without a gatewayStore.
  // Display/device prefs are deliberately NOT synced — they stay per-device.
  // `refreshSteamPolicy` re-pulls the shared steam policy on demand (the steam
  // controller calls it to adopt another instance's change before re-asserting).
  // Stays a no-op when there's no gateway.
  let refreshSteamPolicyFn: () => Promise<void> = () => Promise.resolve();

  const gw = p.gatewayStore;
  if (gw) {
    const store = gw;
    const visiblePulls: Array<() => Promise<void>> = [];

    // Sync one KV key ⇄ local signals. `snapshot` reads the signals (so the
    // push effect tracks them); `apply` validates + writes a pulled value.
    // Returns the pull fn so callers can re-pull on demand. A short push
    // debounce (steamPolicy) propagates a change fast enough that a peer's
    // adopt-before-reassert sees fresh data; a longer one (steamPurge) just
    // coalesces edits.
    const registerKvSync = <T,>(
      key: string,
      label: string,
      snapshot: () => T,
      apply: (remote: T) => void,
      debounceMs: number,
    ): (() => Promise<void>) => {
      let hydrated = false;
      let pushTimer: ReturnType<typeof setTimeout> | undefined;
      // A local change is pending upload. While set, a pull must NOT apply the
      // remote value — otherwise an instance can adopt a stale shared value
      // (its own push not landed yet) and revert the user's own change. Cleared
      // once our push has been written to the gateway.
      let dirty = false;

      const pull = async (): Promise<void> => {
        try {
          const remote = await store.get<T>(key);
          if (remote && !dirty) apply(remote);
        } catch (e) {
          // Offline / first run — keep the local mirror value.
          log.warn('steam', `${label} gateway pull failed`, e);
        }
      };

      onMount(() => {
        void pull().finally(() => {
          hydrated = true;
        });
      });
      visiblePulls.push(pull);

      createEffect(() => {
        const cfg = snapshot();
        if (!hydrated) return;
        dirty = true;
        if (pushTimer !== undefined) clearTimeout(pushTimer);
        pushTimer = setTimeout(() => {
          pushTimer = undefined;
          void store
            .set(key, cfg)
            .catch((e) => log.warn('steam', `${label} gateway push failed`, e))
            .finally(() => {
              dirty = false;
            });
        }, debounceMs);
      });
      onCleanup(() => {
        if (pushTimer !== undefined) clearTimeout(pushTimer);
      });

      return pull;
    };

    registerKvSync<SteamPurgeConfig>(
      STEAM_PURGE_STORE_KEY,
      'steamPurge',
      () => ({
        strategy: steamPurgeStrategy(),
        autoFlushSec: steamAutoFlushSec(),
      }),
      (remote) => {
        if (STEAM_PURGE_STRATEGIES.includes(remote.strategy)) {
          setSteamPurgeStrategy(remote.strategy);
        }
        if (typeof remote.autoFlushSec === 'number') {
          setSteamAutoFlushSec(remote.autoFlushSec);
        }
      },
      400,
    );

    refreshSteamPolicyFn = registerKvSync<SteamPolicyConfig>(
      STEAM_POLICY_STORE_KEY,
      'steamPolicy',
      () => ({
        mode: steamMode(),
        targetTemp: steamTargetTemp(),
        idleTemp: steamIdleTemp(),
        autoFlavor: steamAutoFlavor(),
        autoTimeoutMin: steamAutoTimeoutMin(),
      }),
      (remote) => {
        if (STEAM_MODES.includes(remote.mode)) setSteamMode(remote.mode);
        if (typeof remote.targetTemp === 'number') {
          setSteamTargetTemp(remote.targetTemp);
        }
        if (typeof remote.idleTemp === 'number') setSteamIdleTemp(remote.idleTemp);
        if (STEAM_AUTO_FLAVORS.includes(remote.autoFlavor)) {
          setSteamAutoFlavor(remote.autoFlavor);
        }
        if (typeof remote.autoTimeoutMin === 'number') {
          setSteamAutoTimeoutMin(remote.autoTimeoutMin);
        }
      },
      150,
    );

    onMount(() => {
      const onVisible = (): void => {
        if (document.visibilityState === 'visible') {
          for (const pull of visiblePulls) void pull();
        }
      };
      document.addEventListener('visibilitychange', onVisible);
      onCleanup(() =>
        document.removeEventListener('visibilitychange', onVisible),
      );
    });
  }

  const value: UserPrefsContextValue = {
    waterUnit,
    setWaterUnit,
    waterWarnMm,
    setWaterWarnMm,
    chartSmoothing,
    setChartSmoothing,
    recipeSortMode,
    setRecipeSortMode,
    traceVisibility,
    setTraceVisibility,
    setTraceVisible,
    shotTemperature,
    setShotTemperature,
    profileChart,
    setProfileChartOption,
    profilePicker,
    setProfilePickerOption,
    brewPickerMemory,
    setBrewPickerMemory,
    profileStepList,
    setProfileStepList,
    profileChartRules,
    setProfileChartRules,
    shotChartRules,
    setShotChartRules,
    profileChartStepsThumbnail,
    setProfileChartStepsThumbnail,
    showSteamFlowSlider,
    setShowSteamFlowSlider,
    showWaterFlowSlider,
    setShowWaterFlowSlider,
    showFlushFlowSlider,
    setShowFlushFlowSlider,
    hasScale,
    setHasScale,
    logLevel,
    setLogLevel,
    soundCues,
    setSoundCues,
    steamPurgeStrategy,
    setSteamPurgeStrategy,
    steamAutoFlushSec,
    setSteamAutoFlushSec,
    autoStopMode,
    setAutoStopMode,
    hotWaterTempC,
    setHotWaterTempC,
    hotWaterAutoStop,
    setHotWaterAutoStop,
    steamTargetTemp,
    setSteamTargetTemp,
    steamMode,
    setSteamMode,
    steamAutoFlavor,
    setSteamAutoFlavor,
    steamIdleTemp,
    setSteamIdleTemp,
    steamAutoTimeoutMin,
    setSteamAutoTimeoutMin,
    refreshSteamPolicy: () => refreshSteamPolicyFn(),
  };

  return <Ctx.Provider value={value}>{p.children}</Ctx.Provider>;
};

/** The prefs, or undefined outside a <UserPrefsProvider> — for components
 *  that also render without one (e.g. in tests) and fall back to defaults. */
export function useUserPrefsOptional(): UserPrefsContextValue | undefined {
  return useContext(Ctx);
}

export function useUserPrefs(): UserPrefsContextValue {
  const ctx = useContext(Ctx);
  if (!ctx) {
    throw new Error('useUserPrefs must be used inside <UserPrefsProvider>');
  }
  return ctx;
}
