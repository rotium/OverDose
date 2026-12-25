import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@solidjs/testing-library';
import { DEFAULT_PROFILE_CHART } from '../../prefs';
import { createSignal } from 'solid-js';
import { Settings } from './Settings';
import { UserPrefsProvider, useUserPrefs } from '../../UserPrefsContext';
import { MemoryStorage } from '../../test/memoryStorage';
import { WithRepositories } from '../../test/repositories';
import { api } from '../../api';
import type { UserPrefsContextValue } from '../../UserPrefsContext';
import type { WsStream } from '../../streams';
import type { WaterLevelsSnapshot } from '../../snapshot';

// The Machine tab calls `GET /api/v1/machine/settings` on mount. jsdom's
// fetch chokes on relative URLs, so stub it for the whole Settings suite.
// Most tests here never click Machine, but Solid's <Switch> still mounts
// the matching arm and the resource fires regardless.
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          fan: 50,
          usb: 'disable',
          flushTemp: 90,
          flushTimeout: 5,
          flushFlow: 4,
          hotWaterFlow: 4,
          steamFlow: 1.0,
          tankTemp: 25,
          steamPurgeMode: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Harness {
  prefs: UserPrefsContextValue;
  onBack: ReturnType<typeof vi.fn>;
  onClose: ReturnType<typeof vi.fn>;
}

const setup = (opts: { refillLevel?: number | null } = {}): Harness => {
  const onBack = vi.fn();
  const onClose = vi.fn();
  let capturedPrefs!: UserPrefsContextValue;

  // Critical = the machine's refill level, read from this stream. Provide a
  // refillLevel to render the Critical field; omit it (null) to exercise the
  // "no machine connected" placeholder.
  const [water] = createSignal<WaterLevelsSnapshot | null>(
    opts.refillLevel == null
      ? null
      : { currentLevel: 50, refillLevel: opts.refillLevel },
  );
  const waterLevelsStream: WsStream<WaterLevelsSnapshot> = {
    latest: water,
    status: createSignal<'open'>('open')[0],
  };

  const PrefsBridge = () => {
    capturedPrefs = useUserPrefs();
    return (
      <Settings
        onBack={onBack}
        onClose={onClose}
        waterLevelsStream={waterLevelsStream}
      />
    );
  };

  render(() => (
    <UserPrefsProvider storage={new MemoryStorage()}>
      <WithRepositories>
        <PrefsBridge />
      </WithRepositories>
    </UserPrefsProvider>
  ));

  return { prefs: capturedPrefs, onBack, onClose };
};

describe('Settings', () => {
  describe('header + close', () => {
    it('renders the title', () => {
      setup();
      expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    });

    it('back button invokes onBack', () => {
      const { onBack } = setup();
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(onBack).toHaveBeenCalledOnce();
    });

    it('× button invokes onClose', () => {
      const { onClose } = setup();
      fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
      expect(onClose).toHaveBeenCalledOnce();
    });
  });

  describe('tabs', () => {
    it('starts on the Library tab', () => {
      setup();
      const tab = screen.getByRole('tab', { name: 'Library' });
      expect(tab).toHaveAttribute('aria-selected', 'true');
    });

    it('switches to Machine when clicked', () => {
      setup();
      fireEvent.click(screen.getByRole('tab', { name: 'Machine' }));
      expect(screen.getByRole('tab', { name: 'Machine' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it('switches to Library when clicked and lands on Recipes subsection', async () => {
      setup();
      fireEvent.click(screen.getByRole('tab', { name: 'Library' }));
      expect(screen.getByRole('tab', { name: 'Library' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      // Library's default subsection is Recipes — the list renders from
      // the seeded LocalRecipeRepository in WithRepositories.
      await waitFor(() => screen.getByTestId('recipes-list'));
    });
  });

  describe('App tab — Display subsection', () => {
    it('starts on Display', () => {
      setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      expect(screen.getByRole('tab', { name: 'Display' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it('changing water unit updates the context immediately', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      fireEvent.click(screen.getByRole('radio', { name: 'mm' }));
      expect(prefs.waterUnit()).toBe('mm');
    });

    it('changing chart smoothing updates the context', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Spline' }));
      expect(prefs.chartSmoothing()).toBe('spline');
    });

    it('toggling a trace checkbox updates the context', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      const before = prefs.traceVisibility().temp;
      fireEvent.click(screen.getByRole('checkbox', { name: 'Temperature' }));
      expect(prefs.traceVisibility().temp).toBe(!before);
    });

    it('the temperature choice and the shared lanes setting update the context', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      fireEvent.click(screen.getByTestId('pref-shot-temperature-mix'));
      expect(prefs.shotTemperature()).toBe('mix');
      fireEvent.click(screen.getByTestId('pref-chart-lanes-separate'));
      expect(prefs.profileChart().lanes).toBe('separate');
    });

    it('toggles the step-boundaries default', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      const before = prefs.traceVisibility().steps;
      fireEvent.click(screen.getByRole('checkbox', { name: 'Step boundaries' }));
      expect(prefs.traceVisibility().steps).toBe(!before);
    });

    it('profile picker: defaults, and each choice is saved', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      for (const k of ['type', 'author']) expect(screen.getByTestId(`pref-picker-filter-${k}`)).toBeChecked();
      for (const k of ['source', 'style', 'scale']) expect(screen.getByTestId(`pref-picker-filter-${k}`)).not.toBeChecked();
      // No Brewed filter while shot counts are off (profileUseSwitch.ts).
      expect(screen.queryByTestId('pref-picker-filter-brewed')).toBeNull();
      expect(screen.getByTestId('pref-picker-hideUtility-true')).toBeChecked();
      expect(screen.getByTestId('pref-picker-thumbnails-true')).toBeChecked();
      fireEvent.click(screen.getByTestId('pref-picker-filter-scale'));
      fireEvent.click(screen.getByTestId('pref-picker-filter-author'));
      fireEvent.click(screen.getByTestId('pref-picker-hideUtility-false'));
      fireEvent.click(screen.getByTestId('pref-picker-thumbnails-false'));
      expect(prefs.profilePicker()).toMatchObject({
        filters: ['type', 'scale'],
        hideUtility: false,
        thumbnails: false,
      });
    });

    it('profile chart: defaults are selected', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      expect(prefs.profileChart()).toEqual(DEFAULT_PROFILE_CHART);
      expect(screen.getByRole('radio', { name: 'Compressed' })).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Hatched cap' })).toBeChecked();
      expect(screen.getByRole('radio', { name: 'With rules' })).toBeChecked();
      expect(screen.queryByRole('checkbox', { name: 'Shot stops at' })).toBeNull();
    });

    it('profile chart: a radio choice updates its option', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Separate lanes' }));
      expect(prefs.profileChart().lanes).toBe('separate');
      const limits = screen.getByRole('radiogroup', { name: 'Limits' });
      fireEvent.click(within(limits).getByRole('radio', { name: 'Off' }));
      expect(prefs.profileChart().limits).toBe('off');
      // Other options keep their values.
      expect(prefs.profileChart().exits).toBe('zones');
    });

    it('profile chart: row checkboxes toggle their option', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Max time row' }));
      expect(prefs.profileChart().timeRow).toBe(false);
    });

    it('profile step list mode', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Full detail' }));
      expect(prefs.profileStepList()).toBe('full');
    });

    it('toggles the profile-thumbnail step boundaries (off by default)', () => {
      const { prefs } = setup();
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      expect(prefs.profileChartStepsThumbnail()).toBe(false);
      fireEvent.click(
        screen.getByRole('checkbox', {
          name: 'Show step boundaries in thumbnails',
        }),
      );
      expect(prefs.profileChartStepsThumbnail()).toBe(true);
    });
  });

  describe('App tab — Alerts subsection', () => {
    const openAlerts = () => {
      // Library is the default tab now; navigate into App, then its Alerts
      // subsection.
      fireEvent.click(screen.getByRole('tab', { name: 'App' }));
      fireEvent.click(screen.getByRole('tab', { name: 'Alerts' }));
    };

    it('updating the warn threshold persists the new value', () => {
      const { prefs } = setup();
      openAlerts();
      const input = screen.getByLabelText('Warn threshold') as HTMLInputElement;
      // The field is in the displayed (raw + 8mm reserve) frame, so entering 16
      // persists a raw warn of 8. Debounced: commit fires on input + blur.
      fireEvent.input(input, { target: { value: '16' } });
      fireEvent.blur(input);
      expect(prefs.waterWarnMm()).toBe(8);
    });

    it('writes the critical threshold to the machine, clamped at/below warn', () => {
      const setRefill = vi
        .spyOn(api, 'setRefillLevel')
        .mockResolvedValue(undefined);
      const { prefs } = setup({ refillLevel: 3 }); // machine reports a level
      openAlerts();
      // warn defaults to raw 5. The field is in the displayed (+8) frame, so 20
      // maps to raw 12 — above warn — and clamps to warn (5), written raw to the
      // machine (not a skin pref). Debounced: commit fires on input + blur.
      const crit = screen.getByLabelText('Critical threshold') as HTMLInputElement;
      fireEvent.input(crit, { target: { value: '20' } });
      fireEvent.blur(crit);
      expect(setRefill).toHaveBeenCalledWith(prefs.waterWarnMm());
      setRefill.mockRestore();
    });

    it('clamps the warn threshold floor to the machine refill level', () => {
      const { prefs } = setup({ refillLevel: 3 }); // machine critical = 3 mm
      openAlerts();
      // Try to drop warn below the machine's refill level → clamps up to it.
      const warn = screen.getByLabelText('Warn threshold') as HTMLInputElement;
      // Debounced field: commit fires on input (debounced) + blur (flush).
      fireEvent.input(warn, { target: { value: '1' } });
      fireEvent.blur(warn);
      expect(prefs.waterWarnMm()).toBe(3);
    });

    it('shows a no-machine placeholder for critical when disconnected', () => {
      setup(); // no refill level
      openAlerts();
      expect(screen.getByTestId('critical-no-machine')).toBeInTheDocument();
      expect(
        screen.queryByLabelText('Critical threshold'),
      ).not.toBeInTheDocument();
    });
  });
});
