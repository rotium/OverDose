import {
  Show,
  Switch,
  Match,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
  type Component,
} from 'solid-js';
import {
  api,
  type GatewayShotRecord,
  type Profile,
  type WorkflowSnapshot,
  type WorkflowContextUpdate,
} from './api';
import { Home, defaultStreams } from './Home';
import { LiveBrewDrawer } from './components/LiveBrewDrawer';
import { RecipeBrewScreen } from './components/RecipeBrewScreen';
import { SleepOverlay, SLEEP_DARKEN_MS } from './components/SleepOverlay';
import { playCue } from './sound';
import { Settings } from './components/settings/Settings';
import { Maintenance } from './components/maintenance/Maintenance';
import { ShotHistoryScreen } from './components/ShotHistoryScreen';
import { CleaningWizard } from './components/maintenance/CleaningWizard';
import type { ExploreOp } from './components/ExploreTray';
import {
  buildExploreBrewBundle,
  buildExploreSteamBundle,
  buildExploreWaterBundle,
  EXPLORE_BREW_RECIPE_ID,
  EXPLORE_STEAM_RECIPE_ID,
  EXPLORE_WATER_RECIPE_ID,
} from './exploreBrew';
import { NumericKeypad } from './numericKeypad';
import { LiveShotProvider, useLiveShot } from './LiveShotContext';
import { frozenToGatewayShotRecord } from './liveShotAdapter';
import { linkSeedRecipeProfiles } from './repositories';
import { createLibrarySync } from './librarySync';
import { RepositoriesProvider } from './RepositoriesContext';
import { UserPrefsProvider, useUserPrefs } from './UserPrefsContext';
import { log, setLogLevel } from './debugLog';
import { deriveActivity } from './machineActivity';
import { createWaterSeverity, type WaterSeverity } from './water';
import type { Recipe, Cleaning } from './domain';
import { cleaningDue, dueOccurrence, nextOccurrence } from './domain';
import {
  type MachineSnapshot,
  type ScaleMessage,
  type ShotSettingsSnapshot,
  type WaterLevelsSnapshot,
} from './snapshot';
import type { WsStatus, WsStream } from './streams';
import { createWsStream } from './streams';
import { deviceStatus, type DevicesFrame } from './devices';
import { createGatewayOutage } from './gatewayOutage';
import { GatewayOfflineDialog } from './components/GatewayOfflineDialog';
import { gatewayHttpOrigin } from './gateway';
import { prefetchProfiles } from './profile/profileStore';
import { createSteamController } from './steamController';

// One library sync for the app: owns the local repos (the mirror) and the
// gateway push/pull. `syncNow` runs on load + focus; see docs/storage-sync.md.
const librarySync = createLibrarySync();
const {
  recipes: recipeRepository,
  routines: routineRepository,
  pitchers: pitcherRepository,
  vessels: vesselRepository,
  cleanings: cleaningRepository,
} = librarySync.repos;

const onSleep = () =>
  api.sleep().catch((e) => log.warn('intent', 'sleep failed', e));

const onWake = () => {
  log.info('intent', 'wake (idle)');
  return api
    .requestState('idle')
    .catch((e) => log.warn('intent', 'wake failed', e));
};

// Shared stop path: hit by both the app STOP button and the steam auto
// time-down (which logs its own `steam.autostop` line just before calling
// this). A physical-button stop produces NO line here — the machine state
// just changes — which is exactly how a trace distinguishes app-driven stops
// from physical-button stops.
const onStop = () => {
  log.info('intent', 'stop (idle)');
  return api.requestState('idle').catch((e) => {
    log.warn('intent', 'stop failed', e);
  });
};

const onUpdateShotSettings = (settings: ShotSettingsSnapshot) =>
  api.updateShotSettings(settings).catch((e) =>
    log.warn('machine', 'updateShotSettings failed', e),
  );

/**
 * Streams are constructed once at the App level and shared between Home (the
 * status panel, last-shot refresh trigger) and LiveShotProvider (live brew
 * accumulator). Re-calling the factories would open duplicate WebSockets.
 *
 * Splitting into App / AppBody is what lets AppBody call `useLiveShot()` —
 * a consumer can't live inside the same component that mounts the provider.
 */
interface AppStreams {
  machine: WsStream<MachineSnapshot>;
  scale: WsStream<ScaleMessage>;
  shotSettings: WsStream<ShotSettingsSnapshot>;
  waterLevels: WsStream<WaterLevelsSnapshot>;
  /** Machine connectedness from `ws/v1/devices` — see src/devices.ts. The
   *  telemetry sockets can no longer answer this. */
  machineStatus: Accessor<WsStatus>;
  /** Scale connectedness, from the same frame. */
  scaleStatus: Accessor<WsStatus>;
}

const AppBody: Component<{ streams: AppStreams }> = (p) => {
  const live = useLiveShot();
  const prefs = useUserPrefs();
  // Single committed water severity for the whole app — hysteretic, so sensor
  // jitter near a threshold can't flip alerts off and back on. Shared by the
  // prep-screen Start gate (here), the audio cue, and every Home consumer
  // (header pill, status banner, ExploreTray tile lock) via the prop below, so
  // they always agree. Critical tracks the machine's own refill level.
  const waterSev = createWaterSeverity(
    () => p.streams.waterLevels.latest(),
    () => prefs.waterWarnMm(),
  );
  const isWaterCritical = (): boolean => waterSev() === 'critical';
  // Settings overlay is a single-screen swap today (no router). The header's
  // menu button opens it; back / × close it. A future menu drawer would
  // wrap this in a richer navigator.
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const onMenu = () => setSettingsOpen(true);
  const onCloseSettings = () => setSettingsOpen(false);

  // Maintenance overlay — a Settings-peer for running machine operations
  // (cleaning now; transport/calibrate later). Opened from the header's
  // Maintenance button.
  const [maintenanceOpen, setMaintenanceOpen] = createSignal(false);
  const onMaintenance = () => setMaintenanceOpen(true);
  const onCloseMaintenance = () => setMaintenanceOpen(false);

  // Shots-history overlay — full-bleed peer of Settings/Maintenance, opened
  // from the Home Last-Shot card's "→ all".
  const [historyOpen, setHistoryOpen] = createSignal(false);
  const onSeeAllShots = () => setHistoryOpen(true);
  const onCloseHistory = () => setHistoryOpen(false);

  // Cleaning runtime (the wizard) — launched from Maintenance → Run. Covers
  // the screen while active; exit/complete returns to Maintenance.
  const [activeCleaning, setActiveCleaning] = createSignal<Cleaning | null>(null);
  const onRunCleaning = (c: Cleaning) => setActiveCleaning(c);
  const onCleaningExit = () => setActiveCleaning(null);
  const onCleaningComplete = (c: Cleaning) => {
    void cleaningRepository
      .update({ ...c, lastDoneAt: new Date().toISOString() })
      .catch((e) => log.warn('clean', 'stamp lastDone failed', e));
    setActiveCleaning(null);
  };

  // ── Cleaning reminders (Alerts v1) ──────────────────────────────────────────
  // "What's due" derived from the cleanings list + a `now` that ticks on
  // app-open, focus, and a slow interval. The webview can't push in the
  // background, so dueness is observed whenever the app is alive. Surfaces as
  // header alert pills (Home) + a once-per-occurrence chime.
  const [cleanings] = createResource(librarySync.revision, () =>
    cleaningRepository.list(),
  );
  // Reminder "clock". Rather than polling, we advance `nowMs` exactly when the
  // due-set can next change: a single timer armed to the *soonest* upcoming
  // occurrence across all cleanings, re-armed on fire, on a cleanings-list
  // change, and on focus. Between reminders the event loop is fully idle — no
  // periodic wakeups, which matters for an always-on tablet.
  const [nowMs, setNowMs] = createSignal(Date.now());
  const dueCleanings = createMemo<Cleaning[]>(() =>
    (cleanings() ?? []).filter((c) => cleaningDue(c, { now: nowMs() }).due),
  );
  // Non-hidden cleanings → the Home Explore-row quick-launch tiles.
  const homeCleanings = createMemo<Cleaning[]>(() =>
    (cleanings() ?? []).filter((c) => !c.hidden),
  );
  // setTimeout delays cap at ~24.8 days; clamp + re-arm so longer gaps still fire.
  const MAX_TIMER_MS = 21 * 86_400_000;
  let reminderTimer: ReturnType<typeof setTimeout> | undefined;
  const armReminderTimer = (): void => {
    if (reminderTimer !== undefined) clearTimeout(reminderTimer);
    const now = Date.now();
    setNowMs(now);
    let soonest = Infinity;
    for (const c of cleanings() ?? []) {
      if (!c.reminder) continue;
      const next = nextOccurrence(c.reminder, now);
      if (next < soonest) soonest = next;
    }
    if (soonest === Infinity) return; // no reminders → fully idle, no timer
    reminderTimer = setTimeout(
      armReminderTimer,
      Math.min(MAX_TIMER_MS, Math.max(0, soonest - now)),
    );
  };
  // Re-arm whenever the cleanings list changes (edit / gateway sync pull).
  createEffect(() => {
    cleanings();
    armReminderTimer();
  });

  // Steam: a single controller owns the steam boiler — it reads the mode +
  // Auto config (prefs), the steam context (reported by the brew screen), and
  // user activity, and is the only writer of `targetSteamTemp`. It also
  // continuously re-asserts the skin's intent, subsuming the old focus-only
  // re-push (an external app/skin change is corrected the moment it streams in).
  const steam = createSteamController({
    mode: prefs.steamMode,
    desiredTemp: prefs.steamTargetTemp,
    idleTemp: prefs.steamIdleTemp,
    flavor: prefs.steamAutoFlavor,
    timeoutMin: prefs.steamAutoTimeoutMin,
    machine: () => p.streams.machine.latest(),
    shotSettings: () => p.streams.shotSettings.latest(),
    write: onUpdateShotSettings,
    refreshPolicy: prefs.refreshSteamPolicy,
  });

  onMount(() => {
    // The profile list and shot counts, ahead of the first profile picker.
    prefetchProfiles();
    const onVisible = () => {
      if (!document.hidden) armReminderTimer();
    };
    // Eco-flavour steam activity: any tap counts as "in use".
    const onActivity = () => steam.noteActivity();
    document.addEventListener('visibilitychange', onVisible);
    document.addEventListener('pointerdown', onActivity);
    onCleanup(() => {
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('pointerdown', onActivity);
      if (reminderTimer !== undefined) clearTimeout(reminderTimer);
    });
  });
  const onCleaningPill = (): void => {
    setMaintenanceOpen(true);
  };

  // Chime on the rising edge — once per occurrence (a cleaning crossing its due
  // time, or already past on app-open). Same discipline as the water cue.
  const chimedOccurrences = new Set<string>();
  createEffect(() => {
    const now = nowMs();
    let fresh = false;
    for (const c of dueCleanings()) {
      const occ = dueOccurrence(c, now);
      if (occ === undefined) continue;
      const key = `${c.id}@${occ}`;
      if (!chimedOccurrences.has(key)) {
        chimedOccurrences.add(key);
        fresh = true;
      }
    }
    if (fresh && prefs.soundCues()) playCue('cleaningDue');
  });
  // Coffee-side run plumbing: resolve the cleaning profile (the step's pick, or
  // the default Cleaning/Forward Flush x5 by title), load it, and restore the
  // user's workflow afterward. Workflow GET/PUT shapes differ, so the mapping
  // lives here (the wizard treats the saved workflow as an opaque token).
  const resolveCleaningProfile = async (
    profileId?: string,
  ): Promise<Profile | null> => {
    try {
      if (profileId) return (await api.profileById(profileId))?.profile ?? null;
      const list = await api.profiles({});
      const rec = list.find(
        (r) =>
          (r.profile.title ?? '').trim().toLowerCase() ===
          'cleaning/forward flush x5',
      );
      return rec?.profile ?? null;
    } catch (e) {
      log.warn('clean', 'resolve cleaning profile failed', e);
      return null;
    }
  };
  const loadCleaningProfile = async (
    profileId?: string,
  ): Promise<number | undefined> => {
    const profile = await resolveCleaningProfile(profileId);
    if (!profile) return undefined;
    // Run it bare: clear bean + dose/yield context so there's no scale stop
    // and no coffee details on the run (it's a cleaning, not a shot).
    await api.setWorkflow({
      profile,
      context: {
        targetDoseWeight: null,
        targetYield: 0, // 0 = off; Decaid rejects null here
        grinderSetting: null,
        coffeeName: null,
        coffeeRoaster: null,
        extras: null,
      },
    });
    const steps =
      (profile as { steps?: Array<{ seconds?: number | string }> }).steps ?? [];
    const total = steps.reduce((sum, st) => sum + (Number(st.seconds) || 0), 0);
    return total > 0 ? total : undefined;
  };
  const restoreWorkflow = (saved: unknown) => {
    const w = saved as WorkflowSnapshot;
    return api.setWorkflow({
      name: w.name,
      profile: w.profile as unknown as Profile,
      context: w.context as unknown as WorkflowContextUpdate,
    });
  };

  // Recipe-brew runtime: another single-screen swap. Tile-tap on Home sets
  // the id; back-arrow or Done clears it. Coexists with settings via the
  // same precedence stack (settings > brew > home).
  const [activeBrewRecipeId, setActiveBrewRecipeId] = createSignal<string | null>(
    null,
  );
  const onSelectRecipe = (r: Recipe) => setActiveBrewRecipeId(r.id);
  const onExitBrew = () => setActiveBrewRecipeId(null);

  // Explore tray: run a machine op directly, no recipe. Brew and Steam open
  // an ad-hoc prep→live→summary screen (Brew seeds from the gateway's current
  // workflow; Steam runs the pitcher-pick prep). Water/flush have no prep, so
  // they just request the state — the LiveBrewDrawer shows the live view and
  // closes on idle.
  const [exploreBrewing, setExploreBrewing] = createSignal(false);
  const [exploreSteaming, setExploreSteaming] = createSignal(false);
  const [exploreWater, setExploreWater] = createSignal(false);
  const [exploreBundle] = createResource(exploreBrewing, async () => {
    const [workflow, profiles] = await Promise.all([
      api.workflow().catch(() => null),
      api.profiles({}).catch(() => []),
    ]);
    return buildExploreBrewBundle(workflow, profiles);
  });
  const onExplore = (op: ExploreOp) => {
    if (op === 'brew') {
      setExploreBrewing(true);
      return;
    }
    if (op === 'steam') {
      setExploreSteaming(true);
      return;
    }
    // Hot water opens a prep screen too now — there is a vessel to pick and a
    // volume to set. Only flush still fires straight at the machine.
    if (op === 'water') {
      setExploreWater(true);
      return;
    }
    void api
      .requestState('flush')
      .catch((e) => log.warn('explore', `explore ${op} failed`, e));
  };
  // Frozen-shot hand-off to LastShotCard. The signal is *sticky*: it's set
  // once on each freeze and persists until the next brew overwrites it.
  //
  // Why not a memo over `frozenShot()` directly? The drawer resets the
  // accumulator ~280 ms after freeze (so its slide-out animation can run),
  // which clears `frozenShot`. The gateway's /shots/latest takes ~3 s to
  // catch up — leaving a window where the card has neither optimistic nor
  // fresh gateway data, and reverts to showing the *previous* shot. The
  // sticky signal bridges that gap: even after the accumulator clears, the
  // optimistic value sits in the card. Once the gateway returns a shot
  // with timestamp ≥ optimistic's, LastShotCard's `usingOptimistic` flips
  // to the gateway version automatically.
  const [optimisticShot, setOptimisticShot] = createSignal<GatewayShotRecord | null>(
    null,
  );
  createEffect(() => {
    const frozen = live.accumulator.frozenShot();
    // A cleaning run is an espresso shot to the machine, but not a coffee —
    // don't let it become the optimistic "last shot" (the gateway already
    // excludes cleaning shots from persistence). Read activeCleaning untracked
    // so clearing it (on wizard close) doesn't re-fire this with the stale
    // frozen cleaning shot.
    if (frozen && !untrack(activeCleaning)) {
      setOptimisticShot(frozenToGatewayShotRecord(frozen));
    }
    // Intentionally no `else` — we keep the previous optimistic value alive
    // through the accumulator's reset, until the gateway catches up.
  });

  // Block Home while a brew is in progress. `inert` is the web-standard
  // attribute for this: clicks, focus, and assistive-tech navigation all
  // skip the subtree. CSS gives it a subtle dim so the user sees *why*
  // Home is unresponsive. Keeping it 'frozen' too means the inert layer
  // stays in place during the drawer's slide-out animation — Home doesn't
  // briefly become tappable in the gap between freeze and reset.
  const homeInert = (): boolean => live.accumulator.status() !== 'idle';

  // ── Developer logging ──
  // Mirror the pref into the leaf logger, then log the events that matter for
  // diagnosing the brew/steam flow. State+activity transitions (including
  // substate churn) and steam-duration changes are chatty, so they sit at
  // `debug`; the always-on narrative lives at `info` elsewhere.
  createEffect(() => setLogLevel(prefs.logLevel()));
  let lastStateKey = '';
  createEffect(() => {
    const snap = p.streams.machine.latest();
    if (!snap) return;
    const key = `${snap.state.state}/${snap.state.substate}`;
    if (key === lastStateKey) return;
    lastStateKey = key;
    log.debug('state', `${key}  →  ${deriveActivity(snap).kind}`);
    // Known firmware quirk: the `preparingForShot` substate can fire while the
    // parent state isn't `espresso` (the "substate leak"). Surface it so a
    // misfire downstream is traceable to its source.
    if (
      snap.state.substate === 'preparingForShot' &&
      snap.state.state !== 'espresso'
    ) {
      log.warn('state', `substate leak: preparingForShot while state=${snap.state.state}`);
    }
  });
  let lastSteamDur: number | undefined;
  createEffect(() => {
    const ss = p.streams.shotSettings.latest();
    if (!ss || ss.targetSteamDuration === lastSteamDur) return;
    lastSteamDur = ss.targetSteamDuration;
    log.debug('steamDur', `${ss.targetSteamDuration}s`);
  });

  // Top-level navigation. Overlays sit above the home/brew swap, so they win in
  // precedence — this mirrors what the user actually sees on top.
  const activeScreen = (): string => {
    if (activeCleaning()) return 'cleaning';
    if (settingsOpen()) return 'settings';
    if (maintenanceOpen()) return 'maintenance';
    if (historyOpen()) return 'history';
    if (activeBrewRecipeId() !== null) return 'brew';
    if (exploreBrewing()) return 'explore-brew';
    if (exploreSteaming()) return 'explore-steam';
    if (exploreWater()) return 'explore-water';
    return 'home';
  };
  let lastScreen = '';
  createEffect(() => {
    const screen = activeScreen();
    if (screen === lastScreen) return;
    lastScreen = screen;
    log.info('nav', `→ ${screen}`);
  });

  // ── Steam purge strategy: firmware write-through ──
  // The skin owns the purge strategy; mirror it onto the firmware
  // `steamPurgeMode` (0 = machine auto-purge, 1 = two-tap so the skin/user
  // drives the purge). Write once per connection and whenever the strategy
  // changes — `connected` is a memo so this doesn't run on every (~10 Hz)
  // frame, only on connect/disconnect edges. Reading connectedness off the
  // devices stream is what makes the disconnect edge exist at all: the old
  // `latest() !== null` test could never go false again once a single frame
  // had arrived, so a machine that power-cycled (losing the setting) never got
  // it re-written.
  const machineConnected = createMemo(() => p.streams.machineStatus() === 'open');

  // Live scale-connection state — drives which auto-stop modes the brew prep
  // offers.
  const scaleConnected = createMemo<boolean>(
    () => p.streams.scaleStatus() === 'open',
  );
  let lastWrittenPurgeMode: number | null = null;
  createEffect(() => {
    const strat = prefs.steamPurgeStrategy();
    if (!machineConnected()) {
      lastWrittenPurgeMode = null; // re-sync on the next connection
      return;
    }
    const desired = strat === 'firmware' ? 0 : 1;
    if (desired === lastWrittenPurgeMode) return;
    lastWrittenPurgeMode = desired;
    log.info('steam', `write steamPurgeMode=${desired} (strategy=${strat})`);
    void api
      .updateMachineSettings({ steamPurgeMode: desired })
      .catch((e) => log.warn('steam', 'write steamPurgeMode failed', e));
  });

  // ── Steam purge orchestration (autoFlush) ──
  // When steam stops the firmware parks (phase → 'purging'). In `autoFlush`
  // mode we deliberately fire the purge (a second idle) after the configured
  // dwell, instead of leaving the machine parked until its own steam-length
  // timeout. `firmware` needs nothing (mode 0 already purged on the single
  // stop); `manual` waits for the user's Purge button. Fires once per session
  // (`purgeFired`); the timer is cancelled if the session ends first.
  let purgeTimer: ReturnType<typeof setTimeout> | undefined;
  let purgeFired = false;
  const cancelPurgeTimer = (): void => {
    if (purgeTimer !== undefined) {
      clearTimeout(purgeTimer);
      purgeTimer = undefined;
    }
  };
  createEffect(() => {
    const session = live.operationSession;
    const active = session.status() === 'active' && session.kind() === 'steam';
    if (!active) {
      cancelPurgeTimer();
      purgeFired = false;
      return;
    }
    if (session.phase() !== 'purging' || purgeFired) return;
    if (prefs.steamPurgeStrategy() !== 'autoFlush') return;
    purgeFired = true;
    const dwellMs = Math.max(0, prefs.steamAutoFlushSec()) * 1000;
    log.info('steam', `autoFlush: purge in ${dwellMs}ms`);
    purgeTimer = setTimeout(() => {
      purgeTimer = undefined;
      log.info('steam', 'autoFlush: firing purge (idle)');
      void onStop().catch((e) => log.warn('steam', 'auto-flush purge failed', e));
    }, dwellMs);
  });
  onCleanup(cancelPurgeTimer);

  // Standby veil. Driven straight off the machine state, so it appears
  // whenever the DE1 sleeps (header button, its own timeout, physical GHC)
  // and clears the moment it reports any non-sleeping state. A memo so the
  // screen-off effect below fires only on real sleep/wake transitions, not on
  // every (~10 Hz) machine snapshot.
  const isSleeping = createMemo(
    () => p.streams.machine.latest()?.state.state === 'sleeping',
  );

  // ── Screen-off on sleep (backlight to 0) ──
  // The SleepOverlay paints the screen black, but that's a black page at full
  // backlight. To actually darken the panel we drop the gateway's brightness
  // to 0 — but only AFTER the overlay's darkening animation has run
  // (SLEEP_DARKEN_MS), so the fade + "tap to wake" reveal stays visible.
  // Cutting earlier would hide it; by then the page is already black, so the
  // cut is invisible. Restored to OS-managed brightness on wake.
  //
  // Brightness 0 is a *software* off: the screen only comes back if a restore
  // lands. So we re-assert it on every wake transition, immediately on the wake
  // gesture (don't wait for the idle snapshot), and on mount/reload (the awake
  // branch). The gateway also restores on sleeping→idle independently, so a
  // one-off failed restore self-heals instead of stranding a black screen.
  const restoreBrightness = (): void => {
    void api.setBrightness(100).catch(() => {}); // 100 = OS-managed
  };
  let darkenTimer: number | undefined;
  const clearDarken = (): void => {
    if (darkenTimer !== undefined) {
      clearTimeout(darkenTimer);
      darkenTimer = undefined;
    }
  };
  createEffect(() => {
    if (isSleeping()) {
      clearDarken();
      darkenTimer = window.setTimeout(() => {
        darkenTimer = undefined;
        if (isSleeping()) void api.setBrightness(0).catch(() => {});
      }, SLEEP_DARKEN_MS);
    } else {
      clearDarken();
      restoreBrightness();
    }
  });
  onCleanup(clearDarken);

  // ── Audible sleep/wake cue ──
  // Fires on the sleeping⇄awake edge, regardless of what caused it (header
  // button, machine timeout, physical GHC). `prev` starts undefined so the
  // first snapshot (mount / reload) plays nothing — only genuine transitions
  // cue. Gated on the soundCues pref.
  let prevSleeping: boolean | undefined;
  createEffect(() => {
    const now = isSleeping();
    const transitioned = prevSleeping !== undefined && now !== prevSleeping;
    prevSleeping = now;
    if (transitioned && prefs.soundCues()) playCue(now ? 'sleep' : 'wake');
  });

  // ── "Machine ready" cue ──
  // The boiler climbing to target reports as activity `warmingUp` (idle +
  // preparingForShot) or `booting`; it drops to plain `idle` ("ready") once
  // hot. Cue only on warmingUp→ready, so putting it back to sleep or starting
  // a shot mid-warmup doesn't ding. `prev` undefined on mount → no first-run
  // cue, but a reload landing mid-warmup still cues when it finishes.
  let prevWarming: boolean | undefined;
  createEffect(() => {
    const kind = deriveActivity(p.streams.machine.latest()).kind;
    const warming = kind === 'warmingUp' || kind === 'booting';
    const wasWarming = prevWarming;
    prevWarming = warming;
    if (wasWarming === true && kind === 'idle' && prefs.soundCues()) {
      playCue('ready');
    }
  });

  // ── Water-level cues ──
  // Two-level warnings (warn = skin pref threshold, critical = the machine's
  // refill level). Cue only when severity *escalates* (normal→warn→critical),
  // so refilling is silent. `prev` undefined on mount → no first-run cue.
  const waterRank = (s: WaterSeverity): number =>
    s === 'critical' ? 2 : s === 'warn' ? 1 : 0;
  let prevWaterSev: WaterSeverity | undefined;
  createEffect(() => {
    const sev = waterSev();
    const prev = prevWaterSev;
    prevWaterSev = sev;
    if (prev === undefined || waterRank(sev) <= waterRank(prev)) return;
    if (prefs.soundCues()) {
      playCue(sev === 'critical' ? 'waterCritical' : 'waterLow');
    }
  });

  // Wake from the veil: re-light instantly (don't wait for the machine to
  // report idle), cancel any pending backlight cut, then request wake.
  const onWakeFromOverlay = (): void => {
    clearDarken();
    restoreBrightness();
    onWake();
  };

  return (
    <>
      <Show
        when={!activeCleaning()}
        fallback={
          <CleaningWizard
            cleaning={activeCleaning()!}
            machineStream={() => p.streams.machine}
            requestState={api.requestState}
            captureWorkflow={api.workflow}
            restoreWorkflow={restoreWorkflow}
            loadCleaningProfile={loadCleaningProfile}
            onComplete={onCleaningComplete}
            onExit={onCleaningExit}
            onTimerElapsed={() => {
              if (prefs.soundCues()) playCue('ready');
            }}
          />
        }
      >
      <Show
        when={!settingsOpen()}
        fallback={
          <Settings
            onBack={onCloseSettings}
            onClose={onCloseSettings}
            shotSettingsStream={p.streams.shotSettings}
            waterLevelsStream={p.streams.waterLevels}
          />
        }
      >
       <Show
         when={!maintenanceOpen()}
         fallback={
           <Maintenance
             onBack={onCloseMaintenance}
             onClose={onCloseMaintenance}
             onRunCleaning={onRunCleaning}
           />
         }
       >
       <Show
         when={!historyOpen()}
         fallback={
          <ShotHistoryScreen
            onClose={onCloseHistory}
            traceVisibility={prefs.traceVisibility}
          />
        }
       >
        <Switch
          fallback={
            <div class="home-host" inert={homeInert()} data-testid="home-host">
              <Home
                recipeRepository={recipeRepository}
                recipeRevision={librarySync.revision}
                machineStatus={p.streams.machineStatus}
                scaleStatus={p.streams.scaleStatus}
                machineStream={() => p.streams.machine}
                scaleStream={() => p.streams.scale}
                shotSettingsStream={() => p.streams.shotSettings}
                waterLevelsStream={() => p.streams.waterLevels}
                waterSeverity={waterSev}
                fetchLatestShot={api.shotsLatest}
                fetchShot={api.shotById}
                onSleep={onSleep}
                onWake={onWake}
                onUpdateShotSettings={onUpdateShotSettings}
                steamStatus={steam.status}
                onMenu={onMenu}
                onMaintenance={onMaintenance}
                dueCleanings={dueCleanings}
                onCleaningPill={onCleaningPill}
                exploreCleanings={homeCleanings}
                onRunCleaning={onRunCleaning}
                onSelectRecipe={onSelectRecipe}
                onExplore={onExplore}
                onSeeAllShots={onSeeAllShots}
                optimisticShot={optimisticShot}
              />
            </div>
          }
        >
          <Match when={activeBrewRecipeId() !== null}>
            <RecipeBrewScreen
              recipeId={activeBrewRecipeId()!}
              onExit={onExitBrew}
              machineStream={() => p.streams.machine}
              scaleConnected={scaleConnected}
              autoStopMode={() => prefs.autoStopMode()}
              profileChartStepsThumbnail={() => prefs.profileChartStepsThumbnail()}
              isWaterCritical={isWaterCritical}
              requestState={api.requestState}
              shotSettingsStream={() => p.streams.shotSettings}
              showFlowSlider={() => prefs.showSteamFlowSlider()}
              traceVisibility={prefs.traceVisibility}
              fetchLatestShot={api.shotsLatest}
              fetchShot={api.shotById}
              onSteamContext={steam.setSteamContext}
              steamMode={prefs.steamMode}
              onTurnOnSteam={() => prefs.setSteamMode('on')}
              optimisticShot={optimisticShot}
            />
          </Match>
          <Match when={exploreBrewing()}>
            <Show
              when={!exploreBundle.loading && exploreBundle()}
              fallback={
                <p class="muted brew-screen__loading">preparing brew…</p>
              }
            >
              <RecipeBrewScreen
                recipeId={EXPLORE_BREW_RECIPE_ID}
                bundleOverride={exploreBundle()!}
                onExit={() => setExploreBrewing(false)}
                machineStream={() => p.streams.machine}
                scaleConnected={scaleConnected}
                autoStopMode={() => prefs.autoStopMode()}
                profileChartStepsThumbnail={() => prefs.profileChartStepsThumbnail()}
                isWaterCritical={isWaterCritical}
                requestState={api.requestState}
                shotSettingsStream={() => p.streams.shotSettings}
                showFlowSlider={() => prefs.showSteamFlowSlider()}
                traceVisibility={prefs.traceVisibility}
                fetchLatestShot={api.shotsLatest}
                fetchShot={api.shotById}
                onSteamContext={steam.setSteamContext}
                steamMode={prefs.steamMode}
                onTurnOnSteam={() => prefs.setSteamMode('on')}
                optimisticShot={optimisticShot}
              />
            </Show>
          </Match>
          <Match when={exploreSteaming()}>
            <RecipeBrewScreen
              recipeId={EXPLORE_STEAM_RECIPE_ID}
              bundleOverride={buildExploreSteamBundle()}
              onExit={() => setExploreSteaming(false)}
              machineStream={() => p.streams.machine}
              scaleConnected={scaleConnected}
              autoStopMode={() => prefs.autoStopMode()}
              profileChartStepsThumbnail={() => prefs.profileChartStepsThumbnail()}
              isWaterCritical={isWaterCritical}
              requestState={api.requestState}
              shotSettingsStream={() => p.streams.shotSettings}
              showFlowSlider={() => prefs.showSteamFlowSlider()}
              traceVisibility={prefs.traceVisibility}
              fetchLatestShot={api.shotsLatest}
              fetchShot={api.shotById}
              onSteamContext={steam.setSteamContext}
              steamMode={prefs.steamMode}
              onTurnOnSteam={() => prefs.setSteamMode('on')}
              optimisticShot={optimisticShot}
            />
          </Match>
          <Match when={exploreWater()}>
            <RecipeBrewScreen
              recipeId={EXPLORE_WATER_RECIPE_ID}
              bundleOverride={buildExploreWaterBundle()}
              onExit={() => setExploreWater(false)}
              machineStream={() => p.streams.machine}
              scaleConnected={scaleConnected}
              isWaterCritical={isWaterCritical}
              requestState={api.requestState}
              shotSettingsStream={() => p.streams.shotSettings}
              hotWaterTempC={prefs.hotWaterTempC}
              hotWaterAutoStop={prefs.hotWaterAutoStop}
              showWaterFlowField={() => prefs.showWaterFlowSlider()}
              onWaterIntent={live.setWaterIntent}
              traceVisibility={prefs.traceVisibility}
              fetchLatestShot={api.shotsLatest}
              fetchShot={api.shotById}
              optimisticShot={optimisticShot}
            />
          </Match>
        </Switch>
       </Show>
       </Show>
      </Show>
      </Show>
      {/* Suppressed during a cleaning — the wizard owns the live UI, and a
          cleaning run isn't a brew to surface. */}
      <Show when={!activeCleaning()}>
        <LiveBrewDrawer />
      </Show>
      {/* Always mounted; it owns its own enter/leave fade off `active`. */}
      <SleepOverlay active={isSleeping} onWake={onWakeFromOverlay} />
      {/* In-app numeric keypad — opens for any focused number field so the
          OS soft keyboard never has to. Single instance for the whole app. */}
      <NumericKeypad />
    </>
  );
};

export const App: Component = () => {
  // Connectivity comes from the devices socket, never from the telemetry
  // sockets: since gateway 0.8.2 those stay open and go silent when the
  // machine detaches, so their liveness says nothing about the machine.
  const devices = createWsStream<DevicesFrame>('/ws/v1/devices', 'devices');
  const machineStatus = (): WsStatus =>
    deviceStatus(devices.status(), devices.latest(), 'machine');
  const scaleStatus = (): WsStatus =>
    deviceStatus(devices.status(), devices.latest(), 'scale');

  // That socket doubles as the gateway heartbeat — it's the one that has to be
  // up for anything on screen to mean something.
  //
  // "Reachable" means the socket opened *and* the gateway spoke: it replays
  // current state on connect, so a socket that never delivers a frame hasn't
  // reached a gateway. The Vite dev proxy makes this concrete — it completes
  // the client handshake before discovering its target is down, so a dead
  // gateway would otherwise register as a moment of connection.
  const gatewayStatus = (): WsStatus =>
    devices.status() === 'open' && !devices.latest()
      ? 'connecting'
      : devices.status();
  const outage = createGatewayOutage(gatewayStatus);

  const rawMachine = defaultStreams.machine();
  const rawScale = defaultStreams.scale();
  const rawShotSettings = defaultStreams.shotSettings();
  const rawWaterLevels = defaultStreams.waterLevels();

  /**
   * Gate a telemetry stream on its device being attached.
   *
   * The socket holds its last frame forever, so without this a detached
   * machine keeps rendering its final temperatures, water level and state as
   * though they were live — and every readiness gate downstream keeps
   * computing from them. Gating at the stream means one change covers every
   * consumer: `latest()` simply returns null, which each of them already
   * handles as "no data yet".
   */
  const gated = <T,>(
    stream: WsStream<T>,
    connected: Accessor<boolean>,
  ): WsStream<T> => ({
    latest: () => (connected() ? stream.latest() : null),
    status: stream.status,
  });

  const machineOnline = () => machineStatus() === 'open';
  const scaleOnline = () => scaleStatus() === 'open';

  const streams: AppStreams = {
    machine: gated(rawMachine, machineOnline),
    scale: gated(rawScale, scaleOnline),
    shotSettings: gated(rawShotSettings, machineOnline),
    waterLevels: gated(rawWaterLevels, machineOnline),
    machineStatus,
    scaleStatus,
  };

  onMount(() => {
    void (async () => {
      // Sync the library FIRST so a populated gateway is pulled before any
      // local enrichment runs — otherwise linkSeed could bump the local
      // timestamp and push fresh seeds over real gateway data. See the
      // first-run rule in docs/storage-sync.md.
      await librarySync.syncNow();
      // Then link seed Recipes to their gateway profiles by title. Idempotent +
      // non-destructive (only fills an empty profileId); after a pull the
      // recipes are already linked, so this is a no-op on existing libraries.
      try {
        const profiles = await api.profiles({});
        await linkSeedRecipeProfiles(recipeRepository, profiles);
      } catch (e) {
        log.warn('sync', 'link seed profiles failed', e);
      }
    })();

    // Re-sync when the tab/window regains focus — catches edits made on other
    // devices. No interval polling (see docs/storage-sync.md).
    const onVisible = () => {
      if (document.visibilityState === 'visible') void librarySync.syncNow();
    };
    document.addEventListener('visibilitychange', onVisible);
    onCleanup(() => {
      document.removeEventListener('visibilitychange', onVisible);
      librarySync.dispose();
    });
  });

  return (
    <UserPrefsProvider
      gatewayStore={{ get: api.storeGet, set: api.storeSet }}
    >
      <RepositoriesProvider
        routines={routineRepository}
        recipes={recipeRepository}
        pitchers={pitcherRepository}
        vessels={vesselRepository}
        cleanings={cleaningRepository}
        revision={librarySync.revision}
      >
        <LiveShotProvider
          machineStream={streams.machine}
          scaleStream={streams.scale}
          shotSettingsStream={streams.shotSettings}
          fetchWorkflow={api.workflow}
          onStop={onStop}
          onUpdateShotSettings={onUpdateShotSettings}
          onFetchMachineSettings={() =>
            api.machineSettings().catch((e) => {
              log.warn('machine', 'fetch machineSettings failed', e);
              return null;
            })
          }
          onUpdateMachineSettings={api.updateMachineSettings}
          onTareScale={api.tareScale}
          scaleConnected={scaleOnline}
        >
          <AppBody streams={streams} />
          {/* Only reachable from a browser: in the app the skin is served by
              the gateway, so if the gateway is gone the page is gone too.
              Auto-dismisses when the socket recovers — the button is a
              shortcut, never the only way back. */}
          <Show when={outage.lost()}>
            <GatewayOfflineDialog
              origin={gatewayHttpOrigin() || window.location.origin}
              proxied={!gatewayHttpOrigin()}
              lastConnected={outage.lastConnected}
              onRetry={() => window.location.reload()}
            />
          </Show>
        </LiveShotProvider>
      </RepositoriesProvider>
    </UserPrefsProvider>
  );
};
