import {
  Show,
  createEffect,
  createSignal,
  on,
  type Accessor,
  type Component,
} from 'solid-js';
import { useUserPrefs } from '../../../UserPrefsContext';
import {
  WATER_DEAD_ZONE_MM,
  WATER_TANK_MAX_MM,
} from '../../../water';
import { api } from '../../../api';
import type { WaterLevelsSnapshot } from '../../../snapshot';
import { DebouncedNumberField } from './library/DebouncedNumberField';
import { log } from '../../../debugLog';

/** How long a written critical level outranks water frames that disagree. */
const REFILL_CONFIRM_MS = 5000;

export interface AlertsSectionProps {
  /** Live water-levels accessor — supplies the machine's current refill
   *  (critical) threshold, which the Critical field reads and writes. When
   *  absent (no machine / tests) the Critical field shows "—" and is hidden. */
  waterLevels?: Accessor<WaterLevelsSnapshot | null>;
  /** Writes the machine's refill threshold (mm). Defaults to the gateway POST.
   *  Injected so tests can capture the write without hitting the network. A
   *  rejected promise drops the field back to the machine's value. */
  onSetRefillLevel?: (mm: number) => void | Promise<unknown>;
}

/**
 * Alerts subsection — when the skin warns or blocks on low water.
 *
 * Two levels, two owners:
 *  - **Warn** is a skin-only visual heads-up — a UserPrefs value, tuned here.
 *  - **Critical** is NOT a skin value: it IS the machine's refill level
 *    (`refillLevel`, from the water stream). Editing it writes through to the
 *    DE1 via `api.setRefillLevel`, and the displayed value reads back from the
 *    machine — so the skin's critical alert and the machine stay in sync.
 *    A just-written value is held on screen until the machine echoes it, since
 *    frames already in flight still carry the old level.
 *
 * Warn is clamped to sit at/above the machine's critical level; critical is
 * clamped at/below warn, so the pair never inverts.
 */
export const AlertsSection: Component<AlertsSectionProps> = (p) => {
  const prefs = useUserPrefs();

  // Thresholds are stored/written in the raw sensor frame (warn = skin pref,
  // critical = the machine's refillLevel), but shown to the user in the same
  // true-height (raw + reserve) frame as the water readout, floored at the
  // reserve so an alert can't be set inside the unmeasurable dead zone.
  const toDisp = (raw: number): number => raw + WATER_DEAD_ZONE_MM;
  const fromDisp = (disp: number): number => disp - WATER_DEAD_ZONE_MM;

  // The level we last wrote, shown in place of the machine's until a frame
  // confirms it. Expiry is checked as frames arrive, so no timer is needed.
  const [written, setWritten] = createSignal<{
    raw: number;
    at: number;
  } | null>(null);
  createEffect(
    on(
      () => p.waterLevels?.(),
      (frame) => {
        const w = written();
        if (!w) return;
        if (
          frame?.refillLevel === w.raw ||
          Date.now() - w.at >= REFILL_CONFIRM_MS
        )
          setWritten(null);
      },
      { defer: true },
    ),
  );

  const refillRaw = (): number | null => {
    const machine = p.waterLevels?.()?.refillLevel ?? null;
    return machine === null ? null : (written()?.raw ?? machine);
  };
  const refillDisp = (): number | null => {
    const r = refillRaw();
    return r === null ? null : toDisp(r);
  };
  const writeRefill = async (raw: number) => {
    const w = { raw, at: Date.now() };
    setWritten(w);
    try {
      await (p.onSetRefillLevel ?? api.setRefillLevel)(raw);
    } catch (e) {
      log.warn('water', 'set refill level failed', e);
      // Leave a newer write alone.
      if (written() === w) setWritten(null);
    }
  };

  // Warn floor = the machine's critical level (skin warns no later than the
  // machine's hard stop). Falls back to 0 (raw) when no machine has reported one.
  const commitWarn = (disp: number | undefined) => {
    if (disp === undefined) return;
    const floorRaw = refillRaw() ?? 0;
    const raw = fromDisp(disp);
    prefs.setWaterWarnMm(Math.max(floorRaw, Math.min(WATER_TANK_MAX_MM, raw)));
  };

  // Critical writes the machine's refill level (clamped at/below warn). Ignores
  // a cleared field — there's no "no critical level" on the machine.
  const commitCritical = (disp: number | undefined) => {
    if (disp === undefined) return;
    const raw = fromDisp(disp);
    // Whole mm: the gateway truncates, so a fraction would never be confirmed.
    void writeRefill(
      Math.trunc(Math.max(0, Math.min(prefs.waterWarnMm(), raw))),
    );
  };

  return (
    <div class="settings-section-stack">
      <section class="settings-section" aria-labelledby="alerts-water-heading">
        <h2 id="alerts-water-heading">Water</h2>
        <div class="settings-field">
          <label class="settings-field__label" for="warn-threshold">
            Warn threshold
          </label>
          <div class="settings-number-row">
            <DebouncedNumberField
              value={toDisp(prefs.waterWarnMm())}
              onCommit={commitWarn}
              min={refillDisp() ?? WATER_DEAD_ZONE_MM}
              max={WATER_TANK_MAX_MM}
              step={1}
              steppers
              unit="mm"
              class="step-field__input"
              ariaLabel="Warn threshold"
              testId="warn-threshold"
            />          </div>
        </div>
        <div class="settings-field">
          <label class="settings-field__label">Critical threshold</label>
          <div class="settings-number-row">
            <Show
              when={refillDisp() !== null}
              fallback={
                <span class="settings-unit" data-testid="critical-no-machine">
                  — (no machine connected)
                </span>
              }
            >
              {/* Bound to the live machine refill level — must use the
                  debounced field so incoming water frames don't reset the
                  input mid-type. Commit writes through to the machine. */}
              <DebouncedNumberField
                value={refillDisp() ?? undefined}
                onCommit={commitCritical}
                min={WATER_DEAD_ZONE_MM}
                max={Math.min(WATER_TANK_MAX_MM, toDisp(prefs.waterWarnMm()))}
                step={1}
                steppers
                unit="mm"
                class="step-field__input"
                ariaLabel="Critical threshold"
                testId="critical-threshold"
              />            </Show>
          </div>
        </div>
        <p class="settings-help">
          Warn is a skin-only heads-up. Critical is the machine's refill
          level — editing it updates the machine, and brewing is blocked once
          the tank drops to it.
        </p>
      </section>

      <section class="settings-section" aria-labelledby="alerts-sounds-heading">
        <h2 id="alerts-sounds-heading">Sounds</h2>
        <label class="settings-checkbox">
          <input
            type="checkbox"
            data-testid="pref-sound-cues"
            checked={prefs.soundCues()}
            onChange={(e) => prefs.setSoundCues(e.currentTarget.checked)}
          />
          <span>Play sound cues</span>
        </label>
        <p class="settings-help">
          A short cue when the machine goes to sleep, wakes up, finishes warming
          up and is ready to brew, or the water runs low. Uses the tablet's
          volume.
        </p>
      </section>
    </div>
  );
};
