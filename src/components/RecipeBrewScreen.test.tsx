import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { RecipeBrewScreen, stepToGatewayState, type BrewBundle } from './RecipeBrewScreen';
import { WithRepositories } from '../test/repositories';
import { WithPrefs } from '../test/prefs';
import {
  LocalRoutineRepository,
  LocalRecipeRepository,
} from '../repositories';
import { MemoryStorage } from '../test/memoryStorage';
import { routineStep } from '../domain';
import type { Routine, Recipe } from '../domain';
import type {
  MachineSnapshot,
  MachineState,
  ShotSettingsSnapshot,
} from '../snapshot';
import type { Pitcher } from '../domain';
import type {
  GatewayShotMeasurement,
  GatewayShotRecord,
  GatewayShotSummary,
  ProfileRecord,
  ShotPatch,
} from '../api';
import { api } from '../api';
import type { WsStream } from '../streams';
import type { SteamMode } from '../prefs';

interface SeedOpts {
  routines: Routine[];
  recipes: Recipe[];
}

const seedRepos = ({ routines, recipes }: SeedOpts) => {
  const bStore = new MemoryStorage();
  bStore.setItem('starter-skin.routines.v1', JSON.stringify(routines));
  bStore.setItem('starter-skin.routines.seeded.v1', '1');
  const rStore = new MemoryStorage();
  rStore.setItem('starter-skin.recipes.v1', JSON.stringify(recipes));
  rStore.setItem('starter-skin.recipes.seeded.v1', '1');
  return {
    routines: new LocalRoutineRepository(bStore),
    recipes: new LocalRecipeRepository(rStore),
  };
};

const snapshotWithState = (state: MachineState): MachineSnapshot =>
  ({
    timestamp: '2026-05-24T00:00:00Z',
    state: { state, substate: 'idle' },
    flow: 0,
    pressure: 0,
    targetFlow: 0,
    targetPressure: 0,
    mixTemperature: 0,
    groupTemperature: 0,
    targetMixTemperature: 0,
    targetGroupTemperature: 0,
    profileFrame: 0,
    steamTemperature: 0,
  }) as MachineSnapshot;

const mkSetup = (opts: SeedOpts) => {
  const repos = seedRepos(opts);
  const [machineSnap, setMachineSnap] = createSignal<MachineSnapshot | null>(
    null,
  );
  const machineStream: WsStream<MachineSnapshot> = {
    latest: machineSnap,
    status: createSignal<'open'>('open')[0],
  };
  const requestState = vi.fn(async (_state: MachineState) => {});
  const onExit = vi.fn();

  return { repos, machineStream, setMachineSnap, requestState, onExit };
};

const renderScreen = (
  opts: SeedOpts & {
    recipeId?: string;
    loadProfileById?: (id: string) => Promise<ProfileRecord | null>;
    loadProfiles?: () => Promise<ProfileRecord[]>;
    loadBeanById?: (id: string) => Promise<import('../api').Bean | null>;
    loadBeans?: () => Promise<import('../api').Bean[]>;
    optimisticShot?: GatewayShotRecord | null;
    fetchLatestShot?: () => Promise<GatewayShotSummary>;
    fetchShot?: (id: string) => Promise<GatewayShotRecord>;
    updateShot?: (id: string, patch: ShotPatch) => Promise<void>;
    fetchDrinkers?: () => Promise<string[]>;
    saveDebounceMs?: number;
    bundleOverride?: BrewBundle;
    isWaterCritical?: () => boolean;
    /** Seed snapshot for the shotSettings stream (the base the steam-step
     *  start overlays its temp/duration onto). Omit to leave the stream empty. */
    shotSettingsSnap?: ShotSettingsSnapshot | null;
    updateShotSettings?: (s: ShotSettingsSnapshot) => Promise<void>;
    updateMachineSettings?: (partial: { steamFlow: number }) => Promise<void>;
    /** Steam-flow seed source; defaults to null (slider falls back to 0.8). */
    loadMachineSettings?: () => Promise<{ steamFlow: number } | null>;
    /** Pitcher list for the steam step's picker. Omit to use the seeded repo. */
    loadPitchers?: () => Promise<Pitcher[]>;
    /** Whether the steam-flow slider shows in steam prep. Default false. */
    showFlowSlider?: () => boolean;
    /** Live scale-connection state for auto-stop mode resolution. */
    scaleConnected?: () => boolean;
    /** Global default auto-stop mode. */
    autoStopMode?: () => import('../autoStop').AutoStopMode;
    /** Steam mode — when 'off' on a steam step, Start becomes "Turn on steam". */
    steamMode?: () => SteamMode;
    /** Vessel list for the water step's picker. Omit to use the seeded repo. */
    loadVessels?: () => Promise<import('../domain').Vessel[]>;
    /** Global default hot-water temperature. */
    hotWaterTempC?: () => number;
    /** Whether hot water auto-stops by default. */
    hotWaterAutoStop?: () => boolean;
    /** Whether the hot-water flow field shows in water prep. Default false. */
    showWaterFlowField?: () => boolean;
  },
): ReturnType<typeof mkSetup> & {
  onApplyWorkflow: ReturnType<typeof vi.fn>;
  updateShot: ReturnType<typeof vi.fn>;
  updateShotSettings: ReturnType<typeof vi.fn>;
  updateMachineSettings: ReturnType<typeof vi.fn>;
  onSteamContext: ReturnType<typeof vi.fn>;
  onTurnOnSteam: ReturnType<typeof vi.fn>;
  onWaterIntent: ReturnType<typeof vi.fn>;
} => {
  const env = mkSetup({ routines: opts.routines, recipes: opts.recipes });
  // Default profile fetchers return empty/null so the brew-step prep card
  // never hits the real api in tests; callers that need a profile-loaded
  // assertion pass their own.
  const loadProfileById =
    opts.loadProfileById ?? (() => Promise.resolve<ProfileRecord | null>(null));
  const loadProfiles =
    opts.loadProfiles ?? (() => Promise.resolve<ProfileRecord[]>([]));
  const onApplyWorkflow = vi.fn(async () => {});
  // Post-brew shot fetchers default to a rejection so the summary resolves
  // to null (post-brew shows empty/optimistic). Callers exercising the
  // result screen pass their own.
  const fetchLatestShot =
    opts.fetchLatestShot ?? (() => Promise.reject(new Error('no shot')));
  const fetchShot =
    opts.fetchShot ?? (() => Promise.reject(new Error('no shot')));
  const optimisticShot = () => opts.optimisticShot ?? null;
  const updateShot = vi.fn(
    opts.updateShot ?? (async (_id: string, _patch: ShotPatch) => {}),
  );
  const updateShotSettings = vi.fn(
    opts.updateShotSettings ?? (async (_s: ShotSettingsSnapshot) => {}),
  );
  const updateMachineSettings = vi.fn(
    opts.updateMachineSettings ?? (async (_p: { steamFlow: number }) => {}),
  );
  const onSteamContext = vi.fn();
  const onTurnOnSteam = vi.fn();
  const onWaterIntent = vi.fn();
  const [shotSettings] = createSignal<ShotSettingsSnapshot | null>(
    opts.shotSettingsSnap ?? null,
  );
  const shotSettingsStream: WsStream<ShotSettingsSnapshot> = {
    latest: shotSettings,
    status: createSignal<'open'>('open')[0],
  };
  render(() => (
    <WithPrefs>
      <WithRepositories routines={env.repos.routines} recipes={env.repos.recipes}>
        <RecipeBrewScreen
        recipeId={opts.recipeId ?? 'rec-1'}
        bundleOverride={opts.bundleOverride}
        onExit={env.onExit}
        machineStream={() => env.machineStream}
        isWaterCritical={opts.isWaterCritical}
        requestState={env.requestState}
        shotSettingsStream={() => shotSettingsStream}
        updateShotSettings={updateShotSettings}
        updateMachineSettings={updateMachineSettings}
        onSteamContext={onSteamContext}
        steamMode={opts.steamMode}
        onTurnOnSteam={onTurnOnSteam}
        loadMachineSettings={
          opts.loadMachineSettings ?? (() => Promise.resolve(null))
        }
        loadPitchers={opts.loadPitchers}
        loadVessels={opts.loadVessels}
        hotWaterTempC={opts.hotWaterTempC}
        hotWaterAutoStop={opts.hotWaterAutoStop}
        showWaterFlowField={opts.showWaterFlowField}
        onWaterIntent={onWaterIntent}
        showFlowSlider={opts.showFlowSlider}
        scaleConnected={opts.scaleConnected}
        autoStopMode={opts.autoStopMode}
        loadProfileById={loadProfileById}
        loadProfiles={loadProfiles}
        loadBeanById={
          opts.loadBeanById ?? (() => Promise.resolve(null))
        }
        loadBeans={opts.loadBeans ?? (() => Promise.resolve([]))}
        onApplyWorkflow={onApplyWorkflow}
        fetchLatestShot={fetchLatestShot}
        fetchShot={fetchShot}
        optimisticShot={optimisticShot}
        updateShot={updateShot}
        saveDebounceMs={opts.saveDebounceMs ?? 0}
        fetchDrinkers={opts.fetchDrinkers ?? (() => Promise.resolve([]))}
        />
      </WithRepositories>
    </WithPrefs>
  ));
  return {
    ...env,
    onApplyWorkflow,
    updateShot,
    onSteamContext,
    onTurnOnSteam,
    onWaterIntent,
    updateShotSettings,
    updateMachineSettings,
  };
};

const mkProfileRecord = (
  over: Partial<ProfileRecord> = {},
): ProfileRecord => ({
  id: over.id ?? 'profile:abc',
  profile: over.profile ?? { title: 'Best Practice C+' },
  metadataHash: 'm',
  compoundHash: 'c',
  parentId: null,
  visibility: 'visible',
  isDefault: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

const cappuccino = (): Routine => ({
  id: 'bev-cap',
  name: 'Cappuccino',
  steps: [
    routineStep('brew', {}, 'step-brew'),
    routineStep('flush', {}, 'step-flush'),
    routineStep('steam', {}, 'step-steam'),
  ],
});

const sampleRecipe = (over: Partial<Recipe> = {}): Recipe => ({
  id: 'rec-1',
  name: "Wife's",
  routineId: 'bev-cap',
  overrides: {},
  doseGrams: 18,
  grinderSetting: 4.5,
  ...over,
});

describe('stepToGatewayState', () => {
  it('maps each step type to the right machine state', () => {
    expect(stepToGatewayState('brew')).toBe('espresso');
    expect(stepToGatewayState('steam')).toBe('steam');
    expect(stepToGatewayState('water')).toBe('hotWater');
    expect(stepToGatewayState('flush')).toBe('flush');
  });
});

describe('RecipeBrewScreen', () => {
  describe('mounting', () => {
    it('uses bundleOverride (ad-hoc Explore brew) without a seeded recipe', async () => {
      // Repos are empty — the screen must run entirely off the injected
      // bundle, which is how the Explore "Brew" tile drives an ad-hoc brew.
      renderScreen({
        routines: [],
        recipes: [],
        bundleOverride: {
          recipe: {
            id: 'explore-brew',
            name: 'Espresso',
            routineId: 'explore-brew-routine',
            doseGrams: 18,
            targetYieldGrams: 36,
            overrides: {},
          },
          routine: {
            id: 'explore-brew-routine',
            name: 'Brew',
            steps: [routineStep('brew', {}, 'explore-brew-step')],
          },
        },
      });
      // Prep renders (the brew step), seeded from the override's dose.
      const dose = await waitFor(() => screen.getByTestId('prep-card-dose-input'));
      expect(dose).toHaveValue('18');
      expect(screen.getByTestId('prep-card-start')).toBeInTheDocument();
    });

    it('renders header with recipe and routine names', async () => {
      renderScreen({ routines: [cappuccino()], recipes: [sampleRecipe()] });
      await waitFor(() =>
        expect(screen.getByTestId('brew-routine-name')).toHaveTextContent(
          'Cappuccino',
        ),
      );
      expect(screen.getByTestId('brew-recipe-name')).toHaveTextContent(
        "Wife's",
      );
    });

    it('renders not-found state for a missing recipe', async () => {
      renderScreen({
        routines: [],
        recipes: [],
        recipeId: 'missing',
      });
      await waitFor(() => screen.getByRole('alert'));
      expect(screen.getByRole('alert')).toHaveTextContent(/not found/i);
    });
  });

  describe('step bar', () => {
    it('marks step 1 current, the rest as future', async () => {
      renderScreen({ routines: [cappuccino()], recipes: [sampleRecipe()] });
      await waitFor(() => screen.getByTestId('step-bar'));
      expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
        'data-variant',
        'current',
      );
      expect(screen.getByTestId('step-bar-item-1')).toHaveAttribute(
        'data-variant',
        'future',
      );
      expect(screen.getByTestId('step-bar-item-2')).toHaveAttribute(
        'data-variant',
        'future',
      );
    });

    it('the current step button is not clickable but future ones are', async () => {
      renderScreen({ routines: [cappuccino()], recipes: [sampleRecipe()] });
      await waitFor(() => screen.getByTestId('step-bar'));
      expect(screen.getByTestId('step-bar-button-0')).toBeDisabled();
      expect(screen.getByTestId('step-bar-button-1')).not.toBeDisabled();
      expect(screen.getByTestId('step-bar-button-2')).not.toBeDisabled();
    });
  });

  describe('warming up', () => {
    // The DE1 emits state=idle + substate=preparingForShot while the boiler
    // climbs to target. Both the Start button and the current step bar item
    // should flag that the machine isn't ready, so the user doesn't pull a
    // cold shot.
    const warmingSnap: MachineSnapshot = {
      ...snapshotWithState('idle'),
      state: { state: 'idle', substate: 'preparingForShot' },
    };
    const readySnap: MachineSnapshot = snapshotWithState('idle');

    it('disables the Start button and shows the warming label', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      env.setMachineSnap(warmingSnap);
      const start = await waitFor(() => screen.getByTestId('prep-card-start'));
      expect(start).toBeDisabled();
      expect(start).toHaveAttribute('data-warming', 'true');
      expect(start).toHaveTextContent(/warming up/i);
    });

    it('marks only the current step bar item with data-warming', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      env.setMachineSnap(warmingSnap);
      await waitFor(() => screen.getByTestId('step-bar'));
      expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
        'data-warming',
        'true',
      );
      expect(screen.getByTestId('step-bar-item-1')).not.toHaveAttribute(
        'data-warming',
      );
    });

    it('clears the warming state once the machine becomes ready', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      env.setMachineSnap(warmingSnap);
      const start = await waitFor(() => screen.getByTestId('prep-card-start'));
      expect(start).toBeDisabled();

      env.setMachineSnap(readySnap);
      await waitFor(() =>
        expect(screen.getByTestId('prep-card-start')).not.toBeDisabled(),
      );
      expect(screen.getByTestId('prep-card-start')).not.toHaveAttribute(
        'data-warming',
      );
      expect(screen.getByTestId('step-bar-item-0')).not.toHaveAttribute(
        'data-warming',
      );
    });
  });

  describe('heater off (front switch off)', () => {
    // Substate=errorNoAC while state stays idle is the DE1's only
    // explicit signal that the front physical switch cut AC to the
    // brew heater.
    const heaterOffSnap: MachineSnapshot = {
      ...snapshotWithState('idle'),
      state: { state: 'idle', substate: 'errorNoAC' },
    };
    const readySnap: MachineSnapshot = snapshotWithState('idle');

    it('disables Start and shows the heater-off label with PowerIcon', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      env.setMachineSnap(heaterOffSnap);
      const start = await waitFor(() => screen.getByTestId('prep-card-start'));
      expect(start).toBeDisabled();
      expect(start).toHaveAttribute('data-heater-off', 'true');
      expect(start).toHaveTextContent(/heater off/i);
    });

    it('marks only the current step bar item with data-heater-off', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      env.setMachineSnap(heaterOffSnap);
      await waitFor(() => screen.getByTestId('step-bar'));
      expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
        'data-heater-off',
        'true',
      );
      expect(screen.getByTestId('step-bar-item-1')).not.toHaveAttribute(
        'data-heater-off',
      );
    });

    it('clears heater-off when the switch is flipped back on', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      env.setMachineSnap(heaterOffSnap);
      await waitFor(() =>
        expect(screen.getByTestId('prep-card-start')).toBeDisabled(),
      );
      env.setMachineSnap(readySnap);
      await waitFor(() =>
        expect(screen.getByTestId('prep-card-start')).not.toBeDisabled(),
      );
      expect(screen.getByTestId('prep-card-start')).not.toHaveAttribute(
        'data-heater-off',
      );
    });
  });

  describe('water critical', () => {
    // Driven by an isWaterCritical accessor — App.tsx computes the value
    // from the water-levels stream + user prefs. The brew screen just
    // gates the action on whatever the parent passes.
    it('disables Start with the droplet icon + "Refill water" label', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
        isWaterCritical: () => true,
      });
      env.setMachineSnap(snapshotWithState('idle'));
      const start = await waitFor(() => screen.getByTestId('prep-card-start'));
      expect(start).toBeDisabled();
      expect(start).toHaveAttribute('data-water-critical', 'true');
      expect(start).toHaveTextContent(/refill water/i);
    });

    it('marks only the current step bar item with data-water-critical', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
        isWaterCritical: () => true,
      });
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() => screen.getByTestId('step-bar'));
      expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
        'data-water-critical',
        'true',
      );
      expect(screen.getByTestId('step-bar-item-1')).not.toHaveAttribute(
        'data-water-critical',
      );
    });

    it('heater-off wins priority over water-critical on the Start button', async () => {
      // Substates are mutually exclusive on the firmware side, but we
      // make the visual priority explicit anyway: power glyph + "Heater
      // off" label when both signals fire simultaneously.
      const heaterOffSnap: MachineSnapshot = {
        ...snapshotWithState('idle'),
        state: { state: 'idle', substate: 'errorNoAC' },
      };
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
        isWaterCritical: () => true,
      });
      env.setMachineSnap(heaterOffSnap);
      const start = await waitFor(() => screen.getByTestId('prep-card-start'));
      expect(start).toHaveAttribute('data-heater-off', 'true');
      expect(start).not.toHaveAttribute('data-water-critical');
      expect(start).toHaveTextContent(/heater off/i);
    });
  });

  describe('prep card per step type', () => {
    it('seeds the editable dose/grinder inputs from the Recipe; profile shows the Choose prompt when none is pinned', async () => {
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: undefined })],
      });
      await waitFor(() => screen.getByTestId('prep-card'));
      expect(
        (screen.getByTestId('prep-card-dose-input') as HTMLInputElement).value,
      ).toBe('18');
      expect(
        (screen.getByTestId('prep-card-grinder-input') as HTMLInputElement)
          .value,
      ).toBe('4.5');
      expect(
        screen.getByTestId('prep-card-profile-empty'),
      ).toBeInTheDocument();
    });

    it('target yield + volume inputs are empty when the Recipe doesn’t set them', async () => {
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      await waitFor(() => screen.getByTestId('prep-card'));
      expect(
        (screen.getByTestId('prep-card-target-yield-input') as HTMLInputElement)
          .value,
      ).toBe('');
      expect(
        (
          screen.getByTestId(
            'prep-card-target-volume-input',
          ) as HTMLInputElement
        ).value,
      ).toBe('');
    });

    it('seeds target yield + volume inputs from the Recipe when present', async () => {
      renderScreen({
        routines: [cappuccino()],
        recipes: [
          sampleRecipe({ targetYieldGrams: 36, targetVolumeMl: 40 }),
        ],
      });
      await waitFor(() => screen.getByTestId('prep-card'));
      expect(
        (screen.getByTestId('prep-card-target-yield-input') as HTMLInputElement)
          .value,
      ).toBe('36');
      expect(
        (
          screen.getByTestId(
            'prep-card-target-volume-input',
          ) as HTMLInputElement
        ).value,
      ).toBe('40');
    });

    it('seeds the target-volume input from the profile when the Recipe has none', async () => {
      // Without a scale the gateway stops on profile.target_volume; surface it
      // in the field so it isn't a silent early stop.
      const profile = mkProfileRecord({
        id: 'profile:vol',
        profile: { title: 'Vol', target_volume: 36 },
      });
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: profile.id })],
        loadProfileById: () => Promise.resolve(profile),
      });
      await waitFor(() =>
        expect(
          (
            screen.getByTestId(
              'prep-card-target-volume-input',
            ) as HTMLInputElement
          ).value,
        ).toBe('36'),
      );
    });

    it('does not overwrite the Recipe’s target volume with the profile default', async () => {
      const profile = mkProfileRecord({
        id: 'profile:vol',
        profile: { title: 'Vol', target_volume: 36 },
      });
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: profile.id, targetVolumeMl: 611 })],
        loadProfileById: () => Promise.resolve(profile),
      });
      await waitFor(() => screen.getByTestId('prep-card'));
      expect(
        (
          screen.getByTestId(
            'prep-card-target-volume-input',
          ) as HTMLInputElement
        ).value,
      ).toBe('611');
    });

    it('leaves the target-volume input blank when the profile has no volume target', async () => {
      const profile = mkProfileRecord({
        id: 'profile:novol',
        profile: { title: 'NoVol' },
      });
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: profile.id })],
        loadProfileById: () => Promise.resolve(profile),
      });
      await waitFor(() => screen.getByTestId('prep-card'));
      await Promise.resolve();
      expect(
        (
          screen.getByTestId(
            'prep-card-target-volume-input',
          ) as HTMLInputElement
        ).value,
      ).toBe('');
    });

    it('editing a prep-card field overrides for this shot only — the saved Recipe is untouched', async () => {
      const { repos } = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ doseGrams: 18 })],
      });
      const dose = (await waitFor(() =>
        screen.getByTestId('prep-card-dose-input'),
      )) as HTMLInputElement;
      dose.value = '20';
      fireEvent.input(dose);
      fireEvent.blur(dose);
      // The input reflects the override...
      expect(dose.value).toBe('20');
      // ...but the persisted Recipe is unchanged.
      const r = await repos.recipes.get('rec-1');
      expect(r?.doseGrams).toBe(18);
    });

    it('shows the resolved profile title + chart when a Recipe has a profileId', async () => {
      const profile = mkProfileRecord({
        id: 'profile:c-plus',
        profile: {
          title: 'Best Practice C+',
          author: 'Decent',
          tank_temperature: 93,
          steps: [{ name: 'pour', pump: 'pressure', seconds: 20, pressure: 9 }],
        },
        isDefault: true,
      });
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: profile.id })],
        loadProfileById: () => Promise.resolve(profile),
      });
      const title = await waitFor(() =>
        screen.getByTestId('prep-card-profile-title'),
      );
      expect(title).toHaveTextContent('Best Practice C+');
      expect(
        screen.getByTestId('prep-card-profile-default-badge'),
      ).toBeInTheDocument();
      expect(screen.getByTestId('prep-card-profile-meta')).toHaveTextContent(
        'by Decent',
      );
      expect(screen.getByTestId('prep-card-profile-meta')).toHaveTextContent(
        'Tank 93.0 °C',
      );
      expect(
        screen.getByTestId('prep-card-profile-chart'),
      ).toBeInTheDocument();
    });

    it('falls back to "(missing profile — id)" when the loader returns null', async () => {
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: 'profile:ghost' })],
        loadProfileById: () => Promise.resolve(null),
      });
      const missing = await waitFor(() =>
        screen.getByTestId('prep-card-profile-missing'),
      );
      expect(missing).toHaveTextContent('missing profile — profile:ghost');
    });

    it('Change-profile dialog overrides the shot profile without touching the Recipe', async () => {
      const original = mkProfileRecord({
        id: 'profile:orig',
        profile: { title: 'Original' },
      });
      const swapped = mkProfileRecord({
        id: 'profile:swap',
        profile: { title: 'Swapped In' },
      });
      // loadProfileById serves whichever id the draft currently holds;
      // loadProfiles backs the picker dialog list.
      const byId: Record<string, ProfileRecord> = {
        'profile:orig': original,
        'profile:swap': swapped,
      };
      const { repos } = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: 'profile:orig' })],
        loadProfileById: (id) => Promise.resolve(byId[id] ?? null),
        loadProfiles: () => Promise.resolve([original, swapped]),
      });
      await waitFor(() =>
        expect(screen.getByTestId('prep-card-profile-title')).toHaveTextContent(
          'Original',
        ),
      );
      // Open the picker, choose the other profile.
      fireEvent.click(screen.getByTestId('prep-card-profile-change'));
      const row = await waitFor(() =>
        screen.getByTestId('profile-row-profile:swap-button'),
      );
      fireEvent.click(row);
      fireEvent.click(screen.getByTestId('profile-picker-choose'));

      // Prep card repaints to the swapped profile...
      await waitFor(() =>
        expect(screen.getByTestId('prep-card-profile-title')).toHaveTextContent(
          'Swapped In',
        ),
      );
      // ...and the saved Recipe still points at the original.
      const r = await repos.recipes.get('rec-1');
      expect(r?.profileId).toBe('profile:orig');
    });
  });

  describe('workflow push (gateway binding)', () => {
    const profileWithSteps = mkProfileRecord({
      id: 'profile:p1',
      profile: {
        title: 'Pushed Profile',
        target_volume: 50,
        steps: [{ name: 'pour', pump: 'pressure', seconds: 20, pressure: 9 }],
      },
    });

    it('pushes profile + context to the gateway once the profile resolves', async () => {
      const { onApplyWorkflow } = renderScreen({
        routines: [cappuccino()],
        recipes: [
          sampleRecipe({
            name: 'Wife’s',
            profileId: profileWithSteps.id,
            doseGrams: 18,
            grinderSetting: 4.5,
            targetYieldGrams: 36,
          }),
        ],
        loadProfileById: () => Promise.resolve(profileWithSteps),
      });
      await waitFor(() => expect(onApplyWorkflow).toHaveBeenCalled());
      const body = onApplyWorkflow.mock.calls.at(-1)![0];
      expect(body.name).toBe('Wife’s');
      expect(body.profile?.title).toBe('Pushed Profile');
      expect(body.context).toEqual({
        targetDoseWeight: 18,
        targetYield: 36,
        grinderSetting: '4.5', // gateway wants a string
        // No bean on this recipe → the coffee trio is cleared.
        coffeeName: null,
        coffeeRoaster: null,
        extras: null,
      });
    });

    it('stamps the recipe bean onto the shot context (name + roaster + extras.beanId)', async () => {
      const bean = {
        id: 'bean-7',
        roaster: 'Square Mile',
        name: 'Red Brick',
        decaf: false,
        archived: false,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      const { onApplyWorkflow } = renderScreen({
        routines: [cappuccino()],
        recipes: [
          sampleRecipe({
            profileId: 'profile:p1',
            beanId: 'bean-7',
            doseGrams: 18,
            targetYieldGrams: 36,
          }),
        ],
        loadProfileById: () => Promise.resolve(profileWithSteps),
        loadBeanById: () => Promise.resolve(bean),
      });
      await waitFor(() => {
        const body = onApplyWorkflow.mock.calls.at(-1)?.[0];
        expect(body?.context?.coffeeName).toBe('Red Brick');
        expect(body?.context?.coffeeRoaster).toBe('Square Mile');
        expect(body?.context?.extras).toEqual({ beanId: 'bean-7' });
      });
    });

    it('re-stamps the shot when the selected bean is renamed in the Beans drawer', async () => {
      let bean = {
        id: 'bean-7',
        roaster: 'Square Mile',
        name: 'Red Brick',
        decaf: false,
        archived: false,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      const list = vi.spyOn(api, 'beans').mockImplementation(async () => [bean]);
      const { onApplyWorkflow } = renderScreen({
        routines: [cappuccino()],
        recipes: [
          sampleRecipe({ profileId: 'profile:p1', beanId: 'bean-7' }),
        ],
        loadProfileById: () => Promise.resolve(profileWithSteps),
        loadBeanById: () => Promise.resolve(bean),
      });
      await screen.findByText('Red Brick');
      fireEvent.click(screen.getByTestId('prep-card-bean-change'));
      fireEvent.click(await screen.findByTestId('bean-picker-manage'));
      bean = { ...bean, name: 'Redder Brick' };
      fireEvent.click(await screen.findByTestId('beans-drawer-close'));
      await waitFor(() => {
        expect(screen.getByTestId('prep-card-bean-name')).toHaveTextContent(
          'Redder Brick',
        );
        expect(
          onApplyWorkflow.mock.calls.at(-1)?.[0]?.context?.coffeeName,
        ).toBe('Redder Brick');
      });
      list.mockRestore();
    });

    it('overrides the pushed profile target_volume from the draft', async () => {
      const { onApplyWorkflow } = renderScreen({
        routines: [cappuccino()],
        recipes: [
          sampleRecipe({
            profileId: profileWithSteps.id,
            targetVolumeMl: 42,
          }),
        ],
        loadProfileById: () => Promise.resolve(profileWithSteps),
      });
      await waitFor(() => expect(onApplyWorkflow).toHaveBeenCalled());
      const body = onApplyWorkflow.mock.calls.at(-1)![0];
      // Profile's own target_volume (50) replaced by the draft override (42).
      expect(body.profile?.target_volume).toBe(42);
    });

    it('sends the profile target_volume unchanged when the draft has no override', async () => {
      const { onApplyWorkflow } = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: profileWithSteps.id })],
        loadProfileById: () => Promise.resolve(profileWithSteps),
      });
      await waitFor(() => expect(onApplyWorkflow).toHaveBeenCalled());
      const body = onApplyWorkflow.mock.calls.at(-1)![0];
      expect(body.profile?.target_volume).toBe(50);
    });

    it('does NOT push when the recipe has no profile', async () => {
      const { onApplyWorkflow } = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: undefined })],
      });
      // Give the screen a beat to settle (resource + effects).
      await waitFor(() => screen.getByTestId('prep-card'));
      await Promise.resolve();
      expect(onApplyWorkflow).not.toHaveBeenCalled();
    });

    it('re-pushes after an in-prep edit, syncing the new value (Recipe untouched)', async () => {
      const { onApplyWorkflow, repos } = renderScreen({
        routines: [cappuccino()],
        recipes: [
          sampleRecipe({ profileId: profileWithSteps.id, doseGrams: 18 }),
        ],
        loadProfileById: () => Promise.resolve(profileWithSteps),
      });
      await waitFor(() => expect(onApplyWorkflow).toHaveBeenCalled());
      const dose = screen.getByTestId('prep-card-dose-input') as HTMLInputElement;
      dose.value = '20';
      fireEvent.input(dose);
      fireEvent.blur(dose);
      await waitFor(() => {
        const body = onApplyWorkflow.mock.calls.at(-1)![0];
        expect(body.context?.targetDoseWeight).toBe(20);
      });
      // Saved Recipe still has the original dose.
      const r = await repos.recipes.get('rec-1');
      expect(r?.doseGrams).toBe(18);
    });
  });

  describe('auto-stop mode', () => {
    const asProfile = mkProfileRecord({
      id: 'profile:as',
      profile: {
        title: 'AS',
        target_volume: 50,
        steps: [{ name: 'pour', pump: 'pressure', seconds: 20, pressure: 9 }],
      },
    });
    const asRecipe = () =>
      sampleRecipe({
        profileId: asProfile.id,
        doseGrams: 18,
        targetYieldGrams: 36,
        targetVolumeMl: 45,
      });
    const renderAs = (
      mode: import('../autoStop').AutoStopMode,
      scale: boolean,
    ) =>
      renderScreen({
        routines: [cappuccino()],
        recipes: [asRecipe()],
        loadProfileById: () => Promise.resolve(asProfile),
        scaleConnected: () => scale,
        autoStopMode: () => mode,
      });

    it('auto-stop on (default) sends both target values', async () => {
      const { onApplyWorkflow } = renderAs('auto', true);
      await waitFor(() => expect(onApplyWorkflow).toHaveBeenCalled());
      const body = onApplyWorkflow.mock.calls.at(-1)![0];
      expect(body.context?.targetYield).toBe(36);
      expect(body.profile?.target_volume).toBe(45);
    });

    it('global Manual → no auto-stop (both targets cleared)', async () => {
      const { onApplyWorkflow } = renderAs('off', true);
      await waitFor(() => expect(onApplyWorkflow).toHaveBeenCalled());
      const body = onApplyWorkflow.mock.calls.at(-1)![0];
      expect(body.context?.targetYield).toBe(0);
      expect(body.profile?.target_volume).toBe(0);
    });

    it('unchecking Auto-stop clears the targets', async () => {
      const { onApplyWorkflow } = renderAs('auto', true);
      const check = (await waitFor(() =>
        screen.getByTestId('autostop-check'),
      )) as HTMLInputElement;
      expect(check.checked).toBe(true);
      fireEvent.click(check);
      await waitFor(() => {
        const body = onApplyWorkflow.mock.calls.at(-1)![0];
        expect(body.context?.targetYield).toBe(0);
        expect(body.profile?.target_volume).toBe(0);
      });
    });

    it('auto-stop names the yield target with a scale', async () => {
      renderAs('auto', true);
      expect(
        await waitFor(() => screen.getByTestId('prep-card-autostop')),
      ).toHaveTextContent(/auto-stop at yield/i);
    });

    it('auto-stop names the volume target without a scale', async () => {
      renderAs('auto', false);
      expect(
        await waitFor(() => screen.getByTestId('prep-card-autostop')),
      ).toHaveTextContent(/auto-stop at volume/i);
    });

    it('treats a 0 volume target as “no limit” — disables the auto-stop control', async () => {
      renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe({ profileId: asProfile.id, targetVolumeMl: 0 })],
        loadProfileById: () => Promise.resolve(asProfile),
        scaleConnected: () => false,
      });
      const autostop = await waitFor(() =>
        screen.getByTestId('prep-card-autostop'),
      );
      expect(autostop).toHaveTextContent(/set a target/i);
      expect(autostop).not.toHaveTextContent(/0\s*mL/i);
    });

    it('warns when the global default cannot apply to the scale state', async () => {
      // Global 'By weight' but no scale → auto-stops by volume + warns.
      renderAs('weight', false);
      expect(
        await waitFor(() => screen.getByTestId('autostop-warning')),
      ).toBeInTheDocument();
      expect(screen.getByTestId('prep-card-autostop')).toHaveTextContent(
        /auto-stop at volume/i,
      );
    });
  });

  describe('non-brew prep', () => {
    const baseShot: ShotSettingsSnapshot = {
      steamSetting: 0,
      targetSteamTemp: 150,
      targetSteamDuration: 99,
      targetHotWaterTemp: 85,
      targetHotWaterVolume: 100,
      targetHotWaterDuration: 35,
      targetShotVolume: 36,
      groupTemp: 94,
    };

    const PITCHERS: Pitcher[] = [
      {
        id: 'p-small',
        name: 'Small',
        capacityMl: 350,
        steamDurationSec: 30,
        steamTempC: 150,
        steamFlow: 0.8,
      },
      {
        id: 'p-large',
        name: 'Large',
        capacityMl: 600,
        steamDurationSec: 50,
        steamTempC: 160,
        steamFlow: 1.2,
      },
    ];

    const steamRoutine = () => ({
      id: 'bev-cap',
      name: 'Cappuccino',
      steps: [routineStep('steam', {}, 'step-steam')],
    });

    const sliderValue = (testId: string): string =>
      (screen.getByTestId(testId) as HTMLInputElement).value;

    it('defaults to the recipe\'s pitcher and seeds the duration slider', async () => {
      renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-large' })],
        loadPitchers: () => Promise.resolve(PITCHERS),
      });
      await waitFor(() => screen.getByTestId('steam-param-duration'));
      // The recipe's pitcher chip is selected; both chips are offered.
      expect(screen.getByTestId('pitcher-p-small')).toBeInTheDocument();
      expect(screen.getByTestId('pitcher-p-large')).toHaveAttribute(
        'data-selected',
        'true',
      );
      // Duration reflects the large pitcher; there is no temperature slider.
      expect(sliderValue('steam-param-duration')).toBe('50');
      expect(screen.queryByTestId('steam-param-temp')).not.toBeInTheDocument();
    });

    it('seeds the pitcher params without waiting on machineSettings (slow BLE read)', async () => {
      // Regression: the params section was gated on machineSettings.loading
      // even for the pitcher path, leaving Duration/Flow/Steam-temp blank for
      // ~1-2s on real hardware. With a recipe pitcher, it must seed immediately
      // even if the machine-settings read never resolves.
      renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-large' })],
        loadPitchers: () => Promise.resolve(PITCHERS),
        loadMachineSettings: () => new Promise(() => {}), // never resolves
      });
      // Duration appears from the pitcher (50) without the machine read.
      await waitFor(() =>
        expect(sliderValue('steam-param-duration')).toBe('50'),
      );
    });

    it('hides the flow slider unless the pref is on', async () => {
      renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-large' })],
        loadPitchers: () => Promise.resolve(PITCHERS),
      });
      await waitFor(() => screen.getByTestId('steam-param-duration'));
      expect(screen.queryByTestId('steam-param-flow')).not.toBeInTheDocument();
    });

    it('shows the flow slider when the pref is on', async () => {
      renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-large' })],
        loadPitchers: () => Promise.resolve(PITCHERS),
        showFlowSlider: () => true,
      });
      await waitFor(() => screen.getByTestId('steam-param-flow'));
      expect(sliderValue('steam-param-flow')).toBe('1.2');
    });

    it('seeds the duration slider from the machine when no pitcher is named', async () => {
      renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe()],
        shotSettingsSnap: baseShot, // duration 99 / temp 150
        loadMachineSettings: () => Promise.resolve({ steamFlow: 0.6 }),
        loadPitchers: () => Promise.resolve(PITCHERS),
        showFlowSlider: () => true,
      });
      await waitFor(() => screen.getByTestId('steam-param-duration'));
      // No chip selected; sliders show the machine's current settings.
      expect(screen.getByTestId('pitcher-p-small')).not.toHaveAttribute(
        'data-selected',
      );
      expect(sliderValue('steam-param-duration')).toBe('99');
      expect(sliderValue('steam-param-flow')).toBe('0.6');
    });

    it('does not write any steam settings when no pitcher is chosen', async () => {
      const env = renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe()],
        shotSettingsSnap: baseShot,
        loadPitchers: () => Promise.resolve(PITCHERS),
      });
      await waitFor(() => screen.getByTestId('steam-param-duration'));
      fireEvent.click(screen.getByTestId('prep-card-start'));
      await waitFor(() =>
        expect(env.requestState).toHaveBeenCalledWith('steam'),
      );
      // No pitcher + untouched → machine keeps its current steam settings.
      expect(env.updateShotSettings).not.toHaveBeenCalled();
      expect(env.updateMachineSettings).not.toHaveBeenCalled();
    });

    it('selecting a pitcher loads its values into the sliders', async () => {
      renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-small' })],
        loadPitchers: () => Promise.resolve(PITCHERS),
      });
      await waitFor(() => screen.getByTestId('steam-param-duration'));
      expect(sliderValue('steam-param-duration')).toBe('30');
      fireEvent.click(screen.getByTestId('pitcher-p-large'));
      expect(screen.getByTestId('pitcher-p-large')).toHaveAttribute(
        'data-selected',
        'true',
      );
      expect(sliderValue('steam-param-duration')).toBe('50');
    });

    it('editing a slider detaches from the pitcher and applies the custom value', async () => {
      const env = renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-small' })],
        shotSettingsSnap: baseShot,
        loadPitchers: () => Promise.resolve(PITCHERS),
      });
      const dur = (await waitFor(() =>
        screen.getByTestId('steam-param-duration'),
      )) as HTMLInputElement;
      // Recipe seeded small (selected).
      expect(screen.getByTestId('pitcher-p-small')).toHaveAttribute(
        'data-selected',
        'true',
      );
      // Drag the duration slider → pitcher deselects.
      dur.value = '42';
      fireEvent.input(dur);
      fireEvent.pointerUp(dur);
      expect(screen.getByTestId('pitcher-p-small')).not.toHaveAttribute(
        'data-selected',
      );

      fireEvent.click(screen.getByTestId('prep-card-start'));
      await waitFor(() => expect(env.updateShotSettings).toHaveBeenCalled());
      // Steam params push reactively during prep (so a physical-button start
      // gets them too), so there may be several calls — the latest reflects
      // the value in effect at Start.
      const body = env.updateShotSettings.mock.calls.at(-1)![0] as ShotSettingsSnapshot;
      // Custom duration applied via the prep; the temp is owned by the steam
      // controller and reported through the steam context (small pitcher = 150).
      expect(body.targetSteamDuration).toBe(42);
      expect(env.onSteamContext).toHaveBeenLastCalledWith({
        active: true,
        targetTemp: 150,
      });
    });

    it('applies the chosen pitcher\'s params before steaming', async () => {
      const env = renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-small' })],
        shotSettingsSnap: baseShot,
        loadPitchers: () => Promise.resolve(PITCHERS),
      });
      // Switch from the recipe default (small) to large, then start.
      fireEvent.click(await waitFor(() => screen.getByTestId('pitcher-p-large')));
      fireEvent.click(screen.getByTestId('prep-card-start'));

      await waitFor(() => expect(env.updateShotSettings).toHaveBeenCalled());
      // Latest push reflects the chosen pitcher (large) at Start.
      const body = env.updateShotSettings.mock.calls.at(-1)![0] as ShotSettingsSnapshot;
      // shotSettings carries duration; the temp goes through the steam context
      // to the controller (large pitcher = 160).
      expect(body.targetSteamDuration).toBe(50);
      expect(env.onSteamContext).toHaveBeenLastCalledWith({
        active: true,
        targetTemp: 160,
      });
      // Flow rides machineSettings, not shotSettings.
      await waitFor(() =>
        expect(env.updateMachineSettings).toHaveBeenCalledWith({
          steamFlow: 1.2,
        }),
      );
      await waitFor(() =>
        expect(env.requestState).toHaveBeenCalledWith('steam'),
      );
    });

    it('pushes edited steam params during prep, before Start (physical-button start)', async () => {
      // Regression: a physical GHC steam-button start bypasses the app's Start
      // button, so params must already be on the firmware. Editing the duration
      // should push to the gateway without any Start click.
      const env = renderScreen({
        routines: [steamRoutine()],
        recipes: [sampleRecipe({ pitcherId: 'p-small' })],
        shotSettingsSnap: baseShot,
        loadPitchers: () => Promise.resolve(PITCHERS),
      });
      const dur = (await waitFor(() =>
        screen.getByTestId('steam-param-duration'),
      )) as HTMLInputElement;
      dur.value = '47';
      fireEvent.input(dur);
      fireEvent.pointerUp(dur);

      // No Start click. The edited value reaches the gateway anyway.
      await waitFor(() => {
        const body = env.updateShotSettings.mock.calls.at(-1)?.[0] as
          | ShotSettingsSnapshot
          | undefined;
        expect(body?.targetSteamDuration).toBe(47);
      });
      expect(env.requestState).not.toHaveBeenCalled();
    });

    it('shows a "no prep needed" caption for water and flush', async () => {
      renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('flush', {}, 'step-flush')],
          },
        ],
        recipes: [sampleRecipe()],
      });
      const card = await waitFor(() => screen.getByTestId('prep-card'));
      expect(card).toHaveTextContent(/no prep needed/i);
    });

    describe('steam temp readout (target + live "now")', () => {
      // The p-large pitcher seeds a 160°C target, so the ±10% readiness band
      // is 16°C wide → ready anywhere from 144 to 176°C.
      const steamSnap = (steamTemperature: number): MachineSnapshot => ({
        ...snapshotWithState('idle'),
        steamTemperature,
      });
      const renderSteam = (boilerTemp?: number) => {
        const env = renderScreen({
          routines: [steamRoutine()],
          recipes: [sampleRecipe({ pitcherId: 'p-large' })],
          loadPitchers: () => Promise.resolve(PITCHERS),
        });
        if (boilerTemp !== undefined) env.setMachineSnap(steamSnap(boilerTemp));
        return env;
      };

      it('heads the block "Steam targets"', async () => {
        renderSteam(150);
        expect(
          await waitFor(() => screen.getByTestId('steam-params')),
        ).toHaveTextContent(/steam targets/i);
      });

      it('shows the target as the headline, with the live temp only on the "now" line', async () => {
        renderSteam(120);
        // Target (160) is the read-only value even though the boiler is at 120.
        expect(
          await waitFor(() => screen.getByTestId('steam-machine')),
        ).toHaveTextContent('160 °C');
        expect(screen.getByTestId('steam-temp-now')).toHaveTextContent(
          'now 120°C',
        );
      });

      it('hides the "now" line when there is no machine snapshot', async () => {
        renderScreen({
          routines: [steamRoutine()],
          recipes: [sampleRecipe({ pitcherId: 'p-large' })],
          loadPitchers: () => Promise.resolve(PITCHERS),
        });
        await waitFor(() => screen.getByTestId('steam-param-duration'));
        expect(screen.queryByTestId('steam-temp-now')).not.toBeInTheDocument();
      });

      it('hides the "now" line when the boiler reads 0 (off / no data)', async () => {
        renderSteam(0);
        await waitFor(() => screen.getByTestId('steam-param-duration'));
        expect(screen.queryByTestId('steam-temp-now')).not.toBeInTheDocument();
      });

      it('reads "warming" (amber, no check) outside ±10%', async () => {
        renderSteam(120); // delta 40 > 16
        const now = await waitFor(() => screen.getByTestId('steam-temp-now'));
        expect(now).toHaveTextContent('now 120°C');
        expect(now).not.toHaveTextContent('✓');
        expect(now).toHaveClass('rstat__now--warm');
        expect(now).not.toHaveClass('rstat__now--ready');
      });

      it('reads "ready" (green, check) within ±10% below target', async () => {
        renderSteam(150); // delta 10 ≤ 16
        const now = await waitFor(() => screen.getByTestId('steam-temp-now'));
        expect(now).toHaveTextContent('now 150°C');
        expect(now).toHaveTextContent('✓');
        expect(now).toHaveClass('rstat__now--ready');
        expect(now).not.toHaveClass('rstat__now--warm');
      });

      it('reads "ready" when overshooting above target (one-sided)', async () => {
        renderSteam(190); // well above target 160 — still ready, can't cool fast
        expect(
          await waitFor(() => screen.getByTestId('steam-temp-now')),
        ).toHaveClass('rstat__now--ready');
      });

      it('treats exactly ±10% as ready (inclusive boundary)', async () => {
        renderSteam(144); // delta 16 == 160 * 0.1
        expect(
          await waitFor(() => screen.getByTestId('steam-temp-now')),
        ).toHaveClass('rstat__now--ready');
      });

      it('reads "warming" just outside the ±10% boundary', async () => {
        renderSteam(143); // delta 17 > 16
        expect(
          await waitFor(() => screen.getByTestId('steam-temp-now')),
        ).toHaveClass('rstat__now--warm');
      });

      it('flips warming → ready live as the boiler heats', async () => {
        const env = renderSteam(120);
        const now = await waitFor(() => screen.getByTestId('steam-temp-now'));
        expect(now).toHaveClass('rstat__now--warm');
        env.setMachineSnap(steamSnap(158)); // delta 2 ≤ 16
        await waitFor(() =>
          expect(screen.getByTestId('steam-temp-now')).toHaveClass(
            'rstat__now--ready',
          ),
        );
        expect(screen.getByTestId('steam-temp-now')).toHaveTextContent(
          'now 158°C',
        );
      });
    });

    describe('steam Start readiness lock', () => {
      // p-large seeds a 160°C target → ±10% band = 144–176.
      const steamSnap = (steamTemperature: number): MachineSnapshot => ({
        ...snapshotWithState('idle'),
        steamTemperature,
      });
      const renderSteam = (boilerTemp?: number) => {
        const env = renderScreen({
          routines: [steamRoutine()],
          recipes: [sampleRecipe({ pitcherId: 'p-large' })],
          loadPitchers: () => Promise.resolve(PITCHERS),
        });
        if (boilerTemp !== undefined) env.setMachineSnap(steamSnap(boilerTemp));
        return env;
      };

      it('locks Start (amber "Heating steam…") while below the ±10% band', async () => {
        renderSteam(120); // delta 40 > 16
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        await waitFor(() => expect(start).toBeDisabled());
        expect(start).toHaveAttribute('data-steam-not-ready', 'true');
        expect(start).toHaveTextContent(/heating steam/i);
      });

      it('unlocks Start ("Start steam") once within the ±10% band', async () => {
        renderSteam(150); // delta 10 ≤ 16
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        await waitFor(() => expect(start).not.toBeDisabled());
        expect(start).not.toHaveAttribute('data-steam-not-ready');
        expect(start).toHaveTextContent(/start steam/i);
      });

      it('does not lock Start above the target (one-sided — steam is usable hot)', async () => {
        renderSteam(190); // well above target 160
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        await waitFor(() => expect(start).not.toBeDisabled());
        expect(start).not.toHaveAttribute('data-steam-not-ready');
        expect(start).toHaveTextContent(/start steam/i);
      });

      it('fails open: Start enabled when the boiler temp is unknown (no snapshot)', async () => {
        renderSteam(); // machine.latest() === null
        await waitFor(() => screen.getByTestId('steam-param-duration'));
        const start = screen.getByTestId('prep-card-start');
        expect(start).not.toBeDisabled();
        expect(start).not.toHaveAttribute('data-steam-not-ready');
      });

      it('fails open: Start enabled when the boiler reads 0 (off / no data)', async () => {
        renderSteam(0);
        await waitFor(() => screen.getByTestId('steam-param-duration'));
        expect(screen.getByTestId('prep-card-start')).not.toBeDisabled();
      });

      it('unlocks Start live as the boiler heats into the band', async () => {
        const env = renderSteam(120);
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        await waitFor(() => expect(start).toBeDisabled());
        env.setMachineSnap(steamSnap(155)); // delta 5 ≤ 16
        await waitFor(() =>
          expect(screen.getByTestId('prep-card-start')).not.toBeDisabled(),
        );
      });

      it('does not gate a brew step on steam temp (steam-step-only)', async () => {
        const env = renderScreen({
          routines: [
            {
              id: 'bev-cap',
              name: 'Cappuccino',
              steps: [routineStep('brew', {}, 'step-brew')],
            },
          ],
          recipes: [sampleRecipe()],
        });
        env.setMachineSnap(steamSnap(120)); // cold steam boiler
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        expect(start).not.toHaveAttribute('data-steam-not-ready');
        expect(start).not.toBeDisabled();
      });
    });

    describe('steam Off — inline "Turn on steam"', () => {
      const steamSnap = (steamTemperature: number): MachineSnapshot => ({
        ...snapshotWithState('idle'),
        steamTemperature,
      });
      const renderMode = (mode: SteamMode) => {
        const env = renderScreen({
          routines: [steamRoutine()],
          recipes: [sampleRecipe({ pitcherId: 'p-large' })], // target 160
          loadPitchers: () => Promise.resolve(PITCHERS),
          steamMode: () => mode,
        });
        env.setMachineSnap(steamSnap(120)); // cold boiler
        return env;
      };

      it('offers an enabled "Turn on steam" when steam is Off', async () => {
        renderMode('off');
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        expect(start).toHaveTextContent(/turn on steam/i);
        expect(start).toHaveAttribute('data-steam-off', 'true');
        expect(start).not.toBeDisabled();
      });

      it('tapping "Turn on steam" flips steam on', async () => {
        const env = renderMode('off');
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        fireEvent.click(start);
        expect(env.onTurnOnSteam).toHaveBeenCalled();
      });

      it('On mode shows the heating lock, not "Turn on steam"', async () => {
        renderMode('on'); // cold boiler + mode On → heating
        const start = await waitFor(() => screen.getByTestId('prep-card-start'));
        expect(start).not.toHaveAttribute('data-steam-off');
        expect(start).toHaveTextContent(/heating steam/i);
        expect(start).toBeDisabled();
      });
    });
  });

  describe('state machine — single step', () => {
    it('Start fires requestState with the matching gateway state', async () => {
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      await waitFor(() => expect(env.requestState).toHaveBeenCalledWith('espresso'));
    });

    it('prep card shows "in progress" once Start is tapped', async () => {
      renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      await waitFor(() =>
        expect(screen.getByTestId('prep-card-running')).toBeInTheDocument(),
      );
      expect(screen.queryByTestId('prep-card-start')).not.toBeInTheDocument();
    });

    it('advances to done when the gateway enters then leaves the target state', async () => {
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [
              routineStep('brew', {}, 'step-brew'),
              routineStep('steam', {}, 'step-steam'),
            ],
          },
        ],
        recipes: [sampleRecipe()],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));

      // Gateway enters 'espresso'.
      env.setMachineSnap(snapshotWithState('espresso'));
      await waitFor(() =>
        expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
          'data-variant',
          'current',
        ),
      );
      // Then leaves it → step done, screen pivots to step 2 (steam).
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() =>
        expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
          'data-variant',
          'done',
        ),
      );
      // Step 2 (steam) is now current — prep card switched.
      expect(screen.getByTestId('step-bar-item-1')).toHaveAttribute(
        'data-variant',
        'current',
      );
      // Heading text now lives in two adjacent elements ("Prep for" / "Steam")
      // so concatenated textContent collapses the whitespace — match flexibly.
      expect(screen.getByTestId('prep-card')).toHaveTextContent(
        /prep\s*for\s*steam/i,
      );
    });

    it('adopts a physically-started step (no app Start) and advances', async () => {
      // GHC machines: the app Start only arms; the user begins with the
      // physical button, so the step enters its target state without ever
      // passing through `requested`. The step must still advance.
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [
              routineStep('brew', {}, 'step-brew'),
              routineStep('steam', {}, 'step-steam'),
            ],
          },
        ],
        recipes: [sampleRecipe()],
      });
      // Wait for the prep card, then DO NOT click Start — simulate the
      // machine entering espresso on its own (physical GHC start).
      await waitFor(() => screen.getByTestId('prep-card-start'));
      env.setMachineSnap(snapshotWithState('espresso'));
      // Step is adopted as running: prep card flips to "in progress".
      await waitFor(() =>
        expect(screen.getByTestId('prep-card-running')).toBeInTheDocument(),
      );
      expect(screen.queryByTestId('prep-card-start')).not.toBeInTheDocument();
      // Leaving the state advances exactly as the app-started path does.
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() =>
        expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
          'data-variant',
          'done',
        ),
      );
      expect(screen.getByTestId('step-bar-item-1')).toHaveAttribute(
        'data-variant',
        'current',
      );
    });

    it('does not adopt an out-of-order operation that mismatches the step', async () => {
      // Current step is brew; the machine enters steam (out of order). The
      // brew step must NOT be adopted — advancement only matches the current
      // step's target state.
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [
              routineStep('brew', {}, 'step-brew'),
              routineStep('steam', {}, 'step-steam'),
            ],
          },
        ],
        recipes: [sampleRecipe()],
      });
      const start = await waitFor(() => screen.getByTestId('prep-card-start'));
      // Mismatched op (steam) while the brew step is current.
      env.setMachineSnap(snapshotWithState('steam'));
      // The brew step stays pending: Start button still shown, no "in progress".
      await Promise.resolve();
      expect(start).toBeInTheDocument();
      expect(screen.queryByTestId('prep-card-running')).not.toBeInTheDocument();
      expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
        'data-variant',
        'current',
      );
    });
  });

  describe('skipping', () => {
    it('clicking a future step jumps past intermediate ones and marks them skipped', async () => {
      renderScreen({ routines: [cappuccino()], recipes: [sampleRecipe()] });
      await waitFor(() => screen.getByTestId('step-bar'));

      // Click step 3 (index 2 / steam) directly from idle. Skips step 1 (brew)
      // and step 2 (flush).
      fireEvent.click(screen.getByTestId('step-bar-button-2'));

      await waitFor(() =>
        expect(screen.getByTestId('step-bar-item-2')).toHaveAttribute(
          'data-variant',
          'current',
        ),
      );
      expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
        'data-variant',
        'skipped',
      );
      expect(screen.getByTestId('step-bar-item-1')).toHaveAttribute(
        'data-variant',
        'skipped',
      );
    });
  });

  describe('post-brew', () => {
    it('shows the post-brew view after the last step ends', async () => {
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      env.setMachineSnap(snapshotWithState('espresso'));
      env.setMachineSnap(snapshotWithState('idle'));

      await waitFor(() => screen.getByTestId('post-brew-view'));
      expect(screen.queryByTestId('prep-card')).not.toBeInTheDocument();
    });

    it('steam-only routine: returns to Home (no shot summary) when it ends', async () => {
      const env = renderScreen({
        recipeId: 'explore-steam',
        routines: [
          {
            id: 'explore-steam-routine',
            name: 'Steam',
            steps: [routineStep('steam', {}, 'explore-steam-step')],
          },
        ],
        recipes: [
          {
            id: 'explore-steam',
            name: 'Steam',
            routineId: 'explore-steam-routine',
            overrides: {},
          },
        ],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      // Steam runs, then the machine leaves steam → step done → finished.
      env.setMachineSnap(snapshotWithState('steam'));
      env.setMachineSnap(snapshotWithState('idle'));

      // No espresso shot happened, so we exit to Home rather than showing the
      // (stale) post-brew summary.
      await waitFor(() => expect(env.onExit).toHaveBeenCalled());
      expect(screen.queryByTestId('post-brew-view')).not.toBeInTheDocument();
    });

    it('Brew again resets to step 1', async () => {
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      env.setMachineSnap(snapshotWithState('espresso'));
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() => screen.getByTestId('post-brew-view'));

      fireEvent.click(screen.getByTestId('post-brew-brew-again'));
      await waitFor(() => screen.getByTestId('prep-card'));
      expect(screen.getByTestId('step-bar-item-0')).toHaveAttribute(
        'data-variant',
        'current',
      );
    });

    it('Done calls onExit', async () => {
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      env.setMachineSnap(snapshotWithState('espresso'));
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() => screen.getByTestId('post-brew-view'));

      fireEvent.click(screen.getByTestId('post-brew-done'));
      expect(env.onExit).toHaveBeenCalledOnce();
    });

    it('shows empty copy when no shot data is available', async () => {
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
        // no optimisticShot, fetchers reject → null
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      env.setMachineSnap(snapshotWithState('espresso'));
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() => screen.getByTestId('post-brew-view'));
      await waitFor(() =>
        expect(screen.getByTestId('post-brew-empty')).toBeInTheDocument(),
      );
    });

    it('renders the result summary (headline, stats, targets) from the shot', async () => {
      const mkMeas = (
        tSec: number,
        flow: number,
        pressure: number,
        weight: number,
      ): GatewayShotMeasurement => ({
        machine: {
          timestamp: new Date(
            Date.UTC(2026, 4, 27, 8, 0, tSec),
          ).toISOString(),
          flow,
          pressure,
          mixTemperature: 92,
          groupTemperature: 92,
        },
        scale: { weight },
      });
      const shot: GatewayShotRecord = {
        id: 'shot-xyz',
        timestamp: '2026-05-27T08:00:10.000Z',
        workflow: {
          name: 'Cappuccino',
          profile: { title: 'Best Practice C+', target_volume: 50 },
          context: {
            targetDoseWeight: 18,
            targetYield: 36,
            coffeeName: 'Brazil',
          },
        },
        measurements: [
          mkMeas(0, 0.5, 2, 0),
          mkMeas(1, 2.5, 9.1, 20),
          mkMeas(2, 2.0, 8.0, 35.8),
        ],
      };
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
        // optimistic record paints immediately; fetchers reject → stays optimistic
        optimisticShot: shot,
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      env.setMachineSnap(snapshotWithState('espresso'));
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() => screen.getByTestId('post-brew-view'));

      // Review identity: the field-card review surface (capture columns +
      // rating) marks this as the completed shot, not a live-view clone. Now
      // the same field-card layout as the history detail (chartSide).
      expect(screen.getByTestId('post-brew-capture')).toBeInTheDocument();
      expect(screen.getByTestId('post-brew-rating')).toBeInTheDocument();
      const headline = await waitFor(() =>
        screen.getByTestId('post-brew-headline'),
      );
      expect(headline).toHaveTextContent('Best Practice C+');
      // Dose is now an inline-editable field, seeded from the derived dose.
      expect(screen.getByTestId('post-brew-dose-input')).toHaveValue('18');
      // Yield is now inline-editable, seeded from the measured last scale
      // weight (35.8); target still shown separately.
      expect(screen.getByTestId('post-brew-yield-input')).toHaveValue('35.8');
      expect(
        screen.getByTestId('post-brew-stat-yield-target'),
      ).toHaveTextContent('target 36');
      // Time is the header hero now, not a readout cell.
      expect(screen.getByTestId('post-brew-time')).toHaveTextContent('2');
      expect(
        screen.getByTestId('post-brew-stat-peak-pressure'),
      ).toHaveTextContent('9.1 bar');
      expect(
        screen.getByTestId('post-brew-stat-peak-flow'),
      ).toHaveTextContent('2.5 mL/s');
      // Volume = 2.5 + 2.0 = 4.5 → "4 mL" (0 digits). Target 50 mL shown.
      expect(screen.getByTestId('post-brew-stat-volume')).toHaveTextContent(
        'mL',
      );
      expect(
        screen.getByTestId('post-brew-stat-volume-target'),
      ).toHaveTextContent('target 50 mL');
    });

    it('legend toggles trace visibility (aria-pressed flips)', async () => {
      const shot: GatewayShotRecord = {
        id: 'shot-leg',
        timestamp: '2026-05-27T08:00:10.000Z',
        workflow: { name: 'Cappuccino', profile: { title: 'C+' } },
        measurements: [
          {
            machine: {
              timestamp: '2026-05-27T08:00:00.000Z',
              flow: 2,
              pressure: 9,
              mixTemperature: 92,
              groupTemperature: 92,
            },
            scale: { weight: 30 },
          },
          {
            machine: {
              timestamp: '2026-05-27T08:00:02.000Z',
              flow: 2,
              pressure: 9,
              mixTemperature: 92,
              groupTemperature: 92,
            },
            scale: { weight: 36 },
          },
        ],
      };
      const env = renderScreen({
        routines: [
          {
            id: 'bev-cap',
            name: 'Cappuccino',
            steps: [routineStep('brew', {}, 'step-brew')],
          },
        ],
        recipes: [sampleRecipe()],
        optimisticShot: shot,
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('prep-card-start')));
      env.setMachineSnap(snapshotWithState('espresso'));
      env.setMachineSnap(snapshotWithState('idle'));
      const toggle = await waitFor(() =>
        screen.getByTestId('post-brew-legend-pressure'),
      );
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
    });
  });

  describe('post-brew annotations', () => {
    const brewOnly = () => [
      {
        id: 'bev-cap',
        name: 'Cappuccino',
        steps: [routineStep('brew', {}, 'step-brew')],
      },
    ];

    const gatewaySummary = (
      over: Partial<GatewayShotSummary> = {},
    ): GatewayShotSummary => ({
      id: 'shot-real',
      timestamp: '2026-05-27T08:00:10.000Z',
      workflow: {
        name: 'Cappuccino',
        profile: { title: 'Best Practice C+' },
        context: { targetDoseWeight: 18 },
      },
      ...over,
    });

    const driveToResult = async (
      env: ReturnType<typeof renderScreen>,
    ): Promise<void> => {
      fireEvent.click(
        await waitFor(() => screen.getByTestId('prep-card-start')),
      );
      env.setMachineSnap(snapshotWithState('espresso'));
      env.setMachineSnap(snapshotWithState('idle'));
      await waitFor(() => screen.getByTestId('post-brew-view'));
    };

    it('auto-saves the enjoyment rating against the real gateway shot id', async () => {
      const env = renderScreen({
        routines: brewOnly(),
        recipes: [sampleRecipe()],
        fetchLatestShot: () => Promise.resolve(gatewaySummary()),
      });
      await driveToResult(env);

      // Tap the 4th tier face → preset 75 ("Good").
      const tier = await waitFor(() =>
        screen.getByTestId('post-brew-rating-tier-4'),
      );
      fireEvent.click(tier);

      await waitFor(() =>
        expect(env.updateShot).toHaveBeenCalledWith(
          'shot-real',
          expect.objectContaining({
            annotations: expect.objectContaining({ enjoyment: 75 }),
          }),
        ),
      );
      // Rating-only save must not assert a measured dose it never captured.
      expect(env.updateShot).not.toHaveBeenCalledWith(
        'shot-real',
        expect.objectContaining({
          annotations: expect.objectContaining({
            actualDoseWeight: expect.anything(),
          }),
        }),
      );
    });

    it('auto-saves tasting notes', async () => {
      const env = renderScreen({
        routines: brewOnly(),
        recipes: [sampleRecipe()],
        fetchLatestShot: () => Promise.resolve(gatewaySummary()),
      });
      await driveToResult(env);

      const notes = await waitFor(() => screen.getByTestId('post-brew-notes'));
      fireEvent.input(notes, { target: { value: 'Bright, jammy' } });

      await waitFor(() =>
        expect(env.updateShot).toHaveBeenCalledWith(
          'shot-real',
          expect.objectContaining({
            annotations: expect.objectContaining({
              espressoNotes: 'Bright, jammy',
            }),
          }),
        ),
      );
    });

    it('auto-saves the drinker to workflow.context', async () => {
      const env = renderScreen({
        routines: brewOnly(),
        recipes: [sampleRecipe()],
        fetchLatestShot: () => Promise.resolve(gatewaySummary()),
      });
      await driveToResult(env);

      const drinker = await waitFor(() => screen.getByTestId('post-brew-drinker'));
      fireEvent.input(drinker, { target: { value: 'Maya' } });

      await waitFor(() =>
        expect(env.updateShot).toHaveBeenCalledWith(
          'shot-real',
          expect.objectContaining({
            workflow: {
              context: expect.objectContaining({ drinkerName: 'Maya' }),
            },
          }),
        ),
      );
    });

    it('saves a corrected actual dose only after it is edited', async () => {
      const env = renderScreen({
        routines: brewOnly(),
        recipes: [sampleRecipe()],
        fetchLatestShot: () => Promise.resolve(gatewaySummary()),
      });
      await driveToResult(env);

      const dose = await waitFor(() =>
        screen.getByTestId('post-brew-dose-input'),
      );
      // Seeded from the target dose (18) for display.
      expect(dose).toHaveValue('18');
      fireEvent.input(dose, { target: { value: '18.4' } });
      fireEvent.blur(dose);

      await waitFor(() =>
        expect(env.updateShot).toHaveBeenCalledWith(
          'shot-real',
          expect.objectContaining({
            annotations: expect.objectContaining({ actualDoseWeight: 18.4 }),
          }),
        ),
      );
    });

    it('marks the capture Saved after a successful write', async () => {
      const env = renderScreen({
        routines: brewOnly(),
        recipes: [sampleRecipe()],
        fetchLatestShot: () => Promise.resolve(gatewaySummary()),
      });
      await driveToResult(env);

      const tier = await waitFor(() =>
        screen.getByTestId('post-brew-rating-tier-3'),
      );
      fireEvent.click(tier);

      await waitFor(() =>
        expect(screen.getByTestId('post-brew-save-state')).toHaveAttribute(
          'data-state',
          'saved',
        ),
      );
    });

    it('holds the save while only the optimistic record is on screen', async () => {
      const optimistic: GatewayShotRecord = {
        id: 'optimistic-synthetic',
        timestamp: '2026-05-27T08:00:10.000Z',
        workflow: { name: 'Cappuccino', profile: { title: 'C+' } },
        measurements: [],
      };
      const env = renderScreen({
        routines: brewOnly(),
        recipes: [sampleRecipe()],
        optimisticShot: optimistic,
        // fetchLatestShot rejects (default) → gateway never catches up, so
        // there is no real id to annotate.
      });
      await driveToResult(env);

      const tier = await waitFor(() =>
        screen.getByTestId('post-brew-rating-tier-4'),
      );
      fireEvent.click(tier);

      // Let the (zero-delay) debounce + bounded poll churn.
      await Promise.resolve();
      await Promise.resolve();

      expect(env.updateShot).not.toHaveBeenCalled();
      expect(screen.getByTestId('post-brew-save-state')).toHaveAttribute(
        'data-state',
        'saving',
      );
    });
  });

  describe('back arrow', () => {
    it('clicking back calls onExit', async () => {
      const env = renderScreen({
        routines: [cappuccino()],
        recipes: [sampleRecipe()],
      });
      fireEvent.click(await waitFor(() => screen.getByTestId('brew-back-button')));
      expect(env.onExit).toHaveBeenCalledOnce();
    });
  });
});

describe('RecipeBrewScreen — hot water prep', () => {
  const VESSELS = [
    { id: 'v-cup', name: 'Cup', capacityMl: 150, flow: 6 },
    { id: 'v-mug', name: 'Mug', capacityMl: 300, flow: 4 },
  ];
  const waterSetup = (
    over: Parameters<typeof renderScreen>[0] extends infer T ? Partial<T> : never = {},
  ) =>
    renderScreen({
      routines: [
        {
          id: 'rt-w',
          name: 'Water',
          steps: [routineStep('water', {}, 'step-water')],
        },
      ],
      recipes: [
        { id: 'rec-1', name: 'Tea', routineId: 'rt-w', overrides: {} },
      ],
      loadVessels: () => Promise.resolve(VESSELS),
      ...over,
    } as Parameters<typeof renderScreen>[0]);

  it('replaces "No prep needed" with the vessel picker', async () => {
    waterSetup();
    expect(await screen.findByTestId('water-prep')).toBeInTheDocument();
    expect(screen.queryByText('No prep needed.')).not.toBeInTheDocument();
    expect(await screen.findByTestId('vessel-v-cup')).toBeInTheDocument();
  });

  it('starts from the global temperature default with no vessel picked', async () => {
    waterSetup({ hotWaterTempC: () => 82 });
    const temp = (await screen.findByTestId('water-param-temp')) as HTMLInputElement;
    expect(temp.value).toBe('82');
    expect(screen.queryByTestId('vessel-v-cup')).not.toHaveAttribute(
      'data-selected',
    );
  });

  it('resolves vessel, volume and temp from the recipe step', async () => {
    waterSetup({
      recipes: [
        {
          id: 'rec-1',
          name: 'Tea',
          routineId: 'rt-w',
          overrides: { 'step-water': { vesselId: 'v-mug', volumeMl: 280, tempC: 95 } },
        },
      ],
      hotWaterTempC: () => 82,
    });
    const vol = (await screen.findByTestId('water-param-volume')) as HTMLInputElement;
    const temp = screen.getByTestId('water-param-temp') as HTMLInputElement;
    expect(vol.value).toBe('280');
    expect(temp.value).toBe('95'); // step wins over the global default
    expect(screen.getByTestId('vessel-v-mug')).toHaveAttribute('data-selected', 'true');
  });

  it('uses the recipe settings for a water step that comes after the brew', async () => {
    waterSetup({
      routines: [
        {
          id: 'rt-w',
          name: 'Americano',
          steps: [
            routineStep('brew', {}, 'step-brew'),
            routineStep('water', {}, 'step-water'),
          ],
        },
      ],
      recipes: [
        {
          id: 'rec-1',
          name: 'Americano',
          routineId: 'rt-w',
          overrides: { 'step-water': { vesselId: 'v-mug', volumeMl: 280, tempC: 85 } },
        },
      ],
    });
    fireEvent.click(await screen.findByTestId('step-bar-button-1'));
    const vol = (await screen.findByTestId('water-param-volume')) as HTMLInputElement;
    expect(vol.value).toBe('280');
    expect((screen.getByTestId('water-param-temp') as HTMLInputElement).value).toBe('85');
    expect(screen.getByTestId('vessel-v-mug')).toHaveAttribute('data-selected', 'true');
  });

  it('keeps two water steps apart', async () => {
    waterSetup({
      routines: [
        {
          id: 'rt-w',
          name: 'Warm and dilute',
          steps: [
            routineStep('water', {}, 's-warm'),
            routineStep('water', {}, 's-dilute'),
          ],
        },
      ],
      recipes: [
        {
          id: 'rec-1',
          name: 'Long',
          routineId: 'rt-w',
          overrides: {
            's-warm': { vesselId: 'v-cup', volumeMl: 80, tempC: 95 },
            's-dilute': { vesselId: 'v-mug', volumeMl: 200, tempC: 85 },
          },
        },
      ],
    });
    const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
    await screen.findByTestId('water-param-volume');
    expect(field('water-param-volume').value).toBe('80');
    fireEvent.click(screen.getByTestId('step-bar-button-1'));
    await waitFor(() => expect(field('water-param-volume').value).toBe('200'));
    expect(field('water-param-temp').value).toBe('85');
  });

  it('picking a vessel seeds the pour to its capacity', async () => {
    waterSetup();
    fireEvent.click(await screen.findByTestId('vessel-v-mug'));
    await waitFor(() => {
      const vol = screen.getByTestId('water-param-volume') as HTMLInputElement;
      expect(vol.value).toBe('300');
    });
  });

  it('clamps a volume above the vessel capacity', async () => {
    waterSetup();
    fireEvent.click(await screen.findByTestId('vessel-v-cup'));
    await waitFor(() => {
      const vol = screen.getByTestId('water-param-volume') as HTMLInputElement;
      expect(vol.value).toBe('150');
    });
    const vol = screen.getByTestId('water-param-volume') as HTMLInputElement;
    fireEvent.input(vol, { target: { value: '400' } });
    fireEvent.blur(vol);
    await waitFor(() => {
      expect(
        (screen.getByTestId('water-param-volume') as HTMLInputElement).value,
      ).toBe('150');
    });
  });

  it('shows the estimated pour time', async () => {
    waterSetup({
      recipes: [
        {
          id: 'rec-1',
          name: 'Tea',
          routineId: 'rt-w',
          overrides: { 'step-water': { vesselId: 'v-cup', volumeMl: 150 } },
        },
      ],
    });
    // 150mL at the Cup's 6 mL/s.
    expect(await screen.findByTestId('water-eta')).toHaveTextContent('~25 s');
  });

  it('pushes volume 0 with the derived duration cap', async () => {
    const { onApplyWorkflow } = waterSetup({
      recipes: [
        {
          id: 'rec-1',
          name: 'Tea',
          routineId: 'rt-w',
          overrides: { 'step-water': { vesselId: 'v-cup', volumeMl: 150, tempC: 90 } },
        },
      ],
    });
    await waitFor(() => {
      const call = onApplyWorkflow.mock.calls.find(
        (c) => (c[0] as { hotWaterData?: unknown }).hotWaterData,
      );
      expect(call).toBeTruthy();
      expect(call![0].hotWaterData).toEqual({
        targetTemperature: 90,
        // volume 0 keeps the firmware from stopping on a target we do not own,
        // and makes the gateway's own sequencer decline to arm.
        volume: 0,
        duration: 38, // ceil(25 * 1.5)
        flow: 6,
      });
    });
  });

  it('publishes the intent so the stop owner has a target', async () => {
    const { onWaterIntent } = waterSetup({
      recipes: [
        {
          id: 'rec-1',
          name: 'Tea',
          routineId: 'rt-w',
          overrides: { 'step-water': { vesselId: 'v-mug', volumeMl: 280 } },
        },
      ],
    });
    await waitFor(() => {
      expect(onWaterIntent).toHaveBeenCalledWith(
        expect.objectContaining({ targetMl: 280, flow: 4, vesselName: 'Mug' }),
      );
    });
  });

  it('publishes a zero target when auto-stop is off', async () => {
    const { onWaterIntent } = waterSetup({ hotWaterAutoStop: () => false });
    await waitFor(() => {
      expect(onWaterIntent).toHaveBeenCalledWith(
        expect.objectContaining({ targetMl: 0 }),
      );
    });
  });

  describe('the sensor switch', () => {
    it('offers the choice only when a scale is connected', async () => {
      waterSetup({ scaleConnected: () => true });
      expect(await screen.findByTestId('water-sensor-switch')).toBeInTheDocument();
    });

    it('states what will happen when there is no choice to make', async () => {
      waterSetup({ scaleConnected: () => false });
      expect(await screen.findByTestId('water-stopline')).toHaveTextContent(
        /Counts the water/,
      );
      expect(screen.queryByTestId('water-sensor-switch')).not.toBeInTheDocument();
    });

    it('says so when auto-stop is off entirely', async () => {
      waterSetup({ scaleConnected: () => true, hotWaterAutoStop: () => false });
      expect(await screen.findByTestId('water-stopline')).toHaveTextContent(
        /you stop it yourself/,
      );
    });

    it('swaps its label to the outcome of its position', async () => {
      const { onWaterIntent } = waterSetup({ scaleConnected: () => true });
      const check = (await screen.findByTestId('water-sensor-check')) as HTMLInputElement;
      expect(screen.getByTestId('water-sensor-switch')).toHaveTextContent(
        /Stop on the scale/,
      );
      fireEvent.click(check);
      await waitFor(() => {
        expect(screen.getByTestId('water-sensor-switch')).toHaveTextContent(
          /Count the water/,
        );
      });
      expect(onWaterIntent).toHaveBeenCalledWith(
        expect.objectContaining({ useScale: false }),
      );
    });
  });

  it('shows the flow field only behind the pref', async () => {
    waterSetup({ showWaterFlowField: () => true });
    expect(await screen.findByTestId('water-param-flow')).toBeInTheDocument();
  });

  it('reports an empty library instead of an empty picker', async () => {
    waterSetup({ loadVessels: () => Promise.resolve([]) });
    expect(await screen.findByTestId('water-prep-empty')).toHaveTextContent(
      /Library → Hot Water/,
    );
  });
});

describe('RecipeBrewScreen — recipe changes', () => {
  const PROFILE = {
    id: 'p1',
    profile: { title: 'House', target_volume: 40, steps: [] },
    isDefault: false,
  } as unknown as ProfileRecord;
  const latte = (over: Partial<Recipe> = {}): Recipe => ({
    id: 'rec-1',
    name: 'Latte',
    routineId: 'rt',
    profileId: 'p1',
    doseGrams: 18,
    grinderSetting: 12,
    overrides: {},
    ...over,
  });
  const other: Recipe = { id: 'rec-2', name: 'Other', routineId: 'rt', overrides: {} };

  const setup = (over: Partial<Parameters<typeof renderScreen>[0]> = {}) =>
    renderScreen({
      routines: [
        { id: 'rt', name: 'Espresso', steps: [routineStep('brew', {}, 's-brew')] },
      ],
      recipes: [latte(), other],
      loadProfileById: () => Promise.resolve(PROFILE),
      fetchLatestShot: () =>
        Promise.resolve({
          id: 'shot',
          timestamp: '2026-05-27T08:00:10.000Z',
          workflow: { name: 'Latte', context: { targetDoseWeight: 18.5 } },
        } as GatewayShotSummary),
      ...over,
    });

  const input = (id: string) => screen.getByTestId(id) as HTMLInputElement;
  const type = (id: string, value: string) => {
    fireEvent.input(input(id), { target: { value } });
    fireEvent.blur(input(id));
  };
  const brew = async (env: ReturnType<typeof renderScreen>) => {
    fireEvent.click(await screen.findByTestId('prep-card-start'));
    env.setMachineSnap(snapshotWithState('espresso'));
    env.setMachineSnap(snapshotWithState('idle'));
    await screen.findByTestId('post-brew-view');
  };
  const brewWithDose = async (env: ReturnType<typeof renderScreen>, dose = '18.5') => {
    await screen.findByTestId('prep-card-dose-input');
    type('prep-card-dose-input', dose);
    await brew(env);
  };
  const button = () => screen.getByTestId('recipe-changes-button');
  const openDrawer = async () => {
    fireEvent.click(button());
    await screen.findByTestId('recipe-dose-input');
  };

  it('is disabled when nothing changed, even with a volume from the profile', async () => {
    const env = setup();
    // Prep fills the blank target volume from the profile by itself.
    await waitFor(() =>
      expect(input('prep-card-target-volume-input').value).toBe('40'),
    );
    await brew(env);
    expect(button()).toBeDisabled();
  });

  it('updates the recipe with what was brewed', async () => {
    const env = setup();
    await brewWithDose(env);
    expect(screen.getByTestId('recipe-changes-count')).toHaveTextContent('1');
    await openDrawer();
    expect(input('recipe-dose-input').value).toBe('18.5');
    expect(screen.getByTestId('recipe-was-doseGrams')).toHaveTextContent('was 18');
    // Only the brew values, not the Library's management sections.
    expect(screen.queryByTestId('delete-recipe-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('recipe-name-input')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('recipe-changes-update'));
    await waitFor(() => expect(button()).toBeDisabled());
    const saved = await env.repos.recipes.get('rec-1');
    expect(saved).toMatchObject({ name: 'Latte', doseGrams: 18.5, grinderSetting: 12 });
    expect(saved!.targetVolumeMl).toBeUndefined();
    await waitFor(() =>
      expect(screen.queryByTestId('recipe-changes-drawer')).not.toBeInTheDocument(),
    );
  });

  it('stores nothing when the drawer is closed', async () => {
    const env = setup();
    await brewWithDose(env);
    await openDrawer();
    type('recipe-dose-input', '19');
    fireEvent.click(screen.getByTestId('recipe-changes-close'));
    await waitFor(() =>
      expect(screen.queryByTestId('recipe-changes-drawer')).not.toBeInTheDocument(),
    );
    expect((await env.repos.recipes.get('rec-1'))!.doseGrams).toBe(18);
    expect(button()).toBeEnabled();
  });

  it('brews again with a value adjusted in the drawer', async () => {
    const env = setup();
    await brewWithDose(env);
    await openDrawer();
    type('recipe-dose-input', '18.3');
    fireEvent.click(screen.getByTestId('recipe-changes-update'));
    await waitFor(() => expect(button()).toBeDisabled());
    fireEvent.click(screen.getByTestId('post-brew-brew-again'));
    await screen.findByTestId('prep-card-dose-input');
    expect(input('prep-card-dose-input').value).toBe('18.3');
  });

  it('saves a named copy next to the original and carries on with it', async () => {
    const env = setup();
    await brewWithDose(env);
    await openDrawer();
    fireEvent.click(screen.getByTestId('recipe-changes-save-as-new'));
    const name = (await screen.findByTestId('recipe-changes-name')) as HTMLInputElement;
    expect(name.value).toBe('Latte 2');
    fireEvent.input(name, { target: { value: '  ' } });
    expect(screen.getByTestId('recipe-changes-create')).toBeDisabled();
    fireEvent.input(name, { target: { value: 'Strong Latte' } });
    fireEvent.click(screen.getByTestId('recipe-changes-create'));

    await waitFor(() =>
      expect(screen.getByTestId('brew-recipe-name')).toHaveTextContent('Strong Latte'),
    );
    const all = await env.repos.recipes.list();
    expect(all.map((r) => r.name)).toEqual(['Latte', 'Strong Latte', 'Other']);
    expect(all.map((r) => r.doseGrams)).toEqual([18, 18.5, undefined]);
    expect(button()).toBeDisabled();
  });

  it('says so when the recipe is gone', async () => {
    const env = setup();
    await brewWithDose(env);
    await openDrawer();
    await env.repos.recipes.delete('rec-1');
    fireEvent.click(screen.getByTestId('recipe-changes-update'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn’t save/);
  });

  it('keeps shot corrections out of the recipe', async () => {
    const env = setup();
    await brew(env);
    await screen.findByTestId('post-brew-dose-input');
    type('post-brew-dose-input', '18.2');
    expect(button()).toBeDisabled();
  });

  it('counts hot water changes against the step they were made on', async () => {
    const env = setup({
      routines: [
        {
          id: 'rt',
          name: 'Americano',
          steps: [
            routineStep('water', {}, 's-water'),
            routineStep('brew', {}, 's-brew'),
          ],
        },
      ],
      recipes: [latte({ overrides: { 's-water': { vesselId: 'v-mug', volumeMl: 200 } } })],
      loadVessels: () =>
        Promise.resolve([{ id: 'v-mug', name: 'Mug', capacityMl: 300, flow: 4 }]),
    });
    await screen.findByTestId('water-param-volume');
    type('water-param-volume', '220');
    fireEvent.click(screen.getByTestId('step-bar-button-1'));
    await brew(env);
    expect(screen.getByTestId('recipe-changes-count')).toHaveTextContent('1');
    await openDrawer();
    fireEvent.click(screen.getByTestId('recipe-changes-update'));
    await waitFor(() => expect(button()).toBeDisabled());
    expect((await env.repos.recipes.get('rec-1'))!.overrides['s-water']).toEqual({
      vesselId: 'v-mug',
      volumeMl: 220,
    });
  });

  it('has no button for an ad-hoc Explore brew', async () => {
    const env = setup({
      bundleOverride: {
        recipe: latte({ id: 'explore-brew', name: '' }),
        routine: {
          id: 'x',
          name: 'Brew',
          steps: [routineStep('brew', {}, 's-brew')],
        },
      },
    });
    await brew(env);
    expect(screen.queryByTestId('recipe-changes-button')).not.toBeInTheDocument();
  });
});
