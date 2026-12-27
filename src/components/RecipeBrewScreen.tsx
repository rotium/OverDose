import {
  For,
  Match,
  Show,
  Switch,
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
  type Component,
  type JSX,
} from 'solid-js';
import {
  formatStepType,
  type Pitcher,
  type Vessel,
  type WaterConfig,
  type Routine,
  type RoutineStep,
  type Recipe,
  type StepType,
} from '../domain';
import { useRepositories } from '../RepositoriesContext';
import {
  isHeaterOff,
  isWarmingUp,
  type MachineSnapshot,
  type MachineState,
  type ShotSettingsSnapshot,
} from '../snapshot';
import { PowerIcon, SteamIcon, ThermometerIcon, WaterDropIcon } from './icons';
import type { WsStream } from '../streams';
import {
  api,
  type Bean,
  type GatewayShotRecord,
  type GatewayShotSummary,
  type ProfileRecord,
  type ShotAnnotationsPatch,
  type ShotPatch,
  type WorkflowUpdate,
  type WorkflowContextUpdate,
} from '../api';
import { buildProfileCurve } from '../profile/curve';
import { deriveShotStats } from '../shotStats';
import { gatewayCaughtUp } from '../liveShotAdapter';
import { ShotReview } from './ShotReview';
import { BeanCard, GrindCard } from './ShotFieldCards';
import { BeanPickerDialog } from './BeanPickerDialog';
import {
  HOT_WATER_TEMP_MAX_C,
  HOT_WATER_TEMP_MIN_C,
  type AutoStopMode,
  type SteamMode,
  type TraceVisibility,
} from '../prefs';
import {
  autoStopLabel,
  autoStopUnavailableReason,
  computeStopTargets,
  isStopModeApplicable,
} from '../autoStop';
import { ProfileCurveChart } from './settings/sections/library/ProfileCurveChart';
import { ProfilePicker } from './settings/sections/library/ProfilePicker';
import { PickerDialog } from './PickerDialog';
import { DebouncedNumberField } from './settings/sections/library/DebouncedNumberField';
import { RecipeChangesDrawer } from './RecipeChangesDrawer';
import { recipeChanges } from '../recipeChanges';
import { log } from '../debugLog';
import {
  clampVolumeToVessel,
  waterDurationCapSec,
  waterEtaSec,
} from '../hotWater';
import type { WaterIntent } from '../LiveShotContext';
import { VESSEL_CAPACITY_MAX_ML, VESSEL_FLOW_MAX, VESSEL_FLOW_MIN } from '../domain';

/**
 * Recipe-driven brewing runtime — full-screen replacement for Home that
 * walks the user through a Recipe's steps one at a time. The screen owns
 * step orchestration (prep + start request); the live in-progress UI is
 * still handled by the existing LiveBrewDrawer overlay (per the agreed
 * scope — see [[starter-skin-brew-runtime]]).
 *
 * State machine per step:
 *
 *   pending   — not yet attempted; the prep card + Start button is shown
 *               for the *current* one of these.
 *   requested — user tapped Start; we called requestState() and are
 *               waiting for the gateway to enter the matching machine
 *               state. Brief — usually flips to running within a frame.
 *   running   — machine is in the requested state; we're waiting for it
 *               to leave (back to idle / something else).
 *   done      — machine left the requested state. Step is complete.
 *   skipped   — user clicked a later step in the step bar, skipping past
 *               this one.
 *
 * Step → gateway-state map: brew→espresso, steam→steam, water→hotWater,
 * flush→flush. (Reaprime's MachineState type — see `snapshot.ts`.)
 *
 * Auto-mode is deliberately not implemented yet — manual only. See
 * [[starter-skin-brew-auto-mode]] for the failure-detection and config
 * surface considerations that need to be resolved first.
 */
export type StepStatus =
  | 'pending'
  | 'requested'
  | 'running'
  | 'done'
  | 'skipped';

/** Fallbacks for an ad-hoc pour with no vessel and no recipe step. Constants
 *  rather than a machine read: a vessel is a size the user is about to type,
 *  so there is nothing worth copying off the firmware. */
const DEFAULT_WATER_FLOW = 6.0;
const DEFAULT_WATER_VOLUME_ML = 250;
const DEFAULT_WATER_TEMP_C = 90;

/** One water step's pour, as edited in prep. */
interface WaterDraft {
  vesselId: string | null;
  volumeMl: number;
  tempC: number;
  flow: number;
  /** The user changed something, so there is something to apply. */
  touched: boolean;
  /** What the step started from, so a default isn't mistaken for a change. */
  seed: { vesselId: string | null; volumeMl: number; tempC: number };
}

export const stepToGatewayState = (t: StepType): MachineState => {
  switch (t) {
    case 'brew':
      return 'espresso';
    case 'steam':
      return 'steam';
    case 'water':
      return 'hotWater';
    case 'flush':
      return 'flush';
  }
};

export interface RecipeBrewScreenProps {
  recipeId: string;
  /** Ad-hoc bundle override — when provided, the screen uses this
   *  recipe+routine directly instead of looking `recipeId` up in the
   *  repositories. Used by the Explore "Brew" flow, which builds a one-off
   *  brew from the gateway's current workflow (no saved Recipe). */
  bundleOverride?: BrewBundle;
  /** Returns the user to Home; called by the back arrow and Done. */
  onExit: () => void;
  /** Streams the machine snapshot — used to detect step-end transitions. */
  machineStream: () => WsStream<MachineSnapshot>;
  /** True when the water tank is below the brewing-block threshold.
   *  Optional — when omitted (e.g. unit tests that don't care), water
   *  gating is off. App.tsx supplies the real signal. */
  isWaterCritical?: Accessor<boolean>;
  /** Fires a gateway state request (typically `api.requestState`). */
  requestState: (state: MachineState) => Promise<void>;
  /** Live scale-connection state — gates which auto-stop modes the prep card
   *  offers (weight needs a scale, volume needs none). Optional; defaults to
   *  "no scale" when omitted (tests). */
  scaleConnected?: Accessor<boolean>;
  /** Global default auto-stop mode (from prefs). Seeds the per-shot choice;
   *  the prep card can override it. Optional; defaults to `auto`. */
  autoStopMode?: Accessor<AutoStopMode>;
  /** Whether the brew-prep profile thumbnail draws step boundaries (from
   *  prefs). Optional; defaults to off. */
  profileChartStepsThumbnail?: Accessor<boolean>;
  /** Live shotSettings stream — needed to build the full-body shotSettings
   *  POST that applies the chosen pitcher's steam temp + duration when a
   *  steam step starts. Optional: when absent (tests) the write is skipped
   *  and the firmware keeps whatever settings it already has. */
  shotSettingsStream?: () => WsStream<ShotSettingsSnapshot>;
  /** Persists shotSettings (full body). Defaults to `api.updateShotSettings`. */
  updateShotSettings?: (settings: ShotSettingsSnapshot) => Promise<void>;
  /** Reports the steam context (a steam step open + its target temp) to the
   *  app-level steam owner, which decides whether/what to heat by mode. The
   *  prep itself no longer writes the steam temp. Optional (tests omit it). */
  onSteamContext?: (ctx: { active: boolean; targetTemp: number | null }) => void;
  /** Current steam mode — when 'off' on a steam step, the Start action becomes
   *  an inline "Turn on steam". Optional; defaults to 'on' (tests). */
  steamMode?: Accessor<SteamMode>;
  /** Flips steam to On for the inline "Turn on steam" action (e.g. sets the
   *  pref). Optional no-op when omitted. */
  onTurnOnSteam?: () => void;
  /** Sparse machine-settings update — used to apply the steam flow (which
   *  lives on machineSettings, not shotSettings). Defaults to
   *  `api.updateMachineSettings`. */
  updateMachineSettings?: (partial: { steamFlow: number }) => Promise<void>;
  /** One-shot machine-settings fetch — seeds the steam-flow slider from the
   *  machine's current value when no pitcher is preselected. Only `steamFlow`
   *  is read. Defaults to `api.machineSettings` (null on failure). */
  loadMachineSettings?: () => Promise<{ steamFlow: number } | null>;
  /** Pitcher-list fetcher for the steam step's pitcher picker. Defaults to
   *  the repository (`repos.pitchers.list`). */
  loadPitchers?: () => Promise<Pitcher[]>;
  /** Vessel-list fetcher for the water step's vessel picker. Defaults to the
   *  repository (`repos.vessels.list`). */
  loadVessels?: () => Promise<Vessel[]>;
  /** Global default hot-water temperature — the bottom of the water step's
   *  resolution chain (prep edit -> recipe step -> this). */
  hotWaterTempC?: Accessor<number>;
  /** Whether hot water auto-stops at its target by default. When false the
   *  pour runs until STOP (or the firmware duration cap). */
  hotWaterAutoStop?: Accessor<boolean>;
  /** Publishes what the next hot-water pour should target, to whoever owns the
   *  stop (LiveShotContext). Called reactively, not only on Start, so a pour
   *  begun at the group head picks up the same target. */
  onWaterIntent?: (intent: WaterIntent | null) => void;
  /** Whether the hot-water flow field is editable in water prep — mirrors the
   *  "Show hot-water flow slider" pref. Flow still comes from the vessel
   *  either way, just not editable here. */
  showWaterFlowField?: () => boolean;
  /** Whether the steam-flow slider is shown in steam prep — mirrors the
   *  "Show steam-flow slider during steaming" pref. Default false; flow is
   *  still applied from the pitcher either way, just not editable here. */
  showFlowSlider?: () => boolean;
  /** Saved default trace visibility (Settings), seeding the post-brew chart. */
  traceVisibility?: Accessor<TraceVisibility>;
  /** Recent drinker names for the post-brew "For" autocomplete. */
  fetchDrinkers?: () => Promise<string[]>;
  /** Single-profile fetcher used to render the brew step's prep card.
   *  Resolves to `null` on any failure (deleted, hidden, gateway offline)
   *  so the prep card degrades to a graceful "(missing profile)" hint
   *  instead of crashing the resource. Default mirrors that contract. */
  loadProfileById?: (id: string) => Promise<ProfileRecord | null>;
  /** Profile-list fetcher for the "Change profile" picker dialog. Defaults
   *  to `api.profiles({})`. */
  loadProfiles?: () => Promise<ProfileRecord[]>;
  /** Single-bean fetcher for the prep card's bean row. Null-on-error like
   *  the profile one. Defaults to `api.beanById`. */
  loadBeanById?: (id: string) => Promise<Bean | null>;
  /** Bean-list fetcher for the "Change bean" picker. Defaults to
   *  `api.beans({})` (active beans only). */
  loadBeans?: () => Promise<Bean[]>;
  /** Pushes the brew workflow (profile + shot context) to the gateway.
   *  Defaults to `api.setWorkflow`. Injected so tests can capture the
   *  payload without hitting the network. */
  onApplyWorkflow?: (body: WorkflowUpdate) => Promise<void> | void;
  /** Latest shot summary fetcher for the post-brew result (defaults to
   *  `api.shotsLatest`). */
  fetchLatestShot?: () => Promise<GatewayShotSummary>;
  /** Full shot record fetcher (measurements) for the result chart +
   *  stats (defaults to `api.shotById`). */
  fetchShot?: (id: string) => Promise<GatewayShotRecord>;
  /** In-memory optimistic shot from the live accumulator — paints the
   *  result instantly while `/shots/latest` catches up. */
  optimisticShot?: Accessor<GatewayShotRecord | null>;
  /** Persists post-shot edits (annotations + drinker context) from the
   *  result screen. Defaults to `api.updateShot`. */
  updateShot?: (id: string, patch: ShotPatch) => Promise<void>;
  /** Auto-save debounce for the annotation capture (ms). Default 700;
   *  tests pass 0 for synchronous saves. */
  saveDebounceMs?: number;
}

/**
 * Per-shot draft of the brew parameters. Seeded from the Recipe when the
 * screen opens, then edited freely in the prep card — these are ephemeral
 * overrides for *this shot only* and never write back to the saved Recipe
 * by themselves (they're the "run-time override" layer of the effective-config
 * chain; see [[starter-skin-vocabulary]]). The result screen's "Recipe
 * changes" drawer is where the user can keep them. The eventual gateway push reads from
 * here, not from the Recipe.
 */
interface ShotDraft {
  profileId?: string;
  beanId?: string;
  doseGrams?: number;
  grinderSetting?: number;
  targetYieldGrams?: number;
  targetVolumeMl?: number;
  /** Per-shot auto-stop override. `undefined` = use the global default
   *  (`p.autoStopMode`). Set when the user picks a mode in the prep card. */
  stopMode?: AutoStopMode;
}

export interface BrewBundle {
  recipe: Recipe | null;
  routine: Routine | null;
}

export const RecipeBrewScreen: Component<RecipeBrewScreenProps> = (p) => {
  const repos = useRepositories();
  const machine = p.machineStream();

  // Gates the Start button + tints the current step bar item when the
  // DE1's boiler isn't at target yet. Same `isWarmingUp` heuristic the
  // Header pill uses, so the visual story is consistent across screens.
  const isWarming = (): boolean => isWarmingUp(machine.latest() ?? null);
  // Heater-off (front switch off): substate=errorNoAC. Takes priority
  // over warming when both could apply — the user has to physically
  // flip a switch before any warming can happen.
  const heaterOff = (): boolean => isHeaterOff(machine.latest() ?? null);
  // Water-critical (tank below block threshold). Wins over warming on
  // the Start button — refilling is a precondition for further heating
  // to even matter — but heater-off still trumps water-critical.
  const waterCritical = (): boolean => p.isWaterCritical?.() ?? false;

  // Combined fetch so the header + body don't render a half-loaded state
  // (recipe arrived but routine still pending — the previous two-resource
  // setup was racy in jsdom even though it usually settled fast in browsers).
  const [bundle] = createResource<BrewBundle, string>(
    () => p.recipeId,
    async (id): Promise<BrewBundle> => {
      // Ad-hoc Explore brew: use the injected bundle, skip the repo lookup.
      if (p.bundleOverride) return p.bundleOverride;
      const recipe = await repos.recipes.get(id);
      if (!recipe) return { recipe: null, routine: null };
      const routine = await repos.routines.get(recipe.routineId);
      return { recipe, routine };
    },
  );

  // The recipe as last saved from the "Recipe changes" drawer; it takes over
  // from the loaded one (a new recipe replaces it as what "Brew again" runs).
  const [savedRecipe, setSavedRecipe] = createSignal<Recipe | null>(null);
  const baseRecipe = (): Recipe | null | undefined =>
    savedRecipe() ?? bundle()?.recipe;
  const recipe = (): Recipe | null | undefined =>
    bundle.loading ? undefined : (baseRecipe() ?? null);
  const routine = (): Routine | null | undefined =>
    bundle.loading ? undefined : (bundle()?.routine ?? null);

  const steps = (): RoutineStep[] => routine()?.steps ?? [];

  // Per-shot draft — seeded once from the Recipe when it first resolves,
  // then edited in the prep card without touching the stored Recipe.
  const [draft, setDraft] = createSignal<ShotDraft | null>(null);
  createEffect(() => {
    const r = bundle()?.recipe;
    if (r && draft() === null) {
      setDraft({
        profileId: r.profileId,
        beanId: r.beanId,
        doseGrams: r.doseGrams,
        grinderSetting: r.grinderSetting,
        targetYieldGrams: r.targetYieldGrams,
        targetVolumeMl: r.targetVolumeMl,
      });
    }
  });
  const patchDraft = (patch: Partial<ShotDraft>) => {
    const d = draft();
    if (!d) return;
    setDraft({ ...d, ...patch });
  };

  // ── Auto-stop mode resolution ──
  // The per-shot choice (draft.stopMode) overrides the global default
  // (p.autoStopMode). The prep card only offers modes that can fire given the
  // live scale state, so a *picked* mode is always applicable; the inapplicable
  // case is the default (or a stale pick after the scale changed) not matching
  // the current scale — we fall back to `auto` and surface a warning.
  const scaleOn = (): boolean => p.scaleConnected?.() ?? false;
  const globalStopMode = (): AutoStopMode => p.autoStopMode?.() ?? 'auto';
  // Per-shot is just on/off: the draft's mode overrides the global default;
  // `off` = manual, anything else = auto-stop on. When on we push `auto` and
  // let the gateway stop at the scale-relevant target (yield with a scale,
  // volume without) — both target *values* are still sent as shot info.
  const autoStopOn = (): boolean =>
    (draft()?.stopMode ?? globalStopMode()) !== 'off';
  const setAutoStopOn = (on: boolean): void =>
    patchDraft({ stopMode: on ? 'auto' : 'off' });
  // Warn when auto-stop is on but the global *forcing* default can't apply to
  // the current scale (By weight + no scale, or By volume + scale) — so the
  // user knows their configured default isn't being honoured this shot.
  const stopModeWarning = (): string | null => {
    const g = globalStopMode();
    if (!autoStopOn() || isStopModeApplicable(g, scaleOn())) return null;
    return `Default '${autoStopLabel(g)}' ${autoStopUnavailableReason(g, scaleOn())} — auto-stopping by ${scaleOn() ? 'weight' : 'volume'}`;
  };

  // Resolve the draft's profile at the screen level — used both to render
  // the prep card and to build the gateway push. Null-on-error contract.
  const profileLoader = (id: string): Promise<ProfileRecord | null> =>
    (p.loadProfileById ?? ((x) => api.profileById(x).catch(() => null)))(id);
  const [profile] = createResource<ProfileRecord | null, string>(
    () => draft()?.profileId,
    (id) => profileLoader(id),
  );

  // Surface the profile's built-in volume stop instead of applying it silently.
  // Without a scale the gateway stops on `profile.target_volume`; if the user
  // never fills "Target volume" it would otherwise inherit whatever (often
  // small) value the profile author baked in — an invisible early stop. So when
  // the field is blank, seed it from the resolved profile: the value the gateway
  // would enforce becomes visible and editable. We remember the auto-seeded
  // value so switching profiles refreshes the shown default, but never clobber a
  // value the user typed. `0` means "no limit" (the gateway ignores ≤0).
  const asPosVol = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const [seededVol, setSeededVol] = createSignal<number | null>(null);
  createEffect(() => {
    const prof = profile();
    const d = untrack(draft);
    if (!prof || !d) return;
    const pv = asPosVol(prof.profile.target_volume);
    if (pv == null) return; // no positive profile volume → leave blank (no limit)
    const cur = d.targetVolumeMl;
    // Seed only when blank or still holding our previous auto-seed (untouched).
    if (cur == null || cur === seededVol()) {
      if (cur !== pv) patchDraft({ targetVolumeMl: pv });
      setSeededVol(pv);
    }
  });

  // Resolve the draft's bean — drives the prep row and the coffee context we
  // stamp onto the shot. Null-on-error; resolves archived beans too.
  const beanLoader = (id: string): Promise<Bean | null> =>
    (p.loadBeanById ?? ((x) => api.beanById(x).catch(() => null)))(id);
  const [bean, { refetch: refetchBean }] = createResource<Bean | null, string>(
    () => draft()?.beanId,
    (id) => beanLoader(id),
  );

  // Push the brew workflow to the gateway whenever the draft (or its
  // resolved profile) changes. Pushing reactively *during prep* — rather
  // than at the instant of Start — gives the BLE profile upload ample time
  // to complete before the user brews, and keeps the machine in sync with
  // the prep card (WYSIWYG). The gateway deep-merges + debounces, and only
  // re-uploads the profile to the machine when it actually changed.
  const applyWorkflow = (body: WorkflowUpdate): void => {
    try {
      const r = (p.onApplyWorkflow ?? ((b) => api.setWorkflow(b)))(body);
      if (r && typeof (r as Promise<void>).catch === 'function') {
        void (r as Promise<void>).catch((e) =>
          log.warn('workflow', 'apply workflow failed', e),
        );
      }
    } catch (e) {
      log.warn('workflow', 'apply workflow failed', e);
    }
  };
  createEffect(() => {
    const d = draft();
    const rec = baseRecipe();
    const prof = profile();
    if (!d || !rec) return;
    // Only push when we have a resolved profile to load. No profileId (or
    // a profile that failed to resolve) → don't half-configure the machine;
    // the brew step, if reached, runs whatever profile is already loaded.
    if (!prof) return;
    // Stop targets follow the *effective* auto-stop mode (resolved against the
    // live scale state). The mode decides which of yield/volume we send — e.g.
    // "By weight" forces volume to 0, "Manual" zeros both. See autoStop.ts.
    const mode: AutoStopMode = autoStopOn() ? 'auto' : 'off';
    const { targetYield, targetVolume } = computeStopTargets(mode, {
      draftYieldG: d.targetYieldGrams,
      draftVolumeMl: d.targetVolumeMl,
      profileVolumeMl: prof.profile.target_volume,
    });
    // The spread carries every runtime field of the received profile (our TS
    // type is a subset), so the full profile round-trips intact.
    const profileObj = { ...prof.profile, target_volume: targetVolume };
    // Coffee trio is written together from one resolved bean (the binding
    // rule): name + roaster for display/durability, extras.beanId as our
    // rename-safe handle. `?? null` clears all three when no bean is set.
    const b = bean() ?? null;
    // Trace what we push: the resolved mode + the targets it produced, plus
    // the raw draft/profile inputs they were derived from.
    log.debug(
      'workflow',
      `apply "${rec.name}": mode=${mode} → yield=${targetYield}g ` +
        `sentVol=${targetVolume}ml ` +
        `(draft y=${d.targetYieldGrams ?? '–'} v=${d.targetVolumeMl ?? '–'}, ` +
        `profileVol=${prof.profile.target_volume ?? '–'}) ` +
        `dose=${d.doseGrams ?? '–'}g profile="${prof.profile.title ?? '?'}"`,
    );
    applyWorkflow({
      name: rec.name,
      profile: profileObj,
      context: {
        // `?? null` syncs the gateway to the draft: a cleared field clears
        // it on the machine rather than leaving a stale value.
        targetDoseWeight: d.doseGrams ?? null,
        targetYield: targetYield,
        grinderSetting:
          d.grinderSetting != null ? String(d.grinderSetting) : null,
        coffeeName: b ? b.name : null,
        coffeeRoaster: b ? b.roaster : null,
        extras: b ? { beanId: b.id } : null,
      },
    });
  });

  // Per-step status — defaults all to 'pending' until the recipe + routine
  // load. Re-seeds whenever the step list arrives (so a different recipe
  // mid-screen doesn't carry over old statuses).
  const [statuses, setStatuses] = createSignal<StepStatus[]>([]);
  createEffect(() => {
    const len = steps().length;
    setStatuses((prev) =>
      prev.length === len ? prev : Array.from({ length: len }, () => 'pending'),
    );
  });

  const currentIdx = createMemo<number>(() => {
    const ss = statuses();
    const idx = ss.findIndex((s) => s !== 'done' && s !== 'skipped');
    return idx === -1 ? ss.length : idx; // ss.length === recipe finished
  });

  const isFinished = (): boolean =>
    statuses().length > 0 && currentIdx() === statuses().length;

  // Only an espresso (brew) step produces a shot to review. Steam/water/
  // flush-only routines (e.g. the Explore "Steam" tile) make no shot, so
  // there's nothing to summarize.
  const hasBrewStep = createMemo(() => steps().some((s) => s.type === 'brew'));

  // When a non-brew routine finishes, return straight to Home instead of
  // showing PostBrewView — it would fetch /shots/latest and surface the
  // *previous* brew's shot, which never happened this run. Guarded so it
  // fires once (onExit may not unmount synchronously).
  let exitedAfterNonBrew = false;
  createEffect(() => {
    if (isFinished() && !hasBrewStep() && !exitedAfterNonBrew) {
      exitedAfterNonBrew = true;
      p.onExit();
    }
  });

  // Detect step start + end via the machine snapshot. The per-step status
  // itself acts as memory — waiting-to-enter the target state ⇒ flip to
  // `running`; `running` ⇒ waiting to leave it — so we don't need to track
  // previous states externally.
  //
  // We adopt `pending` as well as `requested` for the entry transition: on a
  // GHC machine the app's Start request only *arms* the machine, and the user
  // begins the operation with the physical button — so a step can enter its
  // target state without ever passing through `requested`. Keying on the
  // *current* step's `target` means an out-of-order operation (e.g. steam
  // while a brew step is current) won't match and won't advance anything.
  createEffect(() => {
    const snap = machine.latest();
    if (!snap) return;
    const cur = snap.state.state;
    const idx = currentIdx();
    const ss = statuses();
    const step = steps()[idx];
    if (!step) return;
    const target = stepToGatewayState(step.type);
    if ((ss[idx] === 'requested' || ss[idx] === 'pending') && cur === target) {
      log.info('step', `${idx} ${step.type}: running (state=${cur})`);
      updateStatus(idx, 'running');
    } else if (ss[idx] === 'running' && cur !== target) {
      log.info('step', `${idx} ${step.type}: done (state=${cur})`);
      updateStatus(idx, 'done');
    }
  });

  const updateStatus = (idx: number, next: StepStatus) => {
    setStatuses((prev) => {
      if (prev[idx] === next) return prev;
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  };

  // ── Steam: pitcher presets + editable parameters ──
  // Pitchers are presets; the three sliders are the values actually applied.
  // Picking a pitcher loads its values into the sliders; editing a slider
  // detaches from the pitcher (custom values). The recipe's pitcher, if any,
  // seeds the initial selection.
  const [pitchers] = createResource<Pitcher[]>(() =>
    (p.loadPitchers ?? (() => repos.pitchers.list()))(),
  );
  const [machineSettings] = createResource<{ steamFlow: number } | null>(() =>
    (p.loadMachineSettings ?? (() => api.machineSettings().catch(() => null)))(),
  );

  // Selected pitcher chip (null = custom / none). Steam parameters are null
  // until seeded. `steamTouched` tracks whether the user has set anything
  // (picked a pitcher or moved a slider) — when false we apply nothing and
  // the machine keeps its current steam settings.
  const [pitcherId, setPitcherId] = createSignal<string | null>(null);
  const [steamDurationSec, setSteamDurationSec] = createSignal<number | null>(null);
  const [steamTempC, setSteamTempC] = createSignal<number | null>(null);
  const [steamFlow, setSteamFlow] = createSignal<number | null>(null);
  const [steamTouched, setSteamTouched] = createSignal(false);
  const steamReady = (): boolean => steamDurationSec() !== null;

  // Start-button gate (steam steps only): block until the steam boiler is
  // within ±10% of the target temp — the same symmetric band as the SteamPrep
  // "now" readout, so the lock and the amber/green readout always agree.
  // Fails open when the live reading is unknown (no snapshot / ≤0) so a
  // missing reading can never strand Start.
  const steamNotReady = (): boolean => {
    const step = steps()[currentIdx()];
    if (!step || step.type !== 'steam') return false;
    const target = steamTempC();
    const live = machine.latest()?.steamTemperature ?? null;
    if (target == null || live == null || live <= 0) return false;
    // One-sided: only "not ready" while below the target band. Steam can't
    // actively cool, so a hotter boiler is usable — don't block it.
    return live < target - target * 0.1;
  };

  // Steam-step only: steam is in Off mode, so the boiler won't heat. The Start
  // action becomes an inline "Turn on steam" (vs the locked "Heating steam…").
  const steamOff = (): boolean => {
    const step = steps()[currentIdx()];
    return step?.type === 'steam' && (p.steamMode?.() ?? 'on') === 'off';
  };

  const loadFromPitcher = (pt: Pitcher) => {
    setSteamDurationSec(pt.steamDurationSec);
    setSteamTempC(pt.steamTempC);
    setSteamFlow(pt.steamFlow);
    setPitcherId(pt.id);
    setSteamTouched(false);
  };

  const selectPitcher = (id: string) => {
    const pt = (pitchers() ?? []).find((x) => x.id === id);
    if (pt) loadFromPitcher(pt);
  };

  // Editing any slider detaches from the pitcher and marks the params custom.
  const editSteam = (set: (v: number) => void, v: number) => {
    set(v);
    setPitcherId(null);
    setSteamTouched(true);
  };

  // Seed once the recipe + data are available. Prefer the recipe's pitcher;
  // otherwise start the sliders from the machine's current steam settings so
  // leaving them untouched is a no-op (machine default). Gated so a slow load
  // doesn't seed from stale/empty values.
  createEffect(() => {
    if (steamReady()) return;
    const list = pitchers();
    if (!list || bundle.loading) return;
    const rec = bundle()?.recipe;
    const pt = rec?.pitcherId
      ? list.find((x) => x.id === rec.pitcherId)
      : undefined;
    if (pt) {
      // The pitcher carries duration/temp/flow, so seed immediately — don't
      // wait on `machineSettings` (a slow DE1 MMR read over BLE), which is only
      // needed by the no-pitcher fallback below. Waiting here left the params
      // section blank for ~1–2s on real hardware.
      loadFromPitcher(pt);
      return;
    }
    // No recipe pitcher: seed sliders from the machine's current settings.
    // Needs the machine's steam flow (machineSettings) + a shotSettings frame
    // for temp/duration; wait for both so the seeded values are accurate.
    if (machineSettings.loading) return;
    const ss = p.shotSettingsStream?.().latest();
    if (!ss) return;
    setSteamDurationSec(ss.targetSteamDuration);
    setSteamTempC(ss.targetSteamTemp);
    setSteamFlow(machineSettings()?.steamFlow ?? 0.8);
    setPitcherId(null);
    setSteamTouched(false);
  });

  // ── Hot water: vessel + the pour it takes ──
  // The vessel is a physical object (capacity + flow); the pour itself
  // (volume, temp) comes off the recipe's water step, falling back to the
  // vessel's capacity and the global temperature default. Editing volume or
  // temp does NOT detach from the vessel — neither is a vessel field. Only
  // flow can go custom.
  const [vessels] = createResource<Vessel[]>(() =>
    (p.loadVessels ?? (() => repos.vessels.list()))(),
  );
  // One draft per water step: a recipe can pour twice at different settings.
  const [waterDrafts, setWaterDrafts] = createSignal<Record<string, WaterDraft>>(
    {},
  );
  // The step the pour below belongs to: the current one, else the next to
  // come, so its settings are on the machine before the user gets there.
  const waterStep = createMemo<RoutineStep | undefined>(() => {
    const water = steps().filter((s) => s.type === 'water');
    return (
      water.find((s) => steps().indexOf(s) >= currentIdx()) ??
      water[water.length - 1]
    );
  });
  const waterDraft = createMemo<WaterDraft | undefined>(() => {
    const step = waterStep();
    return step ? waterDrafts()[step.id] : undefined;
  });
  const vesselId = (): string | null => waterDraft()?.vesselId ?? null;
  const waterVolumeMl = (): number | null => waterDraft()?.volumeMl ?? null;
  const waterTempC = (): number | null => waterDraft()?.tempC ?? null;
  const waterFlow = (): number | null => waterDraft()?.flow ?? null;
  const waterTouched = (): boolean => waterDraft()?.touched ?? false;
  const waterReady = (): boolean => waterDraft() !== undefined;
  // The sensor choice for this pour. Only meaningful with a scale attached —
  // with none, counting is the only reading available.
  const [waterUseScale, setWaterUseScale] = createSignal(true);

  const selectedVessel = (): Vessel | null =>
    (vessels() ?? []).find((v) => v.id === vesselId()) ?? null;

  const editWater = (patch: Partial<WaterDraft>) => {
    const step = waterStep();
    const cur = waterDraft();
    if (!step || !cur) return;
    setWaterDrafts((all) => ({
      ...all,
      [step.id]: { ...cur, ...patch, touched: true },
    }));
  };

  const selectVessel = (id: string) => {
    const v = (vessels() ?? []).find((x) => x.id === id);
    // Re-tapping the vessel you're already on is a no-op, so it can't wipe a
    // volume you just dialled in.
    if (!v || vesselId() === v.id) return;
    // Picking a vessel seeds the pour to its capacity — you chose the mug, so
    // start it full and dial down.
    editWater({ vesselId: v.id, flow: v.flow, volumeMl: v.capacityMl });
  };

  const editWaterVolume = (v: number) =>
    editWater({ volumeMl: clampVolumeToVessel(v, selectedVessel()?.capacityMl) });
  const editWaterTemp = (v: number) => editWater({ tempC: v });
  // Flow is the one vessel-owned value here, so overriding it detaches.
  const editWaterFlow = (v: number) => editWater({ flow: v, vesselId: null });

  // Seed every water step once the vessel list is in. Prefer the recipe's
  // config for that step; otherwise leave the vessel unpicked and start from
  // the global temperature default, so an untouched prep is a no-op and the
  // machine keeps its settings.
  createEffect(() => {
    const list = vessels();
    if (!list || bundle.loading) return;
    const have = waterDrafts();
    const missing = steps().filter((s) => s.type === 'water' && !have[s.id]);
    if (missing.length === 0) return;
    const added: Record<string, WaterDraft> = {};
    for (const step of missing) {
      const cfg = baseRecipe()?.overrides?.[step.id] as WaterConfig | undefined;
      const v = cfg?.vesselId
        ? list.find((x) => x.id === cfg.vesselId)
        : undefined;
      const seed = {
        vesselId: v?.id ?? null,
        volumeMl: clampVolumeToVessel(
          cfg?.volumeMl ?? v?.capacityMl ?? DEFAULT_WATER_VOLUME_ML,
          v?.capacityMl,
        ),
        tempC: cfg?.tempC ?? p.hotWaterTempC?.() ?? DEFAULT_WATER_TEMP_C,
      };
      added[step.id] = {
        ...seed,
        flow: v?.flow ?? DEFAULT_WATER_FLOW,
        touched: false,
        seed,
      };
    }
    setWaterDrafts({ ...have, ...added });
  });

  /** The target we intend to stop at — zero when auto-stop is off, which the
   *  stop owner reads as "manual". */
  const waterTargetMl = (): number =>
    (p.hotWaterAutoStop?.() ?? true) ? (waterVolumeMl() ?? 0) : 0;

  /**
   * Push the hot-water params. One atomic `PUT /api/v1/workflow` — the gateway
   * diffs and does both machine writes itself, which beats the two-endpoint
   * dance steam needs (steam only splits because the steam controller owns its
   * temperature separately).
   *
   * `volume: 0` is deliberate: the DE1's "no volume stop" convention. It keeps
   * the firmware from ending the pour on a target we don't own, and makes the
   * gateway's own HotWaterSequencer decline to arm — so we never have to touch
   * its machine-wide `stopHotWaterAtWeight`. The derived duration cap is the
   * remaining backstop.
   */
  const applyWater = async (): Promise<void> => {
    if (!waterTouched() && vesselId() === null) return;
    const temp = waterTempC();
    const flow = waterFlow();
    if (temp == null || flow == null) return;
    const body: WorkflowUpdate = {
      hotWaterData: {
        targetTemperature: Math.round(temp),
        duration: waterDurationCapSec(waterVolumeMl() ?? undefined, flow),
        volume: 0,
        flow,
      },
    };
    log.debug(
      'water.apply',
      `vessel=${vesselId() ?? 'custom'} vol=${waterVolumeMl()}mL temp=${temp} flow=${flow} cap=${body.hotWaterData!.duration}s`,
    );
    await (p.onApplyWorkflow ?? ((b: WorkflowUpdate) => api.setWorkflow(b)))(body);
  };

  // Reactive push during prep, mirroring the steam effect: the params must be
  // in place no matter how the pour starts, including a physical group-head
  // button that bypasses our Start.
  createEffect(() => {
    void waterVolumeMl();
    void waterTempC();
    void waterFlow();
    void waterTouched();
    void vesselId();
    void applyWater().catch((e) =>
      log.warn('water', 'prep water push failed', e),
    );
  });

  // Publish the intent continuously so the stop owner has it even when the
  // pour is started at the group head. Cleared when the screen closes.
  createEffect(() => {
    if (!steps().some((st) => st.type === 'water')) {
      p.onWaterIntent?.(null);
      return;
    }
    p.onWaterIntent?.({
      targetMl: waterTargetMl(),
      flow: waterFlow() ?? DEFAULT_WATER_FLOW,
      useScale: waterUseScale(),
      vesselName: selectedVessel()?.name ?? null,
    });
  });
  onCleanup(() => p.onWaterIntent?.(null));

  // Apply the steam parameters before steaming. Temp + duration ride
  // shotSettings (full-body overlay — no PATCH); flow rides machineSettings
  // (sparse). When nothing was picked or changed, skip entirely so the
  // machine keeps its current settings.
  const applySteam = async (): Promise<void> => {
    if (pitcherId() === null && !steamTouched()) return;
    const dur = steamDurationSec();
    const temp = steamTempC();
    const flow = steamFlow();
    if (dur == null || temp == null || flow == null) return;
    // Read the base snapshot non-reactively: the reactive prep-push effect
    // (below) calls applySteam, and we don't want it re-firing on every
    // shotSettings frame — only on prep-param edits.
    const cur = untrack(() => p.shotSettingsStream?.().latest());
    log.debug(
      'steam.apply',
      `pitcher=${pitcherId() ?? 'custom'} dur=${dur}s temp=${temp}°C flow=${flow} (shotSettings ${cur ? 'present' : 'MISSING'})`,
    );
    if (cur) {
      const update =
        p.updateShotSettings ??
        ((s: ShotSettingsSnapshot) => api.updateShotSettings(s));
      // Temp is owned by the app-level steam controller (reported via
      // onSteamContext below); the prep only commits duration here.
      await update({
        ...cur,
        targetSteamDuration: dur,
      });
    }
    const updateMachine =
      p.updateMachineSettings ??
      ((partial: { steamFlow: number }) => api.updateMachineSettings(partial));
    await updateMachine({ steamFlow: flow });
  };

  // Push the steam params to the gateway reactively *during prep* — mirroring
  // the brew-workflow effect above — so they're in place no matter how steam
  // starts. Without this, the params only reached the firmware via the app's
  // Start button (`startCurrentStep`); a physical GHC steam-button start
  // bypassed it and ran the machine's stale `targetSteamDuration`. Deps are
  // the prep params (the shotSettings base is read untracked inside
  // applySteam, so this doesn't loop on the gateway echo); the guard inside
  // applySteam keeps it a no-op until the user picks a pitcher or edits a
  // value. SteamPrep commits on release, so this fires at edit cadence.
  createEffect(() => {
    // Touch the params so the effect tracks them.
    void steamDurationSec();
    void steamTempC();
    void steamFlow();
    void steamTouched();
    void pitcherId();
    void applySteam().catch((e) => log.warn('steam', 'prep steam push failed', e));
  });

  // Report the steam context to the app-level steam owner: a steam step in this
  // routine means a steam intent is open, carrying the seeded target temp. The
  // owner decides whether/what to heat by mode — this never turns steam on by
  // itself (in Off it stays cold). Cleared when the screen closes.
  createEffect(() => {
    const hasSteam = steps().some((s) => s.type === 'steam');
    p.onSteamContext?.({ active: hasSteam, targetTemp: steamTempC() });
  });
  onCleanup(() => p.onSteamContext?.({ active: false, targetTemp: null }));

  const startCurrentStep = async () => {
    const idx = currentIdx();
    const step = steps()[idx];
    if (!step) return;
    updateStatus(idx, 'requested');
    try {
      // Steam: push the params first so they're in place before the machine
      // enters steam. Other steps have nothing to pre-apply.
      if (step.type === 'steam') await applySteam();
      await p.requestState(stepToGatewayState(step.type));
    } catch (e) {
      log.error('step', 'start step failed', e);
      updateStatus(idx, 'pending');
    }
  };

  /** Click a future step in the step bar to skip ahead to it. */
  const jumpToStep = (targetIdx: number) => {
    setStatuses((prev) => {
      const copy = [...prev];
      for (let i = currentIdx(); i < targetIdx; i++) {
        if (copy[i] === 'pending') copy[i] = 'skipped';
      }
      return copy;
    });
  };

  // ── Keeping this shot's changes ──
  /** The recipe with the values this shot was brewed with. Only what the user
   *  picked counts: values the screen filled in by itself (the profile's
   *  volume, a water default) and custom steam or flow settings, which belong
   *  to the pitcher and vessel, leave the recipe's own value in place. */
  const brewedRecipe = createMemo<Recipe | null>(() => {
    const base = baseRecipe();
    const d = draft();
    if (!base || !d) return null;
    const autoVolume =
      d.targetVolumeMl !== undefined &&
      d.targetVolumeMl === seededVol() &&
      d.targetVolumeMl !== base.targetVolumeMl;
    const overrides = { ...base.overrides };
    for (const [stepId, w] of Object.entries(waterDrafts())) {
      const patch: WaterConfig = {};
      if (w.vesselId !== null && w.vesselId !== w.seed.vesselId)
        patch.vesselId = w.vesselId;
      if (w.volumeMl !== w.seed.volumeMl) patch.volumeMl = w.volumeMl;
      if (w.tempC !== w.seed.tempC) patch.tempC = w.tempC;
      if (Object.keys(patch).length > 0)
        overrides[stepId] = { ...overrides[stepId], ...patch };
    }
    return {
      ...base,
      profileId: d.profileId,
      beanId: d.beanId,
      doseGrams: d.doseGrams,
      grinderSetting: d.grinderSetting,
      targetYieldGrams: d.targetYieldGrams,
      targetVolumeMl: autoVolume ? undefined : d.targetVolumeMl,
      pitcherId: pitcherId() ?? base.pitcherId,
      overrides,
    };
  });
  const changeCount = createMemo<number>(() => {
    const base = baseRecipe();
    const brewed = brewedRecipe();
    return base && brewed ? recipeChanges(base, brewed).size : 0;
  });
  const [changesOpen, setChangesOpen] = createSignal(false);

  /** Carry on from the recipe just saved: it is what "Brew again" runs, and
   *  what later changes are measured against. */
  const adoptRecipe = (r: Recipe) =>
    batch(() => {
      setSavedRecipe(r);
      patchDraft({
        profileId: r.profileId,
        beanId: r.beanId,
        doseGrams: r.doseGrams,
        grinderSetting: r.grinderSetting,
        targetYieldGrams: r.targetYieldGrams,
        // Blank means "the profile's own volume", which prep shows.
        targetVolumeMl: r.targetVolumeMl ?? seededVol() ?? undefined,
      });
      if (r.pitcherId === undefined) setPitcherId(null);
      else if (r.pitcherId !== pitcherId()) selectPitcher(r.pitcherId);
      setWaterDrafts({}); // re-seeds from the saved recipe
    });

  const resetForBrewAgain = () => {
    setStatuses(Array.from({ length: steps().length }, () => 'pending'));
  };

  // Post-brew autosave status, lifted out of PostBrewView so it can show in the
  // BrewHeader (the screen's top bar) rather than a redundant second header.
  const [postBrewSaveState, setPostBrewSaveState] = createSignal<
    'idle' | 'saving' | 'saved' | 'error'
  >('idle');

  return (
    <main class="brew-screen" data-testid="recipe-brew-screen">
      <BrewHeader
        recipe={recipe}
        routine={routine}
        profileTitle={() => profile()?.profile?.title}
        onExit={p.onExit}
        trailing={
          <Show when={isFinished() && hasBrewStep()}>
            <span
              class="post-brew__save"
              data-testid="post-brew-save-state"
              data-state={postBrewSaveState()}
              aria-live="polite"
            >
              <Switch>
                <Match when={postBrewSaveState() === 'saving'}>
                  Saving shot…
                </Match>
                <Match when={postBrewSaveState() === 'saved'}>
                  Shot saved ✓
                </Match>
                <Match when={postBrewSaveState() === 'error'}>
                  Couldn’t save shot
                </Match>
              </Switch>
            </span>
            {/* An ad-hoc Explore brew has no recipe to save to. */}
            <Show when={!p.bundleOverride}>
              <button
                type="button"
                class="btn recipe-changes-btn"
                data-testid="recipe-changes-button"
                disabled={changeCount() === 0}
                aria-haspopup="dialog"
                onClick={() => setChangesOpen(true)}
              >
                Recipe changes
                <Show when={changeCount() > 0}>
                  <span
                    class="recipe-changes-btn__count"
                    data-testid="recipe-changes-count"
                  >
                    {changeCount()}
                  </span>
                </Show>
                <span class="recipe-changes-btn__chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            </Show>
          </Show>
        }
      />

      <Switch>
        <Match when={bundle.loading}>
          <p class="muted brew-screen__loading">loading recipe…</p>
        </Match>
        <Match when={recipe() === null}>
          <p class="muted brew-screen__loading" role="alert">
            recipe not found
          </p>
        </Match>
        <Match when={routine() === null}>
          <p class="muted brew-screen__loading" role="alert">
            parent routine not found
          </p>
        </Match>
        <Match when={steps().length === 0}>
          <p class="muted brew-screen__loading">
            this routine has no steps yet
          </p>
        </Match>
        <Match when={recipe() && routine() && steps().length > 0}>
          {/* Step bar is a progress indicator for an in-progress recipe —
              hidden on the result screen to give the chart the full height. */}
          <Show when={!isFinished()}>
            <StepBar
              steps={steps}
              statuses={statuses}
              currentIdx={currentIdx}
              isWarming={isWarming}
              isHeaterOff={heaterOff}
              isWaterCritical={waterCritical}
              onJump={jumpToStep}
            />
          </Show>

          <section class="brew-screen__body">
            <Show
              when={!isFinished()}
              fallback={
                // Brew (or brew+steam) → shot summary. Non-brew routines
                // render nothing here; the effect above exits to Home.
                <Show when={hasBrewStep()}>
                  <PostBrewView
                    onSaveState={setPostBrewSaveState}
                    fetchLatestShot={p.fetchLatestShot}
                    fetchShot={p.fetchShot}
                    optimisticShot={p.optimisticShot}
                    updateShot={p.updateShot}
                    saveDebounceMs={p.saveDebounceMs}
                    traceVisibility={p.traceVisibility}
                    fetchDrinkers={p.fetchDrinkers}
                    loadBean={p.loadBeanById}
                    loadBeans={p.loadBeans}
                  />
                </Show>
              }
            >
              <PrepCard
                step={() => steps()[currentIdx()]!}
                draft={draft}
                patchDraft={patchDraft}
                status={() => statuses()[currentIdx()]!}
                isWarming={isWarming}
                isHeaterOff={heaterOff}
                isWaterCritical={waterCritical}
                onStart={startCurrentStep}
                autoStopOn={autoStopOn}
                onAutoStop={setAutoStopOn}
                profileChartStepsThumbnail={p.profileChartStepsThumbnail}
                scaleConnected={scaleOn}
                stopModeWarning={stopModeWarning}
                profile={() => profile() ?? null}
                profileLoading={() => profile.loading}
                loadProfiles={p.loadProfiles}
                bean={() => bean() ?? null}
                beanLoading={() => bean.loading}
                onBeansChanged={() => void refetchBean()}
                loadBeans={p.loadBeans}
                pitchers={() => pitchers() ?? []}
                pitchersLoading={() => pitchers.loading}
                selectedPitcherId={pitcherId}
                onSelectPitcher={selectPitcher}
                vessels={() => vessels() ?? []}
                vesselsLoading={() => vessels.loading}
                selectedVesselId={vesselId}
                onSelectVessel={selectVessel}
                waterReady={waterReady}
                waterVolumeMl={waterVolumeMl}
                waterTempC={waterTempC}
                waterFlow={waterFlow}
                waterCapacityMl={() => selectedVessel()?.capacityMl}
                waterAutoStop={() => p.hotWaterAutoStop?.() ?? true}
                waterUseScale={waterUseScale}
                onToggleWaterSensor={setWaterUseScale}
                onChangeWaterVolume={editWaterVolume}
                onChangeWaterTemp={editWaterTemp}
                onChangeWaterFlow={editWaterFlow}
                showWaterFlow={() => p.showWaterFlowField?.() ?? false}
                steamReady={steamReady}
                steamDuration={steamDurationSec}
                steamFlow={steamFlow}
                steamTemp={steamTempC}
                currentSteamTemp={() => machine.latest()?.steamTemperature ?? null}
                showFlowSlider={() => p.showFlowSlider?.() ?? false}
                onChangeSteamDuration={(v) => editSteam(setSteamDurationSec, v)}
                onChangeSteamFlow={(v) => editSteam(setSteamFlow, v)}
              />
            </Show>
          </section>
          {/* Pinned action bar — sibling of the scrolling body so Start is
              always visible (prep steps only; PostBrew has its own actions). */}
          <Show when={!isFinished()}>
            <PrepActionBar
              step={() => steps()[currentIdx()]!}
              status={() => statuses()[currentIdx()]!}
              isWarming={isWarming}
              isHeaterOff={heaterOff}
              isWaterCritical={waterCritical}
              isSteamNotReady={steamNotReady}
              isSteamOff={steamOff}
              onStart={startCurrentStep}
              onTurnOnSteam={() => p.onTurnOnSteam?.()}
            />
          </Show>
          {/* Post-brew flow actions — the same pinned bar as Start, at the
              brew-screen level (full width, screen bottom) so they sit exactly
              where Start did. */}
          <Show when={isFinished() && hasBrewStep()}>
            <footer class="prep__actionbar post-brew__actions">
              <button
                type="button"
                class="btn prep__start"
                data-testid="post-brew-brew-again"
                onClick={resetForBrewAgain}
              >
                Brew again
              </button>
              <button
                type="button"
                class="btn btn--primary prep__start"
                data-testid="post-brew-done"
                onClick={p.onExit}
              >
                Done
              </button>
            </footer>
          </Show>
        </Match>
      </Switch>

      <Show when={changesOpen()}>
        <RecipeChangesDrawer
          original={baseRecipe()!}
          brewed={brewedRecipe()!}
          onSaved={adoptRecipe}
          onClose={() => setChangesOpen(false)}
          loadProfiles={p.loadProfiles}
          loadProfileById={p.loadProfileById}
          loadBeans={p.loadBeans}
          loadBeanById={p.loadBeanById}
        />
      </Show>
    </main>
  );
};

// ─── Subcomponents ──────────────────────────────────────────────────────

const BrewHeader: Component<{
  recipe: Accessor<Recipe | null | undefined>;
  routine: Accessor<Routine | null | undefined>;
  /** Shown when the recipe has no name (ad-hoc Explore brew). */
  profileTitle?: Accessor<string | undefined>;
  onExit: () => void;
  /** Right-aligned trailing content (e.g. the post-brew save status). */
  trailing?: JSX.Element;
}> = (p) => (
  <header class="brew-screen__header">
    <button
      type="button"
      class="icon-btn brew-screen__back"
      aria-label="Back to Home"
      data-testid="brew-back-button"
      onClick={p.onExit}
    >
      ←
    </button>
    <h1 class="brew-screen__title">
      <span
        class="brew-screen__recipe-name"
        data-testid="brew-recipe-name"
      >
        {p.recipe()?.name || p.profileTitle?.() || '…'}
      </span>
      <span
        class="brew-screen__routine-name"
        data-testid="brew-routine-name"
      >
        {p.routine()?.name ?? '…'}
      </span>
    </h1>
    {p.trailing}
  </header>
);

const StepBar: Component<{
  steps: Accessor<RoutineStep[]>;
  statuses: Accessor<StepStatus[]>;
  currentIdx: Accessor<number>;
  isWarming: Accessor<boolean>;
  isHeaterOff: Accessor<boolean>;
  isWaterCritical: Accessor<boolean>;
  onJump: (idx: number) => void;
}> = (p) => (
  <ol class="step-bar" data-testid="step-bar">
    <For each={p.steps()}>
      {(s, i) => {
        const status = () => p.statuses()[i()] ?? 'pending';
        const isCurrent = () => i() === p.currentIdx();
        const variant = (): 'done' | 'current' | 'future' | 'skipped' => {
          const st = status();
          if (st === 'done') return 'done';
          if (st === 'skipped') return 'skipped';
          if (isCurrent()) return 'current';
          return 'future';
        };
        const clickable = () => i() > p.currentIdx();
        // Tint only the current step while the machine isn't ready —
        // future steps stay neutral; the user can still see what's
        // coming. Priority: heater-off > water-critical > warming.
        const heaterOff = () => isCurrent() && p.isHeaterOff();
        const waterCritical = () =>
          isCurrent() && p.isWaterCritical() && !heaterOff();
        const warming = () =>
          isCurrent() && p.isWarming() && !heaterOff() && !waterCritical();
        return (
          <li
            class="step-bar__item"
            data-variant={variant()}
            data-warming={warming() ? 'true' : undefined}
            data-heater-off={heaterOff() ? 'true' : undefined}
            data-water-critical={waterCritical() ? 'true' : undefined}
            data-testid={`step-bar-item-${i()}`}
          >
            <button
              type="button"
              class="step-bar__button"
              data-testid={`step-bar-button-${i()}`}
              disabled={!clickable()}
              aria-current={isCurrent() ? 'step' : undefined}
              onClick={() => clickable() && p.onJump(i())}
            >
              <span class="step-bar__icon" aria-hidden="true">
                <Switch
                  fallback={
                    variant() === 'done'
                      ? '✓'
                      : variant() === 'skipped'
                        ? '–'
                        : i() + 1
                  }
                >
                  <Match when={heaterOff()}>
                    <PowerIcon size={14} />
                  </Match>
                  <Match when={waterCritical()}>
                    <WaterDropIcon size={14} />
                  </Match>
                  <Match when={warming()}>
                    <ThermometerIcon size={14} />
                  </Match>
                </Switch>
              </span>
              <span class="step-bar__label">{formatStepType(s.type)}</span>
            </button>
          </li>
        );
      }}
    </For>
  </ol>
);

const PrepCard: Component<{
  step: Accessor<RoutineStep>;
  draft: Accessor<ShotDraft | null>;
  patchDraft: (patch: Partial<ShotDraft>) => void;
  status: Accessor<StepStatus>;
  isWarming: Accessor<boolean>;
  isHeaterOff: Accessor<boolean>;
  isWaterCritical: Accessor<boolean>;
  onStart: () => void;
  /** Whether auto-stop is on for this shot (the checkbox state). */
  autoStopOn: Accessor<boolean>;
  /** Toggle auto-stop on/off for this shot. */
  onAutoStop: (on: boolean) => void;
  /** Whether the profile thumbnail draws step boundaries (from prefs). */
  profileChartStepsThumbnail?: Accessor<boolean>;
  /** Live scale-connection state — decides which target the checkbox sits on. */
  scaleConnected: Accessor<boolean>;
  /** Warning when the global default can't apply to the current scale. */
  stopModeWarning: Accessor<string | null>;
  profile: Accessor<ProfileRecord | null>;
  profileLoading: Accessor<boolean>;
  loadProfiles?: () => Promise<ProfileRecord[]>;
  bean: Accessor<Bean | null>;
  beanLoading: Accessor<boolean>;
  /** Beans were edited from the picker — re-resolve the selected one. */
  onBeansChanged: () => void;
  loadBeans?: () => Promise<Bean[]>;
  pitchers: Accessor<Pitcher[]>;
  pitchersLoading: Accessor<boolean>;
  selectedPitcherId: Accessor<string | null>;
  onSelectPitcher: (id: string) => void;
  vessels: Accessor<Vessel[]>;
  vesselsLoading: Accessor<boolean>;
  selectedVesselId: Accessor<string | null>;
  onSelectVessel: (id: string) => void;
  waterReady: Accessor<boolean>;
  waterVolumeMl: Accessor<number | null>;
  waterTempC: Accessor<number | null>;
  waterFlow: Accessor<number | null>;
  waterCapacityMl: Accessor<number | undefined>;
  waterAutoStop: Accessor<boolean>;
  waterUseScale: Accessor<boolean>;
  onToggleWaterSensor: (useScale: boolean) => void;
  onChangeWaterVolume: (v: number) => void;
  onChangeWaterTemp: (v: number) => void;
  onChangeWaterFlow: (v: number) => void;
  showWaterFlow: Accessor<boolean>;
  steamReady: Accessor<boolean>;
  steamDuration: Accessor<number | null>;
  steamFlow: Accessor<number | null>;
  steamTemp: Accessor<number | null>;
  /** Live steam-boiler temperature (machine snapshot) for the "now" readout. */
  currentSteamTemp: Accessor<number | null>;
  showFlowSlider: Accessor<boolean>;
  onChangeSteamDuration: (v: number) => void;
  onChangeSteamFlow: (v: number) => void;
}> = (p) => (
  <section class="prep" data-testid="prep-card">
    <header class="prep__heading">
      <span class="prep__eyebrow">Prep for</span>
      <h2 class="prep__title">{formatStepType(p.step().type)}</h2>
    </header>

    <div class="prep__body">
      <Switch>
        <Match when={p.step().type === 'brew'}>
          <BrewPrep
            draft={p.draft}
            patchDraft={p.patchDraft}
            autoStopOn={p.autoStopOn}
            onAutoStop={p.onAutoStop}
            profileChartStepsThumbnail={p.profileChartStepsThumbnail}
            scaleConnected={p.scaleConnected}
            stopModeWarning={p.stopModeWarning}
            profile={p.profile}
            profileLoading={p.profileLoading}
            loadProfiles={p.loadProfiles}
            bean={p.bean}
            beanLoading={p.beanLoading}
            onBeansChanged={p.onBeansChanged}
            loadBeans={p.loadBeans}
          />
        </Match>
        <Match when={p.step().type === 'steam'}>
          <SteamPrep
            pitchers={p.pitchers}
            loading={p.pitchersLoading}
            selectedId={p.selectedPitcherId}
            onSelect={p.onSelectPitcher}
            ready={p.steamReady}
            duration={p.steamDuration}
            flow={p.steamFlow}
            steamTemp={p.steamTemp}
            currentTemp={p.currentSteamTemp}
            showFlow={p.showFlowSlider}
            onChangeDuration={p.onChangeSteamDuration}
            onChangeFlow={p.onChangeSteamFlow}
          />
        </Match>
        <Match when={p.step().type === 'water'}>
          <WaterPrep
            vessels={p.vessels}
            loading={p.vesselsLoading}
            selectedId={p.selectedVesselId}
            onSelect={p.onSelectVessel}
            ready={p.waterReady}
            volumeMl={p.waterVolumeMl}
            tempC={p.waterTempC}
            flow={p.waterFlow}
            capacityMl={p.waterCapacityMl}
            autoStop={p.waterAutoStop}
            useScale={p.waterUseScale}
            scaleConnected={p.scaleConnected}
            onToggleSensor={p.onToggleWaterSensor}
            showFlow={p.showWaterFlow}
            onChangeVolume={p.onChangeWaterVolume}
            onChangeTemp={p.onChangeWaterTemp}
            onChangeFlow={p.onChangeWaterFlow}
          />
        </Match>
        <Match when={p.step().type === 'flush'}>
          <p class="prep__no-params">No prep needed.</p>
        </Match>
      </Switch>
    </div>

  </section>
);

/**
 * The Start / "…in progress" action — lifted out of the prep card into a bar
 * pinned at the bottom of the brew screen, so it's always visible no matter how
 * tall the prep body gets (and it sits above the soft keypad via --app-height).
 * Shared by every step type; keeps the readiness gating (warming / heater-off /
 * water-critical) and the standard button size.
 */
const PrepActionBar: Component<{
  step: Accessor<RoutineStep>;
  status: Accessor<StepStatus>;
  isWarming: Accessor<boolean>;
  isHeaterOff: Accessor<boolean>;
  isWaterCritical: Accessor<boolean>;
  /** Steam-step only: the steam boiler is not yet within ±10% of the target.
   *  Lowest-priority gate (after heater/water/warming); fails open when the
   *  live temp is unknown. */
  isSteamNotReady: Accessor<boolean>;
  /** Steam-step only: steam is in Off mode — instead of a locked Start, offer
   *  an inline "Turn on steam" that enables it (and starts heating). */
  isSteamOff: Accessor<boolean>;
  onStart: () => void;
  /** Flip steam to On (the inline "Turn on steam" action). */
  onTurnOnSteam: () => void;
}> = (p) => (
  <footer class="prep__actionbar" data-testid="prep-action-bar">
    <Show
      when={p.status() === 'pending'}
      fallback={
        <p
          class="prep__running"
          data-testid="prep-card-running"
          aria-live="polite"
        >
          {formatStepType(p.step().type)} in progress…
        </p>
      }
    >
      <Show
        when={p.isSteamOff()}
        fallback={
          <button
            type="button"
            class="btn btn--primary prep__start"
            data-testid="prep-card-start"
            data-heater-off={p.isHeaterOff() ? 'true' : undefined}
            data-water-critical={
              p.isWaterCritical() && !p.isHeaterOff() ? 'true' : undefined
            }
            data-warming={
              p.isWarming() && !p.isHeaterOff() && !p.isWaterCritical()
                ? 'true'
                : undefined
            }
            data-steam-not-ready={
              p.isSteamNotReady() &&
              !p.isWarming() &&
              !p.isHeaterOff() &&
              !p.isWaterCritical()
                ? 'true'
                : undefined
            }
            disabled={
              p.isWarming() ||
              p.isHeaterOff() ||
              p.isWaterCritical() ||
              p.isSteamNotReady()
            }
            aria-disabled={
              p.isWarming() ||
              p.isHeaterOff() ||
              p.isWaterCritical() ||
              p.isSteamNotReady()
            }
            onClick={p.onStart}
          >
            <Switch
              fallback={<>Start {formatStepType(p.step().type).toLowerCase()}</>}
            >
              <Match when={p.isHeaterOff()}>
                <PowerIcon size={18} />
                Heater off
              </Match>
              <Match when={p.isWaterCritical()}>
                <WaterDropIcon size={18} />
                Refill water
              </Match>
              <Match when={p.isWarming()}>
                <ThermometerIcon size={18} />
                Warming up…
              </Match>
              <Match when={p.isSteamNotReady()}>
                <SteamIcon size={18} />
                Heating steam…
              </Match>
            </Switch>
          </button>
        }
      >
        {/* Off: not a locked Start — an action that turns steam on (mode → On)
            and starts it heating; the button then becomes "Heating steam…". */}
        <button
          type="button"
          class="btn btn--primary prep__start"
          data-testid="prep-card-start"
          data-steam-off="true"
          onClick={p.onTurnOnSteam}
        >
          <SteamIcon size={18} />
          Turn on steam
        </button>
      </Show>
    </Show>
  </footer>
);

const BrewPrep: Component<{
  draft: Accessor<ShotDraft | null>;
  patchDraft: (patch: Partial<ShotDraft>) => void;
  autoStopOn: Accessor<boolean>;
  onAutoStop: (on: boolean) => void;
  profileChartStepsThumbnail?: Accessor<boolean>;
  scaleConnected: Accessor<boolean>;
  stopModeWarning: Accessor<string | null>;
  /** Resolved profile for the draft's profileId (fetched by the screen so
   *  it can also build the gateway push). Null = unresolved / missing. */
  profile: Accessor<ProfileRecord | null>;
  profileLoading: Accessor<boolean>;
  loadProfiles?: () => Promise<ProfileRecord[]>;
  bean: Accessor<Bean | null>;
  beanLoading: Accessor<boolean>;
  /** Beans were edited from the picker — re-resolve the selected one. */
  onBeansChanged: () => void;
  loadBeans?: () => Promise<Bean[]>;
}> = (p) => {
  const profile = (): ProfileRecord | null => p.profile();
  const curve = createMemo(() => buildProfileCurve(profile()?.profile.steps));
  const hasProfileId = (): boolean => !!p.draft()?.profileId;
  const profileTitle = (): string =>
    (profile()?.profile.title ?? '').trim() || '(untitled)';
  const profileAuthor = (): string =>
    (profile()?.profile.author ?? '').trim();
  const tankTemp = () => profile()?.profile.tank_temperature;

  const [profileDialogOpen, setProfileDialogOpen] = createSignal(false);
  const handleProfileSelect = (id: string) => {
    setProfileDialogOpen(false);
    p.patchDraft({ profileId: id });
  };

  const hasBeanId = (): boolean => !!p.draft()?.beanId;
  const [beanDialogOpen, setBeanDialogOpen] = createSignal(false);
  const handleBeanSelect = (id: string) => {
    setBeanDialogOpen(false);
    p.patchDraft({ beanId: id });
  };

  // The machine auto-stops on exactly one target — yield (with a scale) or
  // volume (without). The standalone Auto-stop line names that target.
  const enforced = () =>
    p.scaleConnected()
      ? { name: 'yield', value: p.draft()?.targetYieldGrams, unit: 'g' }
      : { name: 'volume', value: p.draft()?.targetVolumeMl, unit: 'mL' };
  // Auto-stop needs a positive value on the enforced target; blank — or 0,
  // the "no limit" idiom the gateway ignores — means there's nothing to stop
  // at, so the control is disabled.
  const canStop = (): boolean => {
    const v = enforced().value;
    return v != null && v > 0;
  };

  return (
    // 2-column grid: the two co-equal choices (Bean over Profile) on the left,
    // the numbers (Dose/Grind, Targets, Auto-stop) on the right. Reads as
    // columns and as rows. Start lives in the pinned action bar, not here. The
    // picker dialogs render via Portal, so they aren't grid items.
    <div class="brew-prep">
      {/* Left column: Bean over Profile — the two co-equal choices. */}
      <div class="brew-prep__col">
        <label class="prep__stat prep__bean" data-testid="prep-card-bean">
          <span class="prep__stat-label">Bean</span>
          <button
            type="button"
            class="prep__bean-button"
            data-testid="prep-card-bean-change"
            onClick={() => setBeanDialogOpen(true)}
          >
            <span class="prep__bean-stack">
              <Show
                when={hasBeanId()}
                fallback={
                  <span
                    class="prep__bean-empty"
                    data-testid="prep-card-bean-empty"
                  >
                    Choose a bean
                  </span>
                }
              >
                <Show
                  when={p.bean()}
                  fallback={
                    <span
                      class="prep__bean-empty"
                      data-testid="prep-card-bean-missing"
                    >
                      {p.beanLoading()
                        ? 'Loading…'
                        : `(missing bean — ${p.draft()?.beanId})`}
                    </span>
                  }
                >
                  {/* Name over a muted roaster byline — same shape as the
                      shot-card bean field. */}
                  <span class="prep__bean-name" data-testid="prep-card-bean-name">
                    {p.bean()!.name}
                    <Show when={p.bean()!.decaf}>
                      <span class="bean-tree__badge">decaf</span>
                    </Show>
                    <Show when={p.bean()!.archived}>
                      <span class="bean-tree__badge bean-tree__badge--muted">
                        archived
                      </span>
                    </Show>
                  </span>
                  <span class="prep__bean-roaster">{p.bean()!.roaster}</span>
                </Show>
              </Show>
            </span>
            <span class="prep__bean-chevron" aria-hidden="true">
              ›
            </span>
          </button>
        </label>
        {/* Profile — the recipe's headline; Change swaps it for this shot. */}
        <section class="prep__profile" data-testid="prep-card-profile">
          <div class="prep__profile-toprow">
            <span class="prep__profile-label">Profile</span>
            <button
              type="button"
              class="btn prep__profile-change"
              data-testid="prep-card-profile-change"
              onClick={() => setProfileDialogOpen(true)}
            >
              {hasProfileId() ? 'Change' : 'Choose'}
            </button>
          </div>
          <Show
            when={hasProfileId()}
            fallback={
              <span
                class="prep__profile-value prep__profile-value--muted"
                data-testid="prep-card-profile-empty"
              >
                No profile selected — tap Choose to pick one for this shot.
              </span>
            }
          >
            <Show
              when={profile()}
              fallback={
                <span
                  class="prep__profile-value prep__profile-value--muted"
                  data-testid="prep-card-profile-missing"
                >
                  {p.profileLoading()
                    ? 'Loading…'
                    : `(missing profile — ${p.draft()?.profileId})`}
                </span>
              }
            >
              <div class="prep__profile-header">
                <span
                  class="prep__profile-value"
                  data-testid="prep-card-profile-title"
                >
                  {profileTitle()}
                </span>
                <Show when={profile()!.isDefault}>
                  <span
                    class="profile-row__badge profile-row__badge--default"
                    data-testid="prep-card-profile-default-badge"
                  >
                    default
                  </span>
                </Show>
              </div>
              <div
                class="prep__profile-meta"
                data-testid="prep-card-profile-meta"
              >
                <Show when={profileAuthor()}>
                  <span class="prep__profile-author">by {profileAuthor()}</span>
                </Show>
                <Show
                  when={
                    typeof tankTemp() === 'number' && (tankTemp() as number) > 0
                  }
                >
                  <span class="profile-row__chip">
                    Tank {(tankTemp() as number).toFixed(1)} °C
                  </span>
                </Show>
              </div>
              <Show when={!curve().empty}>
                <div
                  class="prep__profile-chart"
                  data-testid="prep-card-profile-chart-wrap"
                >
                  <ProfileCurveChart
                    curve={curve()}
                    width={320}
                    height={96}
                    compact={true}
                    showSteps={p.profileChartStepsThumbnail?.() ?? false}
                    testId="prep-card-profile-chart"
                  />
                </div>
              </Show>
            </Show>
          </Show>
        </section>

        <PickerDialog
          open={profileDialogOpen()}
          onClose={() => setProfileDialogOpen(false)}
          title="Choose a profile"
          testId="prep-card-profile-dialog"
          maxWidthPx={1100}
          headless
        >
          <ProfilePicker
            purpose="shot"
            rememberFilters
            selectedId={p.draft()?.profileId}
            onSelect={handleProfileSelect}
            onCancel={() => setProfileDialogOpen(false)}
            loadProfiles={p.loadProfiles}
          />
        </PickerDialog>

        <BeanPickerDialog
          open={beanDialogOpen}
          onClose={() => setBeanDialogOpen(false)}
          description="Sets the coffee recorded for this shot."
          testId="prep-card-bean-dialog"
          selectedId={() => p.draft()?.beanId}
          onSelect={handleBeanSelect}
          onBeansChanged={p.onBeansChanged}
          loadBeans={p.loadBeans}
        />

      </div>

      {/* Right column: the numbers — Dose·Grind over Targets, then the
          standalone Auto-stop line naming the enforced target. */}
      <div class="prep__stats">
        <div class="prep__numpair">
          <label class="prep__stat" data-testid="prep-card-dose">
            <span class="prep__stat-label">Dose</span>
            <span class="prep__stat-edit">
              <DebouncedNumberField
                value={p.draft()?.doseGrams}
                onCommit={(v) => p.patchDraft({ doseGrams: v })}
                placeholder="—"
                min={0}
                step={1}
                decimal
                steppers
                unit="g"
                recentsKey="dose"
                ariaLabel="Dose (grams)"
                testId="prep-card-dose-input"
                class="prep__stat-input"
              />
            </span>
          </label>
          <label class="prep__stat" data-testid="prep-card-grinder">
            <span class="prep__stat-label">Grinder setting</span>
            <span class="prep__stat-edit">
              <DebouncedNumberField
                value={p.draft()?.grinderSetting}
                onCommit={(v) => p.patchDraft({ grinderSetting: v })}
                placeholder="—"
                step={1}
                decimal
                steppers
                recentsKey="grinder"
                ariaLabel="Grinder setting"
                testId="prep-card-grinder-input"
                class="prep__stat-input"
              />
            </span>
          </label>
        </div>

        {/* Both targets always editable (auto-stop target + manual-stop
            reference); Auto-stop itself is the standalone line below. */}
        <div class="prep__targets" data-testid="prep-card-targets">
          <label class="prep__stat" data-testid="prep-card-target-yield">
            <span class="prep__stat-label">Target yield</span>
            <span class="prep__stat-edit">
              <DebouncedNumberField
                value={p.draft()?.targetYieldGrams}
                onCommit={(v) => p.patchDraft({ targetYieldGrams: v })}
                placeholder="—"
                min={0}
                step={1}
                decimal
                steppers
                unit="g"
                recentsKey="yield"
                ariaLabel="Target yield (grams)"
                testId="prep-card-target-yield-input"
                class="prep__stat-input"
              />
            </span>
          </label>
          <label class="prep__stat" data-testid="prep-card-target-volume">
            <span class="prep__stat-label">Target volume</span>
            <span class="prep__stat-edit">
              <DebouncedNumberField
                value={p.draft()?.targetVolumeMl}
                onCommit={(v) => p.patchDraft({ targetVolumeMl: v })}
                placeholder="—"
                min={0}
                step={1}
                steppers
                unit="mL"
                recentsKey="volume"
                ariaLabel="Target volume (millilitres)"
                testId="prep-card-target-volume-input"
                class="prep__stat-input"
              />
            </span>
          </label>
        </div>

        <label
          class="prep__autostop"
          classList={{ 'prep__autostop--disabled': !canStop() }}
          data-testid="prep-card-autostop"
        >
          <input
            type="checkbox"
            class="prep__autostop-input"
            checked={p.autoStopOn() && canStop()}
            disabled={!canStop()}
            onChange={(e) => p.onAutoStop(e.currentTarget.checked)}
            data-testid="autostop-check"
          />
          <span class="prep__autostop-track" aria-hidden="true" />
          <span>
            <Show
              when={canStop()}
              fallback={
                <>
                  Auto-stop <span class="prep__autostop-hint">· set a target</span>
                </>
              }
            >
              Auto-stop at {enforced().name}
              {` (${enforced().value} ${enforced().unit})`}
            </Show>
          </span>
        </label>

        <Show when={p.stopModeWarning()}>
          <p
            class="prep__autostop-warning"
            role="status"
            data-testid="autostop-warning"
          >
            {p.stopModeWarning()}
          </p>
        </Show>
      </div>
    </div>
  );
};

/**
 * Water-step prep. Same shell as steam: preset cards on top, an editable
 * targets block under a divider, quiet read-only facts beside them. Volume
 * takes Duration's slot.
 *
 * Two deliberate differences from steam. Temperature is editable (nothing owns
 * hot-water temp the way the steam controller owns the boiler's). And there is
 * no readiness gate or live "now" temperature: the DE1 blends tank and
 * steam-boiler water on demand rather than pre-heating, so `mixTemperature` at
 * idle predicts nothing about what the tap will deliver — a "now" line there
 * would be confidently wrong.
 *
 * The stop line is a control, not a caption, and only when there's a scale to
 * switch away from. Its label states the outcome of its current position,
 * because a toggle whose "off" still does something has to say what.
 */
const WaterPrep: Component<{
  vessels: Accessor<Vessel[]>;
  loading: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  onSelect: (id: string) => void;
  ready: Accessor<boolean>;
  volumeMl: Accessor<number | null>;
  tempC: Accessor<number | null>;
  flow: Accessor<number | null>;
  capacityMl: Accessor<number | undefined>;
  autoStop: Accessor<boolean>;
  useScale: Accessor<boolean>;
  scaleConnected: Accessor<boolean>;
  onToggleSensor: (useScale: boolean) => void;
  showFlow: Accessor<boolean>;
  onChangeVolume: (v: number) => void;
  onChangeTemp: (v: number) => void;
  onChangeFlow: (v: number) => void;
}> = (p) => {
  const flowReadout = (): string => {
    const f = p.flow();
    return f == null ? '—' : `${f.toFixed(1)} mL/s`;
  };
  const etaReadout = (): string => {
    const eta = waterEtaSec(p.volumeMl() ?? undefined, p.flow() ?? undefined);
    return eta === undefined ? '—' : `~${Math.round(eta)} s`;
  };
  /** Counting is the only reading available without a scale, so the switch
   *  disappears rather than offering a choice that isn't there. */
  const canChooseSensor = (): boolean => p.autoStop() && p.scaleConnected();
  const onScale = (): boolean => p.useScale() && p.scaleConnected();
  const amount = (): string => (p.volumeMl() ?? 0).toFixed(0);

  return (
    <div class="water-prep" data-testid="water-prep">
      <span class="prep__field-label">Vessel</span>
      <Show
        when={!p.loading()}
        fallback={<p class="prep__no-params">loading vessels…</p>}
      >
        <Show
          when={p.vessels().length > 0}
          fallback={
            <p class="prep__no-params" data-testid="water-prep-empty">
              No vessels yet — add one in Library → Hot Water.
            </p>
          }
        >
          <div class="steam-pitchers" role="group" aria-label="Vessel">
            <For each={p.vessels()}>
              {(v) => (
                <button
                  type="button"
                  class="steam-pitcher"
                  data-testid={`vessel-${v.id}`}
                  data-selected={p.selectedId() === v.id ? 'true' : undefined}
                  aria-pressed={p.selectedId() === v.id}
                  onClick={() => p.onSelect(v.id)}
                >
                  <span class="steam-pitcher__name">{v.name}</span>
                  <span class="steam-pitcher__cap">{v.capacityMl} mL</span>
                  <span class="steam-pitcher__params">
                    {v.flow.toFixed(1)} mL/s
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>

      <Show when={p.ready()}>
        <div class="steam-params" data-testid="water-params">
          <span class="steam-params__head">Hot water targets</span>
          <div class="steam-params__row">
            <div class="steam-params__cards">
              <label class="prep__stat">
                <span class="prep__stat-label">Volume</span>
                <span class="prep__stat-edit">
                  <DebouncedNumberField
                    value={p.volumeMl() ?? undefined}
                    onCommit={(v) => v !== undefined && p.onChangeVolume(v)}
                    min={10}
                    max={p.capacityMl() ?? VESSEL_CAPACITY_MAX_ML}
                    step={10}
                    steppers
                    unit="mL"
                    recentsKey="waterVolume"
                    debounceMs={0}
                    ariaLabel="Hot water volume (millilitres)"
                    testId="water-param-volume"
                    class="prep__stat-input"
                  />
                </span>
              </label>
              <label class="prep__stat">
                <span class="prep__stat-label">Temp</span>
                <span class="prep__stat-edit">
                  <DebouncedNumberField
                    value={p.tempC() ?? undefined}
                    onCommit={(v) => v !== undefined && p.onChangeTemp(v)}
                    min={HOT_WATER_TEMP_MIN_C}
                    max={HOT_WATER_TEMP_MAX_C}
                    step={1}
                    steppers
                    unit="°C"
                    recentsKey="waterTemp"
                    debounceMs={0}
                    ariaLabel="Hot water temperature (Celsius)"
                    testId="water-param-temp"
                    class="prep__stat-input"
                  />
                </span>
              </label>
              <Show when={p.showFlow()}>
                <label class="prep__stat">
                  <span class="prep__stat-label">Flow</span>
                  <span class="prep__stat-edit">
                    <DebouncedNumberField
                      value={p.flow() ?? undefined}
                      onCommit={(v) => v !== undefined && p.onChangeFlow(v)}
                      min={VESSEL_FLOW_MIN}
                      max={VESSEL_FLOW_MAX}
                      step={0.5}
                      decimal
                      steppers
                      unit="mL/s"
                      recentsKey="waterFlow"
                      debounceMs={0}
                      ariaLabel="Hot water flow (mL/s)"
                      testId="water-param-flow"
                      class="prep__stat-input"
                    />
                  </span>
                </label>
              </Show>
            </div>
            <dl class="steam-facts-ro" data-testid="water-facts">
              <Show when={!p.showFlow()}>
                <div class="rstat">
                  <dt class="rstat__label">Flow</dt>
                  <dd class="rstat__value">{flowReadout()}</dd>
                </div>
              </Show>
              <div class="rstat">
                <dt class="rstat__label">Takes</dt>
                <dd class="rstat__value" data-testid="water-eta">
                  {etaReadout()}
                </dd>
              </div>
            </dl>
          </div>

          {/* Which reading ends the pour. A switch only where there is a
              choice; otherwise a line stating what will happen. */}
          <Show
            when={canChooseSensor()}
            fallback={
              <p class="water-stopline" data-testid="water-stopline">
                <Show
                  when={p.autoStop()}
                  fallback={<>No auto-stop — you stop it yourself.</>}
                >
                  <WaterDropIcon size={14} /> Counts the water to {amount()} mL
                </Show>
              </p>
            }
          >
            <label class="prep__autostop" data-testid="water-sensor-switch">
              <input
                type="checkbox"
                class="prep__autostop-input"
                checked={onScale()}
                onChange={(e) => p.onToggleSensor(e.currentTarget.checked)}
                data-testid="water-sensor-check"
              />
              <span class="prep__autostop-track" aria-hidden="true" />
              <span>
                <Show
                  when={onScale()}
                  fallback={<>Count the water to {amount()} mL</>}
                >
                  Stop on the scale at {amount()} g
                </Show>
              </span>
            </label>
          </Show>
        </div>
      </Show>
    </div>
  );
};

/**
 * Steam-step prep: the pitcher cards are the hero — tapping one loads its
 * params. Duration (and Flow, when the steam-flow pref is on) are editable
 * numeric cards, consistent with brew prep's fields; editing one detaches from
 * the pitcher (values become custom). Steam temperature — and flow when its
 * card is hidden — stay a quiet read-only readout: the machine values the
 * pitcher set, edited in Library → Steam, not here.
 */
const SteamPrep: Component<{
  pitchers: Accessor<Pitcher[]>;
  loading: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  onSelect: (id: string) => void;
  ready: Accessor<boolean>;
  duration: Accessor<number | null>;
  flow: Accessor<number | null>;
  steamTemp: Accessor<number | null>;
  /** Live steam-boiler temperature (machine snapshot). Shown as a "now" line
   *  under the target so the read-only target reads as a target, not a live
   *  value. ≤0 means "no reading" (off / no data) — the line is hidden. */
  currentTemp: Accessor<number | null>;
  showFlow: Accessor<boolean>;
  onChangeDuration: (v: number) => void;
  onChangeFlow: (v: number) => void;
}> = (p) => {
  const tempReadout = (): string => {
    const t = p.steamTemp();
    return t == null ? '—' : `${Math.round(t)} °C`;
  };
  const flowReadout = (): string => {
    const f = p.flow();
    return f == null ? '—' : `${f.toFixed(1)} mL/s`;
  };
  // Live boiler temp, or null when there's no usable reading (off / no data).
  const liveTemp = (): number | null => {
    const c = p.currentTemp();
    return c == null || c <= 0 ? null : c;
  };
  // "At target" — at or above the target, within a 10% band below it.
  // One-sided: steam can't actively cool, so a hotter boiler still reads ready.
  const tempReady = (): boolean => {
    const t = p.steamTemp();
    const c = liveTemp();
    return t != null && c != null && c >= t - t * 0.1;
  };
  const nowReadout = (): string | null => {
    const c = liveTemp();
    return c == null ? null : `now ${Math.round(c)}°C`;
  };
  return (
    <div class="steam-prep" data-testid="steam-prep">
      <span class="prep__field-label">Pitcher</span>
      <Show
        when={!p.loading()}
        fallback={<p class="prep__no-params">loading pitchers…</p>}
      >
        <Show
          when={p.pitchers().length > 0}
          fallback={
            <p class="prep__no-params" data-testid="steam-prep-empty">
              No pitchers yet — add one in Library → Steam.
            </p>
          }
        >
          <div class="steam-pitchers" role="group" aria-label="Pitcher">
            <For each={p.pitchers()}>
              {(pt) => (
                <button
                  type="button"
                  class="steam-pitcher"
                  data-testid={`pitcher-${pt.id}`}
                  data-selected={p.selectedId() === pt.id ? 'true' : undefined}
                  aria-pressed={p.selectedId() === pt.id}
                  onClick={() => p.onSelect(pt.id)}
                >
                  <span class="steam-pitcher__name">{pt.name}</span>
                  <span class="steam-pitcher__cap">{pt.capacityMl} mL</span>
                  <span class="steam-pitcher__params">
                    {Math.round(pt.steamTempC)}°C · {pt.steamFlow.toFixed(1)} mL/s
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>

      {/* "Steam targets" — the setpoints for this steam, under a divider. The
          editable cards (seeded from the pitcher / machine) sit beside a quiet
          read-only readout; the heading marks the whole block as targets, so
          the steam-temp value reads as a target with a live "now" line — not a
          live reading. */}
      <Show when={p.ready()}>
        <div class="steam-params" data-testid="steam-params">
          <span class="steam-params__head">Steam targets</span>
          <div class="steam-params__row">
          <div class="steam-params__cards">
            <label class="prep__stat">
              <span class="prep__stat-label">Duration</span>
              <span class="prep__stat-edit">
                <DebouncedNumberField
                  value={p.duration() ?? undefined}
                  onCommit={(v) => v !== undefined && p.onChangeDuration(v)}
                  min={5}
                  max={120}
                  step={5}
                  steppers
                  unit="s"
                  recentsKey="steamDuration"
                  debounceMs={0}
                  ariaLabel="Steam duration (seconds)"
                  testId="steam-param-duration"
                  class="prep__stat-input"
                />
              </span>
            </label>
            <Show when={p.showFlow()}>
              <label class="prep__stat">
                <span class="prep__stat-label">Flow</span>
                <span class="prep__stat-edit">
                  <DebouncedNumberField
                    value={p.flow() ?? undefined}
                    onCommit={(v) => v !== undefined && p.onChangeFlow(v)}
                    min={0.4}
                    max={2}
                    step={0.1}
                    decimal
                    steppers
                    unit="mL/s"
                    recentsKey="steamFlow"
                    debounceMs={0}
                    ariaLabel="Steam flow (mL/s)"
                    testId="steam-param-flow"
                    class="prep__stat-input"
                  />
                </span>
              </label>
            </Show>
          </div>
          <dl class="steam-facts-ro" data-testid="steam-machine">
            <Show when={!p.showFlow()}>
              <div class="rstat">
                <dt class="rstat__label">Flow</dt>
                <dd class="rstat__value">{flowReadout()}</dd>
              </div>
            </Show>
            <div class="rstat rstat--paired">
              <dt class="rstat__label">Steam temp</dt>
              <dd class="rstat__value">
                {tempReadout()}
                <Show when={nowReadout()}>
                  <span
                    class="rstat__now"
                    classList={{
                      'rstat__now--ready': tempReady(),
                      'rstat__now--warm': !tempReady(),
                    }}
                    data-testid="steam-temp-now"
                  >
                    {nowReadout()}
                    {tempReady() ? ' ✓' : ''}
                  </span>
                </Show>
              </dd>
            </div>
          </dl>
          </div>
        </div>
      </Show>
    </div>
  );
};

/**
 * Post-brew result — the shared {@link ShotReview} in its always-editable
 * "live" mode, wired to the optimistic→gateway hand-off and debounced
 * auto-save. The step bar is hidden at this stage (handled by the parent)
 * to give the chart room.
 */
const PostBrewView: Component<{
  /** Reports autosave status up so the BrewHeader (the screen's top bar) can
   *  show it — the flow actions (Brew again / Done) live in the brew-screen
   *  action bar, not here. */
  onSaveState?: (s: 'idle' | 'saving' | 'saved' | 'error') => void;
  fetchLatestShot?: () => Promise<GatewayShotSummary>;
  fetchShot?: (id: string) => Promise<GatewayShotRecord>;
  optimisticShot?: Accessor<GatewayShotRecord | null>;
  updateShot?: (id: string, patch: ShotPatch) => Promise<void>;
  saveDebounceMs?: number;
  traceVisibility?: Accessor<TraceVisibility>;
  fetchDrinkers?: () => Promise<string[]>;
  /** Resolve a bean by id (name + roaster) after a re-pick. */
  loadBean?: (id: string) => Promise<Bean | null>;
  /** Bean list for the picker. */
  loadBeans?: () => Promise<Bean[]>;
}> = (p) => {
  const [drinkers] = createResource<string[]>(() =>
    (p.fetchDrinkers ?? api.recentDrinkers)(),
  );
  // Fetch the persisted espresso shot. Both fetchers resolve to null on
  // failure so a gateway hiccup degrades to the optimistic record (or an
  // empty state) rather than throwing.
  const [summary, { refetch: refetchSummary }] =
    createResource<GatewayShotSummary | null>(() =>
      (p.fetchLatestShot ?? api.shotsLatest)().catch(() => null),
    );
  const [full] = createResource<GatewayShotRecord | null, string>(
    () => summary()?.id,
    (id) => (p.fetchShot ?? api.shotById)(id).catch(() => null),
  );

  // Prefer the optimistic in-memory record until the gateway summary
  // catches up (timestamp ≥ optimistic). Same hand-off as LastShotCard.
  const usingOptimistic = (): boolean => {
    const opt = p.optimisticShot?.();
    if (!opt) return false;
    const s = summary();
    if (!s) return true;
    return !gatewayCaughtUp(s, opt.timestamp);
  };

  // The gateway persists the shot asynchronously on shot-end, so the
  // mount-time /shots/latest can return the *previous* record. While the
  // optimistic stand-in is still on screen, poll until the gateway catches
  // up — this lands the real shot id (the annotation save target) and the
  // real record for the chart. Bounded so a permanently-stale gateway can't
  // spin forever.
  const SUMMARY_POLL_MS = 600;
  const SUMMARY_POLL_MAX = 16; // ~9.6 s — gateway persistence can lag on real hw
  let summaryPolls = 0;
  createEffect(() => {
    if (!usingOptimistic() || summaryPolls >= SUMMARY_POLL_MAX) return;
    const t = setTimeout(() => {
      summaryPolls++;
      log.debug(
        'shot',
        `handoff poll ${summaryPolls}/${SUMMARY_POLL_MAX}: gateway not caught up, refetching /shots/latest`,
      );
      void refetchSummary();
    }, SUMMARY_POLL_MS);
    onCleanup(() => clearTimeout(t));
  });
  // Log the hand-off outcome (the optimistic→gateway flip is the chronic
  // failure point): info on catch-up, warn if the bounded poll gives up.
  let wasOptimistic = false;
  createEffect(() => {
    const opt = usingOptimistic();
    if (wasOptimistic && !opt) {
      log.info('shot', `handoff: gateway caught up after ${summaryPolls} poll(s) (id=${summary()?.id})`);
    } else if (opt && summaryPolls >= SUMMARY_POLL_MAX) {
      log.warn('shot', `handoff: gave up after ${summaryPolls} polls — staying on optimistic record`);
    }
    wasOptimistic = opt;
  });
  const displayedSummary = (): GatewayShotSummary | null =>
    usingOptimistic() ? p.optimisticShot!() : (summary() ?? null);
  const displayedFull = (): GatewayShotRecord | null =>
    usingOptimistic() ? p.optimisticShot!() : (full() ?? null);

  const stats = createMemo(() =>
    deriveShotStats(displayedSummary(), displayedFull()),
  );

  // ── Post-shot annotation capture (rating · notes · corrected dose) ──
  const [enjoyment, setEnjoyment] = createSignal<number | null>(null);
  const [notes, setNotes] = createSignal('');
  const [actualDose, setActualDose] = createSignal<number | undefined>();
  const [actualYield, setActualYield] = createSignal<number | undefined>();
  const [drinker, setDrinker] = createSignal('');
  // Bean + grind (workflow context) — editable here too, mirroring the
  // history-detail layout. Seeded from the shot's prep context.
  const [beanId, setBeanId] = createSignal<string | undefined>();
  const [coffeeName, setCoffeeName] = createSignal<string | undefined>();
  const [coffeeRoaster, setCoffeeRoaster] = createSignal<string | undefined>();
  const [grind, setGrind] = createSignal<number | undefined>();
  const [beanPickerOpen, setBeanPickerOpen] = createSignal(false);
  const [saveState, setSaveState] = createSignal<
    'idle' | 'saving' | 'saved' | 'error'
  >('idle');
  // Mirror save status up to the parent (shown in the BrewHeader).
  createEffect(() => p.onSaveState?.(saveState()));

  // Seed the editable fields once, from whichever record paints first. A
  // just-finished shot carries no annotations, so this mostly just defaults
  // the dose to the derived actual-or-target value.
  let seeded = false;
  createEffect(() => {
    const s = displayedSummary();
    if (!s || seeded) return;
    seeded = true;
    const a = s.annotations;
    setEnjoyment(typeof a?.enjoyment === 'number' ? a.enjoyment : null);
    setNotes(a?.espressoNotes ?? '');
    setActualDose(untrack(() => stats().doseG ?? undefined));
    setActualYield(typeof a?.actualYield === 'number' ? a.actualYield : undefined);
    const ctx = s.workflow?.context;
    setDrinker(ctx?.drinkerName ?? '');
    setCoffeeName(ctx?.coffeeName);
    setCoffeeRoaster(ctx?.coffeeRoaster);
    setBeanId(
      typeof ctx?.extras?.['beanId'] === 'string'
        ? (ctx.extras['beanId'] as string)
        : undefined,
    );
    // grinderSetting is typed number but the gateway stores it as a string,
    // so coerce defensively (mirrors ShotHistoryDetail's `num`).
    const g: unknown = ctx?.grinderSetting;
    setGrind(
      typeof g === 'number'
        ? g
        : typeof g === 'string' && g.trim() !== '' && !Number.isNaN(Number(g))
          ? Number(g)
          : undefined,
    );
  });

  // Re-pick a bean → resolve its name/roaster, then autosave the trio.
  const handleBeanSelect = async (id: string): Promise<void> => {
    setBeanPickerOpen(false);
    setBeanId(id);
    beanTouched = true;
    const b = await (p.loadBean ?? ((x) => api.beanById(x).catch(() => null)))(
      id,
    );
    if (b) {
      setCoffeeName(b.name);
      setCoffeeRoaster(b.roaster);
    }
    scheduleSave();
  };

  const handleBeanRenamed = (b: Bean): void => {
    beanTouched = true;
    setCoffeeName(b.name);
    setCoffeeRoaster(b.roaster);
    scheduleSave();
  };

  // Persist target: the *real* gateway id, and only once the gateway record
  // is the one on screen. While the optimistic record shows, summary() may
  // still point at the PREVIOUS shot — saving then would annotate the wrong
  // record, so edits are held until the hand-off lands.
  const saveTargetId = (): string | null =>
    usingOptimistic() ? null : summary()?.id ?? null;

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  // The dose field is *seeded* from the derived dose (actual ?? target), so
  // only persist it once the user has actually edited it — otherwise a
  // rating-only save would write the target back as the measured actual.
  let doseTouched = false;
  let yieldTouched = false;
  let beanTouched = false;
  let grindTouched = false;

  const doSave = async (): Promise<void> => {
    if (!pending) return;
    const id = saveTargetId();
    if (!id) return; // no target yet; stays pending, flushed on hand-off
    pending = false;
    const patch = untrack<ShotPatch>(() => {
      const ann: ShotAnnotationsPatch = { espressoNotes: notes().trim() };
      const e = enjoyment();
      if (e != null) ann.enjoyment = e;
      const d = actualDose();
      if (doseTouched && d != null) ann.actualDoseWeight = d;
      const y = actualYield();
      if (yieldTouched && y != null) ann.actualYield = y;
      const out: ShotPatch = { annotations: ann };
      // workflow.context — drinker + the bean trio + grind, only what changed
      // (gateway deep-merges, preserving the rest). Coffee trio written together.
      const ctx: WorkflowContextUpdate = {};
      const dn = drinker().trim();
      if (dn) ctx.drinkerName = dn; // never clear
      if (beanTouched) {
        ctx.coffeeName = coffeeName() ?? null;
        ctx.coffeeRoaster = coffeeRoaster() ?? null;
        ctx.extras = beanId() ? { beanId: beanId() } : null;
      }
      if (grindTouched) {
        ctx.grinderSetting = grind() != null ? String(grind()) : null;
      }
      if (Object.keys(ctx).length > 0) out.workflow = { context: ctx };
      return out;
    });
    setSaveState('saving');
    try {
      await (p.updateShot ?? api.updateShot)(id, patch);
      setSaveState('saved');
    } catch {
      pending = true; // let a later edit retry
      setSaveState('error');
    }
  };

  const scheduleSave = (): void => {
    pending = true;
    setSaveState('saving');
    clearTimeout(saveTimer);
    const delay = p.saveDebounceMs ?? 700;
    if (delay <= 0) {
      void doSave();
      return;
    }
    saveTimer = setTimeout(() => void doSave(), delay);
  };

  // Flush held edits the instant a real persist target appears (the
  // optimistic→gateway hand-off).
  createEffect(() => {
    if (saveTargetId() && pending) void doSave();
  });
  onCleanup(() => clearTimeout(saveTimer));

  return (
    <>
    <ShotReview
      summary={displayedSummary}
      full={displayedFull}
      loading={() => summary.loading}
      editable={() => true}
      defaultVisibility={p.traceVisibility}
      leadingLeft={
        <BeanCard
          editing={() => true}
          coffeeName={coffeeName}
          coffeeRoaster={coffeeRoaster}
          onPick={() => setBeanPickerOpen(true)}
          testIdPrefix="post-brew"
        />
      }
      doseAdjacent={
        <GrindCard
          editing={() => true}
          grind={grind}
          onGrind={(v) => {
            setGrind(v);
            grindTouched = true;
            scheduleSave();
          }}
          testIdPrefix="post-brew"
          debounceMs={p.saveDebounceMs}
        />
      }
      enjoyment={enjoyment}
      onEnjoyment={(v) => {
        setEnjoyment(v);
        scheduleSave();
      }}
      notes={notes}
      onNotes={(v) => {
        setNotes(v);
        scheduleSave();
      }}
      actualDose={actualDose}
      onActualDose={(v) => {
        setActualDose(v);
        doseTouched = true;
        scheduleSave();
      }}
      actualYield={actualYield}
      onActualYield={(v) => {
        setActualYield(v);
        yieldTouched = true;
        scheduleSave();
      }}
      drinker={drinker}
      onDrinker={(v) => {
        setDrinker(v);
        scheduleSave();
      }}
      drinkerSuggestions={() => drinkers() ?? []}
      doseDebounceMs={p.saveDebounceMs}
    />
    <BeanPickerDialog
      open={beanPickerOpen}
      onClose={() => setBeanPickerOpen(false)}
      selectedId={beanId}
      onSelect={(id) => void handleBeanSelect(id)}
      onBeansChanged={({ before, after }) => {
        // Renamed in the drawer: the shot stores the name, so update it too.
        if (!before || !after) return;
        if (before.name === after.name && before.roaster === after.roaster)
          return;
        handleBeanRenamed(after);
      }}
      loadBeans={p.loadBeans}
      testId="post-brew-bean-dialog"
    />
    </>
  );
};

